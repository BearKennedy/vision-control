// Supervisor: keeps server.js alive. Restarts it if it crashes OR freezes.
// As the desktop app it also opens the window, and shuts down after the window closes.
const { fork } = require('child_process');
const fs = require('fs');
const path = require('path');
const FREEZE_MS = 20_000;
const APP = !!globalThis.VISION_APP && !process.env.VISION_NO_WINDOW;
let delay = 500, child, closing = false, stdio = 'inherit';

if (APP) { // no console to print to, so keep a small log file instead
  fs.mkdirSync(process.env.VISION_DATA, { recursive: true });
  const fd = fs.openSync(path.join(process.env.VISION_DATA, 'app.log'), 'w');
  stdio = ['ignore', fd, fd];
  console.log = console.error = (...a) => fs.writeSync(fd, a.join(' ') + '\n');
}

function run() {
  const started = Date.now();
  let lastBeat = Date.now();
  child = fork(path.join(__dirname, 'server.js'), [], { env: { ...process.env, VISION_ROLE: 'server' }, stdio: stdio === 'inherit' ? stdio : [...stdio, 'ipc'], windowsHide: true });
  child.on('message', () => { lastBeat = Date.now(); if (closing) child.send('closing'); });
  child.on('error', (e) => console.error(e.message));
  const watch = setInterval(() => {
    if (Date.now() - lastBeat > FREEZE_MS) { console.error('Server froze, restarting it'); child.kill('SIGKILL'); }
  }, 2000);
  child.on('exit', (code) => {
    clearInterval(watch);
    if (code === 0) process.exit(0); // window closed and nothing left running
    if (code === 98) { console.error('Port already in use. Vision Control is probably already running.'); if (!APP) process.exit(1); child = null; return; }
    delay = Date.now() - started > 60_000 ? 500 : Math.min(delay * 2, 10_000);
    console.error(`Server stopped (code ${code}), restarting in ${delay}ms`);
    setTimeout(run, delay);
  });
}
run();
if (APP) require('./app/window').open(() => { closing = true; if (!child) process.exit(0); });
