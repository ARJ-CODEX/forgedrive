# FORGE Drive 1.0.6 — Release Notes

Release date: December 26, 2026
Owner and author: A.R.J

A.R.J link icons updated: the GitHub, apps home, and coffee donate icons in the menu and footer use the current A.R.J artwork. To support A.R.J voluntarily, use the coffee icon in the app or the official donate page: https://arj-donate.pages.dev. The free version is complete.

Assets: `FORGE-Drive-1.0.6-linux-x86_64.AppImage`,
`FORGE-Drive-1.0.6-linux-amd64.deb`, and `SHA256SUMS`. Builds are
**unsigned**; verify the checksums before running.

---

# FORGE Drive 1.0.5 — Release Notes

Release date: December 19, 2026
Owner and author: A.R.J

Correctness and safety update: the Guide view no longer crashes,
partition offsets are correct on 4Kn disks (lsblk START is always in
512-byte sectors), tool detection checks the real label/check/repair
binaries, exFAT formatting no longer passes an invalid flag,
image-create output is fully drained before completion is reported,
clearing an XFS label uses the documented special value, and Exit
during a read-only check waits for the administrator tool to end.
See CHANGELOG.md for details.

Assets: `FORGE-Drive-1.0.5-linux-x86_64.AppImage`,
`FORGE-Drive-1.0.5-linux-amd64.deb`, and `SHA256SUMS`. Builds are
**unsigned**; verify the checksums before running.
