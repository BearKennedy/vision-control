// node build.js : packs everything into one "Vision Control.exe" (Node itself included).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const out = path.join(__dirname, 'dist'), exe = path.join(out, 'Vision Control.exe');
fs.mkdirSync(out, { recursive: true });

const files = ['start.js', 'server.js', 'app/window.js', ...fs.readdirSync(path.join(__dirname, 'lib')).map((f) => 'lib/' + f)];
const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const bundle = `
const path = require('path'), builtin = require, cache = {};
process.env.VISION_DATA ||= path.join(require('os').homedir(), '.vision-control');
globalThis.VISION_APP = true;
globalThis.VISION_PAGE = ${JSON.stringify(read('public/index.html'))};
const files = {
${files.map((f) => `${JSON.stringify(f)}(module, exports, require, __dirname) {\n${read(f)}\n}`).join(',\n')}
};
function load(name) {
  if (cache[name]) return cache[name].exports;
  const m = cache[name] = { exports: {} };
  const need = (r) => r.startsWith('.') ? load(path.posix.join(path.posix.dirname(name), r) + '.js') : builtin(r);
  files[name](m, m.exports, need, path.dirname(process.execPath));
  return m.exports;
}
load(process.env.VISION_ROLE === 'server' ? 'server.js' : 'start.js');
`;
fs.writeFileSync(path.join(out, 'bundle.js'), bundle);
const base = path.join(out, 'base.exe');
fs.copyFileSync(process.execPath, base);
console.log(execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'app', 'icon.ps1'), '-Exe', base, '-Ico', path.join(out, 'icon.ico')], { encoding: 'utf8' }).trim());
fs.writeFileSync(path.join(out, 'sea.json'), JSON.stringify({ main: path.join(out, 'bundle.js'), executable: base, output: exe, disableExperimentalSEAWarning: true }));
execFileSync(process.execPath, ['--build-sea', path.join(out, 'sea.json')], { stdio: 'inherit' });
fs.rmSync(base);
console.log(exe, Math.round(fs.statSync(exe).size / 1e6) + ' MB');
