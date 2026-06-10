# ycode for VS Code

VS Code client for [ycode](https://github.com/qiangli/ycode), a local-first AI coding agent. The extension is a thin client over `ycode serve`'s HTTP/WebSocket API.

## Status

v0.1.1 — early. Edit-proposal UX (Cline-style: side-by-side diff, save = accept, close = reject), basic chat sidebar, status bar, modal prompts for non-edit tool permissions.

## Install (developer)

Run `ycode serve` separately (in another terminal, or as a system service); the extension is a thin client and does not start the server itself.

```bash
git clone https://github.com/qiangli/ycode-vscode
cd ycode-vscode
npm install
node esbuild.js --production
npx @vscode/vsce package --no-dependencies
code --install-extension ycode-0.1.1.vsix
```

Reload VS Code, open a workspace, click the ycode icon in the activity bar.

## How it works

On activation the extension probes `http://127.0.0.1:31415/ycode/api/health` (override via `ycode.serverUrl`). If no `ycode serve` is reachable, it shows an error message asking you to start one — it does not spawn anything on its own. Start `ycode serve` in a terminal (or install it as a launchd / systemd service) before activating the extension.

Permission requests for write/edit tools arrive over WebSocket with a `before_text`/`after_text` payload. The extension stages the proposed content on disk, opens VS Code's diff editor, and converts the user's gesture to `permission.response`:

- **Save the right pane (⌘S)** → `allowed: true`. The (possibly user-tweaked) saved content sticks.
- **Close the right pane without saving** → `allowed: false`. The original file is restored from `before_text`, or deleted if it didn't exist before.

For non-edit tools (bash, browser, …) the extension shows a modal Allow/Deny dialog.

## Settings

| Key | Default | Purpose |
|---|---|---|
| `ycode.serverUrl` | `http://127.0.0.1:31415` | Base URL of an already-running `ycode serve` |

## Commands

- `ycode: Cancel current turn` — also bound to clicking the status bar item.
- `ycode: Restart server` — placeholder; reload window for now.
- `ycode: Show output channel` — diagnostic logs.

## Development

```bash
npm install
npm run watch       # esbuild --watch
```

Press F5 in this folder to launch an Extension Development Host. The host loads the extension against your local `ycode` binary.

## Wire protocol

Mirrors `internal/bus/bus.go` event types and `internal/server/server.go` REST routes in the ycode repo. The contract that matters most:

```jsonc
// server → client
{
  "type": "permission.request",
  "session_id": "...",
  "data": {
    "request_id": "uuid",
    "tool": "write_file",
    "mode": "WorkspaceWrite",
    "edit": {
      "file_path": "main.go",
      "before_text": "...",
      "after_text":  "..."
    }
  }
}

// client → server
{ "type": "permission.response", "data": { "request_id": "uuid", "allowed": true } }
```

`edit` is omitted for non-mutation tools.

## License

MIT.
