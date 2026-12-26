'use strict';
/* FORGE Drive renderer by A.R.J. All device text is rendered as text nodes. */
const api = window.forgeDrive;
const $ = sel => document.querySelector(sel);
const state = { view: 'overview', disks: [], tools: {}, busy: false, smartBusy: false, exportBusy: false };
const VIEWS = [
  ['overview', 'Overview', 'Your disks at a glance'],
  ['partitions', 'Partitions', 'Format, label, check, clone, wipe and more'],
  ['health', 'Drive health', 'SMART status where available'],
  ['benchmark', 'Benchmark', 'Sequential speed of your home drive'],
  ['history', 'History', 'Local audit log of executed operations'],
  ['guide', 'User guide', 'How everything works, safely'],
  ['settings', 'Settings & support', 'Motion, report export and support'],
];
function h(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
}
function human(bytes) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let v = Number(bytes) || 0, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return (i === 0 ? Math.round(v) : v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2)) + ' ' + units[i];
}
let toastTimer = null;
function toast(message) {
  const t = $('#toast');
  t.textContent = message;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 4200);
}
function badge(text, cls) { return h('span', 'badge' + (cls ? ' ' + cls : ''), text); }
if (api.onProgress) api.onProgress(p => {
  if (!p || !p.message) return;
  if (!document.querySelector('.modal-card')) toast(p.message);
  const pt = document.querySelector('#progressText');
  if (pt) pt.textContent = p.message;
});

function buildNav() {
  const nav = $('#nav');
  nav.replaceChildren();
  for (const [id, title] of VIEWS) {
    const b = h('button', id === state.view ? 'active' : '');
    b.append(h('span', 'dot'), document.createTextNode(title));
    b.addEventListener('click', () => { state.view = id; closeDrawer(); render(); });
    nav.append(b);
  }
}
function closeDrawer() { $('#drawer').classList.remove('open'); $('#scrim').hidden = true; $('#menuBtn').setAttribute('aria-expanded', 'false'); }
$('#menuBtn').addEventListener('click', () => { const open = $('#drawer').classList.toggle('open'); $('#scrim').hidden = !open; $('#menuBtn').setAttribute('aria-expanded', String(open)); });
$('#scrim').addEventListener('click', closeDrawer);
$('#refreshBtn').addEventListener('click', () => load(true));
const reduceMotion = $('#reduceMotion');
reduceMotion.checked = localStorage.getItem('fd-reduce-motion') === '1';
document.body.classList.toggle('reduce-motion', reduceMotion.checked);
reduceMotion.addEventListener('change', () => {
  localStorage.setItem('fd-reduce-motion', reduceMotion.checked ? '1' : '0');
  document.body.classList.toggle('reduce-motion', reduceMotion.checked);
  const settingsCb = $('#settingsReduceMotion');
  if (settingsCb) settingsCb.checked = reduceMotion.checked;
});

let loadSeq = 0;
async function load(announce) {
  const seq = ++loadSeq;
  let devices, tools;
  try { [devices, tools] = await Promise.all([api.devices(), api.tools()]); }
  catch { if (seq === loadSeq) { toast('Could not read devices.'); render(); } return; }
  if (seq !== loadSeq) return; // a newer refresh superseded this one
  state.tools = tools || {};
  if (!devices.ok) { toast(devices.error); state.disks = []; }
  else state.disks = devices.disks;
  if (announce) toast('Refreshed: ' + state.disks.length + ' disk(s).');
  render();
}

function partMap(disk) {
  const map = h('div', 'partmap');
  map.setAttribute('role', 'img');
  map.setAttribute('aria-label', 'Partition map of ' + disk.path);
  let used = 0;
  for (const p of disk.partitions) {
    if (p.extended) continue; // container bytes are its logical children; never double-count
    const seg = h('div', 'seg ' + (p.system ? 'sys' : 'data'),
      disk.size > 0 && p.size / disk.size > 0.09 ? p.name : '');
    seg.style.width = Math.max(0.4, disk.size > 0 ? (p.size / disk.size) * 100 : 0.4) + '%';
    seg.title = `${p.path} · ${human(p.size)} · ${p.fstype || 'no filesystem'}`;
    map.append(seg); used += p.size;
  }
  const free = disk.size - used;
  if (free > disk.size * 0.01) {
    const seg = h('div', 'seg free', disk.size > 0 && free / disk.size > 0.09 ? 'free' : '');
    seg.style.width = (disk.size > 0 ? (free / disk.size) * 100 : 0) + '%';
    seg.title = 'Unallocated · ' + human(free);
    map.append(seg);
  }
  if (!disk.partitions.length) map.append(h('div', 'seg free', 'no partitions'));
  return map;
}

function diskCard(disk, withActions) {
  const card = h('article', 'card');
  card.append(h('h3', '', (disk.model || 'Disk') + '  ·  ' + disk.path));
  card.append(h('p', 'sub', human(disk.size) + (disk.transport ? ' · ' + disk.transport.toUpperCase() : '') +
    (disk.serial ? ' · S/N ' + disk.serial : '')));
  const badges = h('div');
  badges.append(badge(disk.rotational ? 'HDD' : 'SSD / flash', 'gold'));
  if (disk.removable) badges.append(badge('Removable'));
  if (disk.system) badges.append(badge('System disk', 'red'));
  if (disk.readOnly) badges.append(badge('Read-only', 'red'));
  badges.append(badge(disk.partitions.length + ' partition(s)'));
  card.append(badges, partMap(disk));
  if (withActions && !disk.system && !disk.readOnly) {
    const row = h('div', 'row');
    const create = h('button', 'btn ghost small', 'Create partition in free space');
    create.addEventListener('click', () => opForm('create', disk.path, disk));
    row.append(create);
    card.append(row);
  }
  return card;
}

function viewOverview(root) {
  if (!state.disks.length) { root.append(h('div', 'empty', 'No disks found. Connect a drive and press Refresh.')); return; }
  const grid = h('div', 'grid');
  for (const disk of state.disks) grid.append(diskCard(disk, false));
  root.append(grid);
  const note = h('div', 'notice',
    'Gold segments are data partitions, red segments are system partitions (never modified), ' +
    'hatched space is unallocated. Open Partitions to format, clone, image, wipe and more — ' +
    'every operation is previewed with its exact command before anything runs.');
  root.append(note);
}

const ACTIONS = [
  ['format', 'Format…'], ['label', 'Label…'], ['check', 'Check filesystem'],
  ['repair', 'Repair filesystem'], ['grow', 'Grow into free space'],
  ['image-create', 'Create image'], ['image-restore', 'Restore image…'],
  ['clone', 'Clone to…'], ['wipe', 'Secure wipe'], ['delete', 'Delete partition'],
];
function viewPartitions(root) {
  for (const disk of state.disks) {
    root.append(diskCard(disk, true));
    if (!disk.partitions.length) continue;
    const card = h('article', 'card');
    card.style.margin = '14px 0 22px';
    const table = h('table');
    const head = h('tr');
    for (const t of ['Partition', 'Size', 'Filesystem', 'Label', 'Mounted at', 'Actions']) head.append(h('th', '', t));
    table.append(head);
    for (const p of disk.partitions) {
      const tr = h('tr');
      tr.append(h('td', '', p.path + (p.system ? '  (system)' : '')));
      tr.append(h('td', '', human(p.size)));
      tr.append(h('td', '', p.fstype || '—'));
      tr.append(h('td', '', p.label || '—'));
      tr.append(h('td', '', p.mounted ? p.mounts.join(', ') : '—'));
      const actions = h('td');
      const row = h('div', 'row');
      const mountBtn = h('button', 'btn ghost small', p.mounted ? 'Unmount' : 'Mount');
      mountBtn.disabled = p.system || (p.inUse && !p.mounted);
      mountBtn.addEventListener('click', () => requestPlan(p.mounted ? 'unmount' : 'mount', p.path, {}));
      row.append(mountBtn);
      const select = h('select');
      select.setAttribute('aria-label', 'Operation for ' + p.path);
      select.append(new Option('Operation…', ''));
      for (const [kind, label] of ACTIONS) {
        const opt = new Option(label, kind);
        if (kind === 'repair' && !['ext4', 'xfs', 'vfat'].includes(p.fstype)) opt.disabled = true;
        if (kind === 'grow' && (p.fstype !== 'ext4' || disk.partitions[disk.partitions.length - 1].path !== p.path)) opt.disabled = true;
        select.append(opt);
      }
      select.disabled = p.system || p.mounted || p.inUse || disk.readOnly || p.readOnly;
      select.title = p.system ? 'System partitions are never modified.'
        : p.mounted ? 'Unmount this partition first.'
        : p.inUse ? 'Close the encrypted, LVM or RAID volume first.' : '';
      select.addEventListener('change', () => {
        if (select.value) opForm(select.value, p.path, disk, p);
        select.value = '';
      });
      row.append(select);
      actions.append(row);
      tr.append(actions);
      table.append(tr);
    }
    const tableWrap = h('div', 'table-wrap'); tableWrap.append(table);
    card.append(tableWrap);
    root.append(card);
  }
  if (!state.disks.length) root.append(h('div', 'empty', 'No disks found.'));
}

let focusBeforeModal = null;
function modal(title) {
  const rootEl = $('#modalRoot');
  if (!rootEl.querySelector('.modal-card')) focusBeforeModal = document.activeElement;
  rootEl.replaceChildren();
  const wrap = h('div', 'modal');
  const card = h('div', 'modal-card');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-label', title);
  card.tabIndex = -1;
  card.append(h('h2', '', title));
  wrap.append(card);
  wrap.addEventListener('click', e => { if (e.target === wrap && !state.busy) closeModal(); });
  rootEl.append(wrap);
  const appEl = $('#app');
  if (appEl) { appEl.inert = true; appEl.setAttribute('aria-hidden', 'true'); }
  card.focus();
  reportExitState();
  return card;
}
function reportExitState() {
  if (api.reportExitState) api.reportExitState({ dirty: false,
    running: state.busy,
    detail: state.busy ? 'Work is running. A privileged operation that has started cannot be stopped safely, so Exit waits for it; cancellable work is cancelled first.' : '' });
}
function closeModal() {
  planSeq++;
  $('#modalRoot').replaceChildren();
  const appEl = $('#app');
  if (appEl) { appEl.inert = false; appEl.removeAttribute('aria-hidden'); }
  if (focusBeforeModal && document.contains(focusBeforeModal)) focusBeforeModal.focus();
  focusBeforeModal = null;
  reportExitState();
}
document.addEventListener('keydown', e => {
  const card = document.querySelector('.modal-card');
  if (!card) return;
  if (e.key === 'Escape') { if (!state.busy) closeModal(); else toast('Work is running; this dialog cannot be closed yet.'); return; }
  if (e.key === 'Tab') {
    const focusable = [...card.querySelectorAll(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')]
      .filter(el => el.offsetParent !== null);
    if (!focusable.length) { e.preventDefault(); card.focus(); return; }
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (!card.contains(document.activeElement)) {
      e.preventDefault(); (e.shiftKey ? last : first).focus();
    } else if (e.shiftKey && (document.activeElement === first || document.activeElement === card)) {
      e.preventDefault(); last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault(); first.focus();
    }
  }
});
function field(labelText, input) {
  const f = h('div', 'field');
  const label = h('label', '', labelText);
  label.htmlFor = input.id;
  f.append(label, input);
  return f;
}

function opForm(kind, devicePath, disk, part) {
  const titles = { format: 'Format ' + devicePath, label: 'Label ' + devicePath,
    check: 'Check ' + devicePath, repair: 'Repair ' + devicePath, grow: 'Grow ' + devicePath,
    'image-create': 'Create image of ' + devicePath, 'image-restore': 'Restore image onto ' + devicePath,
    clone: 'Clone ' + devicePath, wipe: 'Secure wipe ' + devicePath,
    delete: 'Delete ' + devicePath, create: 'Create partition on ' + devicePath };
  const card = modal(titles[kind] || kind);
  const opts = {};
  if (kind === 'format') {
    const fs = h('select'); fs.id = 'opFs';
    for (const [value, label] of [['ext4', 'ext4 (Linux)'], ['xfs', 'XFS'], ['btrfs', 'Btrfs'],
      ['vfat', 'FAT32 (universal)'], ['exfat', 'exFAT (large files, universal)'], ['ntfs', 'NTFS (Windows)']]) {
      const opt = new Option(label + (state.tools['mkfs.' + value] === false ? ' (tool missing)' : ''), value);
      opt.disabled = state.tools['mkfs.' + value] === false;
      fs.append(opt);
    }
    const label = h('input'); label.id = 'opLabel'; label.placeholder = 'Optional label';
    card.append(field('Filesystem', fs), field('Label', label));
    opts.collect = () => ({ fstype: fs.value, label: label.value });
  } else if (kind === 'label') {
    const label = h('input'); label.id = 'opLabel'; label.value = part ? part.label : '';
    card.append(field('New label', label));
    opts.collect = () => ({ label: label.value });
  } else if (kind === 'create') {
    const size = h('input'); size.id = 'opSize'; size.type = 'number'; size.min = '0.1'; size.step = '0.5'; size.value = '8';
    card.append(field('Size (GiB)', size),
      h('p', 'sub', 'Uses free space on ' + devicePath + '. Existing partitions are not moved.'));
    opts.collect = () => ({ sizeGiB: Number(size.value) });
  } else if (kind === 'clone') {
    const target = h('select'); target.id = 'opTarget';
    for (const d of state.disks) for (const p of d.partitions) {
      if (p.path === devicePath || p.system || p.mounted || p.inUse || d.readOnly || p.readOnly) continue;
      if (part && p.size < part.size) continue;
      target.append(new Option(`${p.path} · ${human(p.size)} · ${p.fstype || 'no filesystem'}`, p.path));
    }
    if (!target.options.length) card.append(h('p', 'sub', 'No eligible target partition (unmounted, non-system) is available.'));
    card.append(field('Target partition (will be overwritten)', target));
    opts.collect = () => ({ targetPath: target.value });
  } else {
    card.append(h('p', 'sub', 'The next step shows an exact preview. Nothing runs until you confirm.'));
  }
  const row = h('div', 'row');
  const preview = h('button', 'btn', 'Preview operation');
  if (kind === 'clone' && !(opts.collect && document.querySelector('#opTarget')?.options.length)) preview.disabled = true;
  preview.addEventListener('click', async () => {
    if (preview.disabled) return;
    preview.disabled = true;
    try { await requestPlan(kind, devicePath, opts.collect ? opts.collect() : {}); }
    finally { preview.disabled = false; }
  });
  const cancel = h('button', 'btn ghost', 'Cancel');
  cancel.addEventListener('click', closeModal);
  row.append(preview, cancel);
  card.append(row);
}

let planSeq = 0;
async function requestPlan(kind, devicePath, opts) {
  const seq = ++planSeq;
  let result;
  try { result = await api.plan(kind, devicePath, opts); }
  catch { toast('Could not create a preview. Nothing was changed.'); return; }
  if (seq !== planSeq) return; // superseded by a newer preview request
  if (!result.ok) { toast(result.error); return; }
  const plan = result.plan;
  const card = modal(plan.title);
  card.append(h('p', '', plan.detail), h('p', 'sub', 'This preview expires in 5 minutes and can be used once.'));
  const cmd = h('code', 'cmd', plan.command);
  card.append(cmd);
  let typedInput = null;
  if (plan.typed) {
    typedInput = h('input'); typedInput.id = 'typedConfirm';
    typedInput.placeholder = plan.typed; typedInput.autocomplete = 'off';
    card.append(h('div', 'notice danger',
      'This is destructive and cannot be undone. Type ' + plan.typed + ' to confirm.'),
      field('Type ' + plan.typed + ' to confirm', typedInput));
  }
  const progressWrap = h('div'); progressWrap.hidden = true;
  const bar = h('div', 'progress'); bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100'); const fill = h('div', 'fill'); bar.append(fill);
  const progressText = h('p', 'sub', ''); progressText.id = 'progressText';
  progressWrap.append(bar, progressText);
  card.append(progressWrap);
  const row = h('div', 'row');
  const run = h('button', 'btn' + (plan.destructive ? ' danger' : ''), plan.destructive ? 'Yes, do it' : 'Confirm');
  const cancel = h('button', 'btn ghost', 'Cancel');
  cancel.addEventListener('click', async () => {
    if (state.busy) { const r = await api.cancel(); toast(r && r.ok ? 'Cancelling…' : ((r && r.error) || 'Cannot cancel now.')); }
    else closeModal();
  });
  let previewConsumed = false;
  run.addEventListener('click', async () => {
    if (previewConsumed) { requestPlan(kind, devicePath, opts); return; }
    if (plan.typed && typedInput.value !== plan.typed) {
      toast('Type ' + plan.typed + ' exactly to confirm.'); typedInput.focus(); return;
    }
    previewConsumed = true; // single-use token is consumed by this attempt
    state.busy = true; reportExitState(); run.disabled = true; if (typedInput) typedInput.disabled = true; cancel.textContent = 'Cancel operation'; cancel.focus();
    progressWrap.hidden = false; progressText.textContent = 'Working… an administrator prompt may appear.';
    fill.style.transform = 'scaleX(0.12)';
    const off = api.onProgress(p => {
      if (p && p.message) { progressText.textContent = p.message; return; }
      progressText.textContent = 'Processed ' + human(p.bytes) + '…';
      const frac = plan.size ? Math.min(1, Math.max(0.02, p.bytes / plan.size)) : 0.55;
      fill.style.transform = 'scaleX(' + frac + ')';
    });
    try {
      const res = await api.execute(result.planId, plan.typed ? typedInput.value : null);
      if (res.ok) {
        fill.style.transform = 'scaleX(1)';
        toast('Done: ' + plan.title + (res.imagePath ? ' → ' + res.imagePath : '') + (res.auditWarning ? ' ' + res.auditWarning : ''));
        closeModal(); load(false);
      } else {
        toast(res.error || 'Operation failed.');
        progressText.textContent = (res.output || res.error || 'Failed.').slice(-800);
        run.disabled = false; run.textContent = 'Create a new preview'; cancel.textContent = 'Close'; run.focus();
      }
    } catch {
      toast('Operation failed unexpectedly.');
      progressText.textContent = 'The operation channel failed. Check the audit log before retrying.';
      run.disabled = false; run.textContent = 'Create a new preview'; cancel.textContent = 'Close'; run.focus();
    } finally { off(); state.busy = false; reportExitState(); }
  });
  row.append(run, cancel);
  card.append(row);
  if (typedInput) typedInput.focus();
}

function viewHealth(root) {
  if (!state.tools.smartctl) {
    root.append(h('div', 'notice',
      'smartctl (smartmontools) is not installed, so SMART health cannot be read on this system. ' +
      'Install smartmontools and press Refresh to enable drive health. Nothing is guessed.'));
  }
  const grid = h('div', 'grid');
  for (const disk of state.disks) {
    const card = diskCard(disk, false);
    const out = h('div');
    const btn = h('button', 'btn ghost small', 'Read SMART health');
    btn.disabled = !state.tools.smartctl || state.smartBusy;
    btn.addEventListener('click', async () => {
      btn.disabled = true; state.smartBusy = true; out.replaceChildren(h('div', 'spinner'));
      let res;
      try { res = await api.smart(disk.path); }
      catch { out.replaceChildren(h('p', 'sub', 'SMART read failed unexpectedly.')); state.smartBusy = false; btn.disabled = false; return; }
      out.replaceChildren();
      if (!res.ok || !res.smart) out.append(h('p', 'sub', res.error || 'No SMART data.'));
      else {
        const s = res.smart;
        const badges = h('div');
        badges.append(badge('SMART ' + s.status, s.status === 'PASSED' ? 'ok' : 'red'));
        if (s.temp != null) badges.append(badge(s.temp + ' °C'));
        if (s.hours != null) badges.append(badge(s.hours.toLocaleString() + ' power-on hours'));
        if (s.cycles != null) badges.append(badge(s.cycles.toLocaleString() + ' power cycles'));
        if (s.nvme) badges.append(badge('NVMe wear ' + (s.nvme.percentageUsed ?? '—') + '%'),
          badge('Media errors ' + (s.nvme.mediaErrors ?? '—')));
        out.append(badges);
        if (s.messages && s.messages.length)
          out.append(h('p', 'sub', s.messages.join(' ')));
        if (s.attrs.length) {
          const table = h('table');
          for (const a of s.attrs.slice(0, 10)) {
            const tr = h('tr');
            tr.append(h('td', '', a.name), h('td', '', String(a.value)), h('td', '', a.raw));
            table.append(tr);
          }
          out.append(table);
        }
      }
      state.smartBusy = false; btn.disabled = false;
    });
    card.append(btn, out);
    grid.append(card);
  }
  root.append(grid);
}

function viewBenchmark(root) {
  const card = h('article', 'card');
  card.append(h('h3', '', 'Sequential benchmark'),
    h('p', 'sub', 'Writes and reads a temporary 256 MiB file in your home folder, then deletes it. ' +
      'Reads may come from the page cache, so treat the numbers as a rough guide, not a lab result.'));
  const out = h('div');
  const btn = h('button', 'btn', 'Run benchmark');
  btn.disabled = state.busy;
  btn.addEventListener('click', async () => {
    if (state.busy) return;
    btn.disabled = true; state.busy = true; reportExitState();
    out.replaceChildren(h('div', 'spinner'));
    let res;
    try { res = await api.benchmark(); }
    catch { res = { ok: false, error: 'Benchmark failed unexpectedly.' }; }
    state.busy = false; reportExitState();
    out.replaceChildren();
    if (res.ok) {
      const badges = h('div');
      badges.append(badge('Write ' + res.writeMBs + ' MiB/s', 'gold'),
        badge('Read ' + res.readMBs + ' MiB/s', 'gold'));
      out.append(badges);
    } else out.append(h('p', 'sub', res.error));
    btn.disabled = false;
  });
  card.append(btn, out);
  root.append(card);
}

async function viewHistory(root) {
  let entries; try { entries = await api.audit(); } catch { root.append(h('div', 'empty', 'Could not read the audit log.')); return; }
  if (!root.isConnected || state.view !== 'history') return;
  if (!entries.length) { root.append(h('div', 'empty', 'No operations executed yet.')); return; }
  const card = h('article', 'card');
  const table = h('table');
  const head = h('tr');
  for (const t of ['When', 'Operation', 'Device', 'Result']) head.append(h('th', '', t));
  table.append(head);
  for (const e of entries) {
    const tr = h('tr');
    tr.append(h('td', '', new Date(e.at).toLocaleString()),
      h('td', '', e.kind), h('td', '', e.device + (e.target ? ' → ' + e.target : '')),
      h('td', '', e.ok ? 'OK' : ('Failed: ' + (e.error || ''))));
    table.append(tr);
  }
  card.append(table);
  root.append(card);
}

function viewGuide(root) {
  const wrap = h('div', 'guide');
  for (const [title, text] of (window.FORGE_DRIVE_GUIDE || [])) {
    wrap.append(h('h3', '', title), h('p', '', text));
  }
  root.append(wrap);
}

function viewSettings(root) {
  const card = h('article', 'card');
  card.append(h('h3', '', 'Settings & support'));
  const motion = h('label', 'switch-row');
  motion.append(h('span', '', 'Reduce motion'));
  const cb = h('input'); cb.type = 'checkbox'; cb.id = 'settingsReduceMotion'; cb.checked = reduceMotion.checked;
  cb.addEventListener('change', () => { reduceMotion.checked = cb.checked;
    reduceMotion.dispatchEvent(new Event('change')); });
  motion.append(cb);
  card.append(motion);
  const row = h('div', 'row');
  const exportBtn = h('button', 'btn ghost', 'Export report (JSON)');
  exportBtn.addEventListener('click', async () => {
    if (state.exportBusy) return; state.exportBusy = true; exportBtn.disabled = true;
    try {
      const res = await api.exportReport();
      toast(res.ok ? 'Report written to ' + res.file : (res.error || 'Export failed.'));
    } catch { toast('Export failed unexpectedly.'); }
    finally { state.exportBusy = false; exportBtn.disabled = false; }
  });
  const imagesBtn = h('button', 'btn ghost', 'Open images folder');
  imagesBtn.addEventListener('click', async () => {
    imagesBtn.disabled = true;
    try {
      const res = await api.openImages();
      toast(res.ok ? 'Opened ' + res.dir : (res.error || 'Could not open the images folder.'));
    } catch { toast('Could not open the images folder.'); }
    finally { imagesBtn.disabled = false; }
  });
  row.append(exportBtn, imagesBtn);
  card.append(row);
  card.append(h('div', 'notice',
    'All features in this release are free — including format, clone, imaging, wipe and grow, ' +
    'which competing tools often charge for. Pro cannot be bought yet and no checkout is faked. ' +
    'To support A.R.J voluntarily, tap the coffee icon in the menu or footer — it opens the ' +
    'official donate page (arj-donate.pages.dev). Never send payment to any other page or ' +
    'address claiming to represent FORGE Drive or A.R.J.'));
  const toolsCard = h('article', 'card');
  toolsCard.style.marginTop = '16px';
  toolsCard.append(h('h3', '', 'System tools'));
  const badges = h('div');
  for (const [name, ok] of Object.entries(state.tools))
    badges.append(badge(name + (ok ? ' ✓' : ' missing'), ok ? 'ok' : 'red'));
  toolsCard.append(badges,
    h('p', 'sub', 'Missing filesystem tools only disable that filesystem; FORGE Drive never fakes a result.'));
  root.append(card, toolsCard);
}

function render() {
  buildNav();
  const meta = VIEWS.find(v => v[0] === state.view) || VIEWS[0];
  $('#viewTitle').textContent = meta[1];
  $('#viewSub').textContent = meta[2];
  const root = $('#content');
  root.replaceChildren();
  const view = h('div', 'view');
  root.append(view);
  ({ overview: viewOverview, partitions: viewPartitions, health: viewHealth,
     benchmark: viewBenchmark, history: viewHistory, guide: viewGuide,
     settings: viewSettings }[state.view] || viewOverview)(view);
  view.querySelectorAll('.card').forEach((card, i) => {
    card.style.animationDelay = Math.min(i * 55, 440) + 'ms';
  });
}
load(false);
