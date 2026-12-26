# FORGE Drive — User Guide

Owner and author: A.R.J. Version: 1.0.6. Repository: https://github.com/ARJ-CODEX/forgedrive

## What FORGE Drive does

FORGE Drive manages Linux disks and partitions: format, label, filesystem check and repair, grow a partition into free space, create and delete partitions, clone a partition, create and restore byte-for-byte disk images with SHA-256 checksums, securely wipe a partition, mount and unmount removable media, read SMART health, and benchmark sequential speed. Features that competing tools often charge for are free here.

## Safety model

Every operation starts as a preview showing the exact command that will run. Destructive operations (format, wipe, delete, restore, clone, repair and create) also require typing the partition or disk name, for example sda1. Previews are single-use and expire after five minutes, and the device is re-checked against fresh state immediately before anything runs. System partitions and mounted partitions can never be modified, and the partition table of the system disk is never changed. Privileged steps run through the standard polkit administrator prompt (pkexec); no shell is used anywhere.

## Before you start

Back up important data before formatting, deleting, wiping, cloning, restoring or growing. Unmount a partition before operating on it; the app refuses mounted and system partitions. Make sure the tools for your filesystem are installed (for example dosfstools for FAT32, exfatprogs for exFAT, ntfs-3g for NTFS, xfsprogs for XFS, btrfs-progs for Btrfs); FORGE Drive tells you honestly when a tool is missing and changes nothing.

## Formatting and labels

Choose a partition, pick a filesystem (ext4, XFS, Btrfs, FAT32, exFAT or NTFS) and an optional label, then review the preview. Label length limits differ per filesystem and are enforced before anything runs. Changing only the label never touches your files.

## Check and repair

A filesystem check is read-only. Repair is offered only where the filesystem tool supports a safe automatic mode (ext4, XFS, FAT32); for Btrfs, exFAT and NTFS only the read-only check is offered. The partition must be unmounted.

## Create, delete and grow partitions

On a non-system disk you can create a Linux partition in free space, delete an unmounted partition, and grow the last ext4 partition into the free space after it (the filesystem is grown to match). Partitions are never moved.

## Images and cloning

Create image writes a byte-for-byte copy of a partition into your FORGEDriveImages folder plus a .sha256 checksum file. Restore image overwrites a partition with a chosen image; the image must not be larger than the target. Clone copies one partition directly onto another of equal or larger size. Progress is shown. An operation can be cancelled before its privileged step starts; once a privileged operation (including repair, restore, clone and wipe) has started, it cannot be stopped safely and must be allowed to finish, because killing the administrator tool could corrupt the filesystem or leave the target partially written. Choosing Exit during such an operation queues the exit: the app shows that it is waiting and closes only after the operation finishes.

## Secure wipe

Wipe overwrites every byte of the partition with zeros and flushes to disk. It destroys all data permanently and can take a long time on large partitions.

## Mount, health and benchmark

Mount and unmount use udisksctl with your normal desktop permissions. SMART health needs smartmontools (smartctl); without it the app says so instead of guessing. Permission and USB-bridge SMART errors are shown as reported by smartctl instead of a bare Unknown. The benchmark writes and reads a temporary 256 MiB file in your home folder and deletes it afterwards; reads may come from the page cache, so treat the numbers as a rough guide.

## Audit log and report

Every executed operation is recorded in a local audit log (History view). Export report writes a JSON file with your disks, partitions and audit history to your home folder. Nothing leaves your computer; the app works fully offline.

## Support and Pro

All features in this release are free. Pro cannot be bought yet, no checkout is faked, and no feature is locked behind a placeholder. To support A.R.J voluntarily, tap the coffee icon in the menu or footer — it opens the official donate page (arj-donate.pages.dev). Never send payment to any other page or address claiming to represent FORGE Drive or A.R.J.

## Troubleshooting

If an operation is refused, read the message: mounted and system partitions, missing tools, expired previews and changed devices are the common causes. If the administrator prompt does not appear, check that polkit is running in your desktop session. If SMART data is unavailable for a USB drive, the bridge may not pass SMART commands; this is a hardware limit, not an app error. Verified bug reporters may opt in to be credited by name and GitHub profile as development contributors; A.R.J remains the owner.

The `parted` package provides `partprobe`, recommended so the kernel partition table can be refreshed after create, delete and grow.
