'use strict';
/* Back law (A.R.J, 2026-12-17) for Linux/desktop apps.
   Closing the window from the root screen always asks Stay / Exit first.
   The wording is stronger when the renderer reports unsaved changes or a
   running operation, or when the main process knows work is running.
   After a confirmed Exit, cleanup runs and is awaited (bounded) so no
   zombie or orphaned child processes are left behind.
   Smoke/simulation runs bypass the prompt so automated tests can quit. */

function isSmokeRun(env = process.env, argv = process.argv) {
  if (argv.includes('--smoke') || argv.includes('--selftest')) return true;
  // Exact opt-in only: an inherited variable merely containing SMOKE /
  // SIMULATE / SELFTEST in its name must never bypass Stay/Exit.
  return env.FORGEDRIVE_SMOKE === '1';
}

function exitDialogOptions({ appName, dirty = false, running = false, runningWaits = false, detail = '' }) {
  const name = String(appName || 'This app');
  let message = `Exit ${name}?`;
  let text = 'Choose Stay to keep using the app, or Exit to close it.';
  if (running && runningWaits) {
    // Privileged work cannot be stopped safely: Exit is queued and the app
    // closes only after it finishes. Never claim both wait and stop (B4).
    message = `Exit ${name} after the running operation finishes?`;
    text = 'Exit will wait for the running operation to finish, then close ' +
      'the app. The operation will not be stopped.' +
      (dirty ? ' Unsaved changes will be discarded when it closes.' : '');
  } else if (running && dirty) {
    message = `Exit ${name} while work is running and changes are unsaved?`;
    text = 'Exiting now will stop the running operation and discard the ' +
      'unsaved changes. This cannot be undone.';
  } else if (running) {
    message = `Exit ${name} while work is running?`;
    text = 'Exiting now will stop the running operation. ' +
      'Stay to let it finish safely.';
  } else if (dirty) {
    message = `Exit ${name} with unsaved changes?`;
    text = 'Exiting now will discard the unsaved changes. ' +
      'Stay to review or save them first.';
  }
  if (detail) text = `${String(detail).slice(0, 300)}\n\n${text}`;
  return {
    type: running || dirty ? 'warning' : 'question',
    title: `Exit ${name}`,
    message,
    detail: text,
    buttons: ['Stay', 'Exit'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
}

function waitUntil(predicate, timeoutMs = 10000, intervalMs = 100) {
  return new Promise(resolve => {
    const start = Date.now();
    const tick = () => {
      let ok = false;
      try { ok = !!predicate(); } catch { ok = false; }
      if (ok || Date.now() - start >= timeoutMs) return resolve(ok);
      setTimeout(tick, intervalMs);
    };
    tick();
  });
}

/* Kill a child and its whole process group. Children are spawned with
   detached:true, so the child pid is its process-group id and a negative
   pid signals grandchildren too (a grandchild that inherited the stdout
   pipe would otherwise survive and keep 'close' from ever firing).
   Falls back to the direct child when there is no group (mock children,
   already-reaped processes). */
function killChildTree(child, signal = 'SIGTERM') {
  if (!child) return false;
  if (Number.isInteger(child.pid) && child.pid > 1) {
    try { process.kill(-child.pid, signal); return true; } catch { /* no group */ }
  }
  try { return child.kill(signal); } catch { return false; }
}

/* Settle a spawn wrapper on 'exit' after a short grace period, not only
   on 'close': 'close' waits for every inherited pipe to close, so a
   grandchild holding stdout/stderr open hangs the wrapper forever even
   after the direct child is dead. The grace period lets buffered output
   drain in the normal case (where 'close' wins and cancels this), then
   the pipes are destroyed and onSettle runs with the exit code.
   Returns a cancel function to call when the wrapper settles normally. */
function watchChildExit(child, onSettle, graceMs = 500, { waitStreams = [], maxWaitMs = 30000 } = {}) {
  let timer = null, capTimer = null, exited = false, exitCode = -1, settled = false;
  const pending = new Set();
  for (const s of waitStreams) {
    if (!s || s.readableEnded || s.destroyed || s.closed) continue;
    pending.add(s);
    const done = () => { pending.delete(s); maybeSettle(); };
    if (typeof s.once === 'function') { s.once('end', done); s.once('close', done); }
    else pending.delete(s);
  }
  function settle() {
    if (settled) return; settled = true;
    if (timer) clearTimeout(timer); if (capTimer) clearTimeout(capTimer);
    for (const s of [child.stdout, child.stderr, child.stdin]) {
      try { if (s && s.destroy) s.destroy(); } catch { /* already closed */ }
    }
    onSettle(exitCode);
  }
  function maybeSettle() {
    if (!exited || settled || pending.size) return;
    // All waited streams drained: buffered output has been delivered.
    timer = setTimeout(settle, graceMs);
  }
  const onExit = code => {
    exited = true; exitCode = code == null ? -1 : code;
    if (!pending.size) { maybeSettle(); return; }
    // A slow-draining stream (e.g. image-create stdout writing to a slow
    // disk) must not be truncated by the short grace period (Qwen M1):
    // wait for it to end, bounded by maxWaitMs so a grandchild holding
    // the pipe open still cannot hang settlement forever.
    capTimer = setTimeout(settle, Math.max(graceMs, maxWaitMs));
  };
  if (child && typeof child.once === 'function') child.once('exit', onExit);
  return () => { settled = true; if (timer) clearTimeout(timer); if (capTimer) clearTimeout(capTimer); };
}

/* SIGTERM every tracked child, wait (bounded), then SIGKILL survivors and
   wait again, so a confirmed exit leaves no zombie/orphaned processes. */
async function killChildrenAndWait(children, { termMs = 1500, killMs = 700 } = {}) {
  const list = [...children].filter(c => c && c.exitCode == null && !c.__backLawExited);
  if (!list.length) { children.clear(); return; }
  const exited = list.map(c => new Promise(resolve => {
    if (c.exitCode != null) return resolve();
    const done = () => { c.__backLawExited = true; resolve(); };
    c.once('exit', done);
    c.once('close', done);
    c.once('error', done);
  }));
  for (const c of list) killChildTree(c, 'SIGTERM');
  await Promise.race([
    Promise.all(exited),
    new Promise(r => setTimeout(r, termMs)),
  ]);
  const survivors = list.filter(c => !c.__backLawExited && c.exitCode == null);
  for (const c of survivors) killChildTree(c, 'SIGKILL');
  if (survivors.length) {
    await Promise.race([
      Promise.all(exited),
      new Promise(r => setTimeout(r, killMs)),
    ]);
  }
  children.clear();
}

function installBackLaw({ app, dialog, ipcMain, appName, getRunning, runningDetail, runningWaits = false, onExitWaiting, onExitWaitingAgain, cleanup, cleanupTimeoutMs = 30000 }) {
  let rendererState = { dirty: false, running: false, detail: '' };
  let confirmed = false;
  let asking = false;
  let cleanupWaiting = false;
  if (ipcMain && typeof ipcMain.handle === 'function' && !ipcMain.__backLawStateHandler) {
    ipcMain.__backLawStateHandler = true;
    ipcMain.handle('back-law:state', (event, state) => {
      const url = event && event.senderFrame && event.senderFrame.url;
      if (!url || !/\/index\.html($|[?#])/.test(url)) return { ok: false };
      rendererState = {
        dirty: !!(state && state.dirty),
        running: !!(state && state.running),
        detail: String((state && state.detail) || '').slice(0, 300),
      };
      return { ok: true };
    });
  }
  function guard(win) {
    if (!win || win.__backLawGuarded) return win;
    win.__backLawGuarded = true;
    win.on('close', async event => {
      if (confirmed || isSmokeRun()) return;
      event.preventDefault();
      if (asking) {
        // A second close click while asking/waiting must give feedback, not
        // be silently swallowed (B7).
        if (onExitWaitingAgain) {
          try { onExitWaitingAgain(); } catch { /* feedback only */ }
        }
        return;
      }
      asking = true;
      try {
        let mainRunning = false;
        try { mainRunning = !!(getRunning && getRunning()); } catch { mainRunning = false; }
        const running = mainRunning || rendererState.running;
        const detail = rendererState.detail ||
          (running ? String(runningDetail || '') : '');
        const { response } = await dialog.showMessageBox(win, exitDialogOptions({
          appName, dirty: rendererState.dirty, running,
          runningWaits: typeof runningWaits === 'function' ? !!runningWaits() : runningWaits, detail,
        }));
        if (response === 1) {
          if (cleanup) {
            cleanupWaiting = true;
            if (onExitWaiting) { try { onExitWaiting(); } catch { /* feedback only */ } }
            try {
              if (Number.isFinite(cleanupTimeoutMs) && cleanupTimeoutMs > 0) {
                let boundTimer = null;
                await Promise.race([
                  Promise.resolve().then(cleanup).catch(() => {}),
                  new Promise(r => { boundTimer = setTimeout(r, cleanupTimeoutMs); }),
                ]).finally(() => clearTimeout(boundTimer));
              } else {
                // No outer bound: a privileged operation must actually end
                // before the app closes; never abandon a root tool (B1/B7).
                await Promise.resolve().then(cleanup).catch(() => {});
              }
            } finally { cleanupWaiting = false; }
          }
          confirmed = true;
          if (win && !win.isDestroyed()) win.close();
          else if (app && typeof app.quit === 'function') app.quit();
        }
      } catch { /* dialog failure: stay open rather than exit silently */ }
      finally { asking = false; }
    });
    return win;
  }
  return { guard, isConfirmed: () => confirmed };
}

module.exports = { isSmokeRun, exitDialogOptions, waitUntil, killChildrenAndWait, installBackLaw, killChildTree, watchChildExit };
