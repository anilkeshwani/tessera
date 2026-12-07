# Tasks

The Tasks pane lists every Markdown task list item in the vault and sorts it by due date. Open it from the right sidebar or with the command "Tasks: open pane".

## What counts as a task

A list item whose marker is followed by a one-character box: `- [ ] text`, `* [x] text`, `1. [/] text`. The character in the box is the status. `x`, `X` and `-` (cancelled) count as done; any other character counts as open. Tasks inside fenced code blocks are ignored.

The pane reads tasks from the metadata index, which already records each task's status, text and line. Dates are parsed from the task text when the pane needs them, so the index cache format is unchanged.

## Dates

Two plain-text conventions are recognized:

| Meaning | Emoji form | Inline field form |
| --- | --- | --- |
| Due | `📅 2026-12-31` | `[due:: 2026-12-31]` |
| Scheduled | `⏳ 2026-12-31` | `[scheduled:: 2026-12-31]` |
| Start | `🛫 2026-12-31` | `[start:: 2026-12-31]` |
| Done | `✅ 2026-12-31` | `[completion:: 2026-12-31]` |

Inline fields may also use round brackets. Dates must be real calendar dates in `YYYY-MM-DD` form; `2026-02-30` is ignored.

## Sections

Tasks are grouped by the due date, or the scheduled date when there is no due date, against today's date in the local time zone:

- Overdue: before today
- Today
- Upcoming: the next seven days
- Later: more than seven days ahead
- No date
- Done: collapsed by default

Each section header shows its count and collapses on click. The group control switches to one section per file. The filter box matches task text and file path.

## Editing from the pane

- Clicking a task opens its note at the task's line.
- The checkbox toggles the task in the file. With "Add done date" checked in the pane toolbar, completing a task appends `✅` and today's date, and reopening it removes that date. The choice is stored in the vault settings under `data.tasks.stampDone`.
- The date field on a row sets or clears the due date. Only that line is rewritten, and an existing date keeps its convention; a task without one gets the emoji form.

Edits go through the vault file API, so the index and the pane update on their own.

## Commands

- Tasks: open pane
- Tasks: set due date on current line: opens the date picker at the cursor when the cursor is on a task line.
- Tasks: toggle done: toggles the task on the cursor's line.

## Not built

- Recurrence (`🔁 every week`)
- Reminders and notifications
- A `task:` search operator
- Showing the parent heading in the pane (the parser records it, but the pane reads tasks from the index, which does not)
