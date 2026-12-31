# Agent

The agent pane is a chat with [Claude Code](https://claude.com/claude-code) that works inside the vault. It runs in the macOS and Linux apps, for a vault folder on this computer. The web and mobile apps and remote vaults do not include it.

The feature is off by default. Turn it on under Settings, Features, then run "Agent: Open agent" from the command palette.

## Requirements

- The Claude Code command line tool, signed in. Tessera finds `claude` on the `PATH` of your login shell, then in `~/.local/bin`, `~/.claude/local`, `/opt/homebrew/bin` and `/usr/local/bin`. Settings, Agent takes another path. A program inside a vault folder is refused.
- Git, for reviewing and restoring changes. Without it the agent still works, and the pane says that changes cannot be listed.
- On Linux, `bubblewrap` and `socat` for sandboxed shell commands.

Tessera starts the tool with none of your Claude Code settings files, skills, hooks or MCP servers, and with only its own tools. Your sign-in is used as it is.

## What the agent can do

The agent reads notes with its file tools and with tools that Tessera serves from its own index:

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

With "Allow web search and fetch" on, the agent can search the web and fetch pages. Fetching asks first, and "allow for this conversation" covers one host. With "Allow shell commands" on, it can run commands in the vault folder; every command asks first.

## Permissions

Permission choices are saved on this computer, per vault, and a change applies to the running conversation at once: turning shell commands or web access off refuses the next such request. Nothing in the vault can change them, so a vault that arrives by sync or from someone else cannot grant the agent anything.

| Mode | Notes inside the vault | Commands and everything else |
| --- | --- | --- |
| Ask before changes (default) | Each edit asks | Asks |
| Accept edits | Edits are allowed | Asks |
| Read only | Refused; the editing tools are not offered | Commands are not offered. Web search works and a fetch asks |

These always ask, in every mode that allows them:

- a file outside the vault, or a path that leads outside it through a symbolic link
- a file or folder whose name starts with a dot (`.git`, `.obsidian`, `.tessera`, `.gitignore`)
- `AGENTS.md` and `CLAUDE.md` in the vault's top folder, because the agent reads both as instructions
- text that adds a web address the file does not already contain, or that would load something from the web when the note is shown, such as a remote image; the approval shows those addresses first. An edit is judged by the file it produces. This covers plain links too, because an address can carry text out of the vault. An edit whose result cannot be worked out asks as well

An approval shows the file and the first 2,000 characters of the text to be written, or the command. "Allow for this conversation" remembers one exact command or one web host until the conversation ends.

### Excluded folders and notes

Settings, Agent lists folders and notes the agent may not read, search or change. Folders locked with [encryption](ENCRYPTION.md) and encrypted notes are always excluded. An excluded folder or note stays excluded when you rename or move it in the app. If an excluded path no longer exists, for example after a rename outside the app, the agent refuses to start and names the entry until you update the list. A symbolic link that leads to an excluded path or out of the vault is excluded too, and so is the vault's `.trash` folder.

Three layers enforce the list: Tessera's own tools refuse and filter excluded paths, Claude Code gets deny rules for its file tools, and shell commands run in a sandbox that cannot read the excluded paths or write outside the vault. Without a sandbox, shell commands are not confined, so Tessera refuses to start the agent with shell commands allowed until you either install the sandbox tools or turn off "Sandbox shell commands". With the sandbox off, excluded folders are not protected from shell commands.

`rename_note` refuses to rename a note when that would rewrite a link inside an excluded note or move an attachment into or out of an excluded folder.

## Reviewing and restoring changes

Tessera records the vault's files before each message you send and again when the agent finishes. The transcript then shows the files that changed, with added and removed line counts.

- "Review" opens a diff between the file before the turn and the file as it is, including anything you typed since. Revert one hunk, or the whole file. F7 and Shift+F7 step between hunks when Source control is on. Reverting waits until the agent's turn has finished, and a file that became a symbolic link can only be restored from the list.
- "Restore" puts one file back; "Restore all" puts back the files listed on that card. A file the agent created moves to the vault's `.trash` folder.
- The agent is told in your next message which files you restored.

A hunk reverted in a note with unsaved edits goes through the editor, so your typing is kept.

Checkpoints live outside the vault, in the app's data folder, and never touch the vault's own Git repository. They leave out excluded folders and notes, `.trash`, files over 5 MiB, files that the vault's `.gitignore` ignores and nested Git repositories. A file that a turn moves into one of the last three groups still shows as changed. Checkpoints are kept for 30 days. Changing the excluded list, or renaming an excluded folder, discards the earlier checkpoints, so older turns can no longer be reviewed or restored.

## Stopping

Stop, or Escape in the message box, asks Claude Code to end the turn. If it has not confirmed after 5 seconds, Tessera ends the process and its child processes. The next message continues the same conversation in a new process.

## Conversations

Each conversation is saved in two places:

- On this computer, so "History" in the pane can reopen and continue it. The last 100 are kept.
- As a note in the folder "Agent conversations" (Settings, Agent changes the folder or turns this off). The note holds your messages, the agent's answers and one line per tool call. Its properties link the notes the agent read and changed, so the conversation appears in those notes' backlinks. Edit the note freely: later turns are added below your text.

Claude Code keeps its own record of a conversation for a limited time. When that record is gone, a reopened conversation continues without the agent's memory of it, and the pane says so.

Opening a conversation note shows "Continue this conversation" in the pane when its history is on this computer.

## Answers

Answers render as Markdown with working links to notes. A link to a note the agent did not read in this conversation is marked, with a tooltip that says so.

Agent text is treated as untrusted. Answers never load images or other remote content, raw HTML shows as text, and math, diagrams, queries and plugin code blocks show as code. Conversation notes get the same treatment before they are written, for your messages as well as the agent's.

## Privacy

Your messages, the notes and tool results the agent reads and the commands it runs go to the provider your Claude Code installation uses. Tessera adds no telemetry.

## Limits

- One conversation runs at a time per window.
- The model and effort apply to new conversations.
- Excluded paths and the vault's folder name are passed to Claude Code as rules. An excluded path that contains one of `( ) [ ] { } * ? \` cannot be protected, and the agent then refuses to start and names the path.
- With sandboxed shell commands on, a vault whose folder path contains one of `* ? [ ] { }` cannot start the agent, because the sandbox would read the path as a pattern.
- Symbolic links are listed when a message is sent. A vault with more than 5,000 links or 200,000 files cannot be checked; the agent then refuses to start while anything is excluded or locked.
- A vault that contains a symbolic link to one of its own parent folders cannot start the agent while a path under that folder is excluded; the message names the link.
- `rename_note` saves open notes, checks which attachments would move and then renames. A note edited in that instant can change what moves; the tool then reports an error after the move.
- Hard links are not detected. A second name for an excluded file, outside the excluded folder, is readable.
- Changes under `.tessera` and to `.obsidian/workspace*.json` are not listed, because the app writes those files itself.
- Edits you make while a turn runs are listed with the agent's.
- Skills, hooks, MCP servers and settings from your own Claude Code setup are not loaded.
- Scheduled runs, several agents and running the agent on a remote vault's host are not built.
