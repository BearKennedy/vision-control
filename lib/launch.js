// Starts new Claude agents as independent processes that outlive this server.
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { randomUUID } = require('crypto');

const MODES = ['plan', 'manual', 'acceptEdits'];
const MODELS = ['', 'opus', 'sonnet', 'haiku'];

function findClaude() {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  if (process.env.CLAUDE_CODE_EXECPATH && fs.existsSync(process.env.CLAUDE_CODE_EXECPATH)) return process.env.CLAUDE_CODE_EXECPATH;
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (dir && fs.existsSync(path.join(dir, exe))) return path.join(dir, exe);
  }
  // Copy bundled with the Windows desktop app: newest one wins.
  const root = path.join(process.env.LOCALAPPDATA || '', 'Claude-Data');
  try {
    return fs.readdirSync(root).flatMap((acct) => {
      const base = path.join(root, acct, 'claude-code');
      try { return fs.readdirSync(base, { recursive: true }).filter((f) => path.basename(f) === exe).map((f) => path.join(base, f)); } catch { return []; }
    }).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || null;
  } catch { return null; }
}

function cleanEnv() {
  const env = { ...process.env };
  // When started from inside Claude, drop that chat's private variables.
  const inside = env.CLAUDECODE || env.CLAUDE_CODE_SESSION_ID;
  for (const k of Object.keys(env)) {
    if (inside && /^(CLAUDE|ANTHROPIC)/.test(k) && k !== 'CLAUDE_CONFIG_DIR') delete env[k];
    if (/^(VISION_|NODE_CHANNEL)/.test(k)) delete env[k];
  }
  return env;
}

const handles = new Map(); // only processes started by this server run can be stopped

function launch(req, logDir, onExit) {
  const prompt = String(req.prompt || '').trim();
  const cwd = String(req.cwd || '').trim();
  const mode = req.mode || 'plan';
  const model = req.model || '';
  if (!prompt) throw new Error('Write a task for the agent first');
  if (!MODES.includes(mode) || !MODELS.includes(model)) throw new Error('Unknown permission mode or model');
  if (!path.isAbsolute(cwd) || !fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error('That folder does not exist');
  const bin = findClaude();
  if (!bin) throw new Error('Could not find Claude. Set CLAUDE_BIN to the full path of claude.exe');

  const id = randomUUID();
  const name = String(req.name || '').trim().slice(0, 80) || prompt.replace(/\s+/g, ' ').slice(0, 60);
  const args = ['-p', '--session-id', id, `--name=${name}`, '--permission-mode', mode];
  if (model) args.push('--model', model);
  if (req.withContext && req.parentId) args.push('--resume', req.parentId, '--fork-session');

  fs.mkdirSync(logDir, { recursive: true });
  const log = path.join(logDir, `${id}.log`);
  const fd = fs.openSync(log, 'a');
  const child = spawn(bin, args, { cwd, env: cleanEnv(), detached: true, windowsHide: true, stdio: ['pipe', fd, fd] });
  fs.closeSync(fd);
  child.stdin.on('error', () => {}); // it may exit before reading the prompt
  child.stdin.end(prompt);           // via stdin, so the text is never parsed as options
  handles.set(id, child);
  const done = (code) => { if (handles.delete(id)) onExit(id, code); };
  child.on('error', (e) => { try { fs.appendFileSync(log, e.message); } catch {} done(1); });
  child.on('exit', (code) => done(code ?? 1));
  child.unref();
  return { id, name, cwd, parentId: req.parentId || null, pid: child.pid, log, startedAt: Date.now(), exitCode: null };
}

function stop(id) {
  const child = handles.get(id);
  if (!child) throw new Error('This agent was not started here, or it already ended');
  if (process.platform === 'win32') execFile('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }, () => {});
  else process.kill(-child.pid);
}

module.exports = { launch, stop, anyRunning: () => handles.size > 0, canStop: (id) => handles.has(id), findClaude, cleanEnv };
