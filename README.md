# FORGE Drive

FORGE brand. Owner and author: A.R.J. Version: 1.0.6. Repository: https://github.com/ARJ-CODEX/forgedrive

Linux disk and partition manager by A.R.J. A native desktop application
(AppImage and .deb) with an animated partition map, preview-first partition
operations, disk imaging and cloning, secure wipe, SMART health, mount
control, a sequential benchmark, a local audit log and report export.
Features that competing partition tools often charge for are free here.

## Highlights

- **Overview** — every real disk with model, size, transport, serial, media
  type and an animated partition map (system partitions in red, data in
  gold, unallocated hatched).
- **Partitions** — format as ext4, XFS, Btrfs, FAT32, exFAT or NTFS with a
  label; change labels; read-only filesystem check and supported repair;
  grow the last ext4 partition into free space; create a partition in
  free space; delete a partition; mount and unmount via `udisksctl`.
- **Images and cloning** — byte-for-byte partition image into
  `~/FORGEDriveImages` with a SHA-256 checksum file, restore an image onto a
  partition, and clone one partition directly onto another, with live
  progress. Cancellation is honoured before the privileged step
  starts; once a privileged operation has started it must finish.
- **Secure wipe** — overwrite every byte of a partition with zeros and
  flush to disk.
- **Drive health** — SMART status, temperature, power-on hours, cycles,
  NVMe wear and ATA attributes when `smartctl` is installed; an honest
  explanation when it is not.
- **Benchmark, history, report** — sequential write/read on a temporary
  home file (always deleted, page-cache caveat stated), a local audit log
  of every executed operation, and a JSON report export.

## Safety model

No shell anywhere: every tool is spawned with an argument array. Every
operation starts as a preview showing the exact command; destructive
operations also require typing the partition name. Previews are single-use,
expire after five minutes, and the device is re-validated against fresh
`lsblk` state immediately before running. System partitions, mounted
partitions and the system disk's partition table are never modified.
Privileged steps run through the standard polkit prompt (`pkexec`).
Missing filesystem tools disable only that filesystem; results are never
faked. Closing the window asks Stay / Exit first. Exit during a privileged
operation is queued: the app shows that it is waiting and closes only after
the operation finishes, because stopping an administrator tool mid-write
could corrupt a filesystem or leave a target partially written.

## Install

Download the AppImage or .deb from the official GitHub release, verify it
against `SHA256SUMS`, then run the AppImage or install the .deb. Builds are
unsigned. Optional system tools: `smartmontools` for SMART health,
`dosfstools`, `exfatprogs`, `ntfs-3g`, `xfsprogs` and `btrfs-progs` for the
matching filesystems. `parted` (for `partprobe`) is recommended so the
kernel partition table can be refreshed after create, delete and grow.

## Support and Pro

All features in this release are free. Pro cannot be bought yet, no
checkout is faked, and no feature is locked behind a placeholder. To
support A.R.J voluntarily, use the coffee icon in the app or the official
donate page (https://arj-donate.pages.dev). Never send payment to any
other page or address claiming to represent FORGE Drive or A.R.J.

## License

Proprietary A.R.J License — see `LICENSE`. Verified bug reporters may opt
in to be credited by name and GitHub profile as development contributors
(see `CONTRIBUTING.md`); A.R.J remains the owner.
