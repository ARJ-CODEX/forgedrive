import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const backLaw = require('../back-law.js');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const GiB = 1024 ** 3;

function fixture() {
  return core.parseDevices({ blockdevices: [
    { name: 'sda', path: '/dev/sda', size: 500 * GiB, type: 'disk', 'log-sec': 512, pttype: 'gpt', rm: false, ro: false, rota: false,
      children: [{ name: 'sda2', path: '/dev/sda2', size: 499 * GiB, start: 2097152, type: 'part',
        fstype: 'ext4', label: 'root', mountpoints: ['/'] }] },
    { name: 'sdb', path: '/dev/sdb', size: 64 * GiB, type: 'disk', 'log-sec': 512, pttype: 'gpt', rm: true, ro: false, rota: false,
      children: [
        { name: 'sdb1', path: '/dev/sdb1', size: 32 * GiB, start: 2048, type: 'part', fstype: 'xfs', label: 'X', mountpoints: [null] },
        { name: 'sdb2', path: '/dev/sdb2', size: 16 * GiB, start: 67108864, type: 'part', fstype: 'ext4', label: '', mountpoints: [null] },
      ] },
  ] });
}

test('xfs label argv order is -L label device', () => {
  const r = core.buildPlan(fixture(), 'label', '/dev/sdb1', { label: 'NEW' });
  assert.deepEqual(r.plan.argv, ['xfs_admin', '-L', 'NEW', '/dev/sdb1']);
});

test('adversarial: no destructive plan ever targets system/mounted/injected paths', () => {
  const disks = fixture();
  const kinds = ['format', 'wipe', 'delete', 'image-restore', 'clone', 'repair', 'grow'];
  for (const kind of kinds) {
    for (const target of ['/dev/sda2', '/dev/sdb1;rm -rf /', '/dev/../dev/sdb1', 'sdb1', '', null, undefined, 42]) {
      const r = core.buildPlan(disks, kind, target, { fstype: 'ext4', label: 'x', targetPath: '/dev/sdb2' });
      if (target === '/dev/sda2') assert.equal(r.ok, false, kind + ' on system must refuse');
      if (typeof target !== 'string' || !target.startsWith('/dev/sd')) assert.equal(r.ok, false, kind + ' injected');
    }
  }
});

test('adversarial: parseDevices survives junk and drops injected paths', () => {
  for (const junk of [null, undefined, {}, { blockdevices: 'x' }, { blockdevices: [null, 42, {}] }])
    assert.deepEqual(core.parseDevices(junk), []);
  const disks = core.parseDevices({ blockdevices: [
    { name: 'evil', path: '/dev/sda;id', size: GiB, type: 'disk', children: [] },
    { name: 'sdz', path: '/dev/sdz', size: GiB, type: 'disk', children: [
      { name: 'x', path: '/dev/sdz1$(id)', size: GiB, type: 'part', mountpoints: ['/'] }] },
  ] });
  assert.equal(disks.length, 1);
  assert.equal(disks[0].partitions.length, 0);
});

test('fuzz labels: control chars and separators always refused', () => {
  let seed = 42;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < 500; i++) {
    const len = 1 + Math.floor(rnd() * 40);
    let s = '';
    for (let j = 0; j < len; j++) s += String.fromCharCode(Math.floor(rnd() * 128));
    const v = core.validateLabel(s, 'ext4');
    if (v.ok) assert.ok(!/[\u0000-\u001f\u007f/\\]/.test(v.value) && v.value.length <= 16);
  }
});

test('simulation: full lifecycle states refuse and allow correctly', () => {
  let disks = fixture();
  // mounted -> format refused; unmount (state change) -> allowed; preview
  // then device changes -> revalidate refuses; fresh preview -> ok.
  disks[1].partitions[0].mounted = true; disks[1].partitions[0].mounts = ['/media/x'];
  assert.equal(core.buildPlan(disks, 'format', '/dev/sdb1', { fstype: 'ext4' }).ok, false);
  disks = fixture();
  const plan = core.buildPlan(disks, 'format', '/dev/sdb1', { fstype: 'ext4', label: 'NEW' }).plan;
  assert.equal(core.revalidate(disks, plan), null);
  disks[1].partitions[0].fstype = 'ntfs';
  // format revalidate tolerates fstype change (it reformats) but not mount
  disks[1].partitions[0].mounted = true; disks[1].partitions[0].mounts = ['/media/y'];
  assert.match(core.revalidate(disks, plan), /mounted/);
});

test('real spawn: process-group kill reaps grandchild holding pipe', async () => {
  const child = spawn('sh', ['-c', 'sleep 30 & echo started; wait'],
    { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  await new Promise(r => child.stdout.once('data', r));
  const started = Date.now();
  backLaw.killChildTree(child, 'SIGKILL');
  const code = await new Promise(r => child.on('close', r));
  assert.ok(Date.now() - started < 5000, 'must not hang on grandchild pipe');
  assert.notEqual(code, 0);
  // no surviving sleep from this group
  await new Promise(r => setTimeout(r, 300));
  assert.throws(() => process.kill(-child.pid, 0));
});

test('guide mentions every operation the UI offers', () => {
  const guide = fs.readFileSync(path.join(root, 'GUIDE.md'), 'utf8').toLowerCase();
  for (const word of ['format', 'label', 'check', 'repair', 'grow', 'create', 'delete',
    'clone', 'image', 'wipe', 'mount', 'smart', 'benchmark', 'audit', 'troubleshooting'])
    assert.ok(guide.includes(word), 'guide missing ' + word);
});

test('main process: single-use token, expiry, typed check, busy guard present', () => {
  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  assert.match(main, /plans\.delete\(planId\)/);
  assert.match(main, /5 \* 60 \* 1000/);
  assert.match(main, /randomBytes\(16\)/);
  assert.match(main, /if \(busy \|\| smartRunning\)/);
  assert.match(main, /core\.revalidate/);
  assert.match(main, /\['https:\/\/github\.com\/ARJ-CODEX', 'https:\/\/arj-apps\.pages\.dev', 'https:\/\/arj-donate\.pages\.dev'\]\.includes\(url\)\) shell\.openExternal\(url\)/); assert.equal((main.match(/shell\.openExternal/g)||[]).length, 1);
});

test('icon masks: artwork inside circle/squircle, small sizes legible pixels', async () => {
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync('python3', ['-c', `
from PIL import Image, ImageDraw
import os
root = ${JSON.stringify(root)}
master = Image.open(os.path.join(root,'icon-1024.png')).convert('RGBA')
for kind, radius in [('circle',512),('squircle',360),('rounded',220)]:
    m = Image.new('L',(1024,1024),0); d = ImageDraw.Draw(m)
    if kind=='circle': d.ellipse([0,0,1024,1024],fill=255)
    else: d.rounded_rectangle([0,0,1024,1024],radius=radius,fill=255)
    alpha = master.split()[3]
    outside = sum(1 for a,mm in zip(alpha.getdata(), m.getdata()) if a>10 and mm==0)
    assert outside == 0, (kind, outside)
for sz in (96,64,48,32):
    ic = master.resize((sz,sz), Image.LANCZOS)
    colors = {p[:3] for p in ic.getdata() if p[3]>200}
    assert len(colors) > 20, (sz, len(colors))
print('masks ok')`], { encoding: 'utf8' });
  assert.match(out, /masks ok/);
});

test('scroll law: scrollable regions, no touch-action blockers, motion transform-only', () => {
  const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
  assert.ok(!/touch-action\s*:\s*none/.test(css));
  assert.match(css, /#content\{[^}]*overflow-y:auto/);
  assert.match(css, /scroll-behavior:smooth/);
  assert.ok(!/transition:[^;}]*\b(width|height|top|left|margin|padding)\b/.test(css),
    'no layout-property transitions');
  assert.match(css, /prefers-reduced-motion/);
  const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  assert.match(app, /animationDelay/);
  assert.ok(!/fill\.style\.width/.test(app), 'progress must animate transform, not width');
});
