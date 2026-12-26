# Changelog

## 1.0.6 — 2026-12-26

- A.R.J link icons updated: the GitHub, apps home (`arj-home.webp`), and
  coffee donate (`arj-donate.webp`) icons in the menu and footer use the
  current A.R.J artwork.

## 1.0.5 — 2026-12-19

- Guide view sparse-array crash fixed; 4Kn partition math corrected
  (lsblk START is always in 512-byte sectors); tool detection checks real
  label/check/repair binaries; mkfs.exfat no longer passes an invalid
  flag; image-create output draining is no longer truncated by a short
  exit grace period; clearing an XFS label uses the documented special
  value; exit during a read-only check waits for the root tool to end.
- Note: the 1.0.1 entry below claiming lsblk START is in logical sectors
  was superseded by the 4Kn correction above.

## 1.0.4 — 2026-12-19

Fourth supplementary-review hardening (verified findings):

- A timed-out or stalled privileged operation is never reported as
  stopped, and the busy lock is never released, until the administrator
  tool has actually exited; signals a root tool may refuse (EPERM) no
  longer orphan it behind a false "stopped" claim. `udevadm settle`
  self-limits to 30 seconds, inside the app timeout.
- SMART permission and USB-bridge errors from smartctl are shown honestly
  instead of a bare "SMART Unknown"; a FAILED health status remains real
  data, not an error.
- Report export and Open-images-folder failures are reported in the app
  instead of failing silently.
- The Exit dialog no longer contradicts itself: Exit waits for a running
  privileged operation and does not stop it. Choosing Exit shows waiting
  feedback, repeated close clicks re-show it, and no timer abandons a
  running root tool.
- After a failed operation, "Create a new preview" works again by making
  a fresh single-use preview (the consumed one is still never retried).
- Modals take focus, the background is inert, Tab cannot escape behind
  the dialog, and focus returns to the control that opened it.

## 1.0.3 — 2026-12-19

Third supplementary-review hardening (verified findings):

- Back law actually wired: the close guard is installed with the correct
  signature and applied to the window, and the renderer reports modal and
  running-operation state, so closing always asks Stay/Exit first.
- Cancel is honoured before any privileged tool spawns (including during
  the image dialog and checksum hashing). Once a privileged operation has
  started it cannot be stopped safely — killing pkexec would orphan the
  root tool mid-repair — so cancel is refused honestly and Exit waits for
  completion instead of killing the operation.
- TOCTOU narrowed: the device is re-validated immediately before spawn,
  filesystem UUID, disk model and disk size join the identity check, and
  image restore streams from the already-hashed open file handle instead
  of re-opening by path.
- Create, delete and grow all refresh the kernel partition table
  (partprobe, udevadm settle) and verify the new layout in the kernel
  view; a failed refresh is reported, never silently ignored, and the
  filesystem is not resized on an unrefreshed table.
- Every IPC handler validates its sender, previews show follow-up steps,
  a consumed single-use preview cannot be retried, and report/checksum
  files are written without following pre-planted symlinks.

## 1.0.2 — 2026-12-18

Second supplementary-review hardening (verified findings):

- Secure wipe writes an exact byte count, so a complete wipe no longer
  reports a false ENOSPC failure at the partition end.
- Filesystem format/check/repair and resize run without a timer kill
  (SIGKILL mid-repair can corrupt); timed operations stop gracefully with
  SIGTERM first. Streaming operations stop only after 10 minutes with no
  byte progress. Cancel is honoured between steps and never reported as
  success.
- The busy lock is taken synchronously before any await, so two destructive
  operations can never run at once; read-only queries no longer steal the
  cancel target. Only one app instance can run.
- Unmounted EFI/BIOS-boot/Microsoft-Reserved partitions are system and
  untouchable; labels cannot start with a dash; clone targets and create
  disks are re-validated for filesystem, start, read-only and whole-disk
  state; grow proves the kernel sees the larger partition before resize2fs.
- Image final-flush errors delete the partial image and fail honestly;
  progress IPC is throttled and the bar shows a real fraction; IPC senders
  are validated and navigation/window-open are denied; audit log rotates.

## 1.0.1 — 2026-12-18

Safety hardening after supplementary review (verified findings):

- lsblk START is in logical sectors, not bytes: partition offsets, free
  gaps and the partition map are now correct on 512e and 4Kn disks.
- Nested encrypted/LVM/RAID volumes: a partition whose child volume is
  mounted (including root) is now treated as system/in-use and refused.
- Device identity re-validation: disk serial, partition UUID, start offset
  and full layout fingerprint must match the preview before execution.
- Create partition requires an existing partition table, typed disk-name
  confirmation, and an explicit MiB-aligned start sector.
- Grow settles the kernel partition table (partprobe, udevadm settle)
  before resize2fs.
- Filesystem minimum/maximum sizes enforced before mkfs.
- SMART no longer escalates via pkexec silently and only accepts listed
  disks. Image restore re-validates the device after the file dialog and
  verifies a .sha256 sidecar when present. Image creation checks free
  space, applies stream backpressure, and deletes partial images.

## 1.0.0 — 2026-12-18

First release of FORGE Drive (FORGE brand, owner A.R.J).

- Animated partition map overview for every real disk (model, size,
  transport, serial, HDD/SSD, removable, system and read-only badges).
- Preview-first partition operations with exact command display, typed
  confirmation for destructive work, single-use expiring plan tokens and
  fresh re-validation before execution: format (ext4, XFS, Btrfs, FAT32,
  exFAT, NTFS), label, filesystem check and supported repair, grow last
  ext4/Btrfs partition into free space, create and delete partitions on
  non-system disks, mount/unmount via udisksctl.
- Byte-for-byte partition images with SHA-256 checksum files, image
  restore, partition-to-partition cloning and zero-fill secure wipe, all
  with progress and process-group cancellation.
- SMART health via smartctl when installed, with honest unavailable state.
- Sequential benchmark on a temporary home file, local audit log, JSON
  report export, complete in-app guide and GUIDE.md.
- Safety: no shell, argument-array spawns only, pkexec for privileged
  steps, system/mounted partitions and the system disk partition table are
  never modified, Stay/Exit close law, reduced-motion support.
- Honest limits: real governor-style hardware paths (actual format, wipe,
  clone and partition-table writes on a physical Ubuntu desktop) are not
  yet verified on real hardware; logic, guards and plans are covered by
  unit and adversarial tests and the UI by real-Chromium checks. Desktop
  builds are unsigned.
