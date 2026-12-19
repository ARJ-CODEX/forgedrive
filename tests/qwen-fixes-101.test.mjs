import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const GiB = 1024 ** 3;
const disk = (children, extra = {}) => core.parseDevices({ blockdevices: [
  { name: 'sdb', path: '/dev/sdb', size: 64 * GiB, type: 'disk', 'log-sec': 512, pttype: 'gpt',
    serial: 'SER1', model: 'USB', rm: true, ro: false, rota: false, children, ...extra }] });

test('C1: lsblk START is sectors, converted to bytes', () => {
  const d = disk([{ name: 'sdb1', path: '/dev/sdb1', size: 32 * GiB, start: 2048,
    type: 'part', fstype: 'ext4', mountpoints: [null] }]);
  assert.equal(d[0].partitions[0].start, 1024 * 1024);
  const gaps = core.freeGaps(d[0]);
  assert.ok(gaps.some(g => g.size > 30 * GiB && g.start >= 32 * GiB));
});

test('C2: nested crypt/LVM mount makes partition system/in-use', () => {
  const d = disk([{ name: 'sdb1', path: '/dev/sdb1', size: 32 * GiB, start: 2048,
    type: 'part', fstype: 'crypto_LUKS', mountpoints: [null],
    children: [{ name: 'dm-0', path: '/dev/mapper/root', type: 'crypt', mountpoints: ['/'] }] }]);
  assert.equal(d[0].partitions[0].system, true);
  assert.equal(d[0].system, true);
  assert.match(core.destructiveGuard(d, '/dev/sdb1'), /system/);
  const d2 = disk([{ name: 'sdb1', path: '/dev/sdb1', size: 32 * GiB, start: 2048,
    type: 'part', fstype: 'LVM2_member', mountpoints: [null],
    children: [{ name: 'dm-1', path: '/dev/mapper/lv', type: 'lvm', mountpoints: ['/media/x'] }] }]);
  assert.match(core.destructiveGuard(d2, '/dev/sdb1'), /in use/);
});

test('C3: identity revalidation catches swapped disk/partition/layout', () => {
  const mk = (serial, partuuid) => disk([{ name: 'sdb1', path: '/dev/sdb1', size: 32 * GiB,
    start: 2048, type: 'part', fstype: 'ext4', partuuid, mountpoints: [null] }], { serial });
  const plan = core.buildPlan(mk('SER1', 'P1'), 'wipe', '/dev/sdb1', {}).plan;
  assert.equal(core.revalidate(mk('SER1', 'P1'), plan), null);
  assert.match(core.revalidate(mk('SER2', 'P1'), plan), /different disk/);
  assert.match(core.revalidate(mk('SER1', 'P2'), plan), /different partition/);
});

test('C4: create needs table, typed confirm, explicit aligned start sector', () => {
  const noTable = disk([], { pttype: null });
  assert.equal(core.buildPlan(noTable, 'create', '/dev/sdb', { sizeGiB: 8 }).ok, false);
  const d = disk([{ name: 'sdb1', path: '/dev/sdb1', size: 32 * GiB, start: 2048,
    type: 'part', fstype: 'ext4', mountpoints: [null] }]);
  const r = core.buildPlan(d, 'create', '/dev/sdb', { sizeGiB: 8 });
  assert.equal(r.ok, true);
  assert.equal(r.plan.typed, 'sdb');
  assert.match(r.plan.stdin, /^\d+,\d+,L\n$/);
  const [startSector] = r.plan.stdin.split(',').map(Number);
  assert.equal((startSector * 512) % (1024 * 1024), 0, 'MiB aligned');
  assert.ok(startSector * 512 >= 32 * GiB, 'starts after existing partition');
});

test('C5: grow settles kernel table before resize2fs', () => {
  const d = disk([{ name: 'sdb1', path: '/dev/sdb1', size: 32 * GiB, start: 2048,
    type: 'part', fstype: 'ext4', mountpoints: [null] }]);
  const r = core.buildPlan(d, 'grow', '/dev/sdb1', {});
  assert.equal(r.ok, true);
  assert.deepEqual(r.plan.thenSteps.map(s => s[0]), ['partprobe', 'udevadm', 'resize2fs']);
});

test('C6: filesystem size limits enforced before mkfs', () => {
  const small = disk([{ name: 'sdb1', path: '/dev/sdb1', size: 64 * 1024 * 1024, start: 2048,
    type: 'part', fstype: 'ext4', mountpoints: [null] }]);
  assert.equal(core.buildPlan(small, 'format', '/dev/sdb1', { fstype: 'xfs' }).ok, false);
  assert.equal(core.buildPlan(small, 'format', '/dev/sdb1', { fstype: 'ext4' }).ok, true);
});

test('C7-C9: main guards present (no silent pkexec SMART, restore recheck, backpressure)', () => {
  const main = fs.readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  assert.ok(!/pkexec, \[smartctl/.test(main), 'SMART must not silently escalate');
  assert.match(main, /invalidNow = core\.revalidate\(fresh\.disks, plan\)/);
  assert.match(main, /checksum does not match/);
  assert.match(main, /outStream\.once\('drain'/);
  assert.match(main, /never leave a partial image/);
  assert.match(main, /Not enough free space for this image/);
});

test('loop-image file test: mkfs/label/fsck/resize/dd clone+wipe on real files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-loop-'));
  try {
    const img = path.join(dir, 'part.img');
    execFileSync('truncate', ['-s', '256M', img]);
    execFileSync('mkfs.ext4', ['-F', '-L', 'LOOPTEST', img], { stdio: 'pipe' });
    assert.equal(execFileSync('e2label', [img], { encoding: 'utf8' }).trim(), 'LOOPTEST');
    execFileSync('e2label', [img, 'NEWLABEL']);
    assert.equal(execFileSync('e2label', [img], { encoding: 'utf8' }).trim(), 'NEWLABEL');
    execFileSync('fsck.ext4', ['-fn', img], { stdio: 'pipe' });
    execFileSync('truncate', ['-s', '384M', img]);
    execFileSync('resize2fs', [img], { stdio: 'pipe' });
    const clone = path.join(dir, 'clone.img');
    execFileSync('dd', [`if=${img}`, `of=${clone}`, 'bs=4M', 'conv=fsync'], { stdio: 'pipe' });
    const sha = f => execFileSync('sha256sum', [f], { encoding: 'utf8' }).split(' ')[0];
    assert.equal(sha(img), sha(clone));
    execFileSync('dd', ['if=/dev/zero', `of=${clone}`, 'bs=4M', 'count=96', 'conv=notrunc,fsync'], { stdio: 'pipe' });
    assert.ok(fs.readFileSync(clone).every(b => b === 0), 'wipe zeroed every byte');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
