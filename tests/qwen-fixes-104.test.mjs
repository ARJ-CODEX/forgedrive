import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const { installBackLaw, exitDialogOptions } = require('../back-law.js');
const GiB = 1024 ** 3;
const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const disks = () => core.parseDevices({ blockdevices: [
  { name: 'sdb', path: '/dev/sdb', size: 64 * GiB, type: 'disk', 'log-sec': 512, pttype: 'gpt',
    serial: 'SER1', model: 'USB', rm: true, ro: false, rota: false,
    children: [{ name: 'sdb1', path: '/dev/sdb1', size: 32 * GiB, start: 2048,
      type: 'part', fstype: 'ext4', uuid: 'UUID-1', mountpoints: [null] }] }] });

test('B1: privileged timeout/stall never settles or claims stopped before exit', () => {
  const main = read('main.js');
  assert.match(main, /mustWaitForExit/);
  assert.match(main, /await run\(pkexec[\s\S]{0,200}mustWaitForExit: true/);
  assert.match(main, /Waiting for the administrator tool to actually finish/);
  assert.ok(!main.includes('timed out and was stopped'));
  assert.ok(!main.includes('stalled with no progress for 10 minutes and was stopped'));
  assert.match(main, /has now ended\. Verify the device state/);
  // udevadm self-limits at 30s, inside the app timeout (was 180s vs 120s).
  const plan = core.buildPlan(disks(), 'delete', '/dev/sdb1', {}).plan;
  assert.deepEqual(plan.thenSteps[1], ['udevadm', 'settle', '--timeout=30']);
  assert.match(main, /step\[0\] === 'udevadm' \? 60000/);
});

test('B2: SMART permission/USB errors surface; FAILED health is data', () => {
  const denied = core.parseSmart({ smartctl: { exit_status: 2, messages: [
    { string: '/dev/sdb: Permission denied', severity: 'error' }] } });
  assert.match(denied.error, /Permission denied/);
  assert.equal(denied.exitStatus, 2);
  const failed = core.parseSmart({ smart_status: { passed: false },
    smartctl: { exit_status: 8, messages: [] } });
  assert.equal(failed.status, 'FAILED');
  assert.equal(failed.error, null);
  const main = read('main.js');
  assert.match(main, /smart\.error/);
  assert.match(main, /r\.code & 7/);
  assert.match(read('app.js'), /s\.messages/);
});

test('B3: export/open failures are reported in main and renderer', () => {
  const main = read('main.js');
  assert.match(main, /Report export failed:/);
  assert.match(main, /const openError = await shell\.openPath\(dir\)/);
  assert.match(main, /Could not open the images folder:/);
  const app = read('app.js');
  assert.match(app, /res\.error \|\| 'Export failed\.'/);
  assert.match(app, /res\.error \|\| 'Could not open the images folder\.'/);
});

test('B4: exit dialog says wait, never wait-and-stop', () => {
  const o = exitDialogOptions({ appName: 'FORGE Drive', running: true,
    runningWaits: true, detail: 'A disk operation is running.' });
  assert.match(o.detail, /will wait/);
  assert.match(o.detail, /will not be stopped/);
  assert.ok(!/will stop the running operation/.test(o.detail));
  assert.match(read('main.js'), /runningWaits: \(\) => activePrivilegedSpawned/);
});

test('B5: failed preview button creates a fresh preview', () => {
  const app = read('app.js');
  assert.match(app, /let previewConsumed = false/);
  assert.match(app, /if \(previewConsumed\) \{ requestPlan\(kind, devicePath, opts\); return; \}/);
  assert.match(app, /run\.disabled = false; run\.textContent = 'Create a new preview'/);
});

test('B6: modal takes focus, background inert, Tab cannot escape', () => {
  const app = read('app.js');
  assert.match(app, /appEl\.inert = true/);
  assert.match(app, /aria-hidden', 'true'/);
  assert.match(app, /card\.tabIndex = -1/);
  assert.match(app, /card\.focus\(\)/);
  assert.match(app, /!card\.contains\(document\.activeElement\)/);
  assert.match(app, /focusBeforeModal\.focus\(\)/);
});

test('B7: exit-waiting feedback on Exit and on repeated close clicks', async () => {
  let handler = null, waiting = 0, again = 0, closed = false;
  let releaseCleanup;
  const win = { on: (ev, fn) => { if (ev === 'close') handler = fn; },
    isDestroyed: () => false, close: () => { closed = true; } };
  installBackLaw({ app: { quit() {} }, ipcMain: { handle: () => {} },
    dialog: { showMessageBox: async () => ({ response: 1 }) },
    appName: 'FORGE Drive', getRunning: () => true, runningWaits: true,
    onExitWaiting: () => { waiting++; }, onExitWaitingAgain: () => { again++; },
    cleanupTimeoutMs: null,
    cleanup: () => new Promise(r => { releaseCleanup = r; }) }).guard(win);
  const first = handler({ preventDefault: () => {} });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(waiting, 1);
  assert.equal(closed, false); // no bound abandons the running tool
  await handler({ preventDefault: () => {} }); // second close click
  assert.equal(again, 1);
  releaseCleanup();
  await first;
  assert.equal(closed, true);
  const main = read('main.js');
  assert.match(main, /cleanupTimeoutMs: null/);
  assert.match(main, /Exit requested\. FORGE Drive will close when/);
});
