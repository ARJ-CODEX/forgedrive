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
const part = (extra = {}) => ({ name: 'sdb1', path: '/dev/sdb1', size: 32 * GiB,
  start: 2048, type: 'part', fstype: 'ext4', mountpoints: [null], ...extra });

test('C3: wipe argv carries exact byte count (no ENOSPC false failure)', () => {
  const r = core.buildPlan(disk([part()]), 'wipe', '/dev/sdb1', {});
  assert.equal(r.ok, true);
  assert.ok(r.plan.argv.includes('count=' + 32 * GiB));
  assert.ok(r.plan.argv.includes('iflag=count_bytes'));
  assert.ok(r.plan.argv.includes('conv=fsync'));
});

test('C3 real dd: count_bytes wipe exits 0, zeroes file, size unchanged', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-wipe-'));
  try {
    const img = path.join(dir, 'p.img');
    fs.writeFileSync(img, Buffer.alloc(10 * 1024 * 1024 + 12345, 0xab)); // not bs-aligned
    const size = fs.statSync(img).size;
    execFileSync('dd', ['if=/dev/zero', 'of=' + img, 'bs=4M',
      'count=' + size, 'iflag=count_bytes', 'conv=notrunc,fsync'], { stdio: 'pipe' });
    assert.equal(fs.statSync(img).size, size);
    assert.ok(fs.readFileSync(img).every(b => b === 0));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('R: unmounted EFI/BIOS/MSR partitions are system and untouchable', () => {
  for (const parttype of ['c12a7328-f81f-11d2-ba4b-00a0c93ec93b',
    '21686148-6449-6e6f-744e-656564454649',
    'e3c9e316-0b5c-4db8-817d-f92df00215ae', '0xef']) {
    const d = disk([part({ parttype, fstype: 'vfat' })]);
    assert.equal(d[0].partitions[0].system, true, parttype);
    assert.match(core.destructiveGuard(d, '/dev/sdb1'), /system/);
  }
  const normal = disk([part({ parttype: '0x83' })]);
  assert.equal(normal[0].partitions[0].system, false);
});

test('R: label starting with dash rejected', () => {
  assert.equal(core.validateLabel('-evil', 'ext4').ok, false);
  assert.equal(core.validateLabel('good-label', 'ext4').ok, true);
});

test('R: clone target fstype/start change caught by revalidate', () => {
  const two = (tgt) => disk([part(),
    { name: 'sdb2', path: '/dev/sdb2', size: 32 * GiB, start: 67112960,
      type: 'part', mountpoints: [null], ...tgt }]);
  const plan = core.buildPlan(two({ fstype: 'ext4' }), 'clone', '/dev/sdb1',
    { targetPath: '/dev/sdb2' }).plan;
  assert.equal(core.revalidate(two({ fstype: 'ext4' }), plan), null);
  assert.match(core.revalidate(two({ fstype: 'xfs' }), plan), /Target/);
  assert.match(core.revalidate(two({ fstype: 'ext4', start: 70000000 }), plan), /Target/);
});

test('R: create revalidate refuses disk turned read-only / whole-disk fs', () => {
  const d = disk([part()]);
  const plan = core.buildPlan(d, 'create', '/dev/sdb', { sizeGiB: 8 }).plan;
  assert.equal(core.revalidate(d, plan), null);
  assert.match(core.revalidate(disk([part()], { ro: true }), plan), /changed/);
  assert.match(core.revalidate(disk([part()], { fstype: 'ext4' }), plan), /changed/);
});

test('C7/C8/R: main-process guards (timeout policy, busy order, single instance)', () => {
  const main = fs.readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  // C7: no fixed 600s timer kill; fs-modifying kinds have no timeout
  assert.ok(!main.includes('timeoutMs: 600000'));
  assert.match(main, /function timeoutForKind/);
  assert.match(main, /\['format', 'repair'\][\s\S]{0,40}return null/);
  assert.match(main, /killChildTree\(child, 'SIGTERM'\)/);
  assert.match(main, /stalled with no progress/);
  // C8: busy set before first await in fd:execute and fd:benchmark
  for (const handler of ["fd:execute", "fd:benchmark"]) {
    const seg = main.slice(main.indexOf("ipcMain.handle('" + handler + "'"));
    assert.ok(seg.indexOf('busy = true') < seg.indexOf('await '), handler);
  }
  // R: single instance, navigation denial, sender checks, flush error, throttle
  assert.match(main, /requestSingleInstanceLock/);
  assert.match(main, /setWindowOpenHandler/);
  assert.match(main, /will-navigate/);
  assert.ok((main.match(/trustedSender\(e\)/g) || []).length >= 7);
  assert.match(main, /streamError/);
  assert.match(main, /throttle IPC flood/);
  assert.match(main, /verifyGrowFrom/);
  assert.match(main, /trackActive: false/);
});

test('R: renderer progress is a real fraction, listener freed in finally', () => {
  const app = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  assert.match(app, /p\.bytes \/ plan\.size/);
  assert.ok(!app.includes("scaleX(0.55)'"));
  assert.match(app, /finally \{ off\(\); state\.busy = false; reportExitState\(\); \}/);
  assert.match(app, /Escape/);
});
