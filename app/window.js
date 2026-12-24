// Shows the dashboard in its own window, using Edge or Chrome without tabs or address bar.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const URL = `http://localhost:${process.env.PORT || 4823}/`;

const browser = () => ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe']
  .flatMap((b) => [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean).map((d) => path.join(d, b)))
  .find((f) => fs.existsSync(f));

async function ready() {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(URL)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
}

async function open(onClosed) {
  await ready();
  const exe = browser();
  if (!exe) { // no Edge or Chrome: use the default browser. The server quits once that tab has been closed.
    spawn('explorer.exe', [URL], { stdio: 'ignore' }).on('error', () => {});
    setTimeout(onClosed, 60_000);
    return;
  }
  // Its own profile makes this a separate browser from the one you normally use.
  const profile = path.join(process.env.VISION_DATA, 'window');
  const w = spawn(exe, [`--app=${URL}`, `--user-data-dir=${profile}`, '--window-size=1100,850', '--no-first-run', '--no-default-browser-check', '--disable-background-mode', '--disable-sync'], { stdio: 'ignore' });
  w.on('error', (e) => console.error('Could not open the window:', e.message));
  // The browser may hand over to another process, so its exit proves nothing.
  // It holds this lock file for exactly as long as a window is open.
  let gone = 0;
  const timer = setInterval(() => {
    gone = fs.existsSync(path.join(profile, 'lockfile')) ? 0 : gone + 1;
    if (gone >= 5) { clearInterval(timer); console.log('Window closed'); onClosed(); }
  }, 1000);
}
module.exports = { open };
