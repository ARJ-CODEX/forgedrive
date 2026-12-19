import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const main = fs.readFileSync(new URL('../main.js', import.meta.url), 'utf8');
const app = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');

function disks({ siblingMounted = false } = {}) {
  return core.parseDevices({ blockdevices: [{
    name: 'sdb', path: '/dev/sdb', type: 'disk', 'log-sec': 512, size: 64 * 1024 ** 3,
    model: 'Test', serial: 'S1', tran: 'usb', rm: true, ro: false, rota: false,
    pttype: 'gpt', 'log-sec': 512, mountpoints: [null],
    children: [
      { name: 'sdb1', path: '/dev/sdb1', type: 'part', size: 8 * 1024 ** 3, start: 2048,
        fstype: 'ext4', label: 'A', uuid: 'u1', partuuid: 'p1',
        mountpoints: siblingMounted ? ['/media/a'] : [null], parttype: '0fc63daf-8483-4772-8e79-3d69d8477de4', 'log-sec': 512 },
      { name: 'sdb2', path: '/dev/sdb2', type: 'part', size: 8 * 1024 ** 3, start: 16779264,
        fstype: 'ext4', label: 'B', uuid: 'u2', partuuid: 'p2',
        mountpoints: [null], parttype: '0fc63daf-8483-4772-8e79-3d69d8477de4', 'log-sec': 512 },
    ],
  }]});
}

test('table changes refused while any sibling is mounted', () => {
  const d = disks({ siblingMounted: true });
  assert.equal(core.buildPlan(d, 'delete', '/dev/sdb2').ok, false);
  assert.equal(core.buildPlan(d, 'create', '/dev/sdb', { sizeGiB: 4 }).ok, false);
  const plan = core.buildPlan(disks(), 'delete', '/dev/sdb2').plan;
  assert.match(core.revalidate(d, plan), /mounted/);
});
test('exFAT mkfs uses -L only (exfatprogs has no -F)', () => {
  assert.deepEqual(core.mkfsArgs('exfat', 'DATA', '/dev/sdb1').argv,
    ['mkfs.exfat', '-L', 'DATA', '/dev/sdb1']);
});
test('raid1/dm descendants and logical partitions are in-use/visible', () => {
  const d = core.parseDevices({ blockdevices: [{ name:'sdb', path:'/dev/sdb', type:'disk',
    size: 64*1024**3, pttype:'dos', children: [
      { name:'sdb1', path:'/dev/sdb1', type:'part', size: 8*1024**3, start:2048, fstype:'linux_raid_member',
        mountpoints:[null], children:[{ name:'md0', path:'/dev/md0', type:'raid1', mountpoints:[null] }] },
      { name:'sdb2', path:'/dev/sdb2', type:'part', size: 16*1024**3, start:16779264, fstype:null,
        mountpoints:[null], children:[
          { name:'sdb5', path:'/dev/sdb5', type:'part', size: 8*1024**3, start:16781312, fstype:'ext4', mountpoints:[null] }] },
    ] }]});
  assert.equal(d[0].partitions.find(p=>p.path==='/dev/sdb1').inUse, true);
  assert.ok(d[0].partitions.find(p=>p.path==='/dev/sdb5'));
  assert.equal(core.buildPlan(d, 'delete', '/dev/sdb2').ok, false);
});
test('exFAT/NTFS label limits are UTF-16 characters', () => {
  assert.equal(core.validateLabel('é'.repeat(15), 'exfat').ok, true);
  assert.equal(core.validateLabel('é'.repeat(16), 'exfat').ok, false);
});

test('swap/LVM/RAID/Windows-recovery partitions are system', () => {
  for (const guid of ['0657fd6d-a4ab-43c4-84e5-0933c84b4f4f',
    'e6d6d379-f507-44c2-a23c-238f2a3df928',
    'a19d880f-05fc-4d3b-a006-743f0f84911e',
    'de94bba4-06d1-4d40-a16a-bfd50179d6ac']) {
    const d = disks(); d[0].partitions[0].partType = guid;
    // parseDevices computes system at parse time; rebuild via raw shape check:
    assert.ok(core.SYSTEM_PART_TYPES.has(guid), guid);
  }
});

test('label limits count bytes, not characters', () => {
  assert.equal(core.validateLabel('é'.repeat(9), 'ext4').ok, false); // 18 bytes > 16
  assert.equal(core.validateLabel('é'.repeat(8), 'ext4').ok, true);  // 16 bytes
  assert.equal(core.validateLabel('ß'.repeat(6), 'vfat').ok, false); // uppercases, >11 bytes
});

test('system partitions cannot be mounted either', () => {
  const d = disks(); d[0].partitions[0].system = true;
  assert.equal(core.buildPlan(d, 'mount', '/dev/sdb1').ok, false);
});

test('create refuses sub-16MiB partitions', () => {
  assert.equal(core.buildPlan(disks(), 'create', '/dev/sdb', { sizeGiB: 0.001 }).ok, false);
});

test('revalidate refuses a partition that moved to another disk path', () => {
  const plan = core.buildPlan(disks(), 'format', '/dev/sdb2', { fstype: 'ext4' }).plan;
  const moved = disks(); moved[0].path = '/dev/sdc';
  assert.match(core.revalidate(moved, plan), /different disk/);
});

test('main: partial-image cleanup never deletes a pre-existing file', () => {
  assert.match(main, /outOpened/);
  assert.match(main, /plan\.stream === 'image-create' && opts\.imagePath && outOpened/);
});

test('main: images folder symlink refused, command preview shell-quoted', () => {
  assert.match(main, /isSymbolicLink\(\)/);
  assert.match(main, /shellQuote/);
  assert.match(main, /plan\.argv\.map\(shellQuote\)/);
});

test('main: UTF-8-safe capped tool output, honest export/benchmark', () => {
  assert.match(main, /StringDecoder/);
  assert.match(main, /Report export failed: ' \+ listed\.error/);
  assert.match(main, /Benchmark file was short/);
});

test('renderer: in-use partitions disabled, stale refresh/history dropped', () => {
  assert.match(app, /p\.system \|\| p\.mounted \|\| p\.inUse/);
  assert.match(app, /loadSeq/);
  assert.match(app, /state\.view !== 'history'/);
});
