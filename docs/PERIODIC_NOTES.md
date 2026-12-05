# Periodic notes and the calendar

Tessera keeps one note per day, week, month, quarter and year, and the calendar pane in the right sidebar opens them. Settings, Periodic notes holds the options; the settings tab id is `daily-notes`, the same as before weekly and other notes existed, so existing daily note settings keep working.

## Settings

Each period has its own switch, folder, file name format and template. Daily notes keep their folder, format and template in `dailyNotes`; the other periods and every period's on/off switch live in `periodicNotes`. Week start, week numbers and the create confirmation live under `data.calendar`, where the earlier calendar stored its week start and week numbers.

| Period | Default format | Example name |
| --- | --- | --- |
| Daily | `YYYY-MM-DD` | `2026-12-04` |
| Weekly | `gggg-[W]ww` | `2026-W49` |
| Monthly | `YYYY-MM` | `2026-12` |
| Quarterly | `YYYY-[Q]Q` | `2026-Q4` |
| Yearly | `YYYY` | `2026` |

Changing a folder or a format never renames or moves files. It only changes where Tessera looks for notes and where it creates new ones. The settings tab says so and counts the notes the current settings match, so a format change that orphans notes shows up as a drop in that count. The calendar applies a folder, format or week start change once typing pauses for a quarter second, so a format typed key by key costs one pass over the vault.

With daily notes off, the ribbon button, the commands and "Open daily note on startup" create nothing; the button and commands show a notice that says where to turn them on.

## Formats

Formats use the dayjs tokens daily notes always used: `YYYY`, `YY`, `Q`, `M`, `MM`, `MMM`, `MMMM`, `D`, `DD`, `Do`, `d`, `dd`, `ddd`, `dddd`, `W`, `WW`, `GGGG`, `w`, `ww`, `wo` and `gggg`. Text in `[brackets]` is literal and `/` makes folders. Month and weekday names in file names are English, as before, so a change of system language never hides notes.

- `W`, `WW` and `GGGG` count ISO 8601 weeks, which start on Monday.
- `w`, `ww` and `gggg` count weeks from the "Week starts on" setting. With Monday they equal the ISO tokens.
- `YYYY` is the calendar year. Around January 1 it differs from the week-year: 2027-01-01 is in ISO week 53 of 2026. Pair week numbers with `gggg` or `GGGG`.

The format field checks each keystroke. It formats every period around the new years from 2018 to 2034 and every day of 2028, then reads each name back. A format is saved only when every name is unique, reads back as the same period and contains no character a file name cannot hold. The row shows the current period's path or the reason the format was not saved, for example "Use gggg for the year with ww". Daily formats saved earlier that contain time tokens such as `HH` keep working through dayjs.

## Weeks

"Week starts on" offers Monday (ISO 8601), Sunday, Saturday and follow locale. Monday weeks follow ISO 8601: week 1 is the week with the year's first Thursday. Sunday and Saturday weeks count the week that holds January 1 as week 1, the convention where those starts are common. Follow locale takes the first day from `Intl.Locale` for the app's locale (the document language, else the system's) and numbers Monday weeks as ISO weeks; other first days count from January 1. The calendar's first column, its week numbers, the `w` tokens and weekly note names all use this one rule.

## Commands

| Command | Behavior |
| --- | --- |
| Daily notes: Open today's, yesterday's or tomorrow's daily note | Opens the note, creating it from the template when missing |
| Daily notes: Open previous or next daily note | Opens the nearest existing daily note before or after the active one (or today) |
| Weekly, Monthly, Quarterly or Yearly notes: Open this period's note | Opens or creates the current period's note |
| Weekly, Monthly, Quarterly or Yearly notes: Open previous or next note | Opens the nearest existing note of that period |

Every command id starts with `daily-notes:`; the new ones are `daily-notes:open-this-week`, `daily-notes:open-previous-week`, `daily-notes:open-next-week` and the same for `month`, `quarter` and `year`. A command for a period that is off shows a notice that says where to turn it on.

## Templates

A new note gets its period's template with these variables filled in:

- `{{title}}`: the note's name.
- `{{date}}` and `{{date:FORMAT}}`: the period's first day. Without a format, the Templates date format.
- `{{start:FORMAT}}` and `{{end:FORMAT}}`: the first and last day of the period.
- `{{monday:FORMAT}}` through `{{sunday:FORMAT}}`: a day of the period's week, for a weekly note that links its days.
- `{{previous}}` and `{{next}}`: the vault paths of the neighboring period notes without `.md`, such as `Journal/Weekly/2026-W49`, for links such as `[[{{previous}}]]`. A full path keeps the link unambiguous when another note has the same name.
- `{{time}}` and `{{time:FORMAT}}`: the time of creation.

## The calendar pane

The pane shows six rows of the month. Week numbers are off by default; Settings > Periodic notes > Show week numbers enables the week column. Saved preferences keep their value. Today has a filled marker, the day of the note open in the editor has a ring and days outside the month are muted. A dot marks a day with a daily note and grows a little at 100 and 500 words. Week numbers, the month title and the year and quarter chips under it carry the same dot when their note exists.

- A click on a day opens its daily note; a click on a muted day of the month before or after also moves the grid to that month. When the note is missing it is created at once and an Undo button appears under the grid for ten seconds; Undo deletes the note only if it is unchanged, counting edits the editor has not saved yet; otherwise it keeps the note and says so. With "Ask before creating a note" on, Tessera asks first instead.
- A click on a week number opens the weekly note; the month title, year chip and quarter chip open those notes. Cmd or Ctrl click opens in a new tab.
- The arrows beside the title change the month, the chevron after the title opens a month and year picker, and Today returns to the current month.
- Under the grid, the selected day shows its daily note with its word count, the note's open tasks and up to eight notes created or last edited that day, with "Show all" for up to 60.

The grid is one tab stop. Arrow keys move by day and week, Left and Right also pass through the week numbers, Page Up and Page Down change the month (with Shift, the year), Home and End go to the ends of the week and Enter opens the note. Cells are `gridcell` and `rowheader` elements whose labels give the full date, "today", whether a note exists and whether it is open.

The pane follows note creates, renames and deletes, settings changes and the change of day at midnight, also after the computer sleeps. In Mosaic with folder colors on, the dots take the color of the daily notes folder. The pane uses tabular figures in every theme. In a sidebar narrower than 220 px the weekday names shrink to one letter and the numbers get smaller, so the grid fits the sidebar's 180 px minimum.

## Speed

An index of periodic notes and of notes by creation and edit day is built in one pass over the vault's in-memory file list when the pane or a command first needs it, then updated from vault events. Saves while typing touch it only when a note's edit day changes. On a 10,000-note vault in Chromium the pane painted its dots 288 ms after it was revealed, including loading its code, with no task longer than 50 ms (`tests/e2e/periodic_calendar.spec.ts`, tagged `@perf`).

## Known limits

- "Created" comes from the file system. In the browser build, files have no creation time, so a note appears only on its last edit day.
- A note's last edit day is the only edit day Tessera knows; earlier edits leave no trace.
