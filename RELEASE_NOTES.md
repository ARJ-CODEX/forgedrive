# FORGE Drive 1.0.3 — Release Notes

Release date: December 19, 2026
Owner and author: A.R.J

Safety-hardening update: Stay/Exit close guard wired and state-aware,
cancel honoured before privileged work starts and refused honestly once
it is running (no orphaned root tools), final device re-validation
immediately before execution with stronger identity checks, image restore
streamed from the verified file handle, and kernel partition-table
refresh (partprobe/udevadm) with layout verification after create, delete
and grow. See CHANGELOG.md for details.

Assets: `FORGE-Drive-1.0.3-linux-x86_64.AppImage`,
`FORGE-Drive-1.0.3-linux-amd64.deb`, and `SHA256SUMS`. Builds are
**unsigned**; verify the checksums before running.
