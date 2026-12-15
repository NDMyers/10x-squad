'use strict';

const { personas } = require('./board-routing');

function renderHtmlDashboard(initialBoard, { live = false } = {}) {
  const safeJson = JSON.stringify(initialBoard).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>10x Squad — Workflow Monitor</title>
<style>
  :root {
    --bg-canvas: #0b0d10;
    --bg-surface: #101318;
    --bg-card: #151920;
    --bg-subtle: #1a1f28;
    --border: #242a35;
    --border-active: #3a4456;
    --text-main: #e6edf3;
    --text-secondary: #9ca3af;
    --text-muted: #6b7280;
    --blue: #58a6ff;
    --green: #3fb950;
    --amber: #d29922;
    --slate: #8b949e;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    background: var(--bg-canvas);
    color: var(--text-main);
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
    font-size: 12px;
    line-height: 1.45;
    font-variant-numeric: tabular-nums;
    padding: 8px;
    min-height: 100vh;
    display: flex;
    justify-content: center;
    align-items: flex-start;
    overflow-x: hidden;
  }
  .mono {
    font-family: "SF Mono", "JetBrains Mono", "Fira Code", Menlo, Consolas, monospace;
  }
  .window {
    width: 100%;
    max-width: 1240px;
    background: var(--bg-surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    overflow: hidden;
    transform-origin: top center;
  }
  .routing-panel {
    padding: 8px 14px;
    border-bottom: 1px solid var(--border);
  }
  .routing-panel summary {
    color: var(--text-secondary);
    cursor: pointer;
    overflow-wrap: anywhere;
  }
  .routing-panel summary strong { color: var(--text-main); }
  .routing-diagnostic {
    color: #e3b341;
    margin-top: 4px;
    overflow-wrap: anywhere;
  }
  .routing-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(175px, 100%), 1fr));
    gap: 5px;
    margin-top: 8px;
  }
  .routing-profile {
    background: var(--bg-card);
    border-radius: 4px;
    padding: 5px 8px;
    overflow-wrap: anywhere;
  }
  .routing-profile span { display: block; }
  .routing-settings {
    color: var(--text-secondary);
    white-space: pre-line;
  }
  .routing-advisory {
    color: var(--text-secondary);
    margin-top: 6px;
    overflow-wrap: anywhere;
  }

  /* Header Bar */
  .hud-header {
    background: var(--bg-surface);
    border-bottom: 1px solid var(--border);
    padding: 10px 14px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
  }
  .brand-group {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 6px 10px;
    min-width: 0;
  }
  .brand-tag {
    color: var(--text-muted);
    font-weight: 600;
    font-size: 11px;
    letter-spacing: 0.02em;
  }
  .project-title {
    font-size: 13px;
    font-weight: 600;
    color: var(--text-main);
  }
  .project-sub {
    font-size: 11px;
    color: var(--text-muted);
  }
  .hud-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .sync-indicator {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 10.5px;
    color: var(--text-secondary);
    padding: 3px 8px;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--bg-card);
  }
  .status-dot {
    display: inline-block;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex-shrink: 0;
  }
  @keyframes pulse-dot {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.35; transform: scale(0.88); }
  }
  @keyframes bar-shimmer {
    0% { background-position: 200% 0; }
    100% { background-position: -200% 0; }
  }
  .dot-done { background: var(--green); }
  .dot-active { background: var(--amber); animation: pulse-dot 1.3s ease-in-out infinite; }
  .dot-blue { background: var(--blue); }
  .dot-queued { background: #484f58; }

  .btn {
    background: var(--bg-card);
    color: var(--text-main);
    border: 1px solid var(--border-active);
    border-radius: 5px;
    padding: 4px 9px;
    font-family: inherit;
    font-weight: 500;
    font-size: 11px;
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.12s ease, border-color 0.12s ease;
  }
  .btn:hover {
    background: var(--bg-subtle);
    border-color: #526079;
  }
  .btn:disabled {
    opacity: 0.65;
    cursor: default;
  }

  /* Summary Metrics Bar */
  .metrics-bar {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    border-bottom: 1px solid var(--border);
    background: #0d1015;
  }
  .metric-cell {
    padding: 8px 12px;
    border-right: 1px solid var(--border);
    min-width: 0;
  }
  .metric-cell:last-child { border-right: none; }
  .metric-label {
    font-size: 10px;
    color: var(--text-muted);
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .metric-val {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--text-main);
    margin-top: 2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .metric-sub {
    font-size: 9.2px;
    color: var(--text-muted);
    margin-top: 1px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* Main 2-Column Topology Grid */
  .main-grid {
    display: grid;
    grid-template-columns: minmax(195px, 23%) minmax(0, 1fr);
    gap: 12px;
    padding: 12px 14px;
    align-items: stretch;
  }
  .left-rail {
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg-card);
    padding: 10px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    min-width: 0;
  }
  .left-rail.receiving {
    border-color: var(--blue);
  }
  .rail-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-bottom: 7px;
    margin-bottom: 7px;
    border-bottom: 1px solid var(--border);
  }
  .rail-title {
    font-weight: 600;
    font-size: 11.5px;
    color: var(--text-main);
  }
  .rail-role-tag {
    font-size: 10px;
    color: var(--text-muted);
  }
  .rail-step {
    padding: 4px 7px;
    margin: 2px 0;
    color: var(--text-muted);
    border-left: 2px solid transparent;
    font-size: 10.5px;
    font-weight: 500;
  }
  .rail-step.active {
    background: var(--bg-subtle);
    border-left-color: var(--blue);
    color: var(--text-main);
  }
  .pipeline-stages-card {
    margin: 6px 0 8px;
    padding: 7px;
    background: #11141a;
    border: 1px solid var(--border);
    border-radius: 5px;
  }
  .stage-card-hdr {
    font-size: 10px;
    color: var(--text-muted);
    margin-bottom: 4px;
    font-weight: 500;
  }
  .code-line {
    padding: 2.5px 5px;
    margin: 1px 0;
    border-radius: 3px;
    font-size: 10px;
    color: var(--text-secondary);
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .code-line.hl {
    background: var(--bg-subtle);
    color: var(--text-main);
    font-weight: 600;
  }
  .c-blue { color: var(--blue); }
  .c-green { color: var(--green); }
  .c-amber { color: var(--amber); }
  .c-muted { color: var(--text-muted); }

  .rail-telemetry {
    margin: 6px 0;
    padding: 7px;
    background: #11141a;
    border: 1px solid var(--border);
    border-radius: 5px;
    font-size: 10px;
  }
  .stat-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 3px;
  }
  .stat-row:last-child { margin-bottom: 0; }
  .rail-note {
    margin: 4px 0 6px;
    padding: 5px 7px;
    border-left: 2px solid var(--border-active);
    color: var(--text-muted);
    font-size: 10px;
    line-height: 1.35;
  }

  /* Right Stage Topology */
  .right-stage {
    display: flex;
    flex-direction: column;
    align-items: center;
    min-width: 0;
    position: relative;
  }
  .stage-row-with-bridge {
    width: 100%;
    position: relative;
  }
  .bridge-svg {
    position: absolute;
    left: -12px;
    top: 50%;
    transform: translateY(-50%);
    width: 14px;
    height: 20px;
    overflow: visible;
    pointer-events: none;
  }

  .top-node {
    width: 100%;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg-card);
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .bottom-node {
    width: 100%;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg-card);
    padding: 9px 12px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
  }
  .top-node.node-active, .bottom-node.node-active {
    border-color: var(--blue);
  }
  .node-head-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 6px 10px;
    width: 100%;
  }
  .node-main { min-width: 0; width: 100%; }
  .node-title { font-weight: 600; color: var(--text-main); font-size: 12px; line-height: 1.3; }
  .node-sub { color: var(--text-secondary); font-size: 10.5px; line-height: 1.4; }
  .node-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
    font-size: 10px;
    color: var(--text-muted);
    margin-top: 2px;
  }
  .tag {
    padding: 2px 7px;
    border-radius: 4px;
    border: 1px solid var(--border);
    background: #11141a;
    color: var(--text-secondary);
    font-size: 10px;
    white-space: nowrap;
  }

  /* Deterministic Gate Card */
  .gate-node {
    width: 100%;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg-card);
    padding: 9px 12px;
  }
  .gate-node.gate-active {
    border-color: var(--border-active);
  }
  .gate-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-weight: 600;
    font-size: 11px;
    color: var(--text-main);
    margin-bottom: 6px;
  }
  .gate-row {
    display: grid;
    grid-template-columns: 120px 1fr 72px;
    align-items: center;
    gap: 8px;
    margin: 4px 0;
    font-size: 10.5px;
  }
  .meter-track {
    width: 100%;
    height: 6px;
    background: #101318;
    border: 1px solid var(--border);
    border-radius: 3px;
    overflow: hidden;
  }
  .meter-fill {
    height: 100%;
    background: var(--green);
    transition: width 0.12s linear;
  }
  .gate-footer {
    margin-top: 6px;
    padding-top: 5px;
    border-top: 1px solid var(--border);
    display: flex;
    justify-content: space-between;
    font-size: 10px;
    color: var(--text-muted);
  }

  /* 3 Expandable Stage Group Cards */
  .cards-wrap {
    width: 100%;
    position: relative;
  }
  .bridge-mid-svg {
    position: absolute;
    left: -12px;
    top: 24px;
    width: 14px;
    height: 20px;
    overflow: visible;
    pointer-events: none;
  }
  .cards-row {
    width: 100%;
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
    align-items: start;
  }
  .phase-card {
    border: 1px solid var(--border);
    border-top: 2px solid var(--border);
    border-radius: 6px;
    background: var(--bg-card);
    min-width: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }
  .phase-card.done {
    border-top-color: var(--green);
  }
  .phase-card.active {
    border-color: var(--border-active);
    border-top-color: var(--blue);
  }
  .phase-card.rework {
    border-color: rgba(210, 153, 34, 0.55);
    border-top-color: var(--amber);
  }
  .dur-pill, .ag-dur-pill {
    font-size: 9.3px;
    padding: 0.5px 4.5px;
    border-radius: 3px;
    background: #101318;
    border: 1px solid var(--border);
    color: var(--text-secondary);
    white-space: nowrap;
  }
  .dur-pill.bottleneck, .ag-dur-pill.bottleneck {
    color: var(--amber);
    border-color: rgba(210, 153, 34, 0.42);
    background: rgba(210, 153, 34, 0.08);
  }
  .dur-pill.live, .ag-dur-pill.live {
    color: var(--blue);
    border-color: rgba(88, 166, 255, 0.42);
  }
  .cycle-pill {
    font-size: 8.8px;
    padding: 0.5px 4px;
    border-radius: 3px;
    color: var(--amber);
    border: 1px solid rgba(210, 153, 34, 0.4);
    background: rgba(210, 153, 34, 0.08);
    white-space: nowrap;
  }
  .ag-right-meta {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex-shrink: 0;
  }
  .card-head {
    padding: 8px 9px 7px;
    cursor: pointer;
    user-select: none;
    transition: background 0.12s ease;
  }
  .card-head:hover {
    background: var(--bg-subtle);
  }
  .card-top-line {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
  }
  .card-title-group {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .card-title {
    font-weight: 600;
    color: var(--text-main);
    font-size: 11.5px;
  }
  .agent-count-pill {
    font-size: 9.5px;
    color: var(--text-muted);
    background: #101318;
    border: 1px solid var(--border);
    padding: 0.5px 5px;
    border-radius: 3px;
  }
  .card-right-meta {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 10.5px;
    color: var(--text-secondary);
  }
  .chevron {
    color: var(--text-muted);
    font-size: 10px;
    width: 10px;
    text-align: center;
  }
  .card-bar-track {
    width: 100%;
    height: 3px;
    background: #101318;
    border-radius: 2px;
    overflow: hidden;
    margin: 6px 0 5px;
  }
  .card-bar-fill {
    height: 100%;
    background: var(--blue);
    transition: width 0.12s linear;
  }
  .phase-card.active .card-bar-fill {
    background: linear-gradient(90deg, var(--blue) 0%, #8bc4ff 50%, var(--blue) 100%);
    background-size: 200% 100%;
    animation: bar-shimmer 1.8s linear infinite;
  }
  .phase-card.done .card-bar-fill {
    background: var(--green);
  }
  .card-summary-line {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 10px;
    color: var(--text-muted);
    gap: 4px;
  }
  .card-summary-line span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Expandable Individual Agent Rows */
  .agent-drawer {
    border-top: 1px solid var(--border);
    background: #11141a;
    padding: 6px 7px;
    display: flex;
    flex-direction: column;
    gap: 5px;
    flex: 1;
  }
  .agent-drawer.collapsed {
    display: none;
  }
  .agent-item {
    padding: 5px 6px;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--bg-card);
  }
  .agent-item.active {
    border-color: var(--border-active);
  }
  .agent-item-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 10.5px;
  }
  .agent-name-wrap {
    display: flex;
    align-items: center;
    gap: 5px;
    font-weight: 600;
    color: var(--text-main);
  }
  .agent-role {
    font-size: 9.5px;
    color: var(--text-muted);
    margin-top: 1px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .agent-meta-row {
    display: flex;
    flex-wrap: wrap;
    gap: 3px;
    margin-top: 3px;
  }
  .meta-chip {
    font-size: 8.8px;
    padding: 1px 4.5px;
    border-radius: 3px;
    background: #101318;
    border: 1px solid var(--border);
    color: var(--text-secondary);
    white-space: nowrap;
  }
  .meta-chip.model {
    color: var(--blue);
    border-color: rgba(88, 166, 255, 0.28);
  }
  .card-profile-line {
    font-size: 9.2px;
    color: var(--text-secondary);
    margin-top: 3px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .vivaldi-profile-box {
    margin-bottom: 7px;
    padding: 6px 7px;
    background: #11141a;
    border: 1px solid var(--border);
    border-radius: 5px;
    font-size: 9.8px;
  }
  .vivaldi-profile-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 2.5px;
    gap: 6px;
  }
  .vivaldi-profile-row:last-child {
    margin-bottom: 0;
  }
  .vivaldi-profile-row span:last-child {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .agent-mini-track {
    width: 100%;
    height: 2px;
    background: #0d1015;
    border-radius: 1px;
    overflow: hidden;
    margin: 4px 0;
  }
  .agent-mini-fill {
    height: 100%;
    background: var(--blue);
    transition: width 0.12s linear;
  }
  .agent-item.active .agent-mini-fill {
    background: linear-gradient(90deg, var(--amber) 0%, #f5c26b 50%, var(--amber) 100%);
    background-size: 200% 100%;
    animation: bar-shimmer 1.6s linear infinite;
  }
  .agent-item.done .agent-mini-fill {
    background: var(--green);
  }
  .agent-task {
    font-size: 9.5px;
    color: var(--text-secondary);
    line-height: 1.3;
    word-break: break-word;
  }

  /* Activity Stream Panel */
  .feed-panel {
    margin: 0 14px 12px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg-card);
    overflow: hidden;
  }
  .feed-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 6px 10px;
    background: #11141a;
    border-bottom: 1px solid var(--border);
    font-size: 10.5px;
    font-weight: 500;
    color: var(--text-secondary);
  }
  .feed-body {
    padding: 5px 8px;
    min-height: 74px;
  }
  .log-line {
    display: grid;
    grid-template-columns: 56px 96px 1fr;
    gap: 8px;
    font-size: 10.5px;
    padding: 2px 6px;
    align-items: baseline;
    border-radius: 3px;
    color: var(--text-secondary);
  }
  .log-line.latest {
    background: var(--bg-subtle);
    color: var(--text-main);
  }
  .log-line span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  svg.connector { display: block; width: 100%; overflow: visible; }
  .wire-base {
    fill: none;
    stroke: #2a313d;
    stroke-width: 1.25;
  }
  .wire-dashed { stroke-dasharray: 3, 3; }
  .wire-active-blue { stroke: var(--blue); stroke-width: 1.6; }
  .wire-active-green { stroke: var(--green); stroke-width: 1.6; }
  .wire-active-amber { stroke: var(--amber); stroke-width: 1.6; }
  .wire-done { stroke: #3d4758; stroke-width: 1.35; }
  .arrow-head { fill: #3d4758; }

  @media (max-width: 680px) {
    .metrics-bar {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .metric-cell:nth-child(2) {
      border-right: none;
    }
    .metric-cell:nth-child(1), .metric-cell:nth-child(2) {
      border-bottom: 1px solid var(--border);
    }
    .main-grid {
      grid-template-columns: 1fr;
    }
    .bridge-svg, .bridge-mid-svg {
      display: none;
    }
  }
  @media (max-width: 540px) {
    .cards-row {
      grid-template-columns: 1fr;
    }
    #svg-fanout, #svg-fanin {
      height: 22px;
    }
  }
</style>
</head>
<body>
  <div class="window">
    <div class="hud-header">
      <div class="brand-group">
        <span class="brand-tag">10x Squad</span>
        <span class="project-title" id="win-title"></span>
        <span class="project-sub" id="top-banner">Workflow Monitor</span>
      </div>
      <div class="hud-actions">
        <span class="sync-indicator"><span class="status-dot${live ? ' dot-done' : ''}"></span><span id="conn-label">${live ? 'Live' : 'Snapshot'}</span></span>
        <button class="btn" id="expand-btn" onclick="toggleAllGroups()">Collapse Agents</button>
        <button class="btn" id="sim-btn" onclick="triggerSimulation()">Simulate Run</button>
      </div>
    </div>

    <div class="metrics-bar">
      <div class="metric-cell">
        <div class="metric-label">Current Stage</div>
        <div class="metric-val" id="kpi-phase">PLAN</div>
        <div class="metric-sub mono" id="kpi-phase-sub">linear pass</div>
      </div>
      <div class="metric-cell">
        <div class="metric-label">Stage Bottleneck</div>
        <div class="metric-val" id="kpi-bottleneck">—</div>
        <div class="metric-sub mono" id="kpi-stage-times">Plan — · Build — · Verify —</div>
      </div>
      <div class="metric-cell">
        <div class="metric-label">Contract Sharpness</div>
        <div class="metric-val" id="kpi-sharpness">1.00 (Sharp)</div>
        <div class="metric-sub mono" id="kpi-sharpness-sub">spec + build + review</div>
      </div>
      <div class="metric-cell">
        <div class="metric-label">Completed Agents</div>
        <div class="metric-val" id="kpi-agents">0 / 6</div>
        <div class="metric-sub mono" id="kpi-slowest-agent">slowest: —</div>
      </div>
      <div class="metric-cell">
        <div class="metric-label">Review Gate</div>
        <div class="metric-val" id="kpi-review">0 Blocking</div>
        <div class="metric-sub mono" id="kpi-loops">0 rework loops</div>
      </div>
    </div>

    <section class="routing-panel" aria-label="Model routing">
      <details>
        <summary><strong>Model routing</strong> · <span id="routing-source"></span></summary>
        <div class="routing-grid" id="routing-profiles">
          ${personas.map((persona) => `<div class="routing-profile">
            <strong>${persona[0].toUpperCase() + persona.slice(1)}</strong>
            <span class="mono c-blue" id="routing-${persona}-model"></span>
            <span class="routing-settings" id="routing-${persona}-settings"></span>
          </div>`).join('')}
        </div>
        <p class="routing-advisory" id="routing-advisory"></p>
      </details>
      <p class="routing-diagnostic" id="routing-diagnostic" role="status" hidden></p>
    </section>

    <div class="main-grid">
      <div class="left-rail" id="left-rail">
        <div>
          <div class="rail-header">
            <span class="rail-title">Vivaldi</span>
            <span class="rail-role-tag">Orchestrator</span>
          </div>

          <div class="vivaldi-profile-box">
            <div class="vivaldi-profile-row"><span class="c-muted">Parent advisory</span><span class="mono c-blue" id="viv-model">—</span></div>
            <div class="vivaldi-profile-row"><span class="c-muted">Reasoning</span><span class="mono" id="viv-effort">—</span></div>
            <div class="vivaldi-profile-row"><span class="c-muted">Tier</span><span class="mono" id="viv-tier">—</span></div>
          </div>

          <div class="rail-step" id="step-script">1. Compile Contract</div>

          <div class="pipeline-stages-card">
            <div class="stage-card-hdr">Execution Plan</div>
            <div class="code-line" id="cl-plan-1"><span>Plan</span><span class="mono c-muted">Einstein · Peter</span></div>
            <div class="code-line" id="cl-plan-2"><span>Contract</span><span class="mono c-green">D# → AC# + K#</span></div>
            <div class="code-line" id="cl-build-1"><span>Build</span><span class="mono c-blue">Linus</span></div>
            <div class="code-line" id="cl-build-2"><span>Isolation</span><span class="mono c-muted" id="script-mode">isolated</span></div>
            <div class="code-line" id="cl-verify-1"><span>Verify</span><span class="mono c-amber">Parallel (3)</span></div>
            <div class="code-line" id="cl-verify-2"><span>Reviewers</span><span class="mono c-muted">Cobalt · Sentinel</span></div>
            <div class="code-line" id="cl-verify-3"><span>Tests</span><span class="mono c-muted">Ralph</span></div>
            <div class="code-line" id="cl-return"><span>Deliver</span><span class="mono c-green">Sign-Off</span></div>
          </div>

          <div class="rail-telemetry">
            <div class="stat-row"><span class="c-muted">Agents</span><span id="stat-agents" class="mono">0/6</span></div>
            <div class="stat-row"><span class="c-muted">Header Context</span><span id="stat-ctx" class="mono">0.8k / 1.5k</span></div>
          </div>

          <div class="rail-step" id="step-mid">2. Mid-Run Gate</div>
          <div class="rail-note">
            Validates file scope and requires contract citations + proof for blocking review findings.
          </div>
        </div>
        <div class="rail-step" id="step-signoff">3. Sign Off</div>
      </div>

      <div class="right-stage">
        <div class="stage-row-with-bridge">
          <svg class="bridge-svg" viewBox="0 0 14 20">
            <path id="path-bridge-top" class="wire-base wire-dashed" d="M 0 10 L 9 10" />
            <polygon class="arrow-head" points="7,7 13,10 7,13" />
            <g id="comet-bridge-top"></g>
          </svg>
          <div class="top-node" id="top-node">
            <div class="node-head-row">
              <div class="node-title" id="top-node-title">Planning &amp; Spec Compilation</div>
              <span class="tag mono" style="color:var(--text-muted)">Thinker Lane</span>
            </div>
            <div class="node-sub">Einstein (Brief D# Decisions) &rarr; Peter (Spec AC# Criteria + K# Constraints)</div>
            <div class="node-meta">
              <span class="tag mono c-blue" id="top-model-text">—</span>
              <span class="tag mono" id="top-effort-text">reasoning: —</span>
              <span class="tag mono" id="top-tier-flag">tier: —</span>
            </div>
          </div>
        </div>

        <svg class="connector" id="svg-thinker-gate" viewBox="0 0 600 22" height="20">
          <path id="path-thinker-gate" class="wire-base wire-dashed" d="M 300 1 L 300 17" />
          <polygon id="arr-thinker-gate" class="arrow-head" points="296.5,15 300,21 303.5,15" />
          <g id="comet-thinker-gate"></g>
        </svg>

        <div class="gate-node" id="gate-node">
          <div class="gate-header">
            <span>CONTROL.JS · deterministic gate</span>
            <span class="c-muted" style="font-weight:500;font-size:10px">Traces: <b style="color:var(--text-main)" id="gate-traces" class="mono">0</b></span>
          </div>
          <div class="gate-row">
            <span class="c-muted">Spec Traceability</span>
            <div class="meter-track"><div class="meter-fill" id="bar-spec" style="width:0%"></div></div>
            <span id="lbl-spec" class="mono" style="text-align:right"></span>
          </div>
          <div class="gate-row">
            <span class="c-muted">Build Scope</span>
            <div class="meter-track"><div class="meter-fill" id="bar-build" style="width:0%"></div></div>
            <span id="lbl-build" class="mono" style="text-align:right"></span>
          </div>
          <div class="gate-row">
            <span class="c-muted">Review Filter</span>
            <div class="meter-track"><div class="meter-fill" id="bar-review" style="width:0%"></div></div>
            <span id="lbl-review" class="mono" style="text-align:right"></span>
          </div>
          <div class="gate-footer">
            <span>Sharp (&ge;0.80) &rarr; Proceed to Builder</span>
            <span>Split (&lt;0.80) &rarr; Return to Spec</span>
          </div>
        </div>

        <svg class="connector" id="svg-fanout" viewBox="0 0 600 26" height="26">
          <path id="track-fanout-0" class="wire-base" d="M 300 0 L 300 13 L 97 13 L 97 22" />
          <path id="track-fanout-1" class="wire-base" d="M 300 0 L 300 22" />
          <path id="track-fanout-2" class="wire-base" d="M 300 0 L 300 13 L 503 13 L 503 22" />
          <path id="path-fanout-0" class="wire-base" d="M 300 0 L 300 13 L 97 13 L 97 22" />
          <path id="path-fanout-1" class="wire-base" d="M 300 0 L 300 22" />
          <path id="path-fanout-2" class="wire-base" d="M 300 0 L 300 13 L 503 13 L 503 22" />
          <polygon id="arr-fanout-0" class="arrow-head" points="93.5,20 97,26 100.5,20" />
          <polygon id="arr-fanout-1" class="arrow-head" points="296.5,20 300,26 303.5,20" />
          <polygon id="arr-fanout-2" class="arrow-head" points="499.5,20 503,26 506.5,20" />
          <g id="comet-fanout-0"></g>
          <g id="comet-fanout-1"></g>
          <g id="comet-fanout-2"></g>
        </svg>

        <div class="cards-wrap">
          <svg class="bridge-mid-svg" viewBox="0 0 14 20">
            <path id="path-bridge-mid" class="wire-base wire-dashed" d="M 0 10 L 9 10" />
            <polygon class="arrow-head" points="7,7 13,10 7,13" />
            <g id="comet-bridge-mid"></g>
          </svg>
          <div class="cards-row" id="cards-row"></div>
        </div>

        <svg class="connector" id="svg-fanin" viewBox="0 0 600 28" height="28">
          <path id="track-fanin-0" class="wire-base" d="M 97 0 L 97 14 L 300 14 L 300 24" />
          <path id="track-fanin-1" class="wire-base" d="M 300 0 L 300 24" />
          <path id="track-fanin-2" class="wire-base" d="M 503 0 L 503 14 L 300 14 L 300 24" />
          <path id="path-fanin-0" class="wire-base" d="M 97 0 L 97 14 L 300 14 L 300 24" />
          <path id="path-fanin-1" class="wire-base" d="M 300 0 L 300 24" />
          <path id="path-fanin-2" class="wire-base" d="M 503 0 L 503 14 L 300 14 L 300 24" />
          <polygon id="arr-fanin" class="arrow-head" points="296.5,22 300,28 303.5,22" />
          <g id="comet-fanin-0"></g>
          <g id="comet-fanin-1"></g>
          <g id="comet-fanin-2"></g>
        </svg>

        <div class="stage-row-with-bridge">
          <svg class="bridge-svg" viewBox="0 0 14 20">
            <path id="path-bridge-bottom" class="wire-base wire-dashed" d="M 13 10 L 4 10" />
            <polygon class="arrow-head" points="6,7 0,10 6,13" />
            <g id="comet-bridge-bottom"></g>
          </svg>
          <div class="bottom-node" id="bottom-node">
            <div style="min-width:0;flex:1">
              <div class="node-title">Vivaldi · Delivery Sign-Off</div>
              <div class="node-sub" id="bottom-summary">Verified findings only · Ready for delivery</div>
            </div>
            <span class="tag mono" id="verdict-tag">APPROVE</span>
          </div>
        </div>
      </div>
    </div>

    <div class="feed-panel">
      <div class="feed-header">
        <span>Activity Log</span>
        <span id="cmd-line" class="mono"></span>
      </div>
      <div class="feed-body" id="session-log"></div>
    </div>
  </div>

<script id="initial-board" type="application/json">${safeJson}</script>
<script>
  let currentBoard = JSON.parse(document.getElementById('initial-board').textContent);
  let liveBoard = JSON.parse(JSON.stringify(currentBoard));
  let lastLiveHash = JSON.stringify(liveBoard);
  let simActive = false;
  let simRafId = null;
  const expandedGroups = { plan: true, build: true, verify: true };

  function toggleGroup(groupId) {
    expandedGroups[groupId] = !expandedGroups[groupId];
    updateExpandBtnLabel();
    render(currentBoard);
    requestAnimationFrame(syncSvgGeometry);
  }

  function toggleAllGroups() {
    const anyCollapsed = Object.values(expandedGroups).some((v) => !v);
    expandedGroups.plan = anyCollapsed;
    expandedGroups.build = anyCollapsed;
    expandedGroups.verify = anyCollapsed;
    updateExpandBtnLabel();
    render(currentBoard);
    requestAnimationFrame(syncSvgGeometry);
  }

  function updateExpandBtnLabel() {
    const btn = document.getElementById('expand-btn');
    if (!btn) return;
    const allOpen = Object.values(expandedGroups).every(Boolean);
    btn.textContent = allOpen ? 'Collapse Agents' : 'Expand Agents';
  }

  const FLOW_STREAMS = {
    'bridge-top':    { pathId: 'path-bridge-top',    groupId: 'comet-bridge-top',    color: '#58a6ff', speed: 0.95, packets: 1, active: false, u: 0.0 },
    'thinker-gate':  { pathId: 'path-thinker-gate',  groupId: 'comet-thinker-gate',  color: '#58a6ff', speed: 1.15, packets: 1, active: false, u: 0.2 },
    'fanout-0':      { pathId: 'path-fanout-0',      groupId: 'comet-fanout-0',      color: '#58a6ff', speed: 0.85, packets: 2, active: false, u: 0.0 },
    'fanout-1':      { pathId: 'path-fanout-1',      groupId: 'comet-fanout-1',      color: '#58a6ff', speed: 1.05, packets: 1, active: false, u: 0.15 },
    'fanout-2':      { pathId: 'path-fanout-2',      groupId: 'comet-fanout-2',      color: '#d29922', speed: 0.85, packets: 2, active: false, u: 0.0 },
    'bridge-mid':    { pathId: 'path-bridge-mid',    groupId: 'comet-bridge-mid',    color: '#3fb950', speed: 1.30, packets: 1, active: false, u: 0.0 },
    'fanin-0':       { pathId: 'path-fanin-0',       groupId: 'comet-fanin-0',       color: '#3fb950', speed: 0.85, packets: 1, active: false, u: 0.0 },
    'fanin-1':       { pathId: 'path-fanin-1',       groupId: 'comet-fanin-1',       color: '#3fb950', speed: 1.05, packets: 1, active: false, u: 0.25 },
    'fanin-2':       { pathId: 'path-fanin-2',       groupId: 'comet-fanin-2',       color: '#3fb950', speed: 0.85, packets: 1, active: false, u: 0.5 },
    'bridge-bottom': { pathId: 'path-bridge-bottom', groupId: 'comet-bridge-bottom', color: '#58a6ff', speed: 0.95, packets: 1, active: false, u: 0.0 }
  };

  function initCometDom() {
    const ns = 'http://www.w3.org/2000/svg';
    Object.values(FLOW_STREAMS).forEach((st) => {
      const g = document.getElementById(st.groupId);
      if (!g) return;
      g.innerHTML = '';
      const baseSpecs = [
        { r: 2.8, fill: st.color, op: 0.95, lag: 0.00 },
        { r: 1.8, fill: st.color, op: 0.55, lag: 0.065 }
      ];
      const allDots = [];
      const count = st.packets || 1;
      for (let p = 0; p < count; p++) {
        const packetOffset = p / count;
        baseSpecs.forEach((sp) => {
          const c = document.createElementNS(ns, 'circle');
          c.setAttribute('r', String(sp.r));
          c.setAttribute('fill', sp.fill);
          c.setAttribute('opacity', '0');
          g.appendChild(c);
          allDots.push({ el: c, baseOp: sp.op, lag: sp.lag, offset: packetOffset });
        });
      }
      st.dots = allDots;
    });
  }

  let lastFrameTs = performance.now();
  function stepComets(now) {
    const dt = Math.min(0.06, Math.max(0.001, (now - lastFrameTs) / 1000));
    lastFrameTs = now;
    Object.values(FLOW_STREAMS).forEach((st) => {
      const pathEl = document.getElementById(st.pathId);
      if (!pathEl || !st.dots) return;
      const isDashed = st.pathId.includes('bridge') || st.pathId === 'path-thinker-gate';
      if (!st.active) {
        st.wasActive = false;
        st.dots.forEach((d) => d.el.setAttribute('opacity', '0'));
        pathEl.style.strokeDasharray = isDashed ? '3, 3' : '';
        pathEl.style.strokeDashoffset = '';
        return;
      }
      const len = pathEl.getTotalLength ? pathEl.getTotalLength() : 0;
      if (len <= 0) return;

      if (!st.wasActive) {
        st.wasActive = true;
        st.reveal = 0.04;
        st.u = 0.04;
      }

      if (st.reveal < 1) {
        st.reveal = Math.min(1, st.reveal + dt * 1.55);
        if (!isDashed) {
          pathEl.style.strokeDasharray = len.toFixed(1);
          pathEl.style.strokeDashoffset = ((1 - st.reveal) * len).toFixed(1);
        }
        st.u = st.reveal;
      } else {
        if (!isDashed) {
          pathEl.style.strokeDasharray = '';
          pathEl.style.strokeDashoffset = '';
        }
        st.u = (st.u + dt * st.speed) % 1;
      }

      st.dots.forEach((d) => {
        if (st.reveal < 1 && d.offset > 0) {
          d.el.setAttribute('opacity', '0');
          return;
        }
        let uPos = st.reveal < 1 ? Math.max(0, st.u - d.lag) : (st.u + d.offset - d.lag) % 1;
        if (uPos < 0) uPos += 1;
        const uCoord = st.reverse ? 1 - uPos : uPos;
        const pt = pathEl.getPointAtLength(uCoord * len);
        d.el.setAttribute('cx', pt.x.toFixed(1));
        d.el.setAttribute('cy', pt.y.toFixed(1));
        const edgeFade = uPos < 0.06 ? uPos / 0.06 : uPos > 0.92 ? (1 - uPos) / 0.08 : 1;
        d.el.setAttribute('opacity', (d.baseOp * Math.max(0, edgeFade)).toFixed(2));
      });
    });
    requestAnimationFrame(stepComets);
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[char]);
  }

  function setHtml(id, html) {
    const el = document.getElementById(id);
    if (!el) return;
    if (el._lastHtml !== html) {
      el.innerHTML = html;
      el._lastHtml = html;
    }
  }

  function setWireState(pathId, cls) {
    const el = document.getElementById(pathId);
    if (!el) return;
    const isDashed = pathId.includes('bridge') || pathId === 'path-thinker-gate';
    el.setAttribute('class', 'wire-base' + (isDashed ? ' wire-dashed' : '') + (cls ? ' ' + cls : ''));
  }

  function highlightCodeLines(ids) {
    const all = ['cl-plan-1', 'cl-plan-2', 'cl-build-1', 'cl-build-2', 'cl-verify-1', 'cl-verify-2', 'cl-verify-3', 'cl-return'];
    all.forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.className = 'code-line' + (ids.includes(id) ? ' hl' : '');
    });
  }

  const PLAN_LINES = ['cl-plan-1', 'cl-plan-2'];
  const BUILD_LINES = ['cl-build-1', 'cl-build-2'];
  const VERIFY_LINES = ['cl-verify-1', 'cl-verify-2', 'cl-verify-3'];
  const PLAN_WIRES = ['fanout-0', 'fanin-0'];
  const BUILD_WIRES = [...PLAN_WIRES, 'fanout-1', 'fanin-1'];
  const STAGE_VISUALS = {
    thinker: {
      node: 'top-node', lines: PLAN_LINES,
      active: { 'bridge-top': 'blue', 'thinker-gate': 'blue' },
    },
    'gate-to-plan': {
      node: 'gate-node', lines: PLAN_LINES,
      active: { 'thinker-gate': 'green', 'fanout-0': 'blue' },
    },
    'plan-handoff': {
      node: 'gate-node', lines: BUILD_LINES, done: ['fanout-0'],
      active: { 'fanin-0': 'green', 'fanout-1': 'blue' },
    },
    'plan-to-build': {
      node: 'gate-node', lines: BUILD_LINES, done: PLAN_WIRES,
      active: { 'fanout-1': 'blue', 'bridge-mid': 'green' },
    },
    'build-handoff': {
      node: 'gate-node', lines: VERIFY_LINES, done: [...PLAN_WIRES, 'fanout-1'],
      active: { 'fanin-1': 'green', 'fanout-2': 'amber' },
    },
    'build-to-verify': {
      node: 'gate-node', lines: VERIFY_LINES, done: BUILD_WIRES,
      active: { 'fanout-2': 'amber', 'bridge-mid': 'green' },
    },
    'rework-to-build': {
      node: 'gate-node', lines: ['cl-build-1', 'cl-verify-1', 'cl-verify-2'], done: PLAN_WIRES,
      active: { 'fanout-1': 'amber', 'fanout-2': 'amber', 'bridge-mid': 'amber' }, reverse: 'fanout-2',
    },
    'dispute-to-plan': {
      node: 'gate-node', lines: [...PLAN_LINES, 'cl-verify-1'],
      active: { 'fanout-0': 'amber', 'fanout-2': 'amber' }, reverse: 'fanout-2',
    },
    'verify-handoff': {
      node: 'bottom-node', lines: ['cl-return'], done: [...BUILD_WIRES, 'fanout-2'],
      active: { 'fanin-2': 'green' },
    },
    signoff: {
      node: 'bottom-node', lines: ['cl-return'], done: [...BUILD_WIRES, 'fanout-2', 'fanin-2'],
      active: { 'bridge-bottom': 'blue' },
    },
  };

  function applyStageVisuals(stageKey) {
    const stage = Object.hasOwn(STAGE_VISUALS, stageKey) ? STAGE_VISUALS[stageKey] : null;
    for (const [key, stream] of Object.entries(FLOW_STREAMS)) {
      const color = stage?.active[key];
      stream.active = Boolean(color);
      stream.reverse = stage?.reverse === key;
      setWireState(stream.pathId, color
        ? 'wire-active-' + color + (stream.reverse ? ' wire-dashed' : '')
        : stage?.done?.includes(key) ? 'wire-done' : '');
    }
    for (const [id, activeClass] of [
      ['top-node', 'node-active'], ['gate-node', 'gate-active'], ['bottom-node', 'node-active'],
    ]) {
      const element = document.getElementById(id);
      if (element) element.className = id + (stage?.node === id ? ' ' + activeClass : '');
    }
    const leftRail = document.getElementById('left-rail');
    if (leftRail) leftRail.className = stageKey === 'signoff' ? 'left-rail receiving' : 'left-rail';
    if (stage) highlightCodeLines(stage.lines);
  }

  function dotClass(state) {
    if (state === 'done') return 'dot-done';
    if (state === 'active' || state === 'rework') return 'dot-active';
    return 'dot-queued';
  }

  function formatDurationClient(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '—';
    const totalSec = Math.max(1, Math.round(ms / 1000));
    if (totalSec < 60) return totalSec + 's';
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    if (mins < 60) {
      return secs > 0 ? mins + 'm ' + String(secs).padStart(2, '0') + 's' : mins + 'm';
    }
    const hrs = Math.floor(mins / 60);
    return hrs + 'h ' + (mins % 60) + 'm';
  }

  function stageKeyFromPhase(phase, status, timing) {
    if (phase === 'DELIVER' || status === 'complete') return 'signoff';
    if (timing && timing.non_linear && timing.non_linear.active && timing.non_linear.mode) {
      return timing.non_linear.mode;
    }
    if (phase === 'REVIEW' || phase === 'TEST') return 'build-to-verify';
    if (phase === 'BUILD') return 'plan-to-build';
    if (phase === 'PLAN') return 'gate-to-plan';
    return 'thinker';
  }

  function render(board, overrideStageKey) {
    const { state, sharpness, counts, cards, profiles, partition, session_log, timing } = board;
    document.getElementById('win-title').textContent = state.title || state.slug;

    const totalDurStr = timing && timing.total_ms > 0 ? ' &middot; ' + escapeHtml(timing.total_label) : '';
    setHtml(
      'top-banner',
      escapeHtml(counts.total_agents) + ' agents &middot; ' + escapeHtml(counts.acceptance_criteria + counts.constraints) + ' rules' + totalDurStr
    );

    const isPlan = ['TRIAGE', 'DELIBERATE', 'INTAKE', 'PLAN'].includes(state.phase);
    const isMid = ['BUILD', 'REVIEW', 'TEST'].includes(state.phase);
    const isDone = state.phase === 'DELIVER' || state.status === 'complete';

    const nl = (timing && timing.non_linear) || { active: false, total_loops: 0, cycles: { plan: 1, build: 1, verify: 1 } };
    setHtml('kpi-phase', escapeHtml(state.phase) + (nl.active ? ' <span class="c-amber">↺</span>' : ''));
    setHtml(
      'kpi-phase-sub',
      nl.active
        ? '↺ ' + escapeHtml(nl.reason || 'rework') + ' (Cycle ' + escapeHtml(nl.cycles.build || 2) + ')'
        : nl.total_loops > 0
          ? escapeHtml(nl.total_loops) + ' rework loop(s) resolved'
          : 'linear pass'
    );

    setHtml(
      'kpi-bottleneck',
      timing && timing.bottleneck_stage
        ? '<span class="c-amber">' + escapeHtml(timing.bottleneck_stage_label) + '</span>'
        : '—'
    );
    setHtml(
      'kpi-stage-times',
      timing
        ? 'P ' + escapeHtml(timing.plan_label) + ' · B ' + escapeHtml(timing.build_label) + ' · V ' + escapeHtml(timing.verify_label)
        : 'Plan — · Build — · Verify —'
    );

    setHtml('kpi-sharpness', sharpness.overall.toFixed(2) + ' (' + (sharpness.overall >= 0.8 ? 'Sharp' : 'Split') + ')');
    setHtml('kpi-agents', escapeHtml(counts.completed_agents) + ' / ' + escapeHtml(counts.total_agents));
    setHtml(
      'kpi-slowest-agent',
      timing && timing.bottleneck_agent ? 'slowest: ' + escapeHtml(timing.bottleneck_agent_label) : 'slowest: —'
    );
    setHtml(
      'kpi-review',
      sharpness.demoted_blocking > 0
        ? escapeHtml(sharpness.verified_blocking) + ' Blocking · ' + escapeHtml(sharpness.demoted_blocking) + ' Demoted'
        : escapeHtml(sharpness.verified_blocking) + ' Blocking'
    );
    setHtml(
      'kpi-loops',
      nl.total_loops > 0
        ? '<span class="c-amber">↺ ' + escapeHtml(nl.total_loops) + ' rework loop' + (nl.total_loops === 1 ? '' : 's') + '</span>'
        : '0 rework loops'
    );

    document.getElementById('step-script').className = 'rail-step' + (isPlan ? ' active' : '');
    document.getElementById('step-mid').className = 'rail-step' + (isMid ? ' active' : '');
    document.getElementById('step-signoff').className = 'rail-step' + (isDone ? ' active' : '');

    document.getElementById('script-mode').textContent =
      partition.mode === 'parallel_batches' ? 'parallel' : 'isolated';
    document.getElementById('stat-agents').textContent = counts.completed_agents + '/' + counts.total_agents;
    document.getElementById('stat-ctx').textContent = counts.context_kb + 'k / 1.5k';

    const routingError = profiles.routing_error;
    document.getElementById('routing-source').textContent = profiles.routing.summary;
    const diagnostic = document.getElementById('routing-diagnostic');
    diagnostic.textContent = routingError ? routingError.message : '';
    diagnostic.hidden = !routingError;
    document.getElementById('routing-profiles').style.display = routingError ? 'none' : '';
    for (const persona of ${JSON.stringify(personas)}) {
      const profile = profiles[persona];
      document.getElementById('routing-' + persona + '-model').textContent = profile.model;
      document.getElementById('routing-' + persona + '-settings').textContent =
        'Reasoning: ' + profile.reasoning_effort + '\\nContext: ' + profile.context_tier;
    }
    const advisory = profiles.vivaldi;
    const advisoryModel = advisory.advisory ? advisory.model : routingError ? 'Unavailable' : 'Not configured';
    document.getElementById('viv-model').textContent = advisoryModel;
    document.getElementById('viv-effort').textContent = advisory.advisory ? advisory.reasoning_effort : '—';
    document.getElementById('viv-tier').textContent = state.tier;
    document.getElementById('routing-advisory').textContent = 'Vivaldi parent advisory (not the active model): ' + advisoryModel +
      (advisory.advisory ? ' · Reasoning: ' + advisory.reasoning_effort : '');

    const topModelEl = document.getElementById('top-model-text');
    if (topModelEl) topModelEl.textContent = profiles.peter.model;
    document.getElementById('top-effort-text').textContent = 'reasoning: ' + profiles.peter.reasoning_effort;
    document.getElementById('top-tier-flag').textContent = 'tier: ' + state.tier;

    const totalTraces =
      typeof board._simTraces === 'number'
        ? board._simTraces
        : counts.decisions + counts.acceptance_criteria + counts.constraints;
    document.getElementById('gate-traces').textContent = totalTraces;

    document.getElementById('bar-spec').style.width = Math.round(sharpness.spec_trace * 100) + '%';
    setHtml('lbl-spec', sharpness.spec_trace.toFixed(2) + ' <span class="c-muted">' + (sharpness.spec_trace >= 0.8 ? 'sharp' : 'split') + '</span>');

    document.getElementById('bar-build').style.width = Math.round(sharpness.build_scope * 100) + '%';
    setHtml('lbl-build', sharpness.build_scope.toFixed(2) + ' <span class="c-muted">' + (sharpness.build_scope >= 0.8 ? 'sharp' : 'split') + '</span>');

    document.getElementById('bar-review').style.width = Math.round(sharpness.review_filter * 100) + '%';
    setHtml('lbl-review', sharpness.review_filter.toFixed(2) + ' <span class="c-muted">' + (sharpness.review_filter >= 0.8 ? 'sharp' : 'split') + '</span>');

    const cardsRow = document.getElementById('cards-row');
    const mountKey = cards.map((c) => c.id + ':' + (c.agents || []).map((a) => a.id).join(',')).join('|');
    if (cardsRow && cardsRow._mountKey !== mountKey) {
      cardsRow._mountKey = mountKey;
      cardsRow.innerHTML = cards.map((c) => {
        const id = escapeHtml(c.id);
        const agents = c.agents || [];
        const agentRows = agents.map((ag, aIdx) =>
          '<div class="agent-item" id="ag-item-' + id + '-' + aIdx + '">' +
            '<div class="agent-item-top">' +
              '<span class="agent-name-wrap"><i class="status-dot" id="ag-dot-' + id + '-' + aIdx + '"></i>' + escapeHtml(ag.name) + '</span>' +
              '<span class="ag-right-meta">' +
                '<span class="ag-dur-pill mono" id="ag-dur-' + id + '-' + aIdx + '">—</span>' +
                '<span class="mono c-muted" id="ag-pct-' + id + '-' + aIdx + '">0%</span>' +
              '</span>' +
            '</div>' +
            '<div class="agent-role" id="ag-role-' + id + '-' + aIdx + '"></div>' +
            '<div class="agent-meta-row" id="ag-meta-' + id + '-' + aIdx + '"></div>' +
            '<div class="agent-mini-track"><div class="agent-mini-fill" id="ag-bar-' + id + '-' + aIdx + '" style="width:0%"></div></div>' +
            '<div class="agent-task" id="ag-task-' + id + '-' + aIdx + '"></div>' +
          '</div>'
        ).join('');

        return (
          '<div class="phase-card" id="pcard-' + id + '">' +
            '<div class="card-head">' +
              '<div class="card-top-line">' +
                '<div class="card-title-group">' +
                  '<i class="status-dot" id="pcard-dot-' + id + '"></i>' +
                  '<span class="card-title">' + escapeHtml(c.title) + '</span>' +
                  '<span class="agent-count-pill">' + agents.length + (agents.length === 1 ? ' agent' : ' agents') + '</span>' +
                  '<span class="cycle-pill mono" id="pcard-cycle-' + id + '" style="display:none"></span>' +
                '</div>' +
                '<div class="card-right-meta">' +
                  '<span class="dur-pill mono" id="pcard-dur-' + id + '">—</span>' +
                  '<span class="mono" id="pcard-pct-' + id + '">0%</span>' +
                  '<span class="chevron" id="pcard-chev-' + id + '">▾</span>' +
                '</div>' +
              '</div>' +
              '<div class="card-profile-line mono" id="pcard-prof-' + id + '"></div>' +
              '<div class="card-bar-track"><div class="card-bar-fill" id="pcard-bar-' + id + '" style="width:0%"></div></div>' +
              '<div class="card-summary-line">' +
                '<span id="pcard-detail-' + id + '"></span>' +
                '<span class="mono" id="pcard-badge-' + id + '"></span>' +
              '</div>' +
            '</div>' +
            '<div class="agent-drawer" id="pcard-drawer-' + id + '">' +
              agentRows +
            '</div>' +
          '</div>'
        );
      }).join('');
      for (const { id } of cards) {
        document.getElementById('pcard-' + id).querySelector('.card-head')
          .addEventListener('click', () => toggleGroup(id));
      }
    }

    cards.forEach((c) => {
      const stateCls =
        c.state === 'active'
          ? ' active'
          : c.state === 'rework'
            ? ' rework'
            : c.state === 'done'
              ? ' done'
              : '';
      const isOpen = Boolean(expandedGroups[c.id]);
      const cardEl = document.getElementById('pcard-' + c.id);
      if (cardEl) cardEl.className = 'phase-card' + stateCls;
      const dotEl = document.getElementById('pcard-dot-' + c.id);
      if (dotEl) dotEl.className = 'status-dot ' + dotClass(c.state);
      const cycEl = document.getElementById('pcard-cycle-' + c.id);
      if (cycEl) {
        if ((c.cycle || 1) > 1) {
          cycEl.style.display = 'inline-block';
          cycEl.textContent = '↺ ' + c.cycle + 'x';
        } else {
          cycEl.style.display = 'none';
        }
      }
      const durEl = document.getElementById('pcard-dur-' + c.id);
      if (durEl) {
        const isLive = c.state === 'active' && c.started_at_ms;
        durEl.className =
          'dur-pill mono' +
          (isLive ? ' live' : c.is_bottleneck ? ' bottleneck' : '');
        if (isLive && !simActive) {
          durEl.setAttribute('data-started-at', String(c.started_at_ms));
          durEl.textContent = '⏱ ' + formatDurationClient(Date.now() - c.started_at_ms);
        } else {
          durEl.removeAttribute('data-started-at');
          durEl.textContent = c.duration_label || '—';
        }
      }
      const pctEl = document.getElementById('pcard-pct-' + c.id);
      if (pctEl) pctEl.textContent = Math.round(c.pct) + '%';
      const chevEl = document.getElementById('pcard-chev-' + c.id);
      if (chevEl) chevEl.textContent = isOpen ? '▾' : '▸';
      const profEl = document.getElementById('pcard-prof-' + c.id);
      if (profEl) {
        setHtml(
          'pcard-prof-' + c.id,
          '<span class="c-blue">' + escapeHtml(c.model) + '</span> &middot; ' + escapeHtml(c.effort) + ' &middot; ' + escapeHtml(c.tier || state.tier)
        );
      }
      const barEl = document.getElementById('pcard-bar-' + c.id);
      if (barEl) barEl.style.width = Math.round(c.pct) + '%';
      const detEl = document.getElementById('pcard-detail-' + c.id);
      if (detEl) detEl.textContent = c.detail;
      const bdgEl = document.getElementById('pcard-badge-' + c.id);
      if (bdgEl) bdgEl.textContent = c.badge;
      const drwEl = document.getElementById('pcard-drawer-' + c.id);
      if (drwEl) drwEl.className = 'agent-drawer' + (isOpen ? '' : ' collapsed');

      (c.agents || []).forEach((ag, aIdx) => {
        const agCls = ag.state === 'active' ? ' active' : ag.state === 'done' ? ' done' : '';
        const agItem = document.getElementById('ag-item-' + c.id + '-' + aIdx);
        if (agItem) agItem.className = 'agent-item' + agCls;
        const agDot = document.getElementById('ag-dot-' + c.id + '-' + aIdx);
        if (agDot) agDot.className = 'status-dot ' + dotClass(ag.state);
        const agDur = document.getElementById('ag-dur-' + c.id + '-' + aIdx);
        if (agDur) {
          const isAgLive = ag.state === 'active' && ag.started_at_ms;
          agDur.className =
            'ag-dur-pill mono' +
            (isAgLive ? ' live' : ag.is_bottleneck ? ' bottleneck' : '');
          if (isAgLive && !simActive) {
            agDur.setAttribute('data-started-at', String(ag.started_at_ms));
            agDur.textContent = '⏱ ' + formatDurationClient(Date.now() - ag.started_at_ms);
          } else {
            agDur.removeAttribute('data-started-at');
            agDur.textContent = ag.duration_label || '—';
          }
        }
        const agPct = document.getElementById('ag-pct-' + c.id + '-' + aIdx);
        if (agPct) agPct.textContent = Math.round(ag.pct) + '%';
        const agRole = document.getElementById('ag-role-' + c.id + '-' + aIdx);
        if (agRole) agRole.textContent = ag.role;
        const agMeta = document.getElementById('ag-meta-' + c.id + '-' + aIdx);
        if (agMeta) {
          const cycChip =
            (ag.cycle || 1) > 1
              ? '<span class="meta-chip mono" style="color:var(--amber);border-color:rgba(210,153,34,0.4)">↺ cycle ' + escapeHtml(ag.cycle) + '</span>'
              : '';
          setHtml(
            'ag-meta-' + c.id + '-' + aIdx,
            '<span class="meta-chip model mono">' + escapeHtml(ag.model) + '</span>' +
              '<span class="meta-chip mono">reasoning: ' + escapeHtml(ag.effort) + '</span>' +
              '<span class="meta-chip mono">tier: ' + escapeHtml(ag.tier || state.tier) + '</span>' +
              cycChip
          );
        }
        const agBar = document.getElementById('ag-bar-' + c.id + '-' + aIdx);
        if (agBar) agBar.style.width = Math.round(ag.pct) + '%';
        const agTask = document.getElementById('ag-task-' + c.id + '-' + aIdx);
        if (agTask) agTask.textContent = ag.task;
      });
    });

    if (sharpness.submitted_blocking > 0) {
      setHtml(
        'bottom-summary',
        escapeHtml(sharpness.verified_blocking) + ' of ' + escapeHtml(sharpness.submitted_blocking) +
          ' blocking kept (' + escapeHtml(sharpness.demoted_blocking) + ' demoted)'
      );
    } else {
      setHtml('bottom-summary', escapeHtml(state.next_action || 'All checks passed · Ready for review'));
    }
    const vTag = document.getElementById('verdict-tag');
    if (vTag) vTag.textContent = sharpness.effective_verdict || 'APPROVE';

    const logs = session_log || [];
    const logHtml = logs.map((row, idx) =>
      '<div class="log-line' + (idx === logs.length - 1 ? ' latest' : '') + '">' +
        '<span class="c-muted mono">' + escapeHtml(row.time) + '</span>' +
        '<span class="mono" style="color:var(--text-main);font-weight:500" title="' + escapeHtml(row.actor) + '">' + escapeHtml(row.actor) + '</span>' +
        '<span title="' + escapeHtml(row.text) + '">' + escapeHtml(row.text) + '</span>' +
      '</div>'
    ).join('');
    setHtml('session-log', logHtml);

    setHtml('cmd-line', escapeHtml(state.phase) + ' · ' + escapeHtml(sharpness.effective_verdict || 'APPROVE'));

    applyStageVisuals(overrideStageKey || stageKeyFromPhase(state.phase, state.status, timing));
  }

  function triggerSimulation() {
    if (simRafId) cancelAnimationFrame(simRafId);
    simActive = true;
    const btn = document.getElementById('sim-btn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Running...';
    }
    const allLogs = [
      { at: 0.1, time: '00:00.12', actor: 'vivaldi',         role: 'thinker',  text: 'Routing task to Plan group (Einstein + Peter)' },
      { at: 0.8, time: '00:00.84', actor: 'einstein',        role: 'thinker',  text: 'brief.md complete (38s) · synthesized decisions D1..D3' },
      { at: 2.0, time: '00:02.00', actor: 'peter',           role: 'thinker',  text: 'spec.md complete (1m 04s) · locked AC1..AC3 + K1..K3' },
      { at: 2.9, time: '00:02.90', actor: 'control.js',      role: 'gate',     text: 'validate-handoff plan=PASS · spec_trace=1.00' },
      { at: 3.6, time: '00:03.60', actor: 'linus',           role: 'builder',  text: 'Cycle 1: implementing 3 planned files (3m 10s)' },
      { at: 5.0, time: '00:05.00', actor: 'control.js',      role: 'gate',     text: 'verify-build PASS · dispatching Cobalt, Sentinel, Ralph' },
      { at: 6.3, time: '00:06.30', actor: 'cobalt',          role: 'verifier', text: 'REQUEST_CHANGES (K3) · missing row lock on retry path' },
      { at: 6.6, time: '00:06.60', actor: 'control.js',      role: 'gate',     text: '↺ REQUEST_CHANGES (REVIEW -> BUILD) · routed to Cycle 2' },
      { at: 7.7, time: '00:07.70', actor: 'linus',           role: 'builder',  text: 'Cycle 2 rework complete (+48s) · row lock added' },
      { at: 8.8, time: '00:08.80', actor: 'validate-review', role: 'verifier', text: 'Cycle 2 re-review PASS · 2 style notes demoted -> APPROVE' },
      { at: 9.4, time: '00:09.40', actor: 'ralph',           role: 'verifier', text: 'Test suite complete (2m 42s) · 42 specs passing' },
      { at: 10.0, time: '00:10.00', actor: 'vivaldi',        role: 'thinker',  text: 'Delivery sign-off · total 12m 04s (1 rework loop resolved)' }
    ];

    const startTs = performance.now();
    const durationSec = 10.8;

    function tickSim(now) {
      const t = (now - startTs) / 1000;
      const clamp01 = (v) => Math.max(0, Math.min(1, v));

      let phase = 'PLAN';
      let status = 'active';
      let stageKey = 'thinker';

      const einsteinPct = Math.round(clamp01((t - 0.2) / 1.1) * 100);
      const peterPct = Math.round(clamp01((t - 1.2) / 1.5) * 100);
      const p0 = Math.round((einsteinPct + peterPct) / 2);

      const isReworkWindow = t >= 6.5 && t < 7.9;
      const buildCycle = t >= 6.5 ? 2 : 1;
      const verifyCycle = t >= 7.9 ? 2 : 1;

      const linusPct = isReworkWindow
        ? Math.round(35 + clamp01((t - 6.5) / 1.3) * 65)
        : t >= 7.9
          ? 100
          : Math.round(clamp01((t - 3.3) / 1.7) * 100);
      const p1 = linusPct;

      const cobaltPct = isReworkWindow
        ? 100
        : t >= 7.9
          ? Math.round(40 + clamp01((t - 7.9) / 0.9) * 60)
          : Math.round(clamp01((t - 5.3) / 1.2) * 100);
      const sentinelPct = isReworkWindow
        ? 100
        : t >= 7.9
          ? Math.round(50 + clamp01((t - 7.9) / 0.9) * 50)
          : Math.round(clamp01((t - 5.4) / 1.2) * 100);
      const ralphPct = t < 7.9
        ? Math.round(clamp01((t - 5.5) / 1.0) * 65)
        : Math.round(65 + clamp01((t - 8.0) / 1.4) * 35);
      const p2 = Math.round((cobaltPct + sentinelPct + ralphPct) / 3);

      const sSpec = Number(clamp01((t - 0.5) / 2.0).toFixed(2));
      const sBuild = Number(clamp01((t - 3.3) / 1.7).toFixed(2));
      const sRev = Number((t < 5.3 ? 0.0 : isReworkWindow ? 0.67 : clamp01((t - 5.3) / 3.5)).toFixed(2));

      if (t < 1.1) {
        phase = 'DELIBERATE';
        stageKey = 'thinker';
      } else if (t < 2.8) {
        phase = 'PLAN';
        stageKey = 'gate-to-plan';
      } else if (t < 3.3) {
        phase = 'BUILD';
        stageKey = 'plan-handoff';
      } else if (t < 5.0) {
        phase = 'BUILD';
        stageKey = 'plan-to-build';
      } else if (t < 5.4) {
        phase = 'REVIEW';
        stageKey = 'build-handoff';
      } else if (t < 6.5) {
        phase = 'REVIEW';
        stageKey = 'build-to-verify';
      } else if (t < 7.9) {
        phase = 'BUILD';
        stageKey = 'rework-to-build';
      } else if (t < 9.3) {
        phase = 'REVIEW';
        stageKey = 'build-to-verify';
      } else if (t < 9.8) {
        phase = 'TEST';
        stageKey = 'verify-handoff';
      } else {
        phase = 'DELIVER';
        status = 'complete';
        stageKey = 'signoff';
      }

      const planMs = Math.round(clamp01((t - 0.2) / 2.5) * 102000);
      const buildMs =
        Math.round(clamp01((t - 3.3) / 1.7) * 190000) +
        (t >= 6.5 ? Math.round(clamp01((t - 6.5) / 1.3) * 48000) : 0);
      const verifyMs =
        (t >= 5.3 ? Math.round(clamp01((t - 5.3) / 1.2) * 222000) : 0) +
        (t >= 7.9 ? Math.round(clamp01((t - 7.9) / 1.6) * 162000) : 0);

      currentBoard.state.phase = phase;
      currentBoard.state.status = status;
      currentBoard._simTraces = Math.round(clamp01(t / 2.2) * 9);
      currentBoard.sharpness.spec_trace = sSpec;
      currentBoard.sharpness.build_scope = sBuild;
      currentBoard.sharpness.review_filter = sRev;
      currentBoard.sharpness.overall = Number(((sSpec + sBuild + sRev) / 3).toFixed(2));
      currentBoard.sharpness.label = currentBoard.sharpness.overall >= 0.8 ? 'sharp' : 'split';
      currentBoard.sharpness.submitted_blocking = t >= 6.2 ? 3 : 0;
      currentBoard.sharpness.verified_blocking = isReworkWindow ? 1 : 0;
      currentBoard.sharpness.demoted_blocking = t >= 8.6 ? 2 : t >= 6.2 ? 1 : 0;
      currentBoard.sharpness.effective_verdict = isReworkWindow ? 'REQUEST_CHANGES' : 'APPROVE';

      currentBoard.timing = {
        total_ms: planMs + buildMs + verifyMs,
        total_label: formatDurationClient(planMs + buildMs + verifyMs),
        plan_ms: planMs,
        plan_label: formatDurationClient(planMs),
        build_ms: buildMs,
        build_label: formatDurationClient(buildMs),
        verify_ms: verifyMs,
        verify_label: formatDurationClient(verifyMs),
        bottleneck_stage: verifyMs >= buildMs && verifyMs > 0 ? 'Verify' : buildMs > planMs ? 'Build' : 'Plan',
        bottleneck_stage_label:
          verifyMs >= buildMs && verifyMs > 0
            ? 'Verify (' + formatDurationClient(verifyMs) + ')'
            : buildMs > planMs
              ? 'Build (' + formatDurationClient(buildMs) + ')'
              : 'Plan (' + formatDurationClient(planMs) + ')',
        bottleneck_agent: verifyMs > 0 ? 'Cobalt' : buildMs > 0 ? 'Linus' : 'Peter',
        bottleneck_agent_label:
          verifyMs > 0
            ? 'Cobalt (' + formatDurationClient(Math.round(verifyMs * 0.58)) + ')'
            : buildMs > 0
              ? 'Linus (' + formatDurationClient(buildMs) + ')'
              : 'Peter (' + formatDurationClient(planMs) + ')',
        non_linear: {
          active: isReworkWindow,
          mode: isReworkWindow ? 'rework-to-build' : null,
          reason: isReworkWindow ? 'REQUEST_CHANGES' : null,
          total_loops: t >= 6.5 ? 1 : 0,
          cycles: { plan: 1, build: buildCycle, verify: verifyCycle },
          loopbacks: t >= 6.5 ? [{ from: 'REVIEW', to: 'BUILD', reason: 'REQUEST_CHANGES', cycle: 2 }] : [],
        },
      };

      const planCard = currentBoard.cards[0];
      if (planCard) {
        planCard.pct = p0;
        planCard.cycle = 1;
        planCard.duration_ms = planMs;
        planCard.duration_label = formatDurationClient(planMs);
        planCard.is_bottleneck = false;
        planCard.state = p0 >= 100 ? 'done' : p0 > 0 ? 'active' : 'queued';
        planCard.badge = p0 >= 100 ? '✓ done' : peterPct > 0 ? '● peter' : '● einstein';
        if (planCard.agents && planCard.agents[0]) {
          planCard.agents[0].pct = planCard.agents.length === 1 ? peterPct : einsteinPct;
          planCard.agents[0].state = planCard.agents[0].pct >= 100 ? 'done' : planCard.agents[0].pct > 0 ? 'active' : 'queued';
          planCard.agents[0].duration_label = formatDurationClient(
            planCard.agents.length === 1 ? planMs : Math.round(clamp01((t - 0.2) / 1.1) * 38000)
          );
        }
        if (planCard.agents && planCard.agents[1]) {
          planCard.agents[1].pct = peterPct;
          planCard.agents[1].state = peterPct >= 100 ? 'done' : peterPct > 0 ? 'active' : 'queued';
          planCard.agents[1].duration_label = formatDurationClient(Math.round(clamp01((t - 1.2) / 1.5) * 64000));
        }
      }

      const buildCard = currentBoard.cards[1];
      if (buildCard) {
        buildCard.pct = p1;
        buildCard.cycle = buildCycle;
        buildCard.duration_ms = buildMs;
        buildCard.duration_label = formatDurationClient(buildMs);
        buildCard.is_bottleneck = buildMs > planMs && buildMs > verifyMs;
        buildCard.state = isReworkWindow ? 'active' : p1 >= 100 ? 'done' : p1 > 0 ? 'active' : 'queued';
        buildCard.badge = isReworkWindow
          ? '↻ cycle 2 · build'
          : p1 >= 100
            ? buildCycle > 1
              ? '✓ done (2x)'
              : '✓ done'
            : p1 > 0
              ? '● build'
              : '· queued';
        if (buildCard.agents && buildCard.agents[0]) {
          buildCard.agents[0].pct = linusPct;
          buildCard.agents[0].cycle = buildCycle;
          buildCard.agents[0].state = isReworkWindow ? 'active' : linusPct >= 100 ? 'done' : linusPct > 0 ? 'active' : 'queued';
          buildCard.agents[0].duration_label = formatDurationClient(buildMs);
          buildCard.agents[0].task = isReworkWindow
            ? 'Cycle 2 (REQUEST_CHANGES): adding K3 DB row lock'
            : linusPct >= 100
              ? 'build.md · 3 file(s) patched' + (buildCycle > 1 ? ' (Cycle 2)' : '')
              : 'Implementing 3 planned file(s)';
        }
      }

      const verifyCard = currentBoard.cards[2];
      if (verifyCard) {
        verifyCard.pct = p2;
        verifyCard.cycle = verifyCycle;
        verifyCard.duration_ms = verifyMs;
        verifyCard.duration_label = formatDurationClient(verifyMs);
        verifyCard.is_bottleneck = verifyMs >= buildMs && verifyMs > 0;
        verifyCard.state = isReworkWindow
          ? 'rework'
          : p2 >= 100
            ? 'done'
            : p2 > 0
              ? 'active'
              : 'queued';
        verifyCard.badge = isReworkWindow
          ? '↺ rework -> build'
          : p2 >= 100
            ? verifyCycle > 1
              ? '✓ done (2x)'
              : '✓ done'
            : p2 > 0
              ? verifyCycle > 1
                ? '↻ cycle 2 · review'
                : '● review'
              : '· queued';
        if (verifyCard.agents && verifyCard.agents[0]) {
          verifyCard.agents[0].pct = cobaltPct;
          verifyCard.agents[0].cycle = verifyCycle;
          verifyCard.agents[0].is_bottleneck = verifyMs > 0;
          verifyCard.agents[0].state = cobaltPct >= 100 ? 'done' : cobaltPct > 0 ? 'active' : 'queued';
          verifyCard.agents[0].duration_label = formatDurationClient(Math.round(verifyMs * 0.58));
          verifyCard.agents[0].task = isReworkWindow
            ? 'Returned 1 blocking finding (K3) -> Build'
            : cobaltPct >= 100
              ? 'review.md · 0 blocking, 2 style notes demoted'
              : 'Auditing diff against AC# & K#';
        }
        if (verifyCard.agents && verifyCard.agents[1]) {
          verifyCard.agents[1].pct = sentinelPct;
          verifyCard.agents[1].cycle = verifyCycle;
          verifyCard.agents[1].state = sentinelPct >= 100 ? 'done' : sentinelPct > 0 ? 'active' : 'queued';
          verifyCard.agents[1].duration_label = formatDurationClient(Math.round(verifyMs * 0.45));
        }
        if (verifyCard.agents && verifyCard.agents[2]) {
          verifyCard.agents[2].pct = ralphPct;
          verifyCard.agents[2].cycle = verifyCycle;
          verifyCard.agents[2].state = ralphPct >= 100 ? 'done' : ralphPct > 0 ? 'active' : 'queued';
          verifyCard.agents[2].duration_label = formatDurationClient(Math.round(verifyMs * 0.42));
        }
      }

      const allSimAgents = currentBoard.cards.reduce((acc, c) => acc.concat(c.agents || []), []);
      currentBoard.counts.completed_agents = allSimAgents.filter((a) => a.state === 'done').length;

      currentBoard.session_log = allLogs.filter((l) => l.at <= t).slice(-6);
      render(currentBoard, stageKey);

      if (t < durationSec) {
        simRafId = requestAnimationFrame(tickSim);
      } else {
        simActive = false;
        currentBoard = JSON.parse(JSON.stringify(liveBoard));
        render(currentBoard);
        requestAnimationFrame(syncSvgGeometry);
        if (btn) {
          btn.disabled = false;
          btn.textContent = 'Simulate Run';
        }
      }
    }

    simRafId = requestAnimationFrame(tickSim);
  }

  function syncSvgGeometry() {
    const svgTop = document.getElementById('svg-thinker-gate');
    const svgOut = document.getElementById('svg-fanout');
    const svgIn = document.getElementById('svg-fanin');
    const cardsRow = document.getElementById('cards-row');
    const cards = ['plan', 'build', 'verify'].map((id) => document.getElementById('pcard-' + id));
    if (!svgOut || !svgIn || !cardsRow || cards.some((c) => !c)) return;

    const W = Math.round(cardsRow.clientWidth || svgOut.clientWidth);
    if (W <= 0) return;

    const cx = Number((W / 2).toFixed(1));
    const setAttribute = (id, name, value) => document.getElementById(id)?.setAttribute(name, value);
    const arrow = (x, y) => (x - 3.5).toFixed(1) + ',' + y + ' ' + x.toFixed(1) + ',' + (y + 6) + ' ' + (x + 3.5).toFixed(1) + ',' + y;
    const setWireGeometry = (id, d) => {
      setAttribute('track-' + id, 'd', d);
      setAttribute('path-' + id, 'd', d);
    };

    if (svgTop) {
      svgTop.setAttribute('viewBox', '0 0 ' + W + ' 20');
      setAttribute('path-thinker-gate', 'd', 'M ' + cx + ' 1 L ' + cx + ' 16');
      setAttribute('arr-thinker-gate', 'points', arrow(cx, 14));
    }

    svgOut.setAttribute('viewBox', '0 0 ' + W + ' 26');
    svgIn.setAttribute('viewBox', '0 0 ' + W + ' 28');

    const rowH = cardsRow.offsetHeight;
    cards.forEach((card, index) => {
      const x = Number((card.offsetLeft + card.offsetWidth / 2).toFixed(1));
      const y = Number(Math.min(0, card.offsetTop + card.offsetHeight - rowH).toFixed(1));
      setWireGeometry('fanout-' + index, 'M ' + cx + ' 0 L ' + cx + ' 13 L ' + x + ' 13 L ' + x + ' 22');
      setAttribute('arr-fanout-' + index, 'points', arrow(x, 20));
      setWireGeometry('fanin-' + index, 'M ' + x + ' ' + y + ' L ' + x + ' 14 L ' + cx + ' 14 L ' + cx + ' 24');
    });
    setAttribute('arr-fanin', 'points', arrow(cx, 22));
  }

  function fitViewport() {
    const winEl = document.querySelector('.window');
    if (!winEl) return;
    const avail = Math.max(240, window.innerWidth - 16);
    const scale = avail < 460 ? Math.max(0.55, avail / 460) : 1;
    winEl.style.zoom = String(scale);
    requestAnimationFrame(syncSvgGeometry);
  }
  window.__10X_BOARD_UPDATE = function (nextBoard) {
    if (!nextBoard || !nextBoard.state || !nextBoard.profiles?.routing) return;
    const nextHash = JSON.stringify(nextBoard);
    if (nextHash === lastLiveHash) return;
    lastLiveHash = nextHash;
    liveBoard = JSON.parse(nextHash);
    if (!simActive) {
      currentBoard = JSON.parse(nextHash);
      render(currentBoard);
      requestAnimationFrame(syncSvgGeometry);
    }
  };

  function tickLiveTimers() {
    if (simActive) return;
    const now = Date.now();
    document.querySelectorAll('[data-started-at]').forEach((el) => {
      const startMs = Number(el.getAttribute('data-started-at'));
      if (Number.isFinite(startMs) && startMs > 0) {
        el.textContent = '⏱ ' + formatDurationClient(Math.max(1000, now - startMs));
      }
    });
  }
  setInterval(tickLiveTimers, 1000);

  window.addEventListener('resize', fitViewport);
  initCometDom();
  updateExpandBtnLabel();
  render(currentBoard);
  fitViewport();
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => requestAnimationFrame(syncSvgGeometry));
    const cr = document.getElementById('cards-row');
    if (cr) ro.observe(cr);
  }
  requestAnimationFrame(stepComets);

  if (${live} && typeof EventSource !== 'undefined' && window.location && window.location.protocol.startsWith('http')) {
    const es = new EventSource('/api/events');
    es.addEventListener('board', (ev) => {
      try {
        window.__10X_BOARD_UPDATE(JSON.parse(ev.data));
      } catch (e) {}
    });
  } else if (${live} && window.location?.protocol === 'file:') {
    setInterval(() => {
      if (simActive) return;
      const s = document.createElement('script');
      s.src = './board-state.js?t=' + Date.now();
      s.async = true;
      s.onload = () => s.remove();
      s.onerror = () => s.remove();
      document.head.appendChild(s);
    }, 1000);
  }
</script>
</body>
</html>`;
}

module.exports = { renderHtmlDashboard };
