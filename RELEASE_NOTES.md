# FORGE Drive 1.0.2 — Release Notes

Release date: December 18, 2026
Owner and author: A.R.J

Safety-hardening update: exact-count secure wipe (no false failure at the
partition end), no timer-kill for filesystem format/check/repair/resize,
graceful timeouts and stall detection, synchronous busy lock against
concurrent destructive operations, single-instance lock, EFI/system
partition-type protection, stricter clone/create re-validation, kernel
grow verification before resize2fs, honest image flush errors, throttled
real-fraction progress, and IPC sender/navigation guards. See CHANGELOG.md
for details.

Assets: `FORGE-Drive-1.0.2-linux-x86_64.AppImage`,
`FORGE-Drive-1.0.2-linux-amd64.deb`, and `SHA256SUMS`. Builds are
**unsigned**; verify the checksums before running. File-backed disk-image
tests (mkfs, label, fsck, resize, clone, exact-count wipe) pass; real
partition-table operations on a physical Ubuntu desktop remain to be
verified on hardware.
