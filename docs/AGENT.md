# Agent

The agent pane is a chat with a coding agent that works inside the vault: [Claude Code](https://claude.com/claude-code), Codex or Grok. It runs in the macOS and Linux apps, for a vault folder on this computer. The web and mobile apps and remote vaults do not include it.

The feature is off by default. Turn it on under Settings, Features, then run "Agent: Open agent" from the command palette.

## Location

The agent opens in the right sidebar. Settings, Agent, Location moves it to the left sidebar or to a tab, and so do three commands: "Agent: Move to left sidebar", "Agent: Move to right sidebar" and "Agent: Move to a tab". A move keeps the conversation, a running turn, the text you typed and the scroll position. "Agent: Open agent" shows the agent wherever it is.

The choice is saved on this computer, per vault, because the best place depends on the size of the screen. A second window on the same vault keeps its own location until it is reloaded.

The agent's tab opens pinned, so a link in an answer opens beside it. While that tab has the focus, "the note I have open" means the note in the tab you used last. Reviews of changes always open in a tab of their own.

## Requirements

- The command line tool of the [provider](#providers) you choose, signed in. Tessera looks for it on the `PATH` of your login shell and then in the usual install folders. Settings, Agent takes another path. A program inside a vault folder is refused.
- Git, for reviewing and reverting changes. Without it the agent still works, and the pane says that changes cannot be listed.
- On Linux, `bubblewrap` and `socat` for Claude Code's sandboxed shell commands.

Tessera starts Claude Code with none of your Claude Code settings files, skills, hooks or MCP servers, and with only its own tools. Your sign-in is used as it is.

## Providers

Choose the provider in Settings, Agent. The default is Claude Code.

| Provider | What it runs | Sign-in | Folders tried after the `PATH` |
| --- | --- | --- | --- |
| Claude Code | `claude` | Your Claude Code sign-in | `~/.local/bin`, `~/.claude/local`, `/opt/homebrew/bin`, `/usr/local/bin` |
| Codex | `codex app-server` | `codex login` | `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin` |
| Codex (API key) | `codex app-server` with `CODEX_HOME=~/.codex-api` | `codex login` with that `CODEX_HOME`. The provider is unavailable until `~/.codex-api/auth.json` exists | The same as Codex |
| Grok | `grok agent stdio` (the Agent Client Protocol) | `grok login`. Tessera uses that sign-in file | `~/.local/bin`, `~/.grok/bin`, `/opt/homebrew/bin`, `/usr/local/bin` |

The app decides file changes and shell commands for all four, by the [permissions](#permissions) below. Each is made to ask in its own way:

- Claude Code gets only the tools Tessera names and reports each permission request to the app.
- Codex runs in a read-only sandbox with approval policy `untrusted`, so it asks before it changes a file or runs a command. Command rules in the Codex home folder that allow commands would let them run without asking, so Codex is unavailable while such rules exist. Tessera does not start Codex if an enforced setting overrides the approval policy, and it stops the turn if a command runs without asking.
- Grok gets a settings folder of its own per vault in the app's data folder, with rules that make it ask. Deny rules turn off edits in read-only mode, the shell while shell commands are off or the mode is read-only, and web search and fetch while web access is off.

The providers differ in these ways:

- Only Claude Code can be kept out of excluded and locked folders. The other three do not start while any exist.
- A shell command you approve for Codex runs outside a sandbox. Grok's commands run under `--sandbox workspace`, which confines writes to the vault, Grok's settings folder and the temporary folders. The "Sandbox shell commands" setting applies to Claude Code only.
- Codex reads files with shell commands. With shell commands off, it reads through the vault tools only.
- With web access on, web searches by Codex and Grok run without asking, as Claude Code's do. A search by Codex can also open pages.
- In read-only mode Codex keeps its editing tool, and the app refuses each change.
- A denial ends Grok's turn.
- A resumed Grok conversation keeps its first system prompt, so later changes to the vault's `AGENTS.md` or `CLAUDE.md` do not reach it.

Switching the provider applies to the next message: a running turn ends with the provider it started with. Inside a conversation it starts a fresh session of the new provider, which does not have the earlier messages, and forgets the approvals remembered for the conversation. The model field is shared by all providers, so clear it or set a model that the selected provider knows. A new model applies from the next conversation.

Your own setup still reaches some providers:

- Codex reads `AGENTS.md`, command rules and config from its home folder (`~/.codex`, or `~/.codex-api` for the API key provider). Tessera turns off its MCP servers, hooks, plugins and skill instructions.
- Grok applies the deny and ask rules of `~/.claude/settings.json` and can load skills that are linked into `~/.agents`. It does not use your Grok settings folder apart from the sign-in.

Project config inside the vault (`.codex`, `.grok`) grants nothing: both providers treat the vault as an untrusted folder.

## What the agent can do

The agent reads notes with its provider's own file tools or shell commands and with tools that Tessera serves from its own index:

| Tool | What it returns |
| --- | --- |
| `search_notes` | Ranked full-text search with the search pane's query language |
| `read_note` | A note, one heading's section, one block or a line range, with line numbers |
| `get_outline` | Headings, properties, tags and word count of a note |
| `get_backlinks`, `get_outgoing_links` | The link graph around a note |
| `find_notes` | Notes by tag, property value or name |
| `list_tags`, `list_properties` | Tags and properties with counts, or one property's values |
| `list_folder` | A folder's files and folders |
| `resolve_link` | What a link as written points to |
| `get_active_note` | The note you have open and your selection |
| `rename_note` | Renames or moves a note and rewrites the links to it |
| `create_note`, `update_frontmatter` | A new note, or changed properties |

A search by the agent runs behind your own searches and never cancels one.

With "Allow web search and fetch" on, the agent can search the web and fetch pages. Fetching asks first, and "Always allow" covers one host until the conversation ends; Codex opens pages as part of a search. With "Allow shell commands" on, it can run commands in the vault folder; each command asks first.

## Permissions

Permission choices are saved on this computer, per vault, and a change applies to the running conversation at once: turning shell commands or web access off refuses the next such request. Codex and Grok search the web without asking, so turning web access off during one of their turns stops the turn, and the pane says so. One exception: a resumed Codex conversation keeps the vault tools it started with (see [Limits](#limits)). Nothing in the vault can change these choices, so a vault that arrives by sync or from someone else cannot grant the agent anything.

| Mode | Notes inside the vault | Commands and everything else |
| --- | --- | --- |
| Ask before changes (default) | Each edit asks | Asks |
| Edit without asking | Edits are allowed | Asks |
| Read only | Refused; the editing tools are not offered | Commands are not offered. Web search works and a fetch asks |

These always ask, in every mode that allows them:

- a file outside the vault, or a path that leads outside it through a symbolic link
- a file or folder whose name starts with a dot (`.git`, `.obsidian`, `.tessera`, `.gitignore`)
- `AGENTS.md` and `CLAUDE.md` in the vault's top folder, because the agent reads both as instructions
- text that adds a web address the file does not already contain, or that would load something from the web when the note is shown, such as a remote image; the approval shows those addresses first. An edit is judged by the file it produces, and in a note an image inside code, math or an HTML comment does not count until an edit takes it out. This covers plain links too, because an address can carry text out of the vault. An edit whose result cannot be worked out asks as well

An approval shows the command, or each file with the lines to be removed and added, up to 20,000 characters in all. "Always allow this command" remembers that exact command, and "Always allow" with a web host remembers that host, until the conversation ends or you change the provider, the permission mode, the excluded list or one of the switches for shell commands, the sandbox and web access.

### Excluded folders and notes

Settings, Agent lists folders and notes the agent may not read, search or change. While the list has an entry, only Claude Code starts. Folders locked with [encryption](ENCRYPTION.md) and encrypted notes are always excluded. An excluded folder or note stays excluded when you rename or move it in the app. If an excluded path no longer exists, for example after a rename outside the app, the agent refuses to start and names the entry until you update the list. A symbolic link that leads to an excluded path or out of the vault is excluded too, and so is the vault's `.trash` folder.

With Claude Code, three layers enforce the list: Tessera's own tools refuse and filter excluded paths, Claude Code gets deny rules for its file tools, and shell commands run in a sandbox that cannot read the excluded paths or write outside the vault. Without a sandbox, shell commands are not confined, so Tessera refuses to start the agent with shell commands allowed until you either install the sandbox tools or turn off "Sandbox shell commands". With the sandbox off, excluded folders are not protected from shell commands.

`rename_note` refuses to rename a note when that would rewrite a link inside an excluded note or move an attachment into or out of an excluded folder.

## Reviewing and reverting changes

Tessera records the vault's files before each message you send and again when the agent finishes. The transcript then shows the files that changed, with added and removed line counts.

- Select a file to open a diff between the file before the turn and the file as it is, including anything you typed since. Revert one hunk, or the whole file. F7 and Shift+F7 step between hunks when Source control is on. Reverting waits until the agent's turn has finished, and a file that became a symbolic link can only be reverted from the list.
- The arrow beside a file reverts it to how it was before the turn; "Revert all" does so for the files listed on that card. A file the agent created moves to the vault's `.trash` folder.
- The agent is told in your next message which files you reverted.

A hunk reverted in a note with unsaved edits goes through the editor, so your typing is kept.

Checkpoints live outside the vault, in the app's data folder, and never touch the vault's own Git repository. They leave out excluded folders and notes, `.trash`, files over 5 MiB, files that the vault's `.gitignore` ignores and nested Git repositories. A file that a turn moves into one of the last three groups still shows as changed. Checkpoints are kept for 30 days. Changing the excluded list, or renaming an excluded folder, discards the earlier checkpoints, so older turns can no longer be reviewed or reverted.

## Stopping

Stop, or Escape in the message box, asks the provider to end the turn. If it has not confirmed after 5 seconds, Tessera ends the process and its child processes. The next message continues the same conversation in a new process.

## Conversations

Each conversation is saved in two places:

- On this computer, so "History" in the pane can reopen and continue it. The last 100 are kept.
- As a note in the folder "Agent conversations" (Settings, Agent changes the folder or turns this off). The note holds your messages, the agent's answers and one line per tool call. Its properties link the notes the agent read and changed, so the conversation appears in those notes' backlinks. Edit the note freely: later turns are added below your text.

The provider's tool keeps its own record of a conversation, which it can remove after a while (Grok's is in the app's data folder). When that record is gone, a reopened conversation continues without the agent's memory of it, and the pane says so.

Opening a conversation note shows "Continue this conversation" in the pane when its history is on this computer.

## Answers

Answers render as Markdown with working links to notes. A link to a note the agent did not read in this conversation is marked, with a tooltip that says so.

Agent text is treated as untrusted. Answers never load images or other remote content, raw HTML shows as text, and math, diagrams, queries and plugin code blocks show as code. Conversation notes get the same treatment before they are written, for your messages as well as the agent's.

## Privacy

Your messages, the notes and tool results the agent reads and the commands it runs go to the service that the selected provider's tool uses. Tessera adds no telemetry.

## Limits

- Codex starts without its shell tool when shell commands are off or the mode is read-only, and without its tools for starting other agents. If a command runs without asking, or another agent thread appears, Tessera stops the turn and the next message starts a fresh Codex conversation.
- Before each Grok start, Tessera rewrites Grok's config and deletes everything in that vault's settings folder except saved conversation files up to 64 MiB each. Two windows on one vault share the folder, so starting Grok in the second can disrupt the first.
- Grok never reads `.trash`. If the vault is a Git repository that tracks files there, Grok can refuse commands such as `git diff` without a path.
- A Grok search whose folder or file pattern names a dot folder, `..`, braces or brackets always asks, and is refused in read-only mode.
- A resumed Codex conversation keeps the list of vault tools it started with. After a switch between Read only and another mode, the tools that write appear or disappear only in a new conversation. The app still refuses every change in Read only.
- A message of more than 16 MiB from the provider's tool cannot be read. Tessera then stops the process, and your next message continues the conversation.
- One conversation runs at a time per window.
- The model and effort apply to new conversations.
- A vault whose `.grok/config.toml` defines an MCP server named `tessera` leaves Grok without the vault tools.
- Excluded paths and the vault's folder name are passed to Claude Code as rules. An excluded path that contains one of `( ) [ ] { } * ? \` cannot be protected, and the agent then refuses to start and names the path.
- With sandboxed shell commands on, a vault whose folder path contains one of `* ? [ ] { }` cannot start the agent, because the sandbox would read the path as a pattern.
- Symbolic links are listed when a message is sent. A vault with more than 5,000 links or 200,000 files cannot be checked; the agent then refuses to start while anything is excluded or locked.
- A vault that contains a symbolic link to one of its own parent folders cannot start the agent while a path under that folder is excluded; the message names the link.
- `rename_note` saves open notes, checks which attachments would move and then renames. A note edited in that instant can change what moves; the tool then reports an error after the move.
- Hard links are not detected. A second name for an excluded file, outside the excluded folder, is readable.
- Changes under `.tessera` and to `.obsidian/workspace*.json` are not listed, because the app writes those files itself.
- Edits you make while a turn runs are listed with the agent's.
- Skills, hooks, MCP servers and settings from your own Claude Code setup are not loaded into Claude Code. [Providers](#providers) lists what Codex and Grok still load.
- Scheduled runs, several agents and running the agent on a remote vault's host are not built.
