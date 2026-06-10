import * as vscode from 'vscode';

import type { EventStream } from './api';
import type { RestClient } from './api';
import type { BusEvent, UsageUpdateData } from './types';

interface Counters {
  inputTokens: number;
  outputTokens: number;
  model: string;
}

// Status bar item: "ycode · model · 12.3k in / 4.2k out".
export function registerStatusBar(
  stream: EventStream,
  rest: RestClient,
  ctx: vscode.ExtensionContext,
): void {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  item.command = 'ycode.cancelTurn';
  item.tooltip = 'ycode — click to cancel the current turn';

  const counters: Counters = { inputTokens: 0, outputTokens: 0, model: '' };

  const refresh = () => {
    const inK = (counters.inputTokens / 1000).toFixed(1);
    const outK = (counters.outputTokens / 1000).toFixed(1);
    const model = counters.model || 'unknown';
    item.text = `$(sparkle) ycode · ${model} · ${inK}k in / ${outK}k out`;
    item.show();
  };

  // Seed model from /api/status; tolerate failure (server may still be coming up).
  rest.getStatus().then(
    (s) => {
      counters.model = s.model;
      refresh();
    },
    () => refresh(),
  );

  stream.on('usage.update', (ev: BusEvent) => {
    const d = ev.data as UsageUpdateData;
    if (typeof d?.input_tokens === 'number') counters.inputTokens += d.input_tokens;
    if (typeof d?.output_tokens === 'number') counters.outputTokens += d.output_tokens;
    refresh();
  });

  refresh();
  ctx.subscriptions.push(item);
}
