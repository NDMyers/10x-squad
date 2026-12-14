'use strict';

const { digestText } = require('./handoff-validator');

const GRAPH = 'https://graph.microsoft.com/v1.0';
const PAGE_SIZE = 25;
const PR_URL = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/pull\/([1-9]\d*)(?:\/(?:files|commits|checks))?\/?(?:[?#][^\s]*)?$/i;

function requireEvidence(condition, reason) {
  if (!condition) throw new Error(`Teams search blocked: ${reason}`);
}

// Authentication stays with the explicitly approved CLI. The only POST is Graph's read-only search.
function graphReader(execute, source) {
  requireEvidence(source === 'graph-az' || source === 'graph-m365',
    'select an approved graph-az or graph-m365 reader. Work IQ ask responses cannot verify original messages.');
  const azure = source === 'graph-az';
  return (endpoint, search) => {
    const args = [azure ? 'rest' : 'request', '--method', search ? 'post' : 'get',
      '--url', `${GRAPH}${endpoint}`, '--output', 'json'];
    if (azure) args.push('--only-show-errors');
    if (search) {
      args.push('--body', JSON.stringify({ requests: [search] }));
      if (!azure) args.push('--content-type', 'application/json');
    }
    let result;
    try {
      result = JSON.parse(execute(azure ? 'az' : 'm365', args, {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, maxBuffer: 8 * 1024 * 1024,
      }));
    } catch (error) {
      // CLI diagnostics can contain the account, message paths and query. Do not echo them.
      let reason = 'check delegated sign-in and read permissions';
      if (error.code === 'ENOENT') reason = 'client not installed';
      else if (error.code === 'ETIMEDOUT') reason = 'request timed out';
      else if (error instanceof SyntaxError) reason = 'invalid Graph response';
      else if (/forbidden|insufficient privileges|accessdenied|authorization_requestdenied|\b403\b/i.test(error.stderr)) {
        reason = 'Graph denied the read; verify delegated Teams permissions';
      } else if (/unauthorized|not logged in|az login|m365 login|\b401\b/i.test(error.stderr)) {
        reason = 'no usable delegated sign-in';
      }
      throw new Error(`Teams search blocked: ${source} ${endpoint.split(/[/?]/)[1]} read failed; ${reason}.`);
    }
    requireEvidence(result && !result.error && !result.isError && !result.status, `${source} returned a Graph error.`);
    return result;
  };
}

function identity(read, account) {
  requireEvidence(typeof account === 'string' && /^[\w.+-]+@[\w.-]+$/.test(account),
    'supply the approved Teams user principal name from the job.');
  const me = read('/me?$select=id,userPrincipalName,userType');
  requireEvidence(me.userType !== 'Guest' && !/#EXT#/i.test(me.userPrincipalName),
    'Graph returned a guest identity. Use a member sign-in in the configured Teams directory.');
  requireEvidence(me.userType === 'Member' && typeof me.id === 'string' && me.id.trim() &&
    typeof me.userPrincipalName === 'string' && me.userPrincipalName.toLowerCase() === account.toLowerCase(),
    'signed-in Graph user does not match the configured Teams account.');
  return me.id;
}

function timestamp(value) {
  const time = Date.parse(value);
  requireEvidence(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    && Number.isFinite(time), 'missing or invalid message timestamp.');
  return time;
}

function* searchMessages(read, account, start, end) {
  const queryString = `"github.com" (to:"${account}" OR IsMentioned:true) sent>=${start} sent<=${end}`;
  const seen = new Set();
  for (let from = 0; ; ) {
    const { value } = read('/search/query', {
      entityTypes: ['chatMessage'], query: { queryString }, from, size: PAGE_SIZE,
    });
    const containers = value?.[0]?.hitsContainers;
    requireEvidence(Array.isArray(value) && value.length === 1 && !value[0]?.error &&
      Array.isArray(containers) && containers.length === 1 && containers[0] && !containers[0].error,
      'missing Teams-only search response.');
    const { hits, total, moreResultsAvailable } = containers[0];
    // For chatMessage, total is the count on this page, not the total across pages.
    requireEvidence(Array.isArray(hits) && total === hits.length && typeof moreResultsAvailable === 'boolean'
      && (!moreResultsAvailable || hits.length > 0), 'incomplete search page.');
    for (const hit of hits) {
      const resource = hit?.resource;
      requireEvidence(/^#?microsoft\.graph\.chatMessage$/i.test(resource?.['@odata.type']) &&
        typeof hit.hitId === 'string' && hit.hitId && !seen.has(hit.hitId), 'invalid or repeated Teams search hit.');
      seen.add(hit.hitId);
      yield resource;
    }
    if (!moreResultsAvailable) return;
    from += hits.length;
  }
}

function segment(id) {
  requireEvidence(typeof id === 'string' && /^[\w:@.-]+$/.test(id) && !/^\.\.?$/.test(id), 'missing Teams resource ID.');
  return encodeURIComponent(id);
}

function messageLink(url, thread, id) {
  const match = /^https:\/\/teams\.microsoft\.com\/l\/message\/([^/?#\s]+)\/([^/?#\s]+)(?:[?#]\S*)?$/i.exec(url);
  requireEvidence(match && decodeURIComponent(match[1]) === thread && decodeURIComponent(match[2]) === id,
    'message permalink does not identify the original message.');
  return new URL(url);
}

function originalMessage(read, resource) {
  const { id, chatId, channelIdentity } = resource;
  const channelId = channelIdentity?.channelId;
  requireEvidence(Boolean(chatId) !== Boolean(channelId), 'missing or ambiguous chat/channel identity.');
  const thread = chatId || channelId;
  const link = resource.webUrl ? messageLink(resource.webUrl, thread, id) : null;
  const parent = resource.replyToId || link?.searchParams.get('parentMessageId');
  const reply = !chatId && parent && parent !== id;
  const base = chatId ? `/me/chats/${segment(chatId)}`
    : `/teams/${segment(channelIdentity.teamId)}/channels/${segment(channelId)}`;
  const path = reply ? `${segment(parent)}/replies/${segment(id)}` : segment(id);
  const message = read(`${base}/messages/${path}`);
  requireEvidence(message.id === id && (chatId ? message.chatId === chatId :
    message.channelIdentity?.teamId === channelIdentity.teamId && message.channelIdentity.channelId === channelId
      && (!reply || message.replyToId === parent)), 'original message does not match the search hit.');
  // Graph often returns null webUrl for chats. Teams defines this deep link using the two source IDs.
  const url = message.webUrl || link?.href || (chatId &&
    `https://teams.microsoft.com/l/message/${segment(chatId)}/${segment(id)}?context=%7B%22contextType%22%3A%22chat%22%7D`);
  return { message, permalink: messageLink(url, thread, id).href };
}

function recipient(read, message, me, sender) {
  requireEvidence(Array.isArray(message.mentions) && message.mentions.every((mention) => {
    const user = mention?.mentioned?.user;
    return mention?.mentioned && (!user || (typeof user.id === 'string' && user.id.trim()));
  }), 'missing mention attribution.');
  if (message.mentions.some((mention) => mention.mentioned?.user?.id === me)) return 'mention';
  if (!message.chatId) return null;
  const path = `/chats/${segment(message.chatId)}`;
  const chat = read(`/me${path}`);
  requireEvidence(chat.id === message.chatId && ['oneOnOne', 'group', 'meeting'].includes(chat.chatType),
    'unverified chat type.');
  if (chat.chatType !== 'oneOnOne') return null;
  const members = read(`${path}/members`);
  requireEvidence(!members['@odata.nextLink'] && Array.isArray(members.value) && members.value.length === 2 &&
    [me, sender].every((id) => members.value.some((member) => member.userId === id)), 'unverified DM participants.');
  return 'dm';
}

function pullLinks(body, repositories) {
  requireEvidence(['html', 'text'].includes(body?.contentType) && typeof body.content === 'string' && body.content.trim(),
    'original message body unavailable.');
  const links = new Set();
  let text = body.content;
  if (body.contentType === 'html') {
    if (/<blockquote\b/i.test(text)) return [];
    // A redirect displaying a GitHub URL is not a literal PR link.
    text = text.replace(/<a\b([^>]*)>[\s\S]*?<\/a\s*>/gi, (_, attrs) => {
      const href = /\shref\s*=\s*(["'])(.*?)\1/i.exec(attrs);
      if (href) links.add(href[2].replaceAll('&amp;', '&'));
      return ' ';
    }).replace(/<[^>]*>|&nbsp;/gi, ' ');
  }
  for (const match of text.matchAll(/(?:^|[\s(<\[])(https:\/\/[^\s<>"']+)/gi)) {
    links.add(match[1].replace(/[.,;!?)\]]+$/, ''));
  }
  const pulls = new Map();
  for (const url of links) {
    const match = PR_URL.exec(url);
    if (!match || !repositories.includes(match[1].toLowerCase()) || !Number.isSafeInteger(Number(match[2]))) continue;
    pulls.set(`${match[1].toLowerCase()}#${match[2]}`, url);
  }
  return pulls;
}

function searchTeams({ execute, source, account, policy, now }) {
  const read = graphReader(execute, source);
  const me = identity(read, account);
  const since = now - policy.teams_minutes * 60000;
  const start = new Date(since).toISOString();
  const end = new Date(now).toISOString();
  const candidates = [];
  for (const resource of searchMessages(read, account, start, end)) {
    const indexed = timestamp(resource.createdDateTime);
    if (indexed < since || indexed > now) continue;
    const { message, permalink } = originalMessage(read, resource);
    // Search timestamps can lose sub-second precision. Use the original for the exact window.
    const sent = timestamp(message.createdDateTime);
    requireEvidence(sent >= since && sent <= now && message.messageType, 'unverified original message.');
    if (message.messageType !== 'message' || message.deletedDateTime || message.from?.application) continue;
    const sender = message.from?.user?.id;
    requireEvidence(typeof sender === 'string' && sender.trim(), 'missing sender attribution.');
    if (sender === me || message.attachments?.some((a) => /messageReference/i.test(a.contentType))) continue;
    const kind = recipient(read, message, me, sender);
    if (!kind) continue;
    for (const [key, pr] of pullLinks(message.body, policy.repositories)) {
      const { contentType, content } = message.body;
      const evidence = {
        sender, recipient: me, kind, sent_at: message.createdDateTime, message: permalink, pr, body: { contentType, content },
      };
      candidates.push({ key, id: digestText(JSON.stringify(evidence)), ...evidence });
    }
  }
  requireEvidence(identity(read, account) === me, 'signed-in account changed during search.');
  return { start, end, candidates };
}

module.exports = { searchTeams };
