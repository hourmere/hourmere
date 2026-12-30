# Time preferences

Open **Personal settings → Profile** to choose **Time format** and **First day of the week**.
The settings are saved with your user profile and follow you across devices and team
spaces in the signed-in app. On a fresh page load, the signed-in app reads your
profile before displaying your times and calendars.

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

In Booking activity, the week-start setting moves the week separators in the
charts. Daily totals are still grouped by calendar date in the report's time zone.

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

## Regression acceptance

Browser cases ran in desktop and mobile Chrome against the Hourmere server and
disposable PostgreSQL databases. The REST and notification cases exercised the
server with test data and captured mail.

| Flow | Settings and cases | Verified result |
| --- | --- | --- |
| Public booking | Automatic, English, personal and team links | Slots load and submit to the booking API. Confirmation renders a 12-hour time and shows the selected time zone. The month grid opens on Sunday, and Home and End focus the first and last dates of the week. |
| Attendee link | Automatic, English | The private link opens booking management and is removed from the address bar. The original start matches the confirmation. Rescheduling creates a successor, and cancellation updates its state. |
| Visitor display | Host saved 24-hour and Saturday settings. Visitor tried Automatic, 12-hour and 24-hour clocks and Sunday, Saturday and Monday weeks. | The signed-in host's public page starts with the visitor's defaults and makes no private profile or session reads. Visitor choices control slot labels and calendar keyboard movement, persist on reload, and also apply to attendee management and rescheduling. |
| DST slot picker | Automatic in `en`, `zh-CN` and `de`, New York spring and fall transitions | March 14, 2027 skips the missing hour. November 7, 2027 shows both repeated times with offset or zone labels. Column order follows each selected language. |
| Signed-in booking list and detail | Automatic, 12-hour and 24-hour clocks, English | Both pages render the chosen clock and retain the original booking start. The host reschedule calendar uses the saved Saturday start. |
| Availability and date overrides | Automatic and all explicit clocks and week starts, English | Automatic keeps Monday-first weekly hours. The explicit week day moves the first row. Weekly and past-override summaries follow the clock choice. Saving an override through midnight preserves `24:00` in storage. |
| Booking activity | Automatic and all explicit week starts, English report in `Europe/Berlin` | Each chart moves its week markers. March 28–30, 2026 retains daily creation counts of 1, 2 and 1 across the DST change. |
| Email and ICS | Server notification tests in English, Simplified Chinese and German | Localized mail and calendar invites pass. In the English booking and reschedule test, the email keeps its 12-hour range and ICS keeps the correct UTC `DTSTART` and `DTEND` after the host switches to 24-hour time and a Saturday start. |
| Legacy REST profile | OpenAPI and authenticated GET/PUT using only `handle`, `timeZone` and `locale` in the write | The OpenAPI write still requires the original three fields. The legacy write succeeds, and GET returns the original fields with the saved preferences preserved. |
