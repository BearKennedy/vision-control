// Gives the app's shortcuts an icon in your chosen color. A running .exe can't change its own icon, but a shortcut's can change any time.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

// Finds shortcuts by where they point, so renaming one doesn't matter and other apps' shortcuts are left alone.
const SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$sh = New-Object -ComObject WScript.Shell
$dirs = if ($env:V_DIR) { $env:V_DIR } else { [Environment]::GetFolderPath('Desktop'); "$env:APPDATA\\Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar" }
if ($env:V_NEW) {
  $l = $sh.CreateShortcut((Join-Path @($dirs)[0] $env:V_NEW)); $l.TargetPath = $env:V_EXE; $l.WorkingDirectory = Split-Path $env:V_EXE
  if ($env:V_ICO) { $l.IconLocation = "$env:V_ICO,0" }
  $l.Save(); [Console]::Write($l.FullName); exit
}
$n = 0
foreach ($f in Get-ChildItem $dirs -Filter *.lnk -ErrorAction SilentlyContinue) {
  $l = $sh.CreateShortcut($f.FullName)
  if ($l.TargetPath -ne $env:V_EXE) { continue }
  $l.IconLocation = "$env:V_ICO,0"; $l.Save(); $n++
}
[Console]::Write($n)
`;
function shortcuts({ exe, ico = '', name = '', dir = process.env.VISION_SHORTCUTS || '' }) {
  return new Promise((ok, no) => execFile('powershell.exe', ['-NoProfile', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')],
    { env: { ...process.env, V_EXE: exe, V_ICO: ico, V_NEW: name, V_DIR: dir }, windowsHide: true, encoding: 'utf8', timeout: 20_000 },
    (err, out) => err ? no(new Error('Could not update the shortcut')) : ok(out.replace(/^\uFEFF/, '').trim())));
}

// An .ico file is a small table of contents followed by one PNG per size.
function makeIco(images) {
  if (!Array.isArray(images) || !images.length || images.length > 8) throw new Error('Bad icon');
  const pngs = images.map((s) => Buffer.from(String(s), 'base64'));
  const head = Buffer.alloc(6 + 16 * pngs.length); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  let at = head.length;
  pngs.forEach((p, i) => {
    if (p.length < 33 || p.readUInt32BE(0) !== 0x89504e47 || p.readUInt32BE(16) > 256 || p.readUInt32BE(20) > 256) throw new Error('Bad icon');
    const o = 6 + 16 * i;
    head[o] = p.readUInt32BE(16) % 256; head[o + 1] = p.readUInt32BE(20) % 256; // 0 means 256
    head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(p.length, o + 8); head.writeUInt32LE(at, o + 12);
    at += p.length;
  });
  return Buffer.concat([head, ...pngs]);
}

async function setIcon({ color, images }, folder) {
  if (!/^[a-z]{1,20}$/.test(color)) throw new Error('Bad color');
  const ico = path.join(folder, `icon-${color}.ico`), data = makeIco(images);
  if (!globalThis.VISION_APP && !process.env.VISION_SHORTCUTS) return { changed: 0 }; // run from source: there is no app to have a shortcut
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(ico, data); // one file per color, because Windows remembers icons by file name
  return { changed: Number(await shortcuts({ exe: process.execPath, ico })) };
}
module.exports = { setIcon, shortcuts, makeIco };
