'use strict';
// FORGE Drive core by A.R.J. Pure logic: device parsing, safety guards and
// exact operation plans. No shell strings are ever built; every plan is an
// argument array executed by the main process after preview and confirm.

const SYSTEM_MOUNTS = ['/', '/boot', '/boot/efi', '/efi', '/usr', '/var', '/etc', '/home'];
// Partition types that are system structures even when unmounted: EFI System,
// BIOS boot and Microsoft Reserved (GPT GUIDs, lower-case) and MBR 0xef.
const SYSTEM_PART_TYPES = new Set([
  'c12a7328-f81f-11d2-ba4b-00a0c93ec93b',
  '21686148-6449-6e6f-744e-656564454649',
  'e3c9e316-0b5c-4db8-817d-f92df00215ae',
  'de94bba4-06d1-4d40-a16a-bfd50179d6ac', // Windows Recovery
  '0657fd6d-a4ab-43c4-84e5-0933c84b4f4f', // Linux swap
  'e6d6d379-f507-44c2-a23c-238f2a3df928', // Linux LVM
  'a19d880f-05fc-4d3b-a006-743f0f84911e', // Linux RAID
  '0xef', 'ef', '0x82', '82', '0x8e', '8e', '0xfd', 'fd', '0x27', '27',
]);
const FILESYSTEMS = {
  ext4:  { label: 'ext4',  mkfs: 'mkfs.ext4',  labelTool: ['e2label'], labelMax: 16, check: ['fsck.ext4', '-fn'], repair: ['fsck.ext4', '-fy'] },
  xfs:   { label: 'XFS',   mkfs: 'mkfs.xfs',   labelTool: ['xfs_admin', '-L'], labelMax: 12, check: ['xfs_repair', '-n'], repair: ['xfs_repair'] },
  btrfs: { label: 'Btrfs', mkfs: 'mkfs.btrfs', labelTool: ['btrfs', 'filesystem', 'label'], labelMax: 256, check: ['btrfs', 'check', '--readonly'], repair: null },
  vfat:  { label: 'FAT32', mkfs: 'mkfs.vfat',  labelTool: ['fatlabel'], labelMax: 11, check: ['fsck.vfat', '-n'], repair: ['fsck.vfat', '-a'] },
  exfat: { label: 'exFAT', mkfs: 'mkfs.exfat', labelTool: ['exfatlabel'], labelMax: 15, check: ['fsck.exfat', '-n'], repair: null },
  ntfs:  { label: 'NTFS',  mkfs: 'mkfs.ntfs',  labelTool: ['ntfslabel'], labelMax: 32, check: ['ntfsfix', '-n'], repair: null },
};

function human(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return 'Unknown';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let v = n, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return (i === 0 ? String(Math.round(v)) : v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2)) + ' ' + units[i];
}

function descendantInfo(node) {
  const mounts = []; let inUse = false;
  for (const child of (Array.isArray(node.children) ? node.children : [])) {
    if (!child) continue;
    mounts.push(...cleanMounts(child));
    inUse = true; // any descendant block device (crypt/lvm/raid1/dm/logical…) means in use
    const sub = descendantInfo(child);
    mounts.push(...sub.mounts); inUse = inUse || sub.inUse;
  }
  return { mounts, inUse };
}
function cleanMounts(node) {
  const raw = Array.isArray(node.mountpoints) ? node.mountpoints : (node.mountpoint ? [node.mountpoint] : []);
  return raw.filter(m => typeof m === 'string' && m.length > 0);
}

// Flatten lsblk -J output into disks with partitions. Loop/rom devices are
// dropped: FORGE Drive manages real disks and their partitions only.
function parseDevices(json) {
  const list = (json && Array.isArray(json.blockdevices)) ? json.blockdevices : [];
  const disks = [];
  for (const node of list) {
    if (!node || node.type !== 'disk' || !/^\/dev\/[a-zA-Z0-9]+$/.test(node.path || '')) continue;
    const partitions = [];
    const flat = [];
    const collect = (n, logical = false) => { for (const c of (Array.isArray(n.children) ? n.children : [])) {
      if (!c) continue;
      if (c.type === 'part') flat.push({ node: c, logical });
      collect(c, logical || (c.type === 'part' &&
        (Array.isArray(c.children) ? c.children : []).some(x => x && x.type === 'part'))); } };
    collect(node);
    for (const { node: child, logical } of flat) {
      if (!child || child.type !== 'part' || !/^\/dev\/[a-zA-Z0-9]+$/.test(child.path || '')) continue;
      const mounts = cleanMounts(child);
      const desc = descendantInfo(child);
      const allMounts = [...mounts, ...desc.mounts];
      const sectorSize = [512,1024,2048,4096].includes(Number(child['log-sec'])) ? Number(child['log-sec'])
        : ([512,1024,2048,4096].includes(Number(node['log-sec'])) ? Number(node['log-sec']) : 512);
      partitions.push({
        name: child.name, path: child.path, size: Number(child.size) || 0,
        // lsblk START is always in 512-byte sectors (kernel sysfs start),
        // even on 4Kn disks whose logical sector is 4096 (Qwen blocker).
        start: (Number(child.start) || 0) * 512, sectorSize,
        fstype: child.fstype || null,
        label: child.label || '', uuid: child.uuid || '', partUuid: child.partuuid || '',
        mounts, mounted: mounts.length > 0, partType: child.parttype || '',
        inUse: desc.inUse || desc.mounts.length > 0,
        // MBR extended container: its logical children are listed separately;
        // renderers must not double-count its bytes (Qwen minor).
        extended: (Array.isArray(child.children) ? child.children : []).some(c => c && c.type === 'part'),
        logical,
        readOnly: [true,1,'1'].includes(child.ro),
        system: allMounts.some(m => SYSTEM_MOUNTS.includes(m) || m === '[SWAP]') ||
          SYSTEM_PART_TYPES.has(String(child.parttype || '').toLowerCase()),
        diskSystem: allMounts.some(m => SYSTEM_MOUNTS.includes(m)) ||
          ['c12a7328-f81f-11d2-ba4b-00a0c93ec93b','21686148-6449-6e6f-744e-656564454649',
           'e3c9e316-0b5c-4db8-817d-f92df00215ae','de94bba4-06d1-4d40-a16a-bfd50179d6ac',
           '0xef','ef','0x27','27'].includes(String(child.parttype || '').toLowerCase()),
      });
    }
    partitions.sort((a, b) => a.start - b.start);
    const mounts = cleanMounts(node);
    disks.push({
      name: node.name, path: node.path, size: Number(node.size) || 0,
      model: (node.model || '').trim(), serial: (node.serial || '').trim(),
      transport: node.tran || '', removable: [true,1,'1'].includes(node.rm), readOnly: [true,1,'1'].includes(node.ro),
      rotational: [true,1,'1'].includes(node.rota), fstype: node.fstype || null,
      label: node.label || '', mounts, partitions,
      pttype: node.pttype || null, ptuuid: node.ptuuid || '', wwn: node.wwn || '',
      sectorSize: [512,1024,2048,4096].includes(Number(node['log-sec'])) ? Number(node['log-sec']) : 512,
      sectorSizeKnown: [512,1024,2048,4096].includes(Number(node['log-sec'])),
      system: partitions.some(p => p.diskSystem) || mounts.some(m => SYSTEM_MOUNTS.includes(m)),
    });
  }
  return disks;
}

function findPartition(disks, devicePath) {
  for (const disk of disks) {
    const part = disk.partitions.find(p => p.path === devicePath);
    if (part) return { disk, part };
  }
  return null;
}
function findDisk(disks, devicePath) { return disks.find(d => d.path === devicePath) || null; }
function layoutOf(disk) {
  return disk.partitions.map(p => [p.path,p.start,p.size,p.partUuid||''].join(':')).join('|');
}
function identityOf(disk, part) {
  return { size: part.size, fstype: part.fstype, diskPath: disk.path, start: part.start,
    partUuid: part.partUuid || '', uuid: part.uuid || '',
    serial: disk.serial || '', model: disk.model || '', diskSize: disk.size,
    ptuuid: disk.ptuuid || '', wwn: disk.wwn || '' };
}

// Free gaps on a disk from partition starts/sizes (bytes). First MiB and the
// trailing backup-GPT area are reserved.
function freeGaps(disk) {
  const MiB = 1024 * 1024;
  const gaps = [];
  let cursor = MiB;
  const align = v => Math.ceil(v / MiB) * MiB;
  for (const p of [...disk.partitions].sort((a,b)=>a.start-b.start)) {
    const end = align(cursor);
    if (p.start > end + MiB) gaps.push({ start: end, size: Math.floor((p.start-end)/MiB)*MiB });
    cursor = Math.max(cursor, p.start + p.size);
  }
  const tail = disk.size - MiB;
  const start = align(cursor);
  if (tail > start + MiB) gaps.push({ start, size: Math.floor((tail-start)/MiB)*MiB });
  return gaps;
}

function validateLabel(label, fstype) {
  const spec = FILESYSTEMS[fstype];
  if (!spec) return { ok: false, error: 'Unsupported filesystem: ' + fstype };
  const value = String(label == null ? '' : label).trim();
  const shown = fstype === 'vfat' ? value.toUpperCase() : value;
  // exFAT/NTFS labels are UTF-16 (limit in characters); the rest are bytes.
  const utf16 = fstype === 'exfat' || fstype === 'ntfs';
  const len = utf16 ? shown.length : new TextEncoder().encode(shown).length;
  if (len > spec.labelMax) return { ok: false, error: `Label is limited to ${spec.labelMax} ${utf16 ? 'characters' : 'bytes'} for ${spec.label}.` };
  if (/[\u0000-\u001f\u007f/\\]/.test(value)) return { ok: false, error: 'Label contains characters that are not allowed.' };
  if (value.startsWith('-')) return { ok: false, error: 'Label cannot start with a dash.' };
  if (fstype === 'vfat' && /[*?.,;:+=<>[\]|]/.test(value)) return { ok: false, error: 'FAT32 labels cannot contain * ? . , ; : + = < > [ ] |' };
  return { ok: true, value };
}

// Guard shared by every destructive partition operation. Returns an error
// string or null. System partitions and mounted partitions are untouchable.
function destructiveGuard(disks, devicePath) {
  const found = findPartition(disks, devicePath);
  if (!found) return 'Partition not found. Refresh and try again.';
  const { disk, part } = found;
  if (disk.mounts.length || disk.fstype) return 'This disk holds a whole-disk filesystem or is mounted as a whole disk.';
  if (disk.readOnly || part.readOnly) return 'This disk or partition is read-only.';
  if (part.system) return 'This is a system partition. FORGE Drive never modifies system partitions.';
  if (part.mounted) return 'This partition is mounted at ' + part.mounts.join(', ') + '. Unmount it first.';
  if (part.inUse) return 'This partition is in use by an encrypted, LVM or RAID volume. Close that volume first.';
  return null;
}

function mkfsArgs(fstype, label, devicePath) {
  const v = validateLabel(label, fstype);
  if (!v.ok) return v;
  const L = v.value;
  switch (fstype) {
    case 'ext4': return { ok: true, argv: ['mkfs.ext4', '-F', ...(L ? ['-L', L] : []), devicePath] };
    case 'xfs': return { ok: true, argv: ['mkfs.xfs', '-f', ...(L ? ['-L', L] : []), devicePath] };
    case 'btrfs': return { ok: true, argv: ['mkfs.btrfs', '-f', ...(L ? ['-L', L] : []), devicePath] };
    case 'vfat': return { ok: true, argv: ['mkfs.vfat', '-F', '32', ...(L ? ['-n', L.toUpperCase()] : []), devicePath] };
    case 'exfat': return { ok: true, argv: ['mkfs.exfat', ...(L ? ['-L', L] : []), devicePath] }; // exfatprogs has no -F
    case 'ntfs': return { ok: true, argv: ['mkfs.ntfs', '-Q', '-F', ...(L ? ['-L', L] : []), devicePath] };
    default: return { ok: false, error: 'Unsupported filesystem.' };
  }
}

// Build an operation plan. kind: format|label|check|repair|wipe|delete|
// create|grow|image-create|image-restore|clone|mount|unmount
// opts carries kind-specific fields. The plan is data only; the main process
// re-validates against fresh device state before executing.
function buildPlan(disks, kind, devicePath, opts = {}) {
  const destructive = ['format', 'wipe', 'delete', 'image-restore', 'clone'].includes(kind);
  if (kind === 'create') {
    const disk = findDisk(disks, devicePath);
    if (!disk) return { ok: false, error: 'Disk not found. Refresh and try again.' };
    if (disk.readOnly) return { ok: false, error: 'This disk is read-only.' };
    if (disk.system) return { ok: false, error: 'FORGE Drive does not change the partition table of the system disk.' };
    if (!disk.pttype) return { ok: false, error: 'This disk has no partition table. FORGE Drive will not create one over existing data.' };
    if (disk.fstype || disk.mounts.length) return { ok: false, error: 'This disk holds a whole-disk filesystem or is mounted.' };
    if (disk.partitions.some(p => !p.extended && (p.mounted || p.inUse))) return { ok: false, error: 'Unmount every partition on this disk first; changing the partition table while a partition is in use leaves the kernel view stale.' };
    if (!disk.sectorSizeKnown) return { ok: false, error: 'The logical sector size of this disk is unknown, so a new partition cannot be placed safely.' };
    if (['dos', 'msdos'].includes(String(disk.pttype).toLowerCase()) &&
        disk.partitions.filter(p => !p.logical).length >= 4 &&
        !disk.partitions.some(p => p.extended))
      return { ok: false, error: 'This MBR disk already has four primary partitions and no extended partition, so no new partition can be added.' };
    if (String(disk.pttype).toLowerCase() === 'gpt' && disk.partitions.length >= 128)
      return { ok: false, error: 'This GPT disk already has 128 partitions.' };
    const gaps = freeGaps(disk);
    const sizeGiB = Number(opts.sizeGiB);
    if (!Number.isFinite(sizeGiB) || sizeGiB <= 0) return { ok: false, error: 'Enter a size in GiB greater than zero.' };
    const bytes = Math.round(sizeGiB * 1024 ** 3 / (1024 * 1024)) * 1024 * 1024; // exact MiB: title, stdin and verify agree
    if (bytes < 16 * 1024 * 1024) return { ok: false, error: 'Enter a size of at least 16 MiB.' };
    const gap = gaps.find(g => g.size >= bytes);
    if (!gap) return { ok: false, error: 'No free gap of ' + human(bytes) + ' on this disk.' };
    return { ok: true, plan: { kind, devicePath, destructive: true, typed: disk.name, sizeBytes: bytes,
      title: `Create ${human(bytes)} partition on ${disk.path}`,
      detail: `A new Linux partition of ${human(bytes)} will be added in the free space of ${disk.path}. Existing partitions are not moved or resized.`,
      argv: ['sfdisk', '--append', disk.path],
      thenSteps: [['partprobe', disk.path], ['udevadm', 'settle', '--timeout=30']],
      verifyAfter: { type: 'partition-created', diskPath: disk.path, count: disk.partitions.length,
        start: gap.start, size: bytes },
      stdin: `${Math.floor(gap.start / disk.sectorSize)},${Math.floor(bytes / disk.sectorSize)},L\n`,
      expect: { diskSize: disk.size, serial: disk.serial, model: disk.model,
        ptuuid: disk.ptuuid || '', wwn: disk.wwn || '',
        layout: layoutOf(disk) } } };
  }
  if (kind === 'mount' || kind === 'unmount') {
    const found = findPartition(disks, devicePath);
    if (!found) return { ok: false, error: 'Partition not found. Refresh and try again.' };
    if (kind === 'mount' && found.part.mounted) return { ok: false, error: 'Already mounted.' };
    if (kind === 'mount' && found.part.inUse) return { ok: false, error: 'This partition holds an encrypted, LVM or RAID volume; mount the unlocked volume instead.' };
    if (kind === 'mount' && !found.part.fstype) return { ok: false, error: 'This partition has no filesystem to mount.' };
    if (kind === 'unmount' && !found.part.mounted) return { ok: false, error: 'Not mounted.' };
    if (found.part.system) return { ok: false, error: 'System partitions are never mounted or unmounted here.' };
    return { ok: true, plan: { kind, devicePath, destructive: false, typed: null,
      title: (kind === 'mount' ? 'Mount ' : 'Unmount ') + devicePath,
      detail: 'Handled by udisksctl with your normal desktop permissions.',
      argv: ['udisksctl', kind, '-b', devicePath], privileged: false,
      expect: identityOf(found.disk, found.part) } };
  }
  const guard = destructiveGuard(disks, devicePath);
  if (guard) return { ok: false, error: guard };
  const { disk, part } = findPartition(disks, devicePath);
  const expect = identityOf(disk, part);
  const typed = destructive ? part.name : null;
  const base = { kind, devicePath, destructive, typed, expect, fstype: part.fstype || opts.fstype || null };
  switch (kind) {
    case 'format': {
      const minMB = { ext4: 16, xfs: 300, btrfs: 256, vfat: 36, exfat: 16, ntfs: 16 }[opts.fstype];
      if (minMB && part.size < minMB * 1024 * 1024)
        return { ok: false, error: FILESYSTEMS[opts.fstype].label + ' needs at least ' + minMB + ' MiB.' };
      if (opts.fstype === 'vfat' && part.size > 2 * 1024 ** 4)
        return { ok: false, error: 'FAT32 cannot be used above 2 TiB; choose exFAT or NTFS.' };
      const built = mkfsArgs(opts.fstype, opts.label, devicePath);
      if (!built.ok) return built;
      return { ok: true, plan: { ...base,
        title: `Format ${devicePath} as ${FILESYSTEMS[opts.fstype].label}`,
        detail: `All data on ${devicePath} (${human(part.size)}) will be permanently erased and a new ${FILESYSTEMS[opts.fstype].label} filesystem created. This cannot be undone.`,
        argv: built.argv } };
    }
    case 'label': {
      if (!part.fstype || !FILESYSTEMS[part.fstype]) return { ok: false, error: 'No supported filesystem on this partition.' };
      const v = validateLabel(opts.label, part.fstype);
      if (!v.ok) return v;
      const tool = FILESYSTEMS[part.fstype].labelTool;
      const value = part.fstype === 'vfat' ? v.value.toUpperCase() : v.value;
      // xfs_admin takes -L <label> <device>; the others take <device> <label>.
      // Clearing an XFS label uses the special '--' value (xfs_admin(8));
      // an empty string is not accepted (Qwen M2).
      const labelArgv = part.fstype === 'xfs' ? [...tool, value || '--', devicePath] : [...tool, devicePath, value];
      return { ok: true, plan: { ...base, destructive: false, typed: null,
        title: `Set label of ${devicePath} to “${value || '(none)'}”`,
        detail: 'Only the filesystem label changes. Files are not touched.',
        argv: labelArgv, expectLabel: part.label || '' } };
    }
    case 'check': case 'repair': {
      if (!part.fstype || !FILESYSTEMS[part.fstype]) return { ok: false, error: 'No supported filesystem on this partition.' };
      const spec = FILESYSTEMS[part.fstype];
      const argv = kind === 'check' ? spec.check : spec.repair;
      if (!argv) return { ok: false, error: `Automatic repair is not offered for ${spec.label}; run a read-only check instead.` };
      return { ok: true, plan: { ...base, destructive: kind === 'repair', typed: kind === 'repair' ? part.name : null,
        title: (kind === 'check' ? 'Check filesystem on ' : 'Repair filesystem on ') + devicePath,
        detail: kind === 'check' ? (part.fstype === 'ntfs'
          ? 'Basic NTFS consistency probe (ntfsfix --no-action). Nothing is written; this is not a full Windows chkdsk and a pass does not prove the volume is clean.'
          : 'Read-only check. Nothing is written.') :
          'The repair tool may modify filesystem metadata to fix errors. Back up important data first.',
        argv: [...argv, devicePath] } };
    }
    case 'wipe': {
      return { ok: true, plan: { ...base,
        title: `Securely wipe ${devicePath}`,
        detail: `Every byte of ${devicePath} (${human(part.size)}) will be overwritten with zeros. All data is permanently destroyed. This can take a long time on large partitions.`,
        // Exact byte count: without it dd hits ENOSPC at the partition end
        // and a complete wipe is reported as failure (Qwen C3).
        argv: ['dd', 'if=/dev/zero', 'of=' + devicePath, 'bs=4M',
          'count=' + part.size, 'iflag=count_bytes', 'status=progress', 'conv=fsync'],
        stream: 'wipe' } };
    }
    case 'delete': {
      if (disk.system) return { ok: false, error: 'FORGE Drive does not change the partition table of the system disk.' };
      if (disk.partitions.some(p => !p.extended && (p.mounted || p.inUse))) return { ok: false, error: 'Unmount every partition on this disk first; changing the partition table while a partition is in use leaves the kernel view stale.' };
        const num = partNumber(part.name);
      if (!num) return { ok: false, error: 'Could not determine the partition number.' };
      return { ok: true, plan: { ...base,
        title: `Delete partition ${devicePath}`,
        detail: `Partition ${devicePath} (${human(part.size)}) will be removed from the partition table of ${disk.path}. Its data becomes inaccessible. Other partitions are not moved.`,
        argv: ['sfdisk', '--delete', disk.path, String(num)],
        thenSteps: [['partprobe', disk.path], ['udevadm', 'settle', '--timeout=30']],
        verifyAfter: { type: 'partition-deleted', diskPath: disk.path, count: disk.partitions.length, partUuid: part.partUuid || '' },
        expect: { ...expect, layout: layoutOf(disk) } } };
    }
    case 'grow': {
      if (disk.system) return { ok: false, error: 'FORGE Drive does not change the partition table of the system disk.' };
      if (disk.partitions.some(p => !p.extended && (p.mounted || p.inUse))) return { ok: false, error: 'Unmount every partition on this disk first; changing the partition table while a partition is in use leaves the kernel view stale.' };
      const sorted = disk.partitions.filter(p => !p.extended);
      if (sorted[sorted.length - 1].path !== devicePath) return { ok: false, error: 'Only the last partition on a disk can grow into free space.' };
      const gaps = freeGaps(disk).filter(g => g.start >= part.start + part.size - 1024 * 1024);
      if (!gaps.length) return { ok: false, error: 'No free space after this partition.' };
      if (part.fstype !== 'ext4') return { ok: false, error: 'Grow is offered for ext4 filesystems (resize2fs works unmounted).' };
      const num = partNumber(part.name);
      if (!num) return { ok: false, error: 'Could not determine the partition number.' };
      const fsArgv = ['resize2fs', devicePath];
      return { ok: true, plan: { ...base, destructive: true, typed: part.name,
        title: `Grow ${devicePath} into ${human(gaps[0].size)} of free space`,
        detail: 'The partition is extended to fill the free space after it, then the filesystem is grown to match. Data is kept, but back up important files first.',
        argv: ['sfdisk', '-N', String(num), disk.path], stdin: ',+\n',
        thenSteps: [['partprobe', disk.path], ['udevadm', 'settle', '--timeout=30'], fsArgv],
        expect: { ...expect, layout: layoutOf(disk) }, verifyGrowFrom: part.size,
        verifyAfter: { type: 'partition-grown', devicePath, size: part.size } } };
    }
    case 'image-create': {
      return { ok: true, plan: { ...base, destructive: false, typed: null,
        title: `Create disk image of ${devicePath}`,
        detail: `A byte-for-byte image of ${devicePath} (${human(part.size)}) will be written to your FORGEDriveImages folder with a SHA-256 checksum file. The partition is only read.`,
        argv: ['dd', 'if=' + devicePath, 'bs=4M', 'status=progress'], stream: 'image-create' } };
    }
    case 'image-restore': {
      const imageBytes = Number(opts.imageBytes) || 0;
      if (imageBytes > part.size) return { ok: false, error: `Image (${human(imageBytes)}) is larger than ${devicePath} (${human(part.size)}).` };
      return { ok: true, plan: { ...base,
        title: `Restore image onto ${devicePath}`,
        detail: `The image you choose next will overwrite ${devicePath} from its start. If the image is smaller than the partition, old bytes beyond the image remain. You will confirm the chosen file, its size and checksum status before anything is written.`,
        argv: ['dd', 'of=' + devicePath, 'bs=4M', 'status=progress', 'conv=fsync'], stream: 'image-restore' } };
    }
    case 'clone': {
      const target = findPartition(disks, opts.targetPath || '');
      if (!target) return { ok: false, error: 'Choose a target partition.' };
      const tGuard = destructiveGuard(disks, opts.targetPath);
      if (tGuard) return { ok: false, error: 'Target: ' + tGuard };
      if (opts.targetPath === devicePath) return { ok: false, error: 'Source and target are the same partition.' };
      if (target.part.size < part.size) return { ok: false, error: `Target (${human(target.part.size)}) is smaller than source (${human(part.size)}).` };
      return { ok: true, plan: { ...base, typed: target.part.name, targetPath: opts.targetPath,
        title: `Clone ${devicePath} to ${opts.targetPath}`,
        detail: `Every byte of ${devicePath} (${human(part.size)}) will be copied to ${opts.targetPath}. If the target is larger, old bytes beyond the copied area remain.`,
        argv: ['dd', 'if=' + devicePath, 'of=' + opts.targetPath, 'bs=4M', 'status=progress', 'conv=fsync'],
        stream: 'clone', expectTarget: identityOf(target.disk, target.part) } };
    }
    default: return { ok: false, error: 'Unknown operation.' };
  }
}

function partNumber(name) {
  const m = String(name).match(/(\d+)$/);
  return m ? Number(m[1]) : null;
}

// Re-validate a stored plan against fresh device state right before running.
function revalidate(disks, plan) {
  if (plan.kind === 'create') {
    const disk = findDisk(disks, plan.devicePath);
    if (!disk || disk.size !== plan.expect.diskSize || disk.system || !disk.pttype ||
        disk.readOnly || disk.fstype || disk.mounts.length ||
        disk.partitions.some(p => !p.extended && (p.mounted || p.inUse)))
      return 'The disk changed since the preview. Create a new preview.';
    if ((plan.expect.ptuuid && disk.ptuuid !== plan.expect.ptuuid) ||
        (plan.expect.wwn && disk.wwn !== plan.expect.wwn) ||
        (plan.expect.serial && disk.serial !== plan.expect.serial) ||
        (plan.expect.model && disk.model !== plan.expect.model) ||
        (plan.expect.diskSize && disk.size !== plan.expect.diskSize) ||
        layoutOf(disk) !== plan.expect.layout)
      return 'The disk identity or layout changed since the preview. Create a new preview.';
    return null;
  }
  const found = findPartition(disks, plan.devicePath);
  if (!found) return 'The partition no longer exists. Create a new preview.';
  if (plan.expect.diskPath && found.disk.path !== plan.expect.diskPath)
    return 'The partition is on a different disk now. Create a new preview.';
  if (found.part.size !== plan.expect.size) return 'The partition size changed since the preview. Create a new preview.';
  if (plan.expect.start != null && found.part.start !== plan.expect.start)
    return 'The partition moved since the preview. Create a new preview.';
  if (plan.expect.partUuid && found.part.partUuid !== plan.expect.partUuid)
    return 'A different partition is at this path now. Create a new preview.';
  if (plan.expect.serial && found.disk.serial !== plan.expect.serial)
    return 'A different disk is at this path now. Create a new preview.';
  if (plan.expect.model && found.disk.model !== plan.expect.model)
    return 'A different disk is at this path now. Create a new preview.';
  if (plan.expect.diskSize && found.disk.size !== plan.expect.diskSize)
    return 'A different disk is at this path now. Create a new preview.';
  if (plan.expect.ptuuid && found.disk.ptuuid !== plan.expect.ptuuid)
    return 'A different partition table is at this path now. Create a new preview.';
  if (plan.expect.wwn && found.disk.wwn !== plan.expect.wwn)
    return 'A different disk is at this path now. Create a new preview.';
  if (['delete','grow'].includes(plan.kind) && found.disk.system)
    return 'This is the system disk now. Create a new preview.';
  if (found.disk.mounts.length || found.disk.fstype)
    return 'This disk holds a whole-disk filesystem or is mounted as a whole disk now. Create a new preview.';
  if (plan.kind === 'label' && plan.expectLabel != null && (found.part.label || '') !== plan.expectLabel)
    return 'The label changed since the preview. Create a new preview.';
  if (['delete','grow'].includes(plan.kind) &&
      found.disk.partitions.some(p => !p.extended && (p.mounted || p.inUse)))
    return 'A partition on this disk is mounted now. Unmount it and create a new preview.';
  if ((plan.expect.uuid || '') !== (found.part.uuid || ''))
    return 'The filesystem identity changed since the preview. Create a new preview.';
  if (plan.expect.layout && layoutOf(found.disk) !== plan.expect.layout)
    return 'The partition layout changed since the preview. Create a new preview.';
  if ((found.part.fstype || null) !== (plan.expect.fstype || null) && plan.kind !== 'format')
    return 'The filesystem changed since the preview. Create a new preview.';
  if ((plan.kind === 'mount' || plan.kind === 'unmount') && found.part.system) return 'System partitions are never mounted or unmounted here.';
  if (plan.kind === 'mount' && found.part.mounted) return 'This partition is already mounted.';
  if (plan.kind === 'mount' && found.part.inUse) return 'This partition holds an encrypted, LVM or RAID volume; mount the unlocked volume instead.';
  if (plan.kind === 'unmount' && !found.part.mounted) return 'This partition is no longer mounted.';
  if (plan.kind !== 'mount' && plan.kind !== 'unmount') {
    const guard = destructiveGuard(disks, plan.devicePath);
    if (guard) return guard;
  }
  if (plan.targetPath) {
    const guard = destructiveGuard(disks, plan.targetPath);
    if (guard) return 'Target: ' + guard;
    const t = findPartition(disks, plan.targetPath);
    if (!t || (plan.expectTarget.diskPath && t.disk.path !== plan.expectTarget.diskPath) ||
        t.part.size !== plan.expectTarget.size ||
        t.part.start !== plan.expectTarget.start ||
        (t.part.fstype || null) !== (plan.expectTarget.fstype || null) ||
        (plan.expectTarget.partUuid && t.part.partUuid !== plan.expectTarget.partUuid) ||
        (plan.expectTarget.uuid || '') !== (t.part.uuid || '') ||
        (plan.expectTarget.ptuuid && t.disk.ptuuid !== plan.expectTarget.ptuuid) ||
        (plan.expectTarget.wwn && t.disk.wwn !== plan.expectTarget.wwn) ||
        (plan.expectTarget.model && t.disk.model !== plan.expectTarget.model) ||
        (plan.expectTarget.diskSize && t.disk.size !== plan.expectTarget.diskSize) ||
        (plan.expectTarget.serial && t.disk.serial !== plan.expectTarget.serial))
      return 'Target: a different partition is at this path now. Create a new preview.';
  }
  return null;
}

function parseSmart(json) {
  if (!json || typeof json !== 'object') return null;
  const status = json.smart_status && typeof json.smart_status.passed === 'boolean'
    ? (json.smart_status.passed ? 'PASSED' : 'FAILED') : 'Unknown';
  const temp = json.temperature && Number.isFinite(json.temperature.current) ? json.temperature.current : null;
  const hours = json.power_on_time && Number.isFinite(json.power_on_time.hours) ? json.power_on_time.hours : null;
  const cycles = Number.isFinite(json.power_cycle_count) ? json.power_cycle_count : null;
  const attrs = [];
  const table = json.ata_smart_attributes && Array.isArray(json.ata_smart_attributes.table)
    ? json.ata_smart_attributes.table : [];
  for (const a of table.slice(0, 24)) {
    if (a && a.name) attrs.push({ name: String(a.name), value: a.value, raw: a.raw && a.raw.string ? String(a.raw.string) : '' });
  }
  const nvme = json.nvme_smart_health_information_log || null;
  const messages = (json.smartctl && Array.isArray(json.smartctl.messages)
    ? json.smartctl.messages : [])
    .map(m => String((m && (m.string || m.message)) || '').trim()).filter(Boolean).slice(0, 8);
  const exitStatus = json.smartctl && Number.isFinite(json.smartctl.exit_status)
    ? json.smartctl.exit_status : null;
  const usable = status !== 'Unknown' || temp != null || hours != null ||
    cycles != null || attrs.length > 0 || !!nvme;
  // Permission/USB-bridge failures arrive as smartctl messages with no
  // usable health data; surface them instead of a bare "SMART Unknown" (B2).
  const error = usable ? null : (messages.find(m =>
    /permission|denied|failed|unable|not supported|no such|open device|unknown usb/i.test(m)) ||
    messages[0] || null);
  return { status, temp, hours, cycles, attrs, messages, exitStatus, error,
    nvme: nvme ? { percentageUsed: nvme.percentage_used, mediaErrors: nvme.media_errors,
      availableSpare: nvme.available_spare } : null };
}

module.exports = { FILESYSTEMS, SYSTEM_MOUNTS, SYSTEM_PART_TYPES, human, parseDevices, findPartition, findDisk, layoutOf,
  freeGaps, validateLabel, destructiveGuard, mkfsArgs, buildPlan, revalidate, parseSmart, partNumber };
