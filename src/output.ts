import * as vscode from 'vscode';

let channel: vscode.OutputChannel | undefined;

export function getOutput(): vscode.OutputChannel {
  if (!channel) {
    channel = vscode.window.createOutputChannel('ycode');
  }
  return channel;
}

export function logInfo(msg: string): void {
  getOutput().appendLine(`[info] ${msg}`);
}

export function logWarn(msg: string): void {
  getOutput().appendLine(`[warn] ${msg}`);
}

export function logError(msg: string, err?: unknown): void {
  const detail = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : err ? String(err) : '';
  getOutput().appendLine(`[error] ${msg}${detail ? ` — ${detail}` : ''}`);
}
