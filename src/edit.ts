import * as path from 'path';
import * as vscode from 'vscode';

import type { EventStream } from './api';
import { logInfo, logWarn } from './output';
import type { BusEvent, EditDetail, PermissionRequestData } from './types';

// `ycode-original://` exposes the pre-edit file content via a virtual
// document so vscode.diff can pin the left pane against an immutable
// baseline. Each request gets a unique path; the content is registered in
// `pending` keyed by request_id and served by the provider.
const ORIG_SCHEME = 'ycode-original';

class OriginalContentProvider implements vscode.TextDocumentContentProvider {
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.emitter.event;
  private readonly contents = new Map<string, string>();

  set(requestId: string, content: string): vscode.Uri {
    this.contents.set(requestId, content);
    const uri = vscode.Uri.parse(`${ORIG_SCHEME}:/${encodeURIComponent(requestId)}/original`);
    this.emitter.fire(uri);
    return uri;
  }

  clear(requestId: string): void {
    this.contents.delete(requestId);
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    const segments = uri.path.split('/').filter(Boolean);
    const requestId = decodeURIComponent(segments[0] ?? '');
    return this.contents.get(requestId) ?? '';
  }
}

interface PendingEdit {
  requestId: string;
  detail: EditDetail;
  rightUri: vscode.Uri;
  rightExistedBefore: boolean; // file existed on disk before we wrote after_text
  decided: boolean;
  resolve(allowed: boolean): void;
}

// EditHandler renders an edit.proposal as a side-by-side diff and converts
// the user's save/close gesture into a permission.response.
//
// Flow:
//   1. permission.request arrives with an `edit` field.
//   2. We register before_text under a virtual URI (left pane).
//   3. We overwrite the on-disk file with after_text and open it (right pane).
//   4. vscode.diff(left, right) shows the change.
//   5. User saves the right pane          -> allowed = true (file kept).
//      User closes without saving         -> allowed = false (file restored).
class EditHandler implements vscode.Disposable {
  private readonly origProvider = new OriginalContentProvider();
  private readonly providerSub: vscode.Disposable;
  private readonly editorSub: vscode.Disposable;
  private readonly saveSub: vscode.Disposable;
  private readonly pending = new Map<string, PendingEdit>(); // file fsPath → pending
  private readonly byRequestId = new Map<string, PendingEdit>();

  constructor(private readonly stream: EventStream) {
    this.providerSub = vscode.workspace.registerTextDocumentContentProvider(
      ORIG_SCHEME,
      this.origProvider,
    );

    // Save = accept. We intercept onWillSave so we can finalize before the
    // editor's own save logic and avoid a second save round-trip.
    this.saveSub = vscode.workspace.onWillSaveTextDocument((e) => {
      const pe = this.pending.get(e.document.uri.fsPath);
      if (!pe || pe.decided) return;
      logInfo(`edit accepted: ${pe.detail.file_path}`);
      pe.decided = true;
      pe.resolve(true);
    });

    // Close = reject. If a pending edit's right-pane editor closes without
    // having been saved, restore before_text and respond with allowed=false.
    this.editorSub = vscode.workspace.onDidCloseTextDocument(async (doc) => {
      const pe = this.pending.get(doc.uri.fsPath);
      if (!pe || pe.decided) return;
      logInfo(`edit rejected (close): ${pe.detail.file_path}`);
      pe.decided = true;
      try {
        if (pe.rightExistedBefore) {
          await vscode.workspace.fs.writeFile(
            pe.rightUri,
            new TextEncoder().encode(pe.detail.before_text),
          );
        } else {
          await vscode.workspace.fs.delete(pe.rightUri);
        }
      } catch (err) {
        logWarn(`failed to restore ${pe.detail.file_path}: ${(err as Error).message}`);
      }
      pe.resolve(false);
    });

    stream.on('permission.request', (ev: BusEvent) => {
      const data = ev.data as PermissionRequestData;
      if (data.edit) {
        void this.handle(data);
      }
    });
  }

  dispose(): void {
    this.providerSub.dispose();
    this.editorSub.dispose();
    this.saveSub.dispose();
  }

  private async handle(data: PermissionRequestData): Promise<void> {
    const detail = data.edit!;
    const ws = vscode.workspace.workspaceFolders?.[0];
    const absPath = path.isAbsolute(detail.file_path)
      ? detail.file_path
      : path.join(ws?.uri.fsPath ?? '', detail.file_path);
    const rightUri = vscode.Uri.file(absPath);

    const rightExistedBefore = await fileExists(rightUri);

    // Stage after_text on disk so the diff right pane reflects the proposed
    // change and a save = accept gesture writes the user's (possibly edited)
    // version. Cline does the same.
    try {
      await ensureParent(rightUri);
      await vscode.workspace.fs.writeFile(
        rightUri,
        new TextEncoder().encode(detail.after_text),
      );
    } catch (err) {
      logWarn(`failed to stage ${detail.file_path}: ${(err as Error).message}`);
      this.respond(data.request_id, false);
      return;
    }

    const leftUri = this.origProvider.set(data.request_id, detail.before_text);
    const title = `${detail.file_path}  ·  ycode proposed edit`;

    const decided = new Promise<boolean>((resolve) => {
      const pe: PendingEdit = {
        requestId: data.request_id,
        detail,
        rightUri,
        rightExistedBefore,
        decided: false,
        resolve,
      };
      this.pending.set(rightUri.fsPath, pe);
      this.byRequestId.set(data.request_id, pe);
    });

    await vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, title, {
      preview: false,
    });

    const allowed = await decided;
    this.respond(data.request_id, allowed);

    // Clean up provider entry; pending entries are kept until the next
    // permission.request for the same path replaces them.
    this.origProvider.clear(data.request_id);
    this.pending.delete(rightUri.fsPath);
    this.byRequestId.delete(data.request_id);
  }

  private respond(requestId: string, allowed: boolean): void {
    this.stream.send({
      type: 'permission.response',
      data: { request_id: requestId, allowed },
    });
  }
}

async function fileExists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

async function ensureParent(uri: vscode.Uri): Promise<void> {
  const parent = vscode.Uri.file(path.dirname(uri.fsPath));
  try {
    await vscode.workspace.fs.createDirectory(parent);
  } catch {
    // best-effort; writeFile will surface a real error if the dir is bad
  }
}

export function registerEditHandler(
  stream: EventStream,
  ctx: vscode.ExtensionContext,
): void {
  const handler = new EditHandler(stream);
  ctx.subscriptions.push(handler);
}
