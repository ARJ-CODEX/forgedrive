import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const { installBackLaw } = require('../back-law.js');
const GiB = 1024 ** 3;
const disk = (children, extra = {}) => core.parseDevices({ blockdevices: [
  { name: 'sdb', path: '/dev/sdb', size: 64 * GiB, type: 'disk', 'log-sec': 512, pttype: 'gpt', 'log-sec': 512,
    serial: 'SER1', model: 'USB', rm: true, ro: false, rota: false, children, ...extra }] });
const part = (extra = {}) => ({ name: 'sdb1', path: '/dev/sdb1', size: 32 * GiB,
  start: 2048, type: 'part', fstype: 'ext4', uuid: 'UUID-1', mountpoints: [null], ...extra });
const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');

test('C1: back-law guard is wired with correct signature and asks Stay/Exit', async () => {
  const main = read('main.js');
  assert.match(main, /installBackLaw\(\{ app, dialog, ipcMain/);
  assert.match(main, /\}\)\.guard\(win\)/);
  assert.ok(!main.includes('installBackLaw(win'));
  assert.match(read('app.js'), /api\.reportExitState/);
  // Real guard behaviour with mock window/dialog (E1 mechanism, not Electron).
  let handler = null, cleaned = false, closed = false;
  const win = { on: (ev, fn) => { if (ev === 'close') handler = fn; },
    isDestroyed: () => false, close: () => { closed = true; } };
  const ipcMain = { handle: () => {} };
  const dialog = { showMessageBox: async () => ({ response: 1 }) };
  installBackLaw({ app: { quit() {} }, dialog, ipcMain, appName: 'FORGE Drive',
    getRunning: () => true, cleanup: async () => { cleaned = true; } }).guard(win);
  let prevented = false;
  await handler({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true); assert.equal(cleaned, true); assert.equal(closed, true);
});

test('H1/H2: cancel honoured pre-spawn, refused once privileged tool spawned', () => {
  const main = read('main.js');
  assert.match(main, /activePrivilegedSpawned/);
  assert.match(main, /cannot be stopped safely/);
  // executePlan and streamDd both check cancel before spawning
  const execSeg = main.slice(main.indexOf('async function executePlan'));
  assert.ok(execSeg.indexOf('cancelRequested') < execSeg.indexOf('await run(pkexec'));
  assert.match(main, /function streamDd[\s\S]{0,200}if \(cancelRequested\)/);
  // cancel handler refuses instead of killing pkexec (root tool would orphan)
  const cancelSeg = main.slice(main.indexOf("ipcMain.handle('fd:cancel'"));
  assert.ok(cancelSeg.indexOf('activePrivilegedSpawned') < cancelSeg.indexOf('killChildTree'));
});

test('H3: final re-validation before spawn + identity (uuid/model/diskSize)', () => {
  const main = read('main.js');
  const seg = main.slice(main.indexOf('async function executePlan'), main.indexOf('function createWindow'));
  assert.match(seg, /core\.revalidate\(fresh\.disks, plan\)/);
  assert.ok(seg.indexOf('revalidate') < seg.indexOf('await run(pkexec'));
  assert.match(main, /imageHandle\.createReadStream/); // hashed handle, no path re-open
  const plan = core.buildPlan(disk([part()]), 'format', '/dev/sdb1', { fstype: 'ext4' }).plan;
  assert.equal(core.revalidate(disk([part()]), plan), null);
  assert.match(core.revalidate(disk([part({ uuid: 'UUID-2' })]), plan), /identity/);
  assert.match(core.revalidate(disk([part()], { model: 'Other' }), plan), /different disk/);
});

test('H4: create/delete/grow refresh kernel table and verify, never ignore partprobe', () => {
  for (const [kind, path, opts] of [['create', '/dev/sdb', { sizeGiB: 8 }],
      ['delete', '/dev/sdb1', {}], ['grow', '/dev/sdb1', {}]]) {
    const r = core.buildPlan(disk([part()]), kind, path, opts);
    assert.equal(r.ok, true, kind);
    assert.deepEqual(r.plan.thenSteps.slice(0, 2),
      [['partprobe', '/dev/sdb'], ['udevadm', 'settle', '--timeout=30']], kind);
    assert.ok(r.plan.verifyAfter, kind);
  }
  const main = read('main.js');
  assert.match(main, /verifyTableRefresh/);
  assert.match(main, /kernel did not refresh/);
  assert.ok(!main.includes("step[0] !== 'partprobe' && step[0] !== 'udevadm')\n      return"));
});

test('M/L: sender checks everywhere, single-use preview cannot retry, wx writes', () => {
  const main = read('main.js');
  for (const h of ['fd:devices', 'fd:tools', 'fd:audit', 'fd:plan', 'fd:execute', 'fd:cancel'])
    assert.match(main.slice(main.indexOf("ipcMain.handle('" + h + "'")), /trustedSender\(e\)/, h);
  assert.match(main, /flag: 'wx'/);
  const app = read('app.js');
  assert.match(app, /Create a new preview/);
  assert.match(app, /previewConsumed/); // re-enabled button makes a FRESH preview, never retries the consumed token
  // mount state change caught by revalidate
  const plan = core.buildPlan(disk([part()]), 'mount', '/dev/sdb1', {}).plan;
  assert.match(core.revalidate(disk([part({ mountpoints: ['/media/x'] })]), plan), /already mounted/);
});
