// npm run desktop : puts the built app in ~/.vision-control with a shortcut on the Desktop. Run it again after each build to update.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { shortcuts } = require('./lib/icon');
const home = path.join(os.homedir(), '.vision-control'), exe = path.join(home, 'Vision Control.exe');
(async () => {
  fs.mkdirSync(home, { recursive: true });
  try { fs.copyFileSync(path.join(__dirname, 'dist', 'Vision Control.exe'), exe); }
  catch (e) { throw new Error(e.code === 'ENOENT' ? 'Run "npm run build" first' : ['EBUSY', 'EPERM', 'EACCES'].includes(e.code) ? 'Close Vision Control first, then try again' : e.message); }
  const icons = fs.readdirSync(home).filter((f) => /^icon-[a-z]+\.ico$/.test(f)).map((f) => path.join(home, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  console.log('Installed. Shortcut:', await shortcuts({ exe, ico: icons[0], name: 'Vision Control.lnk' }));
})().catch((e) => { console.error(e.message); process.exit(1); });
