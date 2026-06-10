import * as vscode from 'vscode';

import type { EventStream } from './api';
import { logInfo } from './output';
import type { BusEvent, PermissionRequestData } from './types';

// For non-edit tools (bash, browser, ...), surface permission requests as a
// modal information dialog. Edit tools are handled in edit.ts via vscode.diff.
export function registerPermissionPrompt(
  stream: EventStream,
  ctx: vscode.ExtensionContext,
): void {
  const handler = async (ev: BusEvent) => {
    const data = ev.data as PermissionRequestData;
    if (data.edit) return; // edit handler owns this one

    logInfo(`permission.request tool=${data.tool} mode=${data.mode}`);
    const choice = await vscode.window.showInformationMessage(
      `ycode wants to use ${data.tool} (requires ${data.mode}). Allow?`,
      { modal: true },
      'Allow',
      'Deny',
    );
    stream.send({
      type: 'permission.response',
      data: { request_id: data.request_id, allowed: choice === 'Allow' },
    });
  };
  stream.on('permission.request', handler);
  ctx.subscriptions.push({
    dispose: () => stream.removeListener('permission.request', handler),
  });
}
