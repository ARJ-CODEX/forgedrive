import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const { watchChildExit } = require('../back-law.js');
const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

function mockChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  return child;
}

test('M1: watchChildExit waits for a slow-draining stream past the grace period', async () => {
  const child = mockChild();
  const chunks = [];
  child.stdout.on('data', d => chunks.push(d));
  let settledAt = 0;
  const settled = new Promise(res => watchChildExit(child, code => { settledAt = Date.now(); res(code); },
    50, { waitStreams: [child.stdout], maxWaitMs: 5000 }));
  const start = Date.now();
  child.emit('exit', 0);
  // Data keeps draining well after exit + grace (slow disk image-create).
  setTimeout(() => child.stdout.write('tail-bytes'), 200);
  setTimeout(() => child.stdout.end(), 300);
  assert.equal(await settled, 0);
  assert.ok(settledAt - start >= 300, 'must not settle before the stream ends');
  assert.equal(Buffer.concat(chunks).toString(), 'tail-bytes');
});

test('M1: watchChildExit cap still settles if a stream never ends', async () => {
  const child = mockChild();
  child.stdout.on('data', () => {});
  const start = Date.now();
  const code = await new Promise(res => {
    watchChildExit(child, res, 50, { waitStreams: [child.stdout], maxWaitMs: 200 });
    child.emit('exit', 3);
  });
  assert.equal(code, 3);
  assert.ok(Date.now() - start < 2000, 'cap must bound the wait');
});

test('M1: streamDd and run wait for stdout/stderr drain', () => {
  const main = read('main.js');
  assert.match(main, /waitStreams: \[child\.stdout, child\.stderr\], maxWaitMs: 60000/);
  assert.match(main, /waitStreams: \[child\.stdout, child\.stderr\], maxWaitMs: 10000/);
});

const GiB = 1024 ** 3;
function disks(fstype) {
  return core.parseDevices({ blockdevices: [{ name: 'sdb', path: '/dev/sdb', type: 'disk', size: 64 * GiB,
    children: [{ name: 'sdb1', path: '/dev/sdb1', type: 'part', size: 32 * GiB, start: 2048,
      fstype, label: 'OLD', mountpoints: [null] }] }] });
}

test('M2: clearing an XFS label uses the documented -- value', () => {
  const clear = core.buildPlan(disks('xfs'), 'label', '/dev/sdb1', { label: '' });
  assert.equal(clear.ok, true);
  assert.deepEqual(clear.plan.argv, ['xfs_admin', '-L', '--', '/dev/sdb1']);
  const set = core.buildPlan(disks('xfs'), 'label', '/dev/sdb1', { label: 'NEW' });
  assert.deepEqual(set.plan.argv, ['xfs_admin', '-L', 'NEW', '/dev/sdb1']);
});

test('lows: README typo, homepage repo, changelog 1.0.5/superseded', () => {
  assert.doesNotMatch(read('README.md'), /progress and progress/);
  assert.equal(JSON.parse(read('package.json')).homepage,
    'https://github.com/ARJ-CODEX/forgedrive');
  const changelog = read('CHANGELOG.md');
  assert.match(changelog, /## 1\.0\.5 — 2026-12-19/);
  assert.match(changelog, /superseded by the 4Kn correction/);
});

test('low: exit during a read-only check never abandons the root tool on a timer', () => {
  const main = read('main.js');
  assert.doesNotMatch(main, /waitUntil\(\(\) => !busy, 15000/);
});

test('M3: shipped text is valid UTF-8 with no mojibake', () => {
  const files = ['main.js', 'core.js', 'app.js', 'back-law.js', 'preload.js', 'guide.js',
    'index.html', 'style.css', 'README.md', 'GUIDE.md', 'CHANGELOG.md', 'RELEASE_NOTES.md',
    'CONTRIBUTING.md', 'CONTRIBUTORS.md', 'LICENSE', 'package.json', 'docs/LESSONS.md'];
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (const f of files) {
    const text = decoder.decode(fs.readFileSync(path.join(root, f)));
    assert.doesNotMatch(text, /�|Ã.|Â.|â€/, f + ' contains mojibake');
  }
});
