# FORGE Drive 1.0.4 — Release Notes

Release date: December 19, 2026
Owner and author: A.R.J

Safety-hardening update: timed-out or stalled privileged operations are
never claimed stopped before the administrator tool actually exits, SMART
permission/USB errors are shown honestly, report export and folder-open
failures are reported, the Exit dialog consistently waits instead of
stopping privileged work with visible waiting feedback, a failed preview
can be recreated fresh, and modals trap focus with an inert background.
See CHANGELOG.md for details.

Assets: `FORGE-Drive-1.0.4-linux-x86_64.AppImage`,
`FORGE-Drive-1.0.4-linux-amd64.deb`, and `SHA256SUMS`. Builds are
**unsigned**; verify the checksums before running.
