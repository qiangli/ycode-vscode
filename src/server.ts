import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import { logInfo, logWarn } from './output';

export interface ServerHandle {
  baseUrl: string;
  token?: string;
  dispose(): void;
}

// Reads the auth token written by `ycode serve` to ~/.agents/ycode/server.token.
export function readToken(): string | undefined {
  const p = path.join(os.homedir(), '.agents', 'ycode', 'server.token');
  try {
    const t = fs.readFileSync(p, 'utf8').trim();
    return t || undefined;
  } catch {
    return undefined;
  }
}

// The ycode API is mounted under /ycode/ on the observability proxy port
// (see internal/observability/webui.go and serve.go). Externally all REST
// and WebSocket paths are /ycode/api/*; the proxy's StripPrefix removes
// /ycode/ before the API mux sees them.
export const API_PREFIX = '/ycode/api';

async function probeHealth(baseUrl: string, timeoutMs = 1500): Promise<boolean> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}${API_PREFIX}/health`, { signal: ctrl.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// Probes the configured `ycode serve` URL. The extension never spawns the
// server itself — that responsibility belongs to the user (or a future
// system service / launchd job). When the probe fails we surface a one-time
// error and return undefined; the chat view shows a not-connected state.
//
// Past behavior auto-spawned `ycode serve --detach` here and piped its
// stderr into an unbounded closure string, which leaked the extension-host
// heap over time. The whole spawn path is gone — there is no PATH probe,
// no detach helper, no log-tail reader, no `autoSpawn` setting.
export async function ensureServer(): Promise<ServerHandle | undefined> {
  const cfg = vscode.workspace.getConfiguration('ycode');
  const baseUrl = cfg.get<string>('serverUrl', 'http://127.0.0.1:58080').replace(/\/+$/, '');

  if (await probeHealth(baseUrl)) {
    logInfo(`server reachable at ${baseUrl}`);
    return { baseUrl, token: readToken(), dispose: () => undefined };
  }

  const msg = `ycode needs to be started if ycode services are not available. No server reachable at ${baseUrl} — start one with: ycode serve`;
  logWarn(msg);
  void vscode.window.showErrorMessage(msg);
  return undefined;
}
