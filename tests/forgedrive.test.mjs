import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const GiB = 1024 ** 3;

function fixture() {
  return core.parseDevices({ blockdevices: [
    { name: 'sda', path: '/dev/sda', size: 500 * GiB, type: 'disk', 'log-sec': 512, pttype: 'gpt', model: 'SYS SSD', tran: 'sata', rm: false, ro: false, rota: false,
      children: [
        { name: 'sda1', path: '/dev/sda1', size: 1 * GiB, start: 2048, type: 'part', fstype: 'vfat', label: 'EFI', mountpoints: ['/boot/efi'] },
        { name: 'sda2', path: '/dev/sda2', size: 499 * GiB, start: 2097152, type: 'part', fstype: 'ext4', label: 'root', mountpoints: ['/'] },
      ] },
    { name: 'sdb', path: '/dev/sdb', size: 64 * GiB, type: 'disk', 'log-sec': 512, pttype: 'gpt', model: 'USB Stick', tran: 'usb', rm: true, ro: false, rota: false,
      children: [
        { name: 'sdb1', path: '/dev/sdb1', size: 32 * GiB, start: 2048, type: 'part', fstype: 'exfat', label: 'DATA', mountpoints: [null] },
        { name: 'sdb2', path: '/dev/sdb2', size: 16 * GiB, start: 67108864, type: 'part', fstype: 'ext4', label: '', mountpoints: ['/media/user/X'] },
      ] },
    { name: 'loop0', path: '/dev/loop0', size: GiB, type: 'loop', children: [] },
    { name: 'sr0', path: '/dev/sr0', size: GiB, type: 'rom', children: [] },
  ] });
}

test('parseDevices drops loop/rom, flags system disk and partitions', () => {
  const disks = fixture();
  assert.equal(disks.length, 2);
  assert.equal(disks[0].system, true);
  assert.equal(disks[0].partitions[1].system, true);
  assert.equal(disks[1].system, false);
  assert.equal(disks[1].partitions[0].mounted, false);
  assert.equal(disks[1].partitions[1].mounted, true);
});

test('destructive guard refuses system, mounted, missing', () => {
  const disks = fixture();
  assert.match(core.destructiveGuard(disks, '/dev/sda2'), /system/);
  assert.match(core.destructiveGuard(disks, '/dev/sdb2'), /mounted/);
  assert.match(core.destructiveGuard(disks, '/dev/nope9'), /not found/);
  assert.equal(core.destructiveGuard(disks, '/dev/sdb1'), null);
});

test('format plans are exact argv, typed, destructive', () => {
  const disks = fixture();
  const r = core.buildPlan(disks, 'format', '/dev/sdb1', { fstype: 'ext4', label: 'BACKUP' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.plan.argv, ['mkfs.ext4', '-F', '-L', 'BACKUP', '/dev/sdb1']);
  assert.equal(r.plan.typed, 'sdb1');
  assert.equal(r.plan.destructive, true);
  const fat = core.buildPlan(disks, 'format', '/dev/sdb1', { fstype: 'vfat', label: 'usb' });
  assert.deepEqual(fat.plan.argv, ['mkfs.vfat', '-F', '32', '-n', 'USB', '/dev/sdb1']);
});

test('label validation enforces per-filesystem limits and charset', () => {
  assert.equal(core.validateLabel('12345678901234567', 'ext4').ok, false);
  assert.equal(core.validateLabel('bad/label', 'ext4').ok, false);
  assert.equal(core.validateLabel('bad*name', 'vfat').ok, false);
  assert.equal(core.validateLabel('GOOD', 'vfat').ok, true);
  assert.equal(core.validateLabel('x', 'zfs').ok, false);
});

test('wipe, delete, image plans; system disk table protected', () => {
  const disks = fixture();
  const wipe = core.buildPlan(disks, 'wipe', '/dev/sdb1', {});
  assert.equal(wipe.plan.argv[0], 'dd');
  assert.ok(wipe.plan.argv.includes('of=/dev/sdb1'));
  assert.equal(core.buildPlan(disks, 'delete', '/dev/sdb1', {}).ok, false); // sibling mounted
  disks[1].partitions[1].mounted = false; disks[1].partitions[1].mounts = [];
  const del = core.buildPlan(disks, 'delete', '/dev/sdb1', {});
  assert.deepEqual(del.plan.argv, ['sfdisk', '--delete', '/dev/sdb', '1']);
  const img = core.buildPlan(disks, 'image-create', '/dev/sdb1', {});
  assert.equal(img.plan.destructive, false);
  // create on system disk refused; on USB disk within free gap allowed
  assert.equal(core.buildPlan(disks, 'create', '/dev/sda', { sizeGiB: 1 }).ok, false);
  const create = core.buildPlan(disks, 'create', '/dev/sdb', { sizeGiB: 8 });
  assert.equal(create.ok, true);
  assert.equal(core.buildPlan(disks, 'create', '/dev/sdb', { sizeGiB: 999 }).ok, false);
  assert.equal(core.buildPlan(disks, 'create', '/dev/sdb', { sizeGiB: -1 }).ok, false);
});

test('clone guards: same, smaller, mounted target refused', () => {
  const disks = fixture();
  assert.equal(core.buildPlan(disks, 'clone', '/dev/sdb1', { targetPath: '/dev/sdb1' }).ok, false);
  assert.equal(core.buildPlan(disks, 'clone', '/dev/sdb1', { targetPath: '/dev/sdb2' }).ok, false);
  assert.equal(core.buildPlan(disks, 'clone', '/dev/sdb1', { targetPath: '/dev/sda2' }).ok, false);
});

test('grow only last partition with free space and supported fs', () => {
  const disks = fixture();
  // sdb1 is not last; sdb2 mounted
  assert.equal(core.buildPlan(disks, 'grow', '/dev/sdb1', {}).ok, false);
  assert.equal(core.buildPlan(disks, 'grow', '/dev/sdb2', {}).ok, false);
});

test('check/repair availability is honest per filesystem', () => {
  const disks = fixture();
  const check = core.buildPlan(disks, 'check', '/dev/sdb1', {});
  assert.deepEqual(check.plan.argv, ['fsck.exfat', '-n', '/dev/sdb1']);
  assert.equal(core.buildPlan(disks, 'repair', '/dev/sdb1', {}).ok, false);
});

test('mount/unmount plans are unprivileged udisksctl', () => {
  const disks = fixture();
  const m = core.buildPlan(disks, 'mount', '/dev/sdb1', {});
  assert.deepEqual(m.plan.argv, ['udisksctl', 'mount', '-b', '/dev/sdb1']);
  assert.equal(m.plan.privileged, false);
  assert.equal(core.buildPlan(disks, 'unmount', '/dev/sda2', {}).ok, false);
});

test('revalidate catches changed size, fstype, newly mounted', () => {
  const disks = fixture();
  const plan = core.buildPlan(disks, 'format', '/dev/sdb1', { fstype: 'ext4', label: '' }).plan;
  assert.equal(core.revalidate(fixture(), plan), null);
  const changed = fixture();
  changed[1].partitions[0].size += GiB;
  assert.match(core.revalidate(changed, plan), /size changed/);
  const mounted = fixture();
  mounted[1].partitions[0].mounted = true;
  mounted[1].partitions[0].mounts = ['/media/x'];
  assert.match(core.revalidate(mounted, plan), /mounted/);
});

test('freeGaps finds unallocated space', () => {
  const disks = fixture();
  const gaps = core.freeGaps(disks[1]);
  assert.ok(gaps.some(g => g.size > 15 * GiB));
});

test('parseSmart handles ATA and NVMe, rejects junk', () => {
  assert.equal(core.parseSmart(null), null);
  const s = core.parseSmart({ smart_status: { passed: true }, temperature: { current: 41 },
    power_on_time: { hours: 1234 }, power_cycle_count: 56,
    ata_smart_attributes: { table: [{ name: 'Reallocated_Sector_Ct', value: 100, raw: { string: '0' } }] } });
  assert.equal(s.status, 'PASSED'); assert.equal(s.temp, 41); assert.equal(s.attrs.length, 1);
  const n = core.parseSmart({ smart_status: { passed: false },
    nvme_smart_health_information_log: { percentage_used: 7, media_errors: 0, available_spare: 100 } });
  assert.equal(n.status, 'FAILED'); assert.equal(n.nvme.percentageUsed, 7);
});

test('human sizes', () => {
  assert.equal(core.human(0), '0 B');
  assert.equal(core.human(1536), '1.50 KiB');
  assert.equal(core.human(-5), 'Unknown');
});

test('no shell, no inline handlers, CSP strict in shipped files', () => {
  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  assert.ok(!/shell\s*:\s*true/.test(main));
  assert.ok(!/exec\(|execSync|execFile/.test(main));
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /default-src 'self'/);
  assert.ok(!/style=/.test(html));
  const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  assert.ok(!/\.innerHTML\s*=/.test(app), 'renderer must not assign innerHTML');
  const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
  assert.ok(!/backdrop-filter/.test(css));
});

test('guide covers safety, troubleshooting, support; brand single', () => {
  const guide = fs.readFileSync(path.join(root, 'GUIDE.md'), 'utf8');
  for (const word of ['Safety model', 'Troubleshooting', 'Support and Pro', 'A.R.J'])
    assert.ok(guide.includes(word), word);
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  assert.ok(!readme.includes('ARJO'));
});

test('icon assets exist with correct alpha rules', async () => {
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync('python3', ['-c', `
from PIL import Image
import os
root = ${JSON.stringify(root)}
std = Image.open(os.path.join(root,'icon-512.png')).convert('RGBA')
assert std.size == (512,512)
assert std.getpixel((0,0))[3] == 0, 'standard corner must be transparent'
px = list(std.getdata())
assert not any(r>245 and g>245 and b>245 and a>0 for r,g,b,a in px), 'no white'
mask = Image.open(os.path.join(root,'icon-maskable-512.png')).convert('RGBA')
assert all(p[3]==255 for p in mask.getdata()), 'maskable opaque'
for name,size in [('icon-1024.png',1024),('icon-192.png',192),('apple-touch-icon.png',180)]:
    assert Image.open(os.path.join(root,name)).size == (size,size), name
print('icon ok')`], { encoding: 'utf8' });
  assert.match(out, /icon ok/);
});
