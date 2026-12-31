# Agent

The agent pane is a chat with a coding agent that works inside the vault: [Claude Code](https://claude.com/claude-code), Codex or Grok. Several agents can work at once, each with its own provider. It runs in the macOS and Linux apps, for a vault folder on this computer. The web and mobile apps and remote vaults do not include it.

The feature is off by default. Turn it on under Settings, Features, then run "Agent: Open agent" from the command palette.

## Location

One agent is docked in a sidebar, the right one unless Settings, Agent, Location or the commands "Agent: Move to left sidebar" and "Agent: Move to right sidebar" say otherwise. Any number of others can be in tabs. "Agent: Open agent" shows the docked one.

- "Agent: New agent in a tab" starts another agent.
- "Agent: Move this conversation to a tab" moves the docked agent to a tab and docks a new one in its place.
- "Agent: Move this conversation to the sidebar" docks the agent of a tab. If the docked one has a conversation or text you typed, the two trade places; otherwise the tab closes.

The More menu of the docked agent and the menu of an agent's tab offer the same. A move keeps the conversation, a running turn, the text you typed and the scroll position.

The sidebar gives way when the window becomes too narrow for it and its notes, and gets its width back with the room. Its side is saved on this computer, per vault, because the best place depends on the size of the screen. A second window on the same vault keeps its own until it is reloaded. After a restart, each agent tab and the docked agent reopen their last conversation.

A note or link opened from an agent tab opens in the tab you used last, or beside the agent when there is none, and reviews of changes open there too. While an agent tab has the focus, "the note I have open" means the note in the tab you used last. Splitting an agent tab starts a new conversation with the same provider.

## Several agents at once

Each agent has its own conversation, provider and remembered approvals. Stopping or closing one leaves the others alone. A dot on the tab shows that its agent is working or, in another color, that it waits for your approval; the docked agent shows the number of approvals on its icon. In a very narrow pane, letters stand for the provider: C for Claude Code, Cx for Codex, CxA for Codex with an API key and G for Grok. Closing a tab whose agent is working asks first, and the conversation stays in the history. A conversation is open in one place at a time: choosing it again in the history shows that place.

The permission mode, the switches for shell commands, the sandbox and web access and the excluded list apply to every agent of the vault.

All agents work on the same files. When two turns overlap, the list of changes of each can hold edits of the other, and the pane says so under it. Changes can be reverted once no agent of the window is working, which includes one you just closed until its process has ended. While files are being reverted, no message can be sent.

A window runs at most six agent processes. A process stays for up to 10 minutes after its last turn and counts until then, unless its tab is closed.

## Requirements

- The command line tool of the [provider](#providers) you choose, signed in. Tessera looks for it on the `PATH` of your login shell and then in the usual install folders. Settings, Agent takes another path. A program inside a vault folder is refused.
- Git, for reviewing and reverting changes. Without it the agent still works, and the pane says that changes cannot be listed.
- On Linux, `bubblewrap` and `socat` for Claude Code's sandboxed shell commands.

Tessera starts Claude Code with none of your Claude Code settings files, skills, hooks or MCP servers, and with only its own tools. Your sign-in is used as it is.

## Providers

Each agent has a menu below its conversation that chooses the provider. A new agent starts with the provider chosen last, which Settings, Agent shows as the default provider and lists the main facts about. At first that is Claude Code. A provider that is not installed cannot be chosen in the menu, which says why.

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

- All four are kept out of [excluded and locked folders](#excluded-folders-and-notes) when they read, search or change files. Shell commands are kept out only for Claude Code with "Sandbox shell commands" on.
- A shell command you approve for Codex runs outside a sandbox. Grok's commands run under `--sandbox workspace`, which confines writes to the vault, Grok's settings folder and the temporary folders. The "Sandbox shell commands" setting applies to Claude Code only.
- Codex reads files with shell commands. With shell commands off, it reads through the vault tools only.
- With web access on, web searches by Codex and Grok run without asking, as Claude Code's do. A search by Codex can also open pages.
- In read-only mode Codex keeps its editing tool, and the app refuses each change.
- A denial ends Grok's turn.
- A resumed Grok conversation keeps its first system prompt, so later changes to the vault's `AGENTS.md` or `CLAUDE.md` do not reach it.

Choosing another provider applies to the next message: a running turn ends with the provider it started with. Inside a conversation it starts a fresh session of the new provider, which does not have the earlier messages, and forgets the approvals remembered for the conversation. Settings, Agent keeps a model and a path to the program for each provider. A new model applies from the next conversation.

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

Permission choices are saved on this computer, per vault, and a change applies to every running conversation at once: turning shell commands or web access off refuses the next such request. Turning shell commands off or choosing the read-only mode also ends the process of an agent that could run them, at once or after its turn, and the next message continues the conversation in another process. Codex and Grok search the web without asking, so turning web access off during their turns stops those turns, and the pane says so. A change of the excluded list or of the locked folders does the same to Claude Code and Grok, which get rules for these when they start; the next message continues the conversation in a process with the new rules. One exception: a resumed Codex conversation keeps the vault tools it started with (see [Limits](#limits)). Nothing in the vault can change these choices, so a vault that arrives by sync or from someone else cannot grant the agent anything.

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

An approval shows the command, or each file with the lines to be removed and added, up to 20,000 characters in all. "Always allow this command" remembers that exact command, and "Always allow" with a web host remembers that host (commands of Codex and Grok are never remembered), until the conversation ends or you change the provider, the permission mode, the excluded list or one of the switches for shell commands, the sandbox and web access.

### Excluded folders and notes

Settings, Agent lists folders and notes the agent may not read, search or change. Folders locked with [encryption](ENCRYPTION.md) and encrypted notes are always excluded. An excluded folder or note stays excluded when you rename or move it in the app. If an excluded path no longer exists, for example after a rename outside the app, the agent refuses to start and names the entry until you update the list. A symbolic link that leads to an excluded path or out of the vault is excluded too, and so is the vault's `.trash` folder.

For every provider, Tessera's own tools refuse and filter excluded paths, and the app refuses each read, search or change of a file whose path, or whose real path behind a symbolic link, is excluded. That covers a search whose file pattern leads into an excluded folder, and deleting or moving a folder that holds an excluded one. The providers differ in the rest:

| Provider | Files | Shell commands |
| --- | --- | --- |
| Claude Code | Also gets deny rules for its file tools | Run in a sandbox that cannot read the excluded paths or write outside the vault |
| Codex, Codex (API key) | With shell commands off it reads only through Tessera's tools | Not kept out |
| Grok | Also gets deny rules for reads, searches and edits, which cover encrypted notes, keys and lock files too. A search that starts above an excluded folder asks with a warning | Not kept out |

These rules hold for shell commands that are not kept out, also in a vault without exclusions, because it can still have encrypted notes and a trash:

- Every command asks, and "Always allow this command" is not offered. The approval says "This command is not kept out of protected folders and files."
- A command that names an excluded path is refused, whether the path is relative, absolute or in another letter case, or starts from another folder. A command that names an encrypted note or a lock file is refused as well.
- A command with the name of an excluded folder or note as a whole part of any path is refused, wherever that path leads, if the name has at least three characters. So with `Private` excluded, a command on `/elsewhere/Private` is refused too.
- While anything is excluded or locked, a command that is too long or complex to check is refused, for example one of more than 20,000 characters.

A command can hide the path it reads, for example in a variable, a wildcard or a script. If you approve such a command, Codex or Grok can read an excluded folder with it, which is why each one asks. Turn off "Allow shell commands" to rule that out.

Claude Code's commands follow the same rules while "Sandbox shell commands" is off. On a computer without a sandbox, Tessera refuses to start Claude Code with shell commands allowed until you either install the sandbox tools or turn that switch off.

When the app refuses a change because of an excluded path, the conversation keeps only the paths of the call. The text of the change is neither shown nor saved, because it can quote the file. Codex itself can already have read that file only through a command you approved: with shell commands off it has no tool that reads files outside Tessera's own, and with them on the limit above applies.

`rename_note` refuses to rename a note when that would rewrite a link inside an excluded note or move an attachment into or out of an excluded folder.

## Reviewing and reverting changes

Tessera records the vault's files before each message you send and again when the agent finishes. The transcript then shows the files that changed, with added and removed line counts.

- Select a file to open a diff between the file before the turn and the file as it is, including anything you typed since. Revert one hunk, or the whole file. F7 and Shift+F7 step between hunks when Source control is on. Reverting waits until every agent's turn has finished, and a file that became a symbolic link can only be reverted from the list.
- The arrow beside a file reverts it to how it was before the turn; "Revert all" does so for the files listed on that card. A file the agent created moves to the vault's `.trash` folder.
- The agent is told in your next message which files you reverted.

A hunk reverted in a note with unsaved edits goes through the editor, so your typing is kept.

Checkpoints live outside the vault, in the app's data folder, and never touch the vault's own Git repository. They leave out excluded folders and notes, `.trash`, files over 5 MiB, files that the vault's `.gitignore` ignores and nested Git repositories. A file that a turn moves into one of the last three groups still shows as changed. Checkpoints are kept for 30 days. Changing the excluded list, or renaming an excluded folder, discards the earlier checkpoints, so older turns can no longer be reviewed or reverted.

## Stopping

Stop, or Escape in the message box, asks the provider to end the turn. If it has not confirmed after 5 seconds, Tessera ends the process and its child processes. The next message continues the same conversation in a new process.

## Conversations

Each conversation is saved in two places:

- On this computer, so "History" can reopen and continue it. The last 100 are kept.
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
- Before each Grok start, Tessera rewrites Grok's config and deletes everything in that vault's settings folder except saved conversation files up to 64 MiB each. All Grok agents of a vault share that folder, so it is left as it is while one of them runs. A second one then starts only if Grok's config is unchanged and neither it nor a running one may use shell commands, whose sandbox lets them write to the folder. So with "Allow shell commands" on, one Grok agent runs per vault. Otherwise the pane says why it does not start. After you turn the switch off, a second one can start as soon as the first has finished its turn. Another copy of the app does not see these agents.
- Grok never reads `.trash`. If the vault is a Git repository that tracks files there, Grok can refuse commands such as `git diff` without a path.
- A Grok search whose folder or file pattern names a dot folder, `..`, braces or brackets always asks, and is refused in read-only mode. So does a list of everything in the vault folder. A search for `*.md`, say, or a list of one folder runs like any other read.
- A resumed Codex conversation keeps the list of vault tools it started with. After a switch between Read only and another mode, the tools that write appear or disappear only in a new conversation. The app still refuses every change in Read only.
- A message of more than 16 MiB from the provider's tool cannot be read. Tessera then stops the process, and your next message continues the conversation.
- An agent in another window on the same vault is not counted when changes are marked as possibly made by another agent.
- The model and effort apply to new conversations.
- A vault whose `.grok/config.toml` defines an MCP server named `tessera` leaves Grok without the vault tools.
- Excluded paths are passed to Claude Code and Grok as rules, for Claude Code with the vault's folder name. An excluded path that contains one of `( ) [ ] { } * ? \`, or for Grok a `$`, cannot be protected, and the agent then refuses to start and names the path. Grok also refuses to start when the rules together are too long, at several thousand excluded paths and links.
- With sandboxed shell commands on, a vault whose folder path contains one of `* ? [ ] { }` cannot start the agent, because the sandbox would read the path as a pattern.
- Symbolic links are listed when a message is sent. A vault with more than 5,000 links or 200,000 files cannot be checked; the agent then refuses to start while anything is excluded or locked.
- A vault that contains a symbolic link to one of its own parent folders cannot start the agent while a path under that folder is excluded; the message names the link.
- `rename_note` saves open notes, checks which attachments would move and then renames. A note edited in that instant can change what moves; the tool then reports an error after the move.
- Hard links are not detected. A second name for an excluded file, outside the excluded folder, is readable.
- A conversation note that the app saves while another agent works is not listed among that agent's changes, even if the agent changed it too.
- Changes under `.tessera` and to `.obsidian/workspace*.json` are not listed, because the app writes those files itself.
- Edits you make while a turn runs are listed with the agent's.
- Skills, hooks, MCP servers and settings from your own Claude Code setup are not loaded into Claude Code. [Providers](#providers) lists what Codex and Grok still load.
- Scheduled runs and running the agent on a remote vault's host are not built.
