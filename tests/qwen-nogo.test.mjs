import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const backLaw = require('../back-law.js');
const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');

test('B3: no SIGKILL escalation on privileged timeout/stall paths', () => {
  const main = read('main.js');
  const timeoutBranch = main.slice(main.indexOf('if (mustWaitForExit)'), main.indexOf('} else {', main.indexOf('if (mustWaitForExit)')));
  assert.ok(!timeoutBranch.includes("killChildTree(child, 'SIGKILL')"), timeoutBranch);
  const stall = main.slice(main.indexOf('const stallWatch'), main.indexOf('const cancelWatch', main.indexOf('const stallWatch')));
  assert.ok(!stall.includes("'SIGKILL'"), stall);
  assert.match(main, /No SIGKILL escalation here \(Qwen B3\)/);
});

test('B3 behavioral: SIGTERM to group can kill wrapper while grandchild survives', async () => {
  // Simulates pkexec (wrapper) + root tool (grandchild ignoring SIGTERM):
  // settlement must never follow wrapper exit alone, and SIGKILL of the
  // wrapper must never be used to force it.
  const grandchild = "process.on('SIGTERM',()=>{}); console.log('ready'); setTimeout(()=>{},30000);";
  const wrapper = `const {spawn}=require('child_process');` +
    `const g=spawn(process.execPath,['-e',${JSON.stringify(grandchild)}],{stdio:'inherit'});` +
    `console.log(g.pid); setTimeout(()=>{},30000);`;
  const child = spawn(process.execPath, ['-e', wrapper], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let gpid = null;
  try {
    gpid = await new Promise((resolve, reject) => {
      let buf = '';
      child.stdout.on('data', d => { buf += d; const m = buf.match(/(\d+)/); if (m && buf.includes('ready')) resolve(Number(m[1])); });
      child.on('error', reject);
      setTimeout(() => reject(new Error('no grandchild pid')), 5000);
    });
    backLaw.killChildTree(child, 'SIGTERM');
    await new Promise(r => child.once('exit', r));
    // Wrapper is dead; grandchild that ignored SIGTERM is still alive.
    assert.doesNotThrow(() => process.kill(gpid, 0));
  } finally {
    if (gpid) { try { process.kill(gpid, 'SIGKILL'); } catch {} }
    try { process.kill(-child.pid, 'SIGKILL'); } catch {}
  }
});

test('B5/B6/B7: contributor docs, README wording, LICENSE grant', () => {
  assert.match(read('CONTRIBUTING.md'), /# Contributing to FORGE Drive/);
  assert.match(read('CONTRIBUTING.md'), /ARJ-CODEX\/forgedrive/);
  assert.match(read('CONTRIBUTORS.md'), /ARJ-CODEX\/forgedrive/);
  assert.ok(!read('CONTRIBUTING.md').includes('DiskForge'));
  const readme = read('README.md');
  assert.ok(!readme.includes('stopped cleanly'));
  assert.match(readme, /Exit during a privileged/);
  assert.match(readme, /partprobe/);
  const lic = read('LICENSE');
  assert.match(lic, /End-user grant: you may download, install and run/);
  assert.match(lic, /WITHOUT WARRANTY OF ANY KIND/);
  assert.match(lic, /NOT LIABLE/);
});

test('minors: exact smoke opt-in, sender url required, dynamic runningWaits', async () => {
  assert.equal(backLaw.isSmokeRun({ FORGEDRIVE_SMOKE: '1' }, []), true);
  assert.equal(backLaw.isSmokeRun({ MY_SMOKE_TEST: '1', SIMULATE_X: '1' }, []), false);
  assert.equal(backLaw.isSmokeRun({}, ['--smoke']), true);
  let handler = null, dialogOpts = null;
  const ipcMain = { handle: (name, fn) => { handler = fn; } };
  const win = { on: (ev, fn) => { win._close = fn; }, isDestroyed: () => false, close: () => {} };
  backLaw.installBackLaw({ app: { quit() {} }, ipcMain,
    dialog: { showMessageBox: async (w, o) => { dialogOpts = o; return { response: 0 }; } },
    appName: 'FORGE Drive', getRunning: () => true, runningWaits: () => false,
    cleanup: async () => {} }).guard(win);
  assert.deepEqual(handler({ senderFrame: {} }, { dirty: true }), { ok: false });
  assert.deepEqual(handler({ senderFrame: { url: 'file:///app/index.html' } }, { dirty: false }), { ok: true });
  await win._close({ preventDefault: () => {} });
  assert.match(dialogOpts.message, /while work is running\?/); // cancellable: no wait promise
});

test('minors: extended container flagged, create placement verified, mount inUse revalidated', () => {
  const d = core.parseDevices({ blockdevices: [{ name: 'sdb', path: '/dev/sdb', type: 'disk', 'log-sec': 512,
    size: 64 * 1024 ** 3, pttype: 'dos', 'log-sec': 512, mountpoints: [null], children: [
      { name: 'sdb2', path: '/dev/sdb2', type: 'part', size: 16 * 1024 ** 3, start: 16779264,
        fstype: null, mountpoints: [null], 'log-sec': 512, children: [
          { name: 'sdb5', path: '/dev/sdb5', type: 'part', size: 8 * 1024 ** 3, start: 16781312,
            fstype: 'ext4', uuid: 'u5', partuuid: 'p5', mountpoints: [null], 'log-sec': 512 }] },
    ] }]});
  assert.equal(d[0].partitions.find(p => p.path === '/dev/sdb2').extended, true);
  assert.match(read('app.js'), /if \(p\.extended\) continue;/);
  const plan = core.buildPlan(d, 'mount', '/dev/sdb5').plan;
  const changed = structuredClone(d); changed[0].partitions.find(p => p.path === '/dev/sdb5').inUse = true;
  assert.match(core.revalidate(changed, plan), /encrypted, LVM or RAID/);
  const main = read('main.js');
  assert.match(main, /partition-created/);
  assert.match(main, /p\.start === v\.start && p\.size === v\.size/);
});

test('minors: audit failure surfaced, check cancellable/bounded, SMART concurrency', () => {
  const main = read('main.js');
  assert.match(main, /auditWarning/);
  assert.match(main, /activeKind !== 'check'/);
  assert.match(main, /kind === 'check'\) return 30 \* 60 \* 1000/);
  assert.match(main, /smartRunning/);
});

test('audit: MBR extended disk allows table ops, mounted logical still blocks', () => {
  const disks = core.parseDevices({ blockdevices: [{ name: 'sdb', path: '/dev/sdb', type: 'disk', 'log-sec': 512,
    size: 64 * 1024 ** 3, pttype: 'dos', 'log-sec': 512, children: [
    { name: 'sdb1', path: '/dev/sdb1', type: 'part', size: 8 * 1024 ** 3, start: 2048, fstype: 'ext4', 'log-sec': 512 },
    { name: 'sdb2', path: '/dev/sdb2', type: 'part', size: 40 * 1024 ** 3, start: 16779264, 'log-sec': 512, children: [
      { name: 'sdb5', path: '/dev/sdb5', type: 'part', size: 10 * 1024 ** 3, start: 16781312, fstype: 'ext4', 'log-sec': 512 },
      { name: 'sdb6', path: '/dev/sdb6', type: 'part', size: 10 * 1024 ** 3, start: 37752832, fstype: 'ext4', 'log-sec': 512 } ] } ] }] });
  assert.equal(disks[0].partitions.find(p => p.path === '/dev/sdb5').logical, true);
  assert.equal(core.buildPlan(disks, 'create', '/dev/sdb', { sizeGiB: 1 }).ok, true);
  const del = core.buildPlan(disks, 'delete', '/dev/sdb5');
  assert.equal(del.ok, true);
  assert.equal(del.plan.verifyAfter.type, 'partition-deleted');
  disks[0].partitions.find(p => p.path === '/dev/sdb6').mounted = true;
  assert.equal(core.buildPlan(disks, 'delete', '/dev/sdb5').ok, false);
});

test('audit: whole-disk mount/system blocks delete revalidate; 4 primaries refuse create', () => {
  const mk = (children, extra = {}) => core.parseDevices({ blockdevices: [{ name: 'sdb', path: '/dev/sdb',
    type: 'disk', 'log-sec': 512, size: 64 * 1024 ** 3, pttype: 'dos', 'log-sec': 512, children, ...extra }] });
  const part = (n, start) => ({ name: 'sdb' + n, path: '/dev/sdb' + n, type: 'part',
    size: 4 * 1024 ** 3, start, fstype: 'ext4', 'log-sec': 512 });
  const four = mk([part(1, 2048), part(2, 8388608), part(3, 16777216), part(4, 25165824)]);
  assert.match(core.buildPlan(four, 'create', '/dev/sdb', { sizeGiB: 1 }).error, /four primary/);
  const disks = mk([part(1, 2048)]);
  const plan = core.buildPlan(disks, 'delete', '/dev/sdb1').plan;
  disks[0].mounts = ['/mnt/whole'];
  assert.match(core.revalidate(disks, plan), /whole-disk/);
  disks[0].mounts = []; disks[0].system = true;
  assert.match(core.revalidate(disks, plan), /system disk/);
  const noFs = mk([{ name: 'sdb1', path: '/dev/sdb1', type: 'part', size: 4 * 1024 ** 3, start: 2048, 'log-sec': 512 }]);
  assert.match(core.buildPlan(noFs, 'mount', '/dev/sdb1').error, /no filesystem/);
});

test('audit: create size is exact MiB in title, stdin and verify', () => {
  const disks = core.parseDevices({ blockdevices: [{ name: 'sdb', path: '/dev/sdb', type: 'disk', 'log-sec': 512,
    size: 64 * 1024 ** 3, pttype: 'gpt', 'log-sec': 512, children: [
    { name: 'sdb1', path: '/dev/sdb1', type: 'part', size: 4 * 1024 ** 3, start: 2048, fstype: 'ext4', 'log-sec': 512 } ] }] });
  const r = core.buildPlan(disks, 'create', '/dev/sdb', { sizeGiB: 0.1 });
  assert.equal(r.ok, true);
  assert.equal(r.plan.sizeBytes % (1024 * 1024), 0);
  assert.equal(r.plan.verifyAfter.size, r.plan.sizeBytes);
  assert.equal(Number(r.plan.stdin.split(',')[1]) * 512, r.plan.sizeBytes);
});

test('audit: main settlement waits for root descendants, preview kept on benign cancel', () => {
  const main = fs.readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  assert.match(main, /procDescendants\(child\.pid\)/);
  assert.match(main, /waitDescendants\(child\.__orphanWatch/);
  assert.match(main, /typedAttempts >= 3/);
  assert.match(main, /plans\.delete\(planId\); \/\/ single-use from the moment execution starts/);
  assert.match(main, /checksumVerified/);
  assert.match(main, /matchAll\(\/\(\\d\+\)\\s\+bytes\/g\)/);
  assert.match(main, /wwn: undefined/);
});
