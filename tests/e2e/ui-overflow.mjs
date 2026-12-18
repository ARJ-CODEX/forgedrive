/* Real-Chromium UI checks: overflow matrix + partition-map computed widths.
   Usage: CHROME_PATH=/path/to/chrome-headless-shell node tests/e2e/ui-overflow.mjs
   Exit 2 = Chromium unavailable (untested, not passed). */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const chrome = process.env.CHROME_PATH || '';
if (!chrome || !fs.existsSync(chrome)) {
  console.error('CHROME_PATH must point at a Chromium binary; UI checks NOT run.');
  process.exit(2);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-ui-'));
for (const f of ['index.html', 'style.css', 'app.js', 'guide.js', 'icon-192.png'])
  fs.copyFileSync(path.join(root, f), path.join(tmp, f));
fs.writeFileSync(path.join(tmp, 'stub.js'), `
window.forgeDrive = {
  devices: async () => ({ ok: true, disks: [
    { name:'nvme0n1', path:'/dev/nvme0n1', size:512*1024**3, model:'A very long drive model name that must wrap safely inside its card without overflowing', serial:'S5GXNE0R123456', transport:'nvme', removable:false, readOnly:false, rotational:false, system:true, partitions:[
      {name:'nvme0n1p1',path:'/dev/nvme0n1p1',size:1*1024**3,fstype:'vfat',label:'EFI',mounts:['/boot/efi'],mounted:true,system:true},
      {name:'nvme0n1p2',path:'/dev/nvme0n1p2',size:400*1024**3,fstype:'ext4',label:'root',mounts:['/'],mounted:true,system:true}]},
    { name:'sdb', path:'/dev/sdb', size:64*1024**3, model:'SanDisk Ultra USB', serial:'4C53', transport:'usb', removable:true, readOnly:false, rotational:false, system:false, partitions:[
      {name:'sdb1',path:'/dev/sdb1',size:32*1024**3,fstype:'exfat',label:'DATA',mounts:[],mounted:false,system:false}]},
  ]}),
  tools: async () => ({pkexec:true,lsblk:true,udisksctl:true,smartctl:false,sfdisk:true,dd:true}),
  smart: async () => ({ok:false,error:'missing'}), plan: async () => ({ok:false,error:'stub'}),
  execute: async () => ({ok:false}), cancel: async () => ({ok:true}),
  benchmark: async () => ({ok:true,writeMBs:1,readMBs:2}), audit: async () => [],
  exportReport: async () => ({ok:true,file:'x'}), openImages: async () => ({ok:true}),
  onProgress: () => () => {},
};
window.addEventListener('load', () => setTimeout(() => {
  if (location.hash === '#partitions') document.querySelectorAll('#nav button')[1].click();
  if (location.hash === '#guide') document.querySelectorAll('#nav button')[5].click();
  const seg = document.querySelector('.partmap .seg');
  const segW = seg ? getComputedStyle(seg).width : 'none';
  const content = document.querySelector('#content');
  const canScroll = content.scrollHeight > content.clientHeight;
  content.scrollTo({ top: 240, behavior: 'instant' });
  document.title = 'RESULT overflow=' + (document.documentElement.scrollWidth - innerWidth) +
    ' seg=' + segW + ' cards=' + document.querySelectorAll('.card').length +
    ' scrollable=' + (canScroll ? (content.scrollTop > 0 ? 'yes' : 'blocked') : 'fits');
}, 700));
`);
let html = fs.readFileSync(path.join(tmp, 'index.html'), 'utf8');
html = html.replace('<script src="guide.js">', '<script src="stub.js"></script>\n<script src="guide.js">');
fs.writeFileSync(path.join(tmp, 'index.html'), html);

let failures = 0;
for (const [w, hgt] of [[1440, 900], [1180, 800], [880, 640], [700, 900]]) {
  for (const hash of ['', '#partitions', '#guide']) {
    const out = execFileSync(chrome, ['--headless', '--disable-gpu', '--no-sandbox',
      `--window-size=${w},${hgt}`, '--virtual-time-budget=5000', '--dump-dom',
      `file://${tmp}/index.html${hash}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const m = out.match(/RESULT overflow=(-?\d+) seg=([\d.]+px|none) cards=(\d+) scrollable=(yes|fits|blocked)/);
    const ok = m && Number(m[1]) <= 0 && m[4] !== 'blocked' && (hash === '#guide' || (m[2] !== 'none' && parseFloat(m[2]) > 0));
    console.log(`${w}x${hgt} ${hash || '#overview'}: ${m ? m[0] : 'NO RESULT'} ${ok ? 'OK' : 'FAIL'}`);
    if (!ok) failures++;
  }
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? failures + ' FAILURES' : 'ALL UI CHECKS PASS');
process.exit(failures ? 1 : 0);
