import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const main = fs.readFileSync(new URL('../main.js', import.meta.url), 'utf8');
const GiB = 1024 ** 3;

test('guide has no sparse-array hole and destructures cleanly', () => {
  const ctx = { window: {} };
  vm.runInNewContext(fs.readFileSync(new URL('../guide.js', import.meta.url), 'utf8'), ctx);
  const guide = ctx.window.FORGE_DRIVE_GUIDE;
  assert.ok(Array.isArray(guide) && guide.length > 5);
  for (const [title, text] of guide) { assert.ok(title && text); }
  assert.equal(Object.keys(guide).length, guide.length, 'no holes');
});

test('4Kn: lsblk START is 512-byte sectors, gaps never overlap next partition', () => {
  // 64 GiB 4Kn disk: p1 at 1 MiB (START 2048), 8 GiB; p2 at 32 GiB.
  const d = core.parseDevices({ blockdevices: [{ name: 'sdb', path: '/dev/sdb', type: 'disk',
    'log-sec': 4096, size: 64 * GiB, pttype: 'gpt', mountpoints: [null], children: [
      { name: 'sdb1', path: '/dev/sdb1', type: 'part', size: 8 * GiB, start: 2048, fstype: 'ext4', 'log-sec': 4096, mountpoints: [null] },
      { name: 'sdb2', path: '/dev/sdb2', type: 'part', size: 8 * GiB, start: 32 * GiB / 512, fstype: 'ext4', 'log-sec': 4096, mountpoints: [null] },
    ] }] });
  assert.equal(d[0].partitions[0].start, 1024 * 1024);
  assert.equal(d[0].partitions[1].start, 32 * GiB);
  for (const g of core.freeGaps(d[0]))
    for (const p of d[0].partitions)
      assert.ok(g.start + g.size <= p.start || g.start >= p.start + p.size, 'gap overlaps ' + p.path);
  const plan = core.buildPlan(d, 'create', '/dev/sdb', { sizeGiB: 4 });
  assert.equal(plan.ok, true);
  const [startSector, sizeSector] = plan.plan.stdin.trim().split(',').map(Number);
  // sfdisk sectors are logical (4096 here): byte range must stay inside the gap.
  assert.ok(startSector * 4096 >= 8 * GiB && (startSector + sizeSector) * 4096 <= 32 * GiB);
});

test('fd:tools checks real tool binaries, not labels/arrays', () => {
  assert.match(main, /f\.labelTool && f\.labelTool\[0\]/);
  assert.match(main, /f\.check && f\.check\[0\]/);
  assert.match(main, /f\.repair && f\.repair\[0\]/);
  assert.doesNotMatch(main, /\[f\.mkfs, f\.label, f\.check, f\.repair\]/);
  const names = Object.values(core.FILESYSTEMS).flatMap(f =>
    [f.mkfs, f.labelTool?.[0], f.check?.[0], f.repair?.[0]].filter(Boolean));
  assert.ok(names.every(n => typeof n === 'string' && !n.includes(' ')));
  assert.ok(names.includes('exfatlabel') && names.includes('fsck.exfat'));
});

test('mkfs.exfat has no invalid -F flag', () => {
  assert.deepEqual(core.mkfsArgs('exfat', 'DATA', '/dev/sdb1').argv,
    ['mkfs.exfat', '-L', 'DATA', '/dev/sdb1']);
  assert.deepEqual(core.mkfsArgs('exfat', '', '/dev/sdb1').argv,
    ['mkfs.exfat', '/dev/sdb1']);
});
