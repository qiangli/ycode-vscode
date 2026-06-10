import * as vscode from 'vscode';

import { EventStream, RestClient } from './api';
import { ChatViewProvider } from './chat';
import { registerEditHandler } from './edit';
import { startMemWatch } from './memwatch';
import { getOutput, logError, logInfo } from './output';
import { registerPermissionPrompt } from './permission';
import { ensureServer } from './server';
import { registerStatusBar } from './status';

// Register the chat view provider immediately (so the panel renders even
// when no `ycode serve` is reachable yet), then probe in the background.
// The extension never starts the server itself; ensureServer is probe-only
// and surfaces a one-time error message when nothing is listening at the
// configured URL.
export async function activate(ctx: vscode.ExtensionContext): Promise<void> {
  getOutput();

  ctx.subscriptions.push(
    vscode.commands.registerCommand('ycode.showOutput', () => getOutput().show()),
  );

  const chat = new ChatViewProvider(ctx.extensionUri);
  ctx.subscriptions.push(
    vscode.window.registerWebviewViewProvider(ChatViewProvider.viewType, chat, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  // Cancel command works even before the stream is up; it'll be a no-op.
  let cancelStream: EventStream | undefined;
  ctx.subscriptions.push(
    vscode.commands.registerCommand('ycode.cancelTurn', () => {
      cancelStream?.send({ type: 'turn.cancel', data: {} });
    }),
    vscode.commands.registerCommand('ycode.restartServer', async () => {
      void vscode.window.showInformationMessage(
        'ycode: server restart not yet implemented; reload the window to reconnect.',
      );
    }),
  );

  // Background connect.
  void connect(ctx, chat).then((stream) => {
    cancelStream = stream;
  });
}

async function connect(
  ctx: vscode.ExtensionContext,
  chat: ChatViewProvider,
): Promise<EventStream | undefined> {
  chat.setStatus('starting', 'Connecting to ycode serve…');

  const handle = await ensureServer();
  if (!handle) {
    chat.setStatus(
      'error',
      'ycode serve is not running. Start it from a terminal: `ycode serve`',
    );
    return undefined;
  }

  const rest = new RestClient(handle.baseUrl, handle.token);

  const workDir = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
  let sessionId: string;
  try {
    const status = await rest.getStatus();
    if (status.work_dir === workDir || workDir === '') {
      sessionId = status.session_id;
    } else {
      const created = await rest.createSession(workDir);
      sessionId = created.id;
    }
  } catch (err) {
    logError('failed to bind session', err);
    chat.setStatus('error', `Failed to bind session: ${(err as Error).message}`);
    return undefined;
  }
  logInfo(`bound to session ${sessionId} (work_dir=${workDir})`);

  const { stream, ws } = EventStream.wire(handle.baseUrl, sessionId, handle.token);
  ctx.subscriptions.push({ dispose: () => ws.dispose() });
  ctx.subscriptions.push(startMemWatch(ws));

  registerEditHandler(stream, ctx);
  registerPermissionPrompt(stream, ctx);
  registerStatusBar(stream, rest, ctx);

  chat.attach(stream);
  return stream;
}

export function deactivate(): void {
  // The extension does not own the ycode server process; nothing to tear down here.
}
