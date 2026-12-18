# FORGE Drive lessons (2026-12-18)

- DiskForge already covers storage analysis, duplicates, cleanup and
  benchmark; FORGE Drive is deliberately the partition/drive-operations
  sibling (format, clone, image, wipe, grow, create/delete) so the two apps
  stay distinct instead of duplicating each other.
- Every destructive path is plan-first: core.buildPlan returns exact argv,
  the main process stores it behind a 128-bit single-use expiring token,
  and core.revalidate re-checks size/filesystem/mount state against fresh
  lsblk output before pkexec runs. Typed partition-name confirmation is
  required for format, wipe, delete, restore, clone and repair.
- System partitions, mounted partitions and the system disk's partition
  table are refused in core guards, not just hidden in the UI.
- Image create streams pkexec dd stdout to a user-owned file with SHA-256
  computed in flight; restore streams the chosen file to dd stdin after a
  size check. No root-owned output files, no shell.
- Icon: standard icon transparent outside the glossy black frame with
  artwork inset; maskable icon opaque full-bleed. Pixel assertions cover
  corner alpha, no-white and maskable opacity. Icon must be shown to the
  owner before publishing (release gate).
- Honest limits: format/wipe/clone/partition-table writes and SMART on
  real hardware, and a real Ubuntu desktop session (polkit prompt), are
  untested. Verified: unit/adversarial plan tests, real-Chromium UI render
  with zero horizontal overflow at 880px, asar contents match source,
  Xvfb GUI smoke launch, AppImage/deb built unsigned with checksums.
