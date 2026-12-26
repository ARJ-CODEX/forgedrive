'use strict';
// FORGE Drive main process by A.R.J. Sandboxed renderer, narrow validated IPC,
// no shell anywhere: every external tool is spawned with an argument array.
// Privileged work goes through pkexec with the exact previewed argv only,
// after a single-use expiring plan token and fresh re-validation.
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const { installBackLaw, killChildrenAndWait, killChildTree, watchChildExit, waitUntil } = require('./back-law');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { StringDecoder } = require('string_decoder');
const core = require('./core');

const HOME = os.homedir();
const children = new Set();
const plans = new Map();
let win = null;
let busy = false;
let activeChild = null;
let cancelRequested = false;
let activePrivilegedSpawned = false; // root tool running: cannot be signalled safely (Qwen H2)
let activeKind = null;
let smartRunning = false;

function findTool(name) {
  for (const dir of ['/usr/sbin', '/sbin', '/usr/bin', '/bin']) {
    const p = path.join(dir, name);
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch {}
  }
  return null;
}
function toolAvailable(name) { return !!findTool(name); }
// Snapshot descendant PIDs (with start times) of a pkexec wrapper before
// signalling it: if the wrapper dies but the root tool survives, settlement
// and busy must wait for the root tool too (Qwen B3, audit finding 1).
function procDescendants(rootPid) {
  const kids = new Map();
  try {
    for (const name of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue;
      try {
        const stat = fs.readFileSync('/proc/' + name + '/stat', 'utf8');
        const close = stat.lastIndexOf(')');
        const fields = stat.slice(close + 2).split(' ');
        const ppid = Number(fields[1]); const start = fields[19];
        if (!kids.has(ppid)) kids.set(ppid, []);
        kids.get(ppid).push({ pid: Number(name), start });
      } catch {}
    }
  } catch { return []; }
  const out = []; const queue = [rootPid];
  while (queue.length) {
    const cur = queue.shift();
    for (const k of (kids.get(cur) || [])) { out.push(k); queue.push(k.pid); }
  }
  return out;
}
function pidAlive({ pid, start }) {
  try {
    const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] === start;
  } catch { return false; }
}
async function waitDescendants(list) {
  while (list && list.some(pidAlive))
    await new Promise(r => setTimeout(r, 250));
}

// timeoutMs null means no timeout: filesystem-modifying tools (mkfs, fsck
// repair, resize2fs) are never hard-killed on a timer, because SIGKILL
// mid-repair can corrupt the filesystem (Qwen C7). The user can still cancel.
// Timed operations get SIGTERM first and SIGKILL only after a grace period.
function run(cmd, args, { timeoutMs = 30000, input = null, trackActive = true, mustWaitForExit = false } = {}) {
  return new Promise(resolve => {
    let out = '', err = '', done = false, child, timedOut = false;
    try { child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], detached: true }); }
    catch (e) { return resolve({ code: -1, out, err: String(e) }); }
    children.add(child); if (trackActive) activeChild = child;
    let hardTimer = null, timer = null;
    if (timeoutMs != null) timer = setTimeout(() => {
      timedOut = true;
      if (mustWaitForExit) child.__orphanWatch = procDescendants(child.pid);
      killChildTree(child, 'SIGTERM');
      if (mustWaitForExit) {
        // A pkexec root tool may ignore/refuse signals from this user
        // (EPERM). Never claim it stopped, release busy, or untrack it
        // before it actually exits (B1); keep waiting and say so.
        sendProgress({ message: 'Operation timed out. Waiting for the administrator tool to actually finish before anything else can run…' }, true);
        // No SIGKILL escalation here (Qwen B3): killing the pkexec wrapper
        // can leave the root tool running orphaned while settlement follows
        // pkexec's exit and busy is released. SIGTERM was sent to the whole
        // group; now wait for actual exit, however long it takes.
      } else {
        hardTimer = setTimeout(() => { killChildTree(child, 'SIGKILL');
          hardTimer = setTimeout(() => finish(-1), 1500); }, 10000);
      }
    }, timeoutMs);
    const cancelWatch = watchChildExit(child, code => finish(code), 500,
      { waitStreams: [child.stdout, child.stderr], maxWaitMs: 10000 });
    const outDec = new StringDecoder('utf8'), errDec = new StringDecoder('utf8');
    child.stdout.on('data', d => { if (out.length < 4_000_000) out = (out + outDec.write(d)).slice(0, 4_000_000); });
    child.stderr.on('data', d => { if (err.length < 400_000) err = (err + errDec.write(d)).slice(0, 400_000); });
    child.on('error', e => finish(-1, String(e)));
    child.on('close', code => finish(code == null ? -1 : code));
    child.stdin.on('error', () => {}); // EPIPE if the tool exits early
    if (input != null) { try { child.stdin.end(input); } catch {} }
    else { try { child.stdin.end(); } catch {} }
    function finish(code, e) {
      if (done) return; done = true;
      if (timer) clearTimeout(timer); if (hardTimer) clearTimeout(hardTimer);
      cancelWatch();
      // Never settle (and never release busy) while a captured root-tool
      // descendant of the pkexec wrapper is still alive.
      waitDescendants(child.__orphanWatch || []).then(() => {
        children.delete(child); if (activeChild === child) activeChild = null;
        resolve({ code, out, err: e || err, timedOut });
      });
    }
  });
}

async function listDevices() {
  const lsblk = findTool('lsblk');
  if (!lsblk) return { ok: false, error: 'lsblk (util-linux) was not found on this system.' };
  const r = await run(lsblk, ['-J', '-b', '-o',
    'NAME,PATH,SIZE,TYPE,FSTYPE,LABEL,UUID,PARTUUID,MOUNTPOINTS,MODEL,SERIAL,TRAN,RM,RO,ROTA,START,PARTTYPE,PTTYPE,PTUUID,WWN,LOG-SEC'],
    { trackActive: false });
  if (r.code !== 0) return { ok: false, error: 'lsblk failed: ' + (r.err || r.code) };
  try { return { ok: true, disks: core.parseDevices(JSON.parse(r.out)) }; }
  catch { return { ok: false, error: 'Could not parse lsblk output.' }; }
}

function auditPath() { return path.join(app.getPath('userData'), 'audit.jsonl'); }
async function audit(entry) {
  try {
    await fsp.mkdir(path.dirname(auditPath()), { recursive: true });
    const st = await fsp.stat(auditPath()).catch(() => null);
    if (st && st.size > 5 * 1024 * 1024)
      await fsp.rename(auditPath(), auditPath() + '.1').catch(() => {});
    const fh = await fsp.open(auditPath(), 'a');
    try {
      await fh.appendFile(JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
      await fh.sync();
    } finally { await fh.close().catch(() => {}); }
    return true;
  } catch (e) { console.error('FORGE Drive audit log write failed:', String(e)); return false; }
}
async function readAudit() {
  try {
    const older = await fsp.readFile(auditPath() + '.1', 'utf8').catch(() => '');
    const text = older + await fsp.readFile(auditPath(), 'utf8').catch(() => '');
    return text.trim().split('\n').filter(Boolean).slice(-200).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).reverse();
  } catch { return []; }
}

let lastProgressAt = 0;
function sendProgress(payload, force = false) {
  const now = Date.now();
  if (!force && now - lastProgressAt < 250) return; // throttle IPC flood (Qwen C15)
  lastProgressAt = now;
  if (win && !win.isDestroyed()) win.webContents.send('fd:progress', payload);
}

// Streaming privileged dd for image create/restore, clone and wipe.
// mode: image-create pipes stdout to a file; image-restore pipes a file to
// stdin; clone/wipe run device-to-device / zero-fill with progress on stderr.
function streamDd(plan, opts) {
  if (cancelRequested) return Promise.resolve({ ok: false, error: 'Cancelled.' });
  return new Promise(resolve => {
    const pkexec = findTool('pkexec');
    if (!pkexec) return resolve({ ok: false, error: 'pkexec (polkit) was not found; privileged operations are unavailable.' });
    const dd = findTool('dd') || 'dd';
    const argv = plan.argv.map(a => (a === 'dd' ? dd : a));
    let child, err = '', done = false, bytes = 0, streamError = null, stalled = false, lastActivity = Date.now();
    const hash = crypto.createHash('sha256');
    let outStream = null, outOpened = false;
    try { child = spawn(pkexec, argv, { stdio: ['pipe', 'pipe', 'pipe'], detached: true }); }
    catch (e) { return resolve({ ok: false, error: String(e) }); }
    children.add(child); activeChild = child; activePrivilegedSpawned = true;
    if (plan.stream === 'image-create') {
      outStream = fs.createWriteStream(opts.imagePath, { flags: 'wx', mode: 0o600 });
      outStream.once('open', () => { outOpened = true; });
      outStream.on('error', e => { streamError = String(e); err += String(e); try { child.stdout.resume(); } catch {} child.__orphanWatch = procDescendants(child.pid); killChildTree(child, 'SIGTERM'); });
      child.stdout.on('data', d => { bytes += d.length; lastActivity = Date.now(); hash.update(d);
        if (!outStream.write(d)) { child.stdout.pause();
          outStream.once('drain', () => child.stdout.resume()); }
        sendProgress({ kind: plan.kind, bytes }); });
    } else {
      child.stdout.on('data', () => {});
    }
    let inStream = null;
    if (plan.stream === 'image-restore') {
      // Stream from the already-hashed open handle, never re-open by path:
      // a path swap after hashing cannot change the restored bytes (H3).
      inStream = opts.imageHandle ? opts.imageHandle.createReadStream({ start: 0, autoClose: false })
        : fs.createReadStream(opts.imagePath);
      inStream.on('data', d => { bytes += d.length; lastActivity = Date.now(); sendProgress({ kind: plan.kind, bytes }); });
      inStream.on('error', e => { streamError = String(e); err += String(e); child.__orphanWatch = procDescendants(child.pid); killChildTree(child, 'SIGTERM'); });
      inStream.pipe(child.stdin);
    } else { try { child.stdin.end(); } catch {} }
    child.stdin.on('error', () => {}); // EPIPE when dd exits early
    child.stderr.on('data', d => {
      lastActivity = Date.now();
      const s = String(d);
      if (err.length < 200_000) err += s;
      const matches = [...s.matchAll(/(\d+)\s+bytes/g)];
      if (matches.length) { bytes = Math.max(bytes, Number(matches[matches.length - 1][1]));
        sendProgress({ kind: plan.kind, bytes }); }
    });
    // No total timeout (large disks legitimately take hours), but a stream
    // with no byte activity for 10 minutes is treated as stalled (Qwen C7).
    const stallWatch = setInterval(() => {
      if (!done && !stalled && Date.now() - lastActivity > 10 * 60 * 1000) {
        stalled = true; child.__orphanWatch = procDescendants(child.pid); killChildTree(child, 'SIGTERM');
        sendProgress({ message: 'No progress for 10 minutes. Waiting for the administrator tool to actually finish; it cannot be force-stopped safely…' }, true);
        // No SIGKILL escalation (Qwen B3) and no forced settle: killing
        // pkexec could orphan the root tool; busy stays held until the
        // whole operation actually exits (B1).
      }
    }, 30000);
    const cancelWatch = watchChildExit(child, code => finish(code), 500,
      { waitStreams: [child.stdout, child.stderr], maxWaitMs: 60000 });
    child.on('error', e => finish(-1, String(e)));
    child.on('close', code => finish(code == null ? -1 : code));
    function finish(code, e) {
      if (done) return; done = true;
      clearInterval(stallWatch);
      cancelWatch();
      if (inStream) inStream.destroy();
      const expected = plan.stream === 'image-restore' ? (opts.expectBytes || 0)
        : (plan.expect && plan.expect.size);
      const short = code === 0 && expected && bytes !== expected;
      const finishFile = async () => {
        // Final flush errors count: a truncated image is never success (C6).
        if (outStream && !streamError && code === 0 && !cancelRequested && !short) {
          try { const fh = await fsp.open(opts.imagePath, 'r'); await fh.sync(); await fh.close(); }
          catch (syncErr) { streamError = String(syncErr); }
        }
        const failed = code !== 0 || cancelRequested || short || !!streamError || stalled;
        if (failed && plan.stream === 'image-create' && opts.imagePath && outOpened)
          await fsp.unlink(opts.imagePath).catch(() => {}); // never leave a partial image; never delete a pre-existing file that blocked 'wx'
        await waitDescendants(child.__orphanWatch || []);
        children.delete(child); if (activeChild === child) activeChild = null;
        activePrivilegedSpawned = false;
        resolve({ ok: !failed, code,
        bytes, sha256: plan.stream === 'image-create' ? hash.digest('hex') : null,
        error: cancelRequested ? 'Cancelled.'
          : stalled ? 'Operation stalled with no progress for 10 minutes and has now ended. Verify the device state before retrying.'
          : short ? (plan.stream === 'image-create' ? 'Image was incomplete and was deleted.' : 'Copied byte count did not match the expected size. Verify the device state before retrying.')
          : streamError ? ('Stream error: ' + streamError)
          : (code === 0 ? null : (e || err.trim().slice(-600) || ('Exit code ' + code))) }); };
      if (outStream) outStream.end(() => finishFile()); else finishFile();
    }
  });
}

// Filesystem-modifying kinds run without a timer kill (Qwen C7); quick
// table/label operations get a generous graceful timeout.
function timeoutForKind(kind) {
  if (['format', 'repair'].includes(kind)) return null;
  if (kind === 'check') return 30 * 60 * 1000; // read-only: bounded, SIGTERM only
  if (kind === 'label') return 120000;
  return 300000; // create, delete, grow table step
}
async function verifyTableRefresh(plan, attempts = 1) {
  if (!plan.verifyAfter) return true;
  for (let i = 0; i < attempts; i++) {
    if (await verifyTableOnce(plan)) return true;
    if (i + 1 < attempts) await new Promise(r => setTimeout(r, 700));
  }
  return false;
}
async function verifyTableOnce(plan) {
  const fresh = await listDevices();
  if (!fresh.ok) return false;
  const v = plan.verifyAfter;
  if (v.type === 'partition-count-greater' || v.type === 'partition-created') {
    const d = core.findDisk(fresh.disks, v.diskPath);
    if (!d || d.partitions.length <= v.count) return false;
    if (v.type === 'partition-count-greater') return true;
    // Placement is verified, not just count: sfdisk --append must have
    // created the partition at the previewed start with the previewed size.
    return d.partitions.some(p => p.start === v.start && p.size === v.size);
  }
  if (v.type === 'partition-deleted' || v.type === 'partition-absent') {
    const d = core.findDisk(fresh.disks, v.diskPath);
    if (!d) return false;
    if (v.type === 'partition-absent') return !core.findPartition(fresh.disks, v.devicePath);
    // Logical partitions renumber after delete, so verify by count/UUID,
    // never by the old path alone.
    return d.partitions.length < v.count &&
      (!v.partUuid || !d.partitions.some(p => p.partUuid === v.partUuid));
  }
  const found = core.findPartition(fresh.disks, v.devicePath);
  if (v.type === 'partition-grown') return !!found && found.part.size > v.size;
  return true;
}
async function executePlan(plan, opts = {}) {
  if (cancelRequested) return { ok: false, error: 'Cancelled.' };
  // Final re-validation immediately before spawn narrows the TOCTOU window
  // between preview/dialog/hash and the privileged tool starting (H3).
  const fresh = await listDevices();
  if (!fresh.ok) return fresh;
  const invalid = core.revalidate(fresh.disks, plan);
  if (invalid) return { ok: false, error: invalid };
  if (cancelRequested) return { ok: false, error: 'Cancelled.' };
  if (plan.privileged === false) {
    const tool = findTool(plan.argv[0]);
    if (!tool) return { ok: false, error: plan.argv[0] + ' was not found on this system.' };
    const r = await run(tool, plan.argv.slice(1), { timeoutMs: 60000, mustWaitForExit: true });
    if (cancelRequested) return { ok: false, error: 'Cancelled.' };
    return { ok: r.code === 0, output: (r.out + r.err).trim().slice(-2000),
      error: r.code === 0 ? null : (r.timedOut ? 'Operation timed out and has now ended. Verify the device state before retrying.'
        : (r.err.trim().slice(-600) || ('Exit code ' + r.code))) };
  }
  if (plan.stream) return streamDd(plan, opts);
  const pkexec = findTool('pkexec');
  if (!pkexec) return { ok: false, error: 'pkexec (polkit) was not found; privileged operations are unavailable.' };
  const tool = findTool(plan.argv[0]);
  if (!tool) return { ok: false, error: plan.argv[0] + ' was not found on this system. Install the matching filesystem tools and try again.' };
  activePrivilegedSpawned = true;
  const r = await run(pkexec, [tool, ...plan.argv.slice(1)],
    { timeoutMs: timeoutForKind(plan.kind), input: plan.stdin || null, mustWaitForExit: true });
  activePrivilegedSpawned = false;
  let output = (r.out + '\n' + r.err).trim().slice(-3000);
  if (cancelRequested) return { ok: false, output, error: 'Cancelled.' };
  // e2fsck: repair exit 1/2 = errors corrected (success); check exit 4 = errors found.
  const fsckCorrected = plan.kind === 'repair' && ((plan.argv[0] === 'fsck.ext4' && [1, 2].includes(r.code)) || (plan.argv[0] === 'fsck.vfat' && r.code === 1));
  if (r.code !== 0 && !fsckCorrected) return { ok: false, output,
    error: r.timedOut ? 'Operation timed out and has now ended. Verify the device state before retrying.'
      : (plan.kind === 'check' && (r.code === 4 || (plan.argv[0] === 'fsck.vfat' && r.code === 1)) ? 'Filesystem errors were found. Run Repair filesystem, or back up and reformat.'
      : (r.err.trim().slice(-600) || ('Exit code ' + r.code))) };
  if (fsckCorrected) output += '\nFilesystem errors were corrected.';
  let refreshFailed = false;
  for (const step of (plan.thenSteps || (plan.thenArgv ? [plan.thenArgv] : []))) {
    if (cancelRequested) return { ok: false, output, error: 'The main operation already completed, but its follow-up step was cancelled. Verify the device state and create a new preview before retrying.' };
    const isRefresh = step[0] === 'partprobe' || step[0] === 'udevadm';
    if (!isRefresh && refreshFailed && !(await verifyTableRefresh(plan)))
      return { ok: false, output, error: 'The partition table changed, but the kernel did not refresh it (partprobe failed). Reboot or re-plug the disk, then create a new preview. The filesystem was not resized.' };
    if (step[0] === 'resize2fs' && plan.verifyGrowFrom != null) {
      const fresh2 = await listDevices();
      const found = fresh2.ok && core.findPartition(fresh2.disks, plan.devicePath);
      if (!found || found.part.size <= plan.verifyGrowFrom)
        return { ok: false, output, error: 'The partition did not grow in the kernel view, so the filesystem was not resized. Reboot or re-plug the disk and try again.' };
    }
    if (cancelRequested) return { ok: false, output, error: 'The main operation already completed, but its follow-up step was cancelled. Verify the device state before retrying.' };
    const tool2 = findTool(step[0]);
    if (!tool2) {
      if (isRefresh) { refreshFailed = true; continue; }
      return { ok: false, output, error: 'Partition grown, but ' + step[0] + ' was not found to grow the filesystem.' };
    }
    activePrivilegedSpawned = true;
    const r2 = await run(pkexec, [tool2, ...step.slice(1)],
      { timeoutMs: step[0] === 'resize2fs' ? null : (step[0] === 'udevadm' ? 60000 : 120000),
        mustWaitForExit: true });
    activePrivilegedSpawned = false;
    output += '\n' + (r2.out + '\n' + r2.err).trim().slice(-2000);
    if (cancelRequested) return { ok: false, output, error: 'Cancelled.' };
    if (r2.code !== 0) {
      if (isRefresh) { refreshFailed = true; continue; } // verified below, never silently ignored (H4)
      return { ok: false, output, error: 'Filesystem grow failed: ' + (r2.err.trim().slice(-400) || r2.code) };
    }
  }
  if (!(await verifyTableRefresh(plan, 6)))
    return { ok: false, output, error: 'The partition table changed, but the kernel view did not confirm the new layout. Reboot or re-plug the disk before using it.' };
  return { ok: true, output };
}

async function imagesDir() {
  const dir = path.join(HOME, 'FORGEDriveImages');
  const st = await fsp.lstat(dir).catch(() => null);
  if (st && (st.isSymbolicLink() || !st.isDirectory()))
    throw new Error('FORGEDriveImages exists but is not a real folder; refusing to follow it.');
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  const after = await fsp.lstat(dir);
  if (after.isSymbolicLink() || !after.isDirectory())
    throw new Error('FORGEDriveImages is not a real folder; refusing to follow it.');
  return dir;
}
function shellQuote(a) {
  const v = String(a);
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(v) ? v : "'" + v.replace(/'/g, "'\\''") + "'";
}
function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 800, minWidth: 860, minHeight: 600,
    backgroundColor: '#0b0b10', title: 'FORGE Drive',
    icon: path.join(__dirname, 'icon-512.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(({ url }) => {
    // A.R.J link icons open in the system browser; nothing else may.
    if (['https://github.com/ARJ-CODEX', 'https://arj-apps.pages.dev', 'https://arj-donate.pages.dev'].includes(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    const indexUrl = require('url').pathToFileURL(path.join(__dirname, 'index.html')).href;
    if (url !== indexUrl) e.preventDefault();
  });
  win.webContents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  win.loadFile(path.join(__dirname, 'index.html'));
  const exitWaiting = () => sendProgress({ exitWaiting: true,
    message: 'Exit requested. FORGE Drive will close when the running operation finishes; it cannot be stopped safely. If an administrator password prompt is open, it still needs your answer.' }, true);
  installBackLaw({ app, dialog, ipcMain, appName: 'FORGE Drive',
    getRunning: () => busy, runningWaits: () => activePrivilegedSpawned && activeKind !== 'check',
    runningDetail: 'A disk operation is running. Once a privileged operation has started it cannot be stopped safely.',
    onExitWaiting: exitWaiting, onExitWaitingAgain: exitWaiting,
    cleanupTimeoutMs: null, // never abandon a running root tool (B1/B7)
    cleanup: async () => {
      if (activePrivilegedSpawned && activeKind === 'check') {
        cancelRequested = true;
        if (activeChild) { activeChild.__orphanWatch = procDescendants(activeChild.pid); killChildTree(activeChild, 'SIGTERM'); }
        // Never abandon a root check tool on a timer (Qwen low): SIGTERM was
        // sent, but closing waits until it has actually exited.
        const reminder = setInterval(exitWaiting, 30000);
        try { await waitUntil(() => !busy, Number.MAX_SAFE_INTEGER, 250); }
        finally { clearInterval(reminder); }
        return;
      }
      if (activePrivilegedSpawned) {
        const reminder = setInterval(exitWaiting, 30000);
        try { await waitUntil(() => !busy, Number.MAX_SAFE_INTEGER, 250); }
        finally { clearInterval(reminder); }
        return;
      }
      cancelRequested = true;
      await killChildrenAndWait(children, { termMs: 4000, killMs: 2000 });
      // Do not close while execute/benchmark is still unwinding (dialog or
      // hashing phase): wait, bounded, for busy to clear.
      await waitUntil(() => !busy, Number.MAX_SAFE_INTEGER, 100);
    } }).guard(win);
}

// One instance only: two copies must never run destructive work in parallel
// (Qwen C14).
const gotInstanceLock = app.requestSingleInstanceLock();
if (!gotInstanceLock) app.quit();
app.on('second-instance', () => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});
function trustedSender(e) { return !!win && !win.isDestroyed() && e.sender === win.webContents; }
if (gotInstanceLock) app.whenReady().then(() => {
  ipcMain.handle('fd:devices', async (e) => trustedSender(e) ? listDevices() : { ok: false, error: 'Untrusted sender.' });
  ipcMain.handle('fd:tools', async (e) => {
    if (!trustedSender(e)) return {};
    const names = [...new Set(['pkexec', 'lsblk', 'udisksctl', 'smartctl', 'sfdisk', 'dd',
      'partprobe', 'udevadm', 'resize2fs',
      ...Object.values(core.FILESYSTEMS).flatMap(f => [f.mkfs, f.labelTool && f.labelTool[0], f.check && f.check[0], f.repair && f.repair[0]].filter(Boolean))])];
    const out = {};
    for (const n of names) out[n] = toolAvailable(n);
    return out;
  });
  ipcMain.handle('fd:smart', async (e, { devicePath } = {}) => {
    if (!trustedSender(e)) return { ok: false, error: 'Untrusted sender.' };
    if (busy || smartRunning) return { ok: false, error: 'Another operation is already running.' };
    smartRunning = true;
    try {
    if (!/^\/dev\/[a-zA-Z0-9]+$/.test(devicePath || '')) return { ok: false, error: 'Invalid device.' };
    const smartctl = findTool('smartctl');
    if (!smartctl) return { ok: false, unavailable: true,
      error: 'smartctl (smartmontools) is not installed, so SMART health cannot be read. Install smartmontools to enable it.' };
    const listed = await listDevices();
    if (!listed.ok || !core.findDisk(listed.disks, devicePath))
      return { ok: false, error: 'Unknown disk. Refresh and try again.' };
    const r = await run(smartctl, ['-j', '-a', devicePath], { timeoutMs: 60000, trackActive: false });
    let smart = null;
    try { smart = core.parseSmart(JSON.parse(r.out)); } catch { /* handled below */ }
    if (!smart) return { ok: false, error: 'smartctl returned no readable data for this device' +
      (r.err && r.err.trim() ? ': ' + r.err.trim().slice(-300) : ' (common with USB bridges).') };
    // Exit-status bits 1/2/4 are command/device errors; bit 8 (SMART
    // failing) is real health data and stays a successful read (B2).
    if (smart.error) return { ok: false, smart, error: 'SMART could not be read: ' + smart.error };
    if ((r.code & 7) && smart.status === 'Unknown' && !smart.attrs.length && !smart.nvme)
      return { ok: false, smart, error: 'SMART could not be read (smartctl exit ' + r.code + ')' +
        (smart.messages[0] ? ': ' + smart.messages[0] : '. Permission or a USB bridge limit is common.') };
    return { ok: true, smart };
    } finally { smartRunning = false; }
  });
  ipcMain.handle('fd:plan', async (e, { kind, devicePath, opts } = {}) => {
    if (!trustedSender(e)) return { ok: false, error: 'Untrusted sender.' };
    if (busy || smartRunning) return { ok: false, error: 'Another operation is already running.' };
    const listed = await listDevices();
    if (!listed.ok) return listed;
    const built = core.buildPlan(listed.disks, kind, devicePath, opts || {});
    if (!built.ok) return built;
    const plan = built.plan;
    {
      for (const step of [plan.argv, ...(plan.thenSteps || [])]) {
        if (!toolAvailable(step[0]) && step[0] !== 'partprobe' && step[0] !== 'udevadm')
          return { ok: false, error: step[0] + ' was not found on this system. Install the matching tools first; nothing was changed.' };
      }
    }
    for (const [id, e] of plans) if (Date.now() > e.expires) plans.delete(id);
    if (plans.size > 32) plans.delete(plans.keys().next().value);
    if (plan.privileged !== false && !toolAvailable('pkexec'))
      return { ok: false, error: 'pkexec (polkit) was not found; privileged operations are unavailable on this system.' };
    const id = crypto.randomBytes(16).toString('hex');
    plans.set(id, { plan, opts: opts || {}, expires: Date.now() + 5 * 60 * 1000 });
    return { ok: true, planId: id, plan: { kind: plan.kind, title: plan.title, detail: plan.detail,
      destructive: plan.destructive, typed: plan.typed,
      size: plan.sizeBytes || (plan.expect && plan.expect.size) || null,
      command: (plan.privileged === false ? '' : 'pkexec ') + plan.argv.map(shellQuote).join(' ') +
        (plan.stdin ? '  [input: ' + plan.stdin.trim() + ']' : '') +
        (plan.thenSteps || []).map(st => '  &&  pkexec ' + st.map(shellQuote).join(' ')).join('') } };
  });
  ipcMain.handle('fd:execute', async (e, { planId, typed } = {}) => {
    if (!trustedSender(e)) return { ok: false, error: 'Untrusted sender.' };
    if (busy || smartRunning) return { ok: false, error: 'Another operation is already running.' };
    busy = true; cancelRequested = false; activePrivilegedSpawned = false; // synchronous, before any await (C8)
    let imageHandle = null;
    try {
    const entry = plans.get(planId);
    if (!entry) return { ok: false, error: 'This preview is no longer valid. Create a new preview.' };
    if (Date.now() > entry.expires) { plans.delete(planId);
      return { ok: false, error: 'This preview expired. Create a new preview.' }; }
    const { plan, opts } = entry; activeKind = plan.kind;
    if (plan.typed && typed !== plan.typed) {
      entry.typedAttempts = (entry.typedAttempts || 0) + 1;
      if (entry.typedAttempts >= 3) plans.delete(planId);
      return { ok: false, error: 'Type ' + plan.typed + ' exactly to confirm.' +
        (entry.typedAttempts >= 3 ? ' This preview is no longer valid; create a new preview.' : '') };
    }
    const listed = await listDevices();
    if (!listed.ok) return listed;
    if (cancelRequested) return { ok: false, error: 'Cancelled.' };
    const invalid = core.revalidate(listed.disks, plan);
    if (invalid) { plans.delete(planId); return { ok: false, error: invalid }; }
      const runOpts = {};
      if (plan.stream === 'image-create') {
        const dir = await imagesDir();
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        runOpts.imagePath = path.join(dir, `${path.basename(plan.devicePath)}-${stamp}.img`);
        const st = await fsp.statfs(dir).catch(() => null);
        if (st && st.bavail * st.bsize < plan.expect.size)
          return { ok: false, error: 'Not enough free space for this image. Nothing was changed.' };
      }
      if (plan.stream === 'image-restore') {
        const picked = await dialog.showOpenDialog(win, { title: 'Choose disk image',
          properties: ['openFile'], filters: [{ name: 'Disk image', extensions: ['img', 'iso', 'bin'] }] });
        if (picked.canceled || !picked.filePaths[0]) return { ok: false, error: 'No image selected. Nothing was changed.' };
        if (cancelRequested) return { ok: false, error: 'Cancelled.' };
        runOpts.imagePath = picked.filePaths[0];
        runOpts.expectBytes = 0;
        imageHandle = await fsp.open(runOpts.imagePath, 'r');
        runOpts.imageHandle = imageHandle;
        const stat = await imageHandle.stat();
        if (!stat.isFile() || stat.size === 0)
          return { ok: false, error: 'Choose a non-empty image file. Nothing was changed.' };
        // Device may have changed while the dialog was open: re-check fresh.
        const fresh = await listDevices();
        if (!fresh.ok) return fresh;
        const invalidNow = core.revalidate(fresh.disks, plan);
        if (invalidNow) { plans.delete(planId); return { ok: false, error: invalidNow }; }
        const foundNow = core.findPartition(fresh.disks, plan.devicePath);
        if (foundNow && stat.size > foundNow.part.size)
          return { ok: false, error: 'Image (' + core.human(stat.size) + ') is larger than ' + plan.devicePath + ' (' + core.human(foundNow.part.size) + '). Nothing was changed.' };
        const sidecar = await fsp.readFile(runOpts.imagePath + '.sha256', 'utf8').catch(() => null);
        runOpts.checksumVerified = false; runOpts.checksumWant = null;
        if (sidecar) {
          const want = (sidecar.trim().split(/\s+/)[0] || '').toLowerCase();
          const hash = crypto.createHash('sha256');
          for await (const chunk of imageHandle.createReadStream({ start: 0, autoClose: false })) {
            if (cancelRequested) return { ok: false, error: 'Cancelled.' };
            hash.update(chunk);
          }
          if (!/^[0-9a-f]{64}$/.test(want) || hash.digest('hex') !== want)
            return { ok: false, error: 'Image checksum does not match its .sha256 file. Nothing was changed.' };
          runOpts.checksumVerified = true; runOpts.checksumWant = want;
        }
      }
      if (plan.stream === 'image-restore') {
        runOpts.expectBytes = (await imageHandle.stat()).size;
        const hasSidecar = runOpts.checksumVerified;
        const { response } = await dialog.showMessageBox(win, {
          type: 'warning', title: 'Restore image', buttons: ['Cancel', 'Restore'],
          defaultId: 0, cancelId: 0, noLink: true,
          message: 'Restore this image onto ' + plan.devicePath + '?',
          detail: path.basename(runOpts.imagePath) + ' (' + core.human(runOpts.expectBytes) + ')\n' +
            (hasSidecar ? 'SHA-256 checksum verified against its .sha256 file.'
                        : 'No .sha256 checksum file was found, so the image was NOT verified.') +
            '\nThis overwrites the partition from its start and cannot be undone.' });
        if (response !== 1) return { ok: false, error: 'Restore cancelled. Nothing was changed.' };
        // The image must not have changed while the dialog was open.
        const afterStat = await imageHandle.stat();
        if (afterStat.size !== runOpts.expectBytes)
          return { ok: false, error: 'The image file changed size while confirming. Nothing was changed.' };
        if (runOpts.checksumVerified) {
          const hash2 = crypto.createHash('sha256');
          for await (const chunk of imageHandle.createReadStream({ start: 0, autoClose: false })) {
            if (cancelRequested) return { ok: false, error: 'Cancelled.' };
            hash2.update(chunk);
          }
          if (hash2.digest('hex') !== runOpts.checksumWant)
            return { ok: false, error: 'The image file changed while confirming. Nothing was changed.' };
        }
      }
      if (cancelRequested) return { ok: false, error: 'Cancelled.' };
      plans.delete(planId); // single-use from the moment execution starts
      const result = await executePlan(plan, runOpts);
      if (result.ok && plan.stream === 'image-create' && runOpts.imagePath) {
        try {
          await fsp.writeFile(runOpts.imagePath + '.sha256',
            result.sha256 + '  ' + path.basename(runOpts.imagePath) + '\n', { flag: 'wx' });
        } catch { result.ok = false; result.error = 'Image was created, but its .sha256 checksum file could not be written.'; }
        result.imagePath = runOpts.imagePath;
      }
      const auditOk = await audit({ kind: plan.kind, device: plan.devicePath, target: plan.targetPath || null,
        argv: plan.argv, ok: result.ok, error: result.error || null });
      if (!auditOk) result.auditWarning = 'The operation finished, but writing the local audit log failed.';
      return result;
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
    finally { if (imageHandle) await imageHandle.close().catch(() => {});
      busy = false; activeKind = null; activePrivilegedSpawned = false; }
  });
  ipcMain.handle('fd:cancel', async (e) => {
    if (!trustedSender(e)) return { ok: false, error: 'Untrusted sender.' };
    if (activePrivilegedSpawned && activeKind !== 'check')
      return { ok: false, error: 'This operation has already started with administrator rights and cannot be stopped safely. Let it finish; stopping it could corrupt the filesystem.' };
    // A read-only filesystem check writes nothing, so it may be cancelled
    // with SIGTERM instead of wedging the app until it ends on its own.
    cancelRequested = true;
    if (activeChild) { activeChild.__orphanWatch = procDescendants(activeChild.pid); killChildTree(activeChild, 'SIGTERM'); }
    return { ok: true };
  });
  ipcMain.handle('fd:benchmark', async (e) => {
    if (!trustedSender(e)) return { ok: false, error: 'Untrusted sender.' };
    if (busy || smartRunning) return { ok: false, error: 'Another operation is already running.' };
    busy = true; cancelRequested = false; activeKind = 'benchmark'; // synchronous, before any await (C8)
    const file = path.join(HOME, '.forgedrive-bench-' +
      crypto.randomBytes(8).toString('hex') + '.tmp');
    const size = 256 * 1024 * 1024, chunk = Buffer.alloc(4 * 1024 * 1024, 0x5a);
    let fh = null, rh = null;
    try {
      const st = await fsp.statfs(HOME).catch(() => null);
      if (st && st.bavail * st.bsize < size * 2) return { ok: false, error: 'Not enough free space for the benchmark file.' };
      let t = Date.now();
      fh = await fsp.open(file, 'wx', 0o600);
      for (let written = 0; written < size; written += chunk.length) { if (cancelRequested) throw new Error('Cancelled.'); await fh.write(chunk); }
      await fh.sync(); await fh.close(); fh = null;
      const writeMs = Date.now() - t;
      t = Date.now();
      rh = await fsp.open(file, 'r');
      const buf = Buffer.alloc(4 * 1024 * 1024);
      let read = 0;
      while (read < size) { if (cancelRequested) throw new Error('Cancelled.'); const { bytesRead } = await rh.read(buf, 0, buf.length, read); if (!bytesRead) break; read += bytesRead; }
      await rh.close(); rh = null;
      if (read !== size) throw new Error('Benchmark file was short (' + read + ' of ' + size + ' bytes); result discarded.');
      const readMs = Date.now() - t;
      const rate = ms => Math.round(size / 1048576 / (Math.max(1, ms) / 1000));
      return { ok: true, size, writeMBs: rate(writeMs), readMBs: rate(readMs) };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
    finally { if (fh) await fh.close().catch(() => {});
      if (rh) await rh.close().catch(() => {});
      await fsp.unlink(file).catch(() => {});
      busy = false; activeKind = null; }
  });
  ipcMain.handle('fd:audit', async (e) => trustedSender(e) ? readAudit() : []);
  ipcMain.handle('fd:export-report', async (e) => {
    if (!trustedSender(e)) return { ok: false, error: 'Untrusted sender.' };
    if (busy || smartRunning) return { ok: false, error: 'Wait for the running operation to finish before exporting a report.' };
    try {
      const listed = await listDevices();
      if (!listed.ok) return { ok: false, error: 'Report export failed: ' + listed.error };
      const report = { app: 'FORGE Drive', owner: 'A.R.J', exportedAt: new Date().toISOString(),
        disks: listed.ok ? listed.disks.map(d => ({ ...d, serial: undefined, wwn: undefined,
          ptuuid: undefined,
          partitions: d.partitions.map(p => ({ ...p, uuid: undefined, partUuid: undefined })) })) : [],
        audit: (await readAudit()).map(a => ({ ...a, argv: undefined })) };
      let file = null;
      for (let attempt = 0; attempt < 5 && !file; attempt++) {
        const candidate = path.join(HOME, 'FORGEDrive-report-' +
          new Date().toISOString().replace(/[:.]/g, '-') + '-' +
          crypto.randomBytes(4).toString('hex') + '.json');
        try {
          const fh = await fsp.open(candidate, 'wx', 0o600);
          await fh.writeFile(JSON.stringify(report, null, 2));
          await fh.sync(); await fh.close();
          file = candidate;
        } catch (err) { if (err.code !== 'EEXIST') throw err; }
      }
      if (!file) return { ok: false, error: 'Report export failed: could not create a unique file.' };
      return { ok: true, file };
    } catch (err) { return { ok: false, error: 'Report export failed: ' + String(err && err.message || err) }; }
  });
  ipcMain.handle('fd:open-images', async (e) => {
    if (!trustedSender(e)) return { ok: false, error: 'Untrusted sender.' };
    if (busy || smartRunning) return { ok: false, error: 'Wait for the running operation to finish first.' };
    try {
      const dir = await imagesDir();
      const openError = await shell.openPath(dir); // resolves to '' or an error string
      if (openError) return { ok: false, error: 'Could not open the images folder: ' + openError };
      return { ok: true, dir };
    } catch (err) { return { ok: false, error: 'Could not open the images folder: ' + String(err && err.message || err) }; }
  });
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => app.quit());
