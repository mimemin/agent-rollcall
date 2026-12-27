# Privacy

Agent Rollcall reads local files and shows them. Nothing else.

- **Read only.** From the Claude Code folder (`~/.claude` by default) it reads the small registry file each running
  session keeps under `sessions/`, the session transcripts under `projects/`, and the subagent transcripts and meta
  files beside them. It never writes anything in that folder. It never opens the credentials file
  (`.credentials.json`) or the `.key` files next to the registry files.
- **Read only, Codex.** From the Codex folder (`~/.codex` by default) it lists `thread-writer-locks/`, reads the
  session files under `sessions/` of the live sessions and the titles in `session_index.jsonl`. It never writes
  anything in that folder, and never opens `auth.json`, `config.toml` or Codex's databases.
- **Read only, GitHub Copilot.** From the Copilot folder (`~/.copilot` by default) it lists `session-state/` and the
  session folders in it, and reads `events.jsonl` and `workspace.yaml` of the live sessions. It never writes anything
  in that folder, and never opens Copilot's databases, logs or configuration.
- **Read only, VS Code.** From VS Code's own storage it reads the saved state of the current window (`state.vscdb`),
  to know which session a side panel shows, and the record of the Chat view's sessions (`agent-host.db`), to find,
  name and open a Copilot session. From those it keeps ids and titles, never the unsent text in the chat box.
- **Read only, repository names.** When you press **Show**, it reads the `.git` folder or file of each other
  window's session folders, or of the folders above them, to name the repository: `config`, and for a worktree
  `commondir`. Only the last part of the `origin` address is kept, in memory; the address is never stored or shown. A folder on
  another machine (a UNC path) is not read.
- **A changed file format is said, not hidden.** The files these tools write are undocumented and move under
  their updates. When a reader meets a shape it does not know where a state depends on it, the view shows one line
  above the cards naming the tool and its version, and the **Agent Rollcall** output channel (View → Output) gets
  one line per kind of shape. The line names the kind, never what the file held. The cards keep working from what
  the reader could read; the state in question may be off until the reader is updated. Please report the version
  in an issue. In a clone, `npm run check:formats` reads every local file, not only the live sessions
  ([CONTRIBUTING.md](../CONTRIBUTING.md#after-a-tool-update)).
- **No network.** It makes no network request: no telemetry, no update check, no remote fonts or scripts. The
  panel's webview runs under a strict Content Security Policy and loads only the extension's own files.
- **No processes.** It starts no shell and no other process, and reads no process list.
- **What it stores.** Two small files, and one more per open window, in VS Code's global storage folder for this
  extension:
  - `state.json`: the seen marks (a session id and a timestamp each), the time the extension first ran (sessions
    you never marked count as seen at that time), and the card order (a list of session ids);
  - `token-cache.json`: token totals of finished subagent transcripts, so a restart does not read them again. Each
    entry holds four token counts, the file's size and modification time and when the entry was last used, keyed
    by a SHA-256 hash of the file's path. No path, title or text is stored.
  - `windows/`: one file per open VS Code window, so that the windows can go to each other. It holds the window's
    folder or workspace file, its folders, its name and two times, and it is deleted when the window closes; a
    window that crashed leaves its file behind, which counts as a window for 15 seconds and then stays unused. A
    second file may sit beside it: a session id and a time, left by the window you clicked in for the window you
    are going to, which deletes it when it reads it.

  In VS Code's storage for the workspace, the extension keeps the list of sessions that were open in this window,
  so their cards can come back after a reload: a session id, when it started and when it last ran. No path, title
  or text.

  VS Code itself keeps your settings and whether the idle list is expanded. Transcript text is never stored.
- **On screen.** The panel, the preview and the status bar hover show titles and parts of your sessions' messages.
  Keep that in mind when you share your screen.
