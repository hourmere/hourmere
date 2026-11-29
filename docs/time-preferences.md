# Time preferences

Open **Settings → Profile** to choose **Time format** and **First day of the week**.
The settings are saved with your user profile and follow you across devices and team
spaces in the signed-in app.

| Setting | Values | Automatic behavior |
| --- | --- | --- |
| Time format (`clock`) | `auto`, `12h`, `24h` | Use the app's existing locale conventions. |
| First day of the week (`weekStart`) | `auto`, `monday`, `sunday`, `saturday` | Start calendar weeks on the locale's usual first day. |

Both settings default to `auto` for new and existing profiles. The clock choice
changes how times are written, and the week-start choice changes the order of
calendar columns and where Home and End move within a week. The calendar still
selects the same dates. In Automatic mode, the weekly-hours editor keeps its
Monday-first order. Booking instants, time zones, availability rules, and
notification formatting continue to use their own settings.

## Public booking pages

Public booking and rescheduling pages start from the visitor's browser and
selected language, including when a signed-in host opens their own public URL.
Visitors can use **Time display** to choose a time format and week start. Those
choices are stored locally on that browser when local storage is available.
Private routing continuations keep display changes in memory for that visit.
Event types and public booking data do not carry the host's time preferences.

## REST, MCP, and CLI

`GET /api/v1/profile`, MCP `get_profile`, and CLI `profile` return `clock` and
`weekStart` with the caller's profile. To update them, use `PUT /api/v1/profile`,
MCP `update_profile`, or CLI `update-profile` with the existing profile fields
(`handle`, `timeZone`, `locale`) and the display choices to change. REST accepts
the caller's browser session or an API key with `full` scope. The CLI uses a
`full` key and MCP also supports authorized OAuth grants. Omitting a display
choice preserves it on an existing profile and uses `auto` on creation. Send
`auto` explicitly to restore automatic formatting.
