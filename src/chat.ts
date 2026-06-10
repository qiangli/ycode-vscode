import * as vscode from 'vscode';

import type { EventStream } from './api';
import type { BusEvent } from './types';

// Sidebar webview that mirrors the agent's text/thinking deltas and
// surfaces tool calls as collapsed log lines. Sends user prompts via
// `message.send`. Cancellation goes through the status bar.
//
// The provider is registered immediately on activate so the panel renders
// even while the server is still booting; once the WebSocket stream is
// available, attach() wires events. Until then the webview shows a
// "starting" status banner.
export class ChatViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'ycode.chat';

  private view?: vscode.WebviewView;
  private stream?: EventStream;
  private status: 'starting' | 'ready' | 'error' = 'starting';
  private statusDetail = 'Starting ycode server…';

  // Track tool name by tool_use_id so tool.result events can label themselves
  // (the server's tool.result event carries tool_use_id but not the tool
  // name; tool_use.start carries both).
  private readonly toolNames = new Map<string, string>();

  constructor(private readonly extensionUri: vscode.Uri) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [this.extensionUri] };
    view.webview.html = this.renderHtml(view.webview);
    view.webview.postMessage({ type: 'status', status: this.status, detail: this.statusDetail });

    view.webview.onDidReceiveMessage((msg: { type: string; data?: unknown }) => {
      switch (msg.type) {
        case 'send':
          if (typeof msg.data === 'string' && msg.data.trim()) {
            if (!this.stream) {
              this.post({ type: 'turn_error', text: 'ycode: not connected to server yet.' });
              return;
            }
            this.stream.send({ type: 'message.send', data: { text: msg.data } });
            this.post({ type: 'echo', text: msg.data });
          }
          break;
        case 'cancel':
          this.stream?.send({ type: 'turn.cancel', data: {} });
          break;
      }
    });
  }

  attach(stream: EventStream): void {
    this.stream = stream;
    this.setStatus('ready', 'Connected.');
    this.bindStream(stream);
  }

  setStatus(status: 'starting' | 'ready' | 'error', detail: string): void {
    this.status = status;
    this.statusDetail = detail;
    this.post({ type: 'status', status, detail });
  }

  private bindStream(stream: EventStream): void {
    stream.on('text.delta', (ev: BusEvent) => {
      const text = (ev.data as { text?: string }).text;
      if (text) this.post({ type: 'delta', text });
    });
    stream.on('thinking.delta', (ev: BusEvent) => {
      const text = (ev.data as { text?: string }).text;
      if (text) this.post({ type: 'thinking', text });
    });
    stream.on('turn.start', () => this.post({ type: 'turn_start' }));
    stream.on('turn.complete', () => this.post({ type: 'turn_complete' }));
    stream.on('turn.error', (ev: BusEvent) => {
      const err = (ev.data as { error?: string }).error;
      this.post({ type: 'turn_error', text: err ?? 'unknown error' });
    });
    stream.on('tool_use.start', (ev: BusEvent) => {
      const d = ev.data as { id?: string; tool?: string };
      if (d.id && d.tool) {
        // Bound the id→name map: entries normally clear on tool.result,
        // but a stream that never delivers results must not grow it
        // forever.
        if (this.toolNames.size > 1000) this.toolNames.clear();
        this.toolNames.set(d.id, d.tool);
      }
      this.post({ type: 'tool', text: `▸ ${d.tool ?? 'tool'}` });
    });
    stream.on('tool.result', (ev: BusEvent) => {
      const d = ev.data as { tool_use_id?: string; status?: string; is_error?: boolean };
      const name = (d.tool_use_id && this.toolNames.get(d.tool_use_id)) || 'tool';
      const ok = d.is_error !== true && d.status !== 'failed';
      this.post({ type: 'tool', text: `${ok ? '✓' : '✗'} ${name}` });
      if (d.tool_use_id) this.toolNames.delete(d.tool_use_id);
    });
  }

  private post(msg: unknown): void {
    this.view?.webview.postMessage(msg);
  }

  private renderHtml(webview: vscode.Webview): string {
    const nonce = randomNonce();
    const csp = `default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';`;
    return /* html */ `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style>
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 0; margin: 0; height: 100vh; display: flex; flex-direction: column; }
  #status { padding: 4px 8px; font-size: 11px; color: var(--vscode-descriptionForeground); border-bottom: 1px solid var(--vscode-panel-border); }
  #status.error { color: var(--vscode-errorForeground); }
  #status.ready { color: var(--vscode-charts-green); }
  #log { flex: 1 1 auto; overflow-y: auto; padding: 8px; line-height: 1.4; white-space: pre-wrap; word-wrap: break-word; }
  .turn { border-top: 1px solid var(--vscode-panel-border); margin-top: 8px; padding-top: 8px; }
  .you { color: var(--vscode-textLink-foreground); }
  .tool { color: var(--vscode-descriptionForeground); font-style: italic; }
  .err { color: var(--vscode-errorForeground); }
  #composer { flex: 0 0 auto; border-top: 1px solid var(--vscode-panel-border); padding: 8px; }
  #input { width: 100%; box-sizing: border-box; min-height: 60px; resize: vertical;
    background: var(--vscode-input-background); color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border); padding: 6px; font: inherit; }
  #send { margin-top: 6px; padding: 4px 12px;
    background: var(--vscode-button-background); color: var(--vscode-button-foreground);
    border: none; cursor: pointer; }
  #send:hover { background: var(--vscode-button-hoverBackground); }
  #send:disabled { opacity: 0.5; cursor: default; }
</style>
</head>
<body>
<div id="status">Starting…</div>
<div id="log"></div>
<div id="composer">
  <textarea id="input" placeholder="Ask ycode... (Ctrl/Cmd+Enter to send)"></textarea>
  <button id="send">Send</button>
</div>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const log = document.getElementById('log');
  const input = document.getElementById('input');
  const sendBtn = document.getElementById('send');
  const statusEl = document.getElementById('status');
  let assistantBuf = '';
  let assistantSpan = null;

  // Hard caps. The webview lives inside the window renderer process and
  // retainContextWhenHidden keeps it alive for the whole window lifetime —
  // an uncapped log here grows renderer heap forever (the 2026-06 OOM
  // family: hundreds of GB attributed to "VSCode" in Activity Monitor).
  const MAX_LOG_NODES = 500;
  const MAX_TURN_CHARS = 512 * 1024;

  function trimLog() {
    while (log.childElementCount > MAX_LOG_NODES) {
      const first = log.firstChild;
      if (first === assistantSpan) { assistantSpan = null; assistantBuf = ''; }
      log.removeChild(first);
    }
  }

  function append(cls, text) {
    const div = document.createElement('div');
    div.className = cls;
    div.textContent = text;
    log.appendChild(div);
    trimLog();
    log.scrollTop = log.scrollHeight;
  }

  function appendDelta(text) {
    if (!assistantSpan) {
      assistantSpan = document.createElement('div');
      assistantSpan.className = 'turn';
      log.appendChild(assistantSpan);
      trimLog();
    }
    assistantBuf += text;
    if (assistantBuf.length > MAX_TURN_CHARS) {
      assistantBuf = '…' + assistantBuf.slice(-(MAX_TURN_CHARS / 2));
    }
    assistantSpan.textContent = assistantBuf;
    log.scrollTop = log.scrollHeight;
  }

  window.addEventListener('message', (e) => {
    const m = e.data;
    switch (m.type) {
      case 'status':
        statusEl.textContent = m.detail || m.status;
        statusEl.className = m.status;
        sendBtn.disabled = m.status !== 'ready';
        break;
      case 'echo':
        append('you', '> ' + m.text);
        assistantBuf = '';
        assistantSpan = null;
        break;
      case 'delta':
        appendDelta(m.text);
        break;
      case 'thinking':
        // Suppress thinking by default; keep hook for future toggle.
        break;
      case 'tool':
        append('tool', m.text);
        break;
      case 'turn_start':
        // No-op; first delta starts the visible block.
        break;
      case 'turn_complete':
        assistantBuf = '';
        assistantSpan = null;
        break;
      case 'turn_error':
        append('err', '✗ ' + m.text);
        assistantBuf = '';
        assistantSpan = null;
        break;
    }
  });

  function send() {
    const v = input.value.trim();
    if (!v) return;
    vscode.postMessage({ type: 'send', data: v });
    input.value = '';
  }
  sendBtn.addEventListener('click', send);
  input.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') send();
  });
  // Initial state: disabled until status arrives.
  sendBtn.disabled = true;
</script>
</body>
</html>`;
  }
}

function randomNonce(): string {
  let s = '';
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) s += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
  return s;
}
