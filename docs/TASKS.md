# Tasks

Tessera treats every Markdown checkbox in the vault as a task. Dates, priorities, repeat rules and reminders live as fields on the task's own line, so the note stays the source of truth and other Markdown tools read the same file. The Tasks pane, the `tasks` code block, the editor chips and the reminder scheduler all read one index built from the metadata cache.

## Fields

A field is an emoji followed by a value, or an inline field in brackets. Tessera reads both forms on any line and writes the form chosen in Settings, Tasks, Field style. A line whose fields all use one form keeps that form when Tessera adds a field, whatever the setting says, so a line never mixes styles because of an edit.

| Field | Emoji form | Inline form |
| --- | --- | --- |
| Due | `📅 2026-12-24` (also `📆`, `🗓`) | `[due:: 2026-12-24]` |
| Scheduled | `⏳ 2026-12-24` (also `⌛`) | `[scheduled:: 2026-12-24]` |
| Starts | `🛫 2026-12-24` | `[start:: 2026-12-24]` |
| Created | `➕ 2026-12-24` | `[created:: 2026-12-24]` |
| Done | `✅ 2026-12-24` | `[completion:: 2026-12-24]` |
| Cancelled | `❌ 2026-12-24` | `[cancelled:: 2026-12-24]` |
| Priority | `🔺` highest, `⏫` high, `🔼` medium, `🔽` low, `⏬` lowest | `[priority:: high]` |
| Repeats | `🔁 every week on Monday` | `[repeat:: every week on Monday]` |
| Task id | `🆔 kiosk-spot` | `[id:: kiosk-spot]` |
| Waits for | `⛔ kiosk-spot` | `[dependsOn:: kiosk-spot]` |
| Reminder | `⏰ 09:00` or `⏰ 2026-12-24 09:00` | `[reminder:: 09:00]` |

The reminder field is Tessera's own. A time alone means that time on the task's due date, or its scheduled date when it has no due date. Tessera writes an emoji reminder before the other emoji fields, because tools that read emoji fields from the end of the line stop at text they do not know. It also reads the `(@2026-12-24 09:00)` form other reminder tools use, without writing it.

Field-like text is ignored inside inline code, wikilinks, Markdown links and images, bare URLs, HTML comments, inline math and tags, so `[[📅 2026-01-10 standup]]` stays a link. A trailing block id such as `^abc123` stays at the end of the line, and fields inside fenced code blocks are not tasks. A line longer than 4,000 characters is read only up to that point.

## Statuses

The character between the brackets is the status. Tessera knows these and treats any other character as an open task.

| Character | Name | Counts as |
| --- | --- | --- |
| space | To do | open |
| `/` | In progress | open |
| `x` | Done | closed |
| `-` | Cancelled | closed |
| `>` | Deferred | open |
| `!` | Important | open |
| `?` | Question | open |

Right-click a checkbox in live preview or in the pane to open the status menu. It draws real checkboxes, so a theme's custom status icons show in the menu too.

## Entering dates

On a task line, type `@` (Settings, Tasks, Date suggestions) and then a phrase. A list under the cursor offers the date as a due, scheduled or start date, with a reminder when the phrase has a time. Arrow keys move, Enter or Tab writes the field, Escape closes the list. Half-typed words complete: `@tom` offers tomorrow.

Phrases the suggestions and the date picker understand:

- days: `today`, `tomorrow`, `tmr`, `friday`, `this friday` (today counts), `next friday` (in next calendar week)
- spans: `in 3 days`, `in 2 weeks`, `in 1 month`, `3d`, `2w`, `next week`, `next month`, `next year`, `weekend`, `end of month`
- dates: `dec 24`, `24 dec`, `dec 24 2027`, `2026-12-24`; a date without a year is the next one to come, and `feb 29` waits for a leap year
- times: `at 9`, `9am`, `14:30`, `noon`, `morning` (9:00), `evening` (18:00), `tonight` (20:00)
- repeats: anything starting with `every`, `daily`, `weekly`, `monthly` or `yearly`
- priorities: `high`, `low`, `urgent`

The command "Tasks: set due date on current line" opens the date picker for the task under the cursor. The picker has the same phrase field, quick buttons, a month grid, a reminder time and a repeat menu. The palette also has "Tasks: set scheduled date on current line", "Tasks: set status of current task", "Tasks: cycle priority of current task", "Tasks: toggle done" and "Tasks: insert task list block".

In live preview each field shows as a small chip until the cursor enters the line, which shows the source as usual. Clicking a date, repeat or reminder chip opens the date picker; clicking a priority chip opens a priority menu. Chips are atomic, so the cursor steps over them with the arrow keys.

## Repeating tasks

Completing a task that has at least one field writes the done date on its line (Settings, Tasks, Add the done date). A plain checklist item with no field is left undated unless "Date plain checklist items too" is on.

Completing a repeating task from the pane, a `tasks` block, a notification, the editor, reading view or a rendered callout stamps the done date on the completed line and writes the next occurrence on a new line above it (Settings, Tasks, Next task goes). The new line has an open status, its dates moved by the same step, a new created date when the old line had one, and no block id. One undo in the editor removes both changes.

Rule grammar:

| Rule | Meaning |
| --- | --- |
| `every day`, `every 3 days`, `daily` | fixed step in days |
| `every week`, `every 2 weeks on Monday, Thursday` | weeks, optionally on given weekdays |
| `every weekday`, `every weekend` | Monday to Friday, or Saturday and Sunday |
| `every month`, `every month on the 15th`, `every month on the last day` | months, clamped to short months |
| `every month on the 2nd Tuesday`, `every month on the last Friday` | the nth weekday of the month (1st to 5th, or last) |
| `every year`, `every December 24`, `every year in March` | years |
| `... when done` | count from the completion date instead of the old date |
| `... until 2027-06-30` | no next occurrence after that date |

Intervals above 1,000 and rules Tessera does not understand produce no next line. The completion still happens and a notice names the rule. The next date for a fixed step comes from the due date, else the scheduled date, else the start date. A task with none of these gets a due date counted from today.

By default a late task's next date follows the schedule, so a weekly task completed three weeks late gets the next date in that schedule, which may still be past. Settings, Tasks, Skip past dates moves it to the first date after today instead. This mirrors the two habits users describe: catching up on each missed occurrence, or only caring about the next one.

Date arithmetic counts whole days from 1970, so daylight saving changes never shift a date, and month steps clamp to the last day of short months (January 31 plus one month is February 28 or 29). When a step has to clamp, the next line's rule names the day it came from: `every month` on January 31 becomes `every month on the 31st` on the February line, so March returns to the 31st, and `every year` on February 29 becomes `every year on February 29`, which lands on February 28 in common years and on the 29th in leap years. Every loop that note text controls has a hard bound; the tests run rules with huge intervals and dates in year 9999 and check that each call returns within a few milliseconds.

## The Tasks pane

The pane in the right sidebar has five views: Today (open tasks due or scheduled today or earlier, once started), Upcoming (the coming days, then later), Overdue, No date and All. Each tab shows its count. The filter field matches task text, file path and tags. View options group by date, note, folder, tag, priority or status, sort by date then priority, priority, note, text or created date, and show done tasks in the All view.

A row shows the checkbox, tinted by priority, the task text, a quiet line with the note name, repeat rule, reminder time, subtask progress and a "Blocked" mark, and the date on the right. A task is blocked while another open task carries the id it waits for. Subtasks sit indented under their parent.

Keys, with the list focused:

| Key | Action |
| --- | --- |
| ↑ ↓ or j k | move; Shift extends the selection |
| Enter | open the note at the task |
| Space or x | complete or reopen |
| t, m, w | due today, tomorrow, next week |
| d | date picker |
| s | status menu |
| 1 to 4 | priority high, medium, low, none |
| Backspace | clear the date |
| Mod-A, Escape | select all, clear the selection |

Cmd-click or Shift-click selects several rows and shows a bar with Done, Today, Tomorrow and a date picker. Dragging rows onto a day heading, the Today tab or the No date tab reschedules them. A task with only a scheduled date keeps that convention: moving it moves the scheduled date.

Toggling and rescheduling are optimistic. The pane updates at once from a patched copy of the index, then Tessera writes each note once with all its edits, bottom up, after checking that each line still holds the expected task. A line that moved by up to 50 lines is found again; a line that changed is skipped with a notice. A note open in an editor is changed through the editor, so unsaved typing stays and one undo reverts the edit. Any other note is written only if it still holds what was read, and a save in between makes Tessera read it again. Each line keeps its own line ending. Bulk Done completes open tasks and leaves done ones alone, and rescheduling moves a reminder that has its own date by the same number of days.

The date picker writes only what was changed in it. A reminder with its own date keeps that date when only its time changes, and a reminder in the `(@date time)` form becomes a reminder field when edited, since Tessera does not write that form.

## The `tasks` block

A fenced block with the language `tasks` lists matching tasks in place, in reading view and live preview. Each line is one instruction; all filters must match. `OR` between clauses on one line matches either. Lines that are not understood show under the block's title and are left out of the query.

```tasks
not done
due before in 8 days
path includes Projects
group by due
sort by priority
limit 20
```

Filters:

- status: `not done`, `done`, `cancelled`, `in progress`, `overdue`, `status is Deferred`
- shape: `is recurring`, `is blocked`, `is subtask`, `has reminder`, `no date`
- fields: `has due date`, `no scheduled date`, and so on for due, scheduled, start, created, done and cancelled
- dates: `due before tomorrow`, `scheduled on 2026-12-24`, `starts on or after this week`, `done in next 7 days`, `due in this month`; the date accepts any phrase from the date suggestions
- text: `path includes`, `file is`, `folder starts with`, `text does not include`, `description includes`
- tags and priority: `tags include #garden`, a bare `#garden`, `priority is high`, `priority is above low`
- scope: `in this note`, `in this folder`

Layout: `group by due|scheduled|file|folder|tag|priority|status|none`, `sort by due|scheduled|start|priority|file|text|status|created|done`, each with an optional `reverse`, and `limit N`. A block without `limit` shows its first 100 matches and a button for the next 100. Display instructions from other tools (`hide ...`, `short mode` and similar) are accepted and ignored, so an existing block still renders.

## Reminders

Reminders fire while Tessera is open. The desktop app shows a system notification through Electron, with Done and Snooze buttons on macOS; a browser shows a Notifications API notification. Clicking a notification opens the note at the task. Done completes the task only while it is still open and its reminder still falls at the notified time; for a task completed meanwhile, or a repeating task already moved to its next date, Done just clears the reminder. One check shows at most five notifications; any more become one summary notification and go to the missed list. If the system cannot show notifications, or the user blocked them, the reminder appears as an in-app notice.

Tessera asks for notification permission the first time a reminder is set, from the date picker, the suggestions or the "Remind about every due task" setting, and never at startup.

The web build's service worker is generated by Workbox and only caches the app. Showing a notification with the tab closed would need a push server or the Notification Triggers API, which no browser ships, so the settings tab says plainly that reminders fire while the app is open. Tessera sends nothing over the network for reminders.

The scheduler keeps no timer longer than 30 seconds and checks the wall clock again when the window regains focus or becomes visible. After sleep or a closed app, it compares the stored time of its last check with now: a reminder that came due in that gap within the last 10 minutes fires, an older one goes to the missed list. A small "N missed" entry appears in the status bar until the list is empty; each item can be opened, completed, snoozed for an hour or dismissed. If the clock moves backward, the window restarts at the new time. A snooze is dropped when its task is completed, deleted or loses its reminder. What has fired is stored per vault in local storage, keyed by the vault's registry id so two vaults with the same folder name stay apart, and a Web Lock keeps two windows on the same vault from showing the same reminder twice.

## Performance

The index reads the packed metadata the cache already keeps, so it adds no file reads and no second Markdown parse. The metadata parser records each task's parent line, which the index uses for subtasks. Views and blocks rerun their query when the index changes, debounced to 60 ms.

Measured in the unit suite on an in-memory vault of 10,000 notes with 50,000 tasks: metadata plus task index 271 ms, task index alone 74 ms, a typical block query 4.9 ms and the Today view 3.1 ms. Chips decorate only the visible lines and skip any line that fails a cheap pattern check before parsing.

The feature loads in the background after startup, following `docs/STARTUP_BUDGET.md`: the stub lists the commands by id and icon, and their names, the settings tab title and the description live in `src/features/featureText.ts`. Against main at the startup trim, the web entry grew by 143 bytes gzipped (101,786 to 101,929) and the desktop entry by 152 (102,568 to 102,720); the service worker precaches one more file (210).

## Design notes

The choices above come from reading how people use the Obsidian Tasks plugin, reminder plugins and dedicated task apps, and what they ask for in issues and forum threads.

- Plain text as the store. Users keep tasks in notes because they want them portable. Tessera reads the two field forms that already exist instead of a new syntax, and adds only the reminder field, which no common form covers with a time.
- Reminders without servers. The long forum thread on reminders in Obsidian asks above all for local notifications and no account. Reminder plugins fire only while the app runs, and the better ones list what was missed at the next launch. Tessera does the same and says so in the settings instead of implying background delivery.
- Repeats from every path. A common complaint about plugin setups is that toggling a repeating task from a query or from reading view does not create the next one. In Tessera those places all go through one completion function; table cells and embedded notes are the exceptions listed under Limits.
- Fixed versus completion-based repeats. Todoist separates `every` from `every!` and documents that rescheduling a recurring task can skip occurrences. Tessera's `when done` suffix gives the completion-based form, and Skip past dates answers the "only future dates" request for late tasks.
- Completed repeats pile up. Users install archiver plugins to move old instances away. Tessera writes the next occurrence above by default so the open task stays at the top of the list, and the views hide closed tasks unless asked.
- Startup cost. The Tasks plugin's first scan is a known cost in large vaults. Reusing the metadata cache keeps the index build in tens of milliseconds at 10,000 notes.
- Natural entry. Task apps that parse "tomorrow 9am" in the title are praised for it; Tessera keeps the parsed result visible as a field instead of hiding it, because the text is what other tools read.

Sources read: the Obsidian Tasks documentation (publish.obsidian.md/tasks, including the notifications page) and issue tracker on GitHub (obsidian-tasks-group/obsidian-tasks, issue 2364 among others); the Obsidian forum thread "Reminders / notifications in Obsidian" (forum.obsidian.md/t/8850); the obsidian-reminder, packrat, auto-tasks, tasknotes and recurring-task-archiver plugin pages on GitHub and community.obsidian.md; Todoist help articles on recurring dates and on completing recurring tasks; and comparisons of TickTick, Things and Todoist on Zapier, TechRepublic, G2, Capterra and The Sweet Setup.

## Limits

- Databases list one row per note, so tasks are not a database source; a `tasks` block covers lists of tasks inside notes.
- Tasks inside table cells toggle through the table editor and do not get done dates or next occurrences.
- Tasks toggled inside an embedded note write the plain status change.
- A reminder on a task in a note that is not indexed yet when it comes due fires if the index catches up within 10 minutes; later than that, it is skipped.
- Notification buttons appear only in the macOS desktop app. Elsewhere, clicking the notification opens the task.
- Reading view shows fields as plain text; chips appear only in live preview.
