const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const { Tail, clip, toolText } = require('./lib/tail');
const { status } = require('./lib/health');
const launcher = require('./lib/launch');
const { getUsage } = require('./lib/usage');
const { pickFolder } = require('./lib/pick');
const { setIcon } = require('./lib/icon');
const { projectOf, folderName, shorten } = require('./lib/folders');

const PORT = Number(process.env.PORT) || 4823;
const ROOT = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const DATA = process.env.VISION_DATA || path.join(__dirname, 'data');
const SAVE = path.join(DATA, 'board.json');
const RECENT = 40;            // how many recent chats to keep ready to plug in
const HOUR = 3600_000;

// ---------- saved board (what you plugged in, hid, launched) ----------
let board = { plugged: {}, hidden: {}, launched: {} };
try { board = { ...board, ...JSON.parse(fs.readFileSync(SAVE, 'utf8')) }; } catch {}
function save() {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(SAVE + '.tmp', JSON.stringify(board, null, 2));
  fs.renameSync(SAVE + '.tmp', SAVE); // swap in one step: a crash can't leave half a file
}

// ---------- discovery ----------
const tails = new Map();   // id -> Tail (chats use the session id, subagents "<chat>/<agent>")
let live = new Map();      // session id -> { status }
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const ls = (dir) => fsp.readdir(dir, { withFileTypes: true }).catch(() => []);

function track(id, file, isSub) {
  const t = tails.get(id);
  if (!t) tails.set(id, new Tail(id, file, isSub));
  else if (t.file !== file) t.reset(file);
}

const sessionFiles = new Map(); // file name -> last readable contents
async function findLive() {
  const next = new Map();
  for (const f of await ls(path.join(ROOT, 'sessions'))) {
    if (!f.name.endsWith('.json')) continue; // never open the .key files next to them
    try { sessionFiles.set(f.name, JSON.parse(await fsp.readFile(path.join(ROOT, 'sessions', f.name), 'utf8'))); }
    catch { /* caught mid-write: use what we read last time */ }
    const s = sessionFiles.get(f.name);
    if (s && alive(Number(s.pid))) next.set(s.sessionId, { status: s.status });
  }
  live = next;
}

async function findChats() {
  const found = new Map(); // session id -> newest copy (a chat can move between folders)
  for (const p of await ls(path.join(ROOT, 'projects'))) {
    if (!p.isDirectory()) continue;
    const dir = path.join(ROOT, 'projects', p.name);
    for (const f of await ls(dir)) {
      if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
      const file = path.join(dir, f.name);
      const st = await fsp.stat(file).catch(() => null);
      const id = f.name.slice(0, -6);
      if (st && st.mtimeMs > (found.get(id)?.at || 0)) found.set(id, { file, at: st.mtimeMs });
    }
  }
  for (const [id, file] of Object.entries(board.plugged)) if (typeof file === 'string' && !found.has(id)) found.set(id, { file, at: 0 });
  const keep = (id) => live.has(id) || board.plugged[id] || board.launched[id];
  [...found].sort((a, b) => b[1].at - a[1].at).forEach(([id, c], i) => { if (i < RECENT || keep(id)) track(id, c.file, false); });

  for (const t of [...tails.values()]) {
    if (t.isSub || !onBoard(t.id)) continue;
    const dir = path.join(t.file.slice(0, -6), 'subagents');
    const files = await fsp.readdir(dir, { recursive: true }).catch(() => []);
    for (const f of files) if (/agent-[^\\/]*\.jsonl$/.test(f)) track(`${t.id}/${path.basename(f, '.jsonl')}`, path.join(dir, f), true);
  }
}

// ---------- views ----------
const lastGood = new Map();
const running = (id) => { const l = board.launched[id]; return !!l && l.exitCode === null && (launcher.canStop(id) || alive(l.pid)); };
const isLive = (id) => live.has(id) || running(id);

function onBoard(id) {
  if (board.hidden[id]) return false;
  if (board.plugged[id] || board.launched[id] || isLive(id)) return true;
  return Date.now() - (tails.get(id)?.data.lastAt || 0) < HOUR;
}

const projectFor = (id) => projectOf(tails.get(id)?.data.cwds || [], tails.get(id)?.file) || board.launched[id]?.cwd || '';
let projects = []; // project paths, longest first

// Claude Code keeps a chat within about 400k tokens even on 1M models, and compacts it when it gets close.
const windowFor = (model, used = 0) => /haiku-4|sonnet-4-5|claude-3/.test(model || '') ? 200_000 : used > 400_000 ? 1_000_000 : 400_000;

// Which agent made the call that created this subagent? Usually the chat, sometimes another subagent.
function bossOf(t, chat) {
  if (t.callId) for (const o of tails.values()) if (o !== t && o.id.split('/')[0] === chat && o.data.calls[t.callId]) return o.id;
  return chat;
}

function view(id) {
  const t = tails.get(id);
  const l = board.launched[id];
  const chat = id.split('/')[0];
  const d = t?.data || { pending: {}, events: [], cwds: [], lastAt: 0 };
  const project = projectFor(chat);
  const text = (s) => shorten(s || '', projects);
  const said = live.get(id)?.status;
  const st = status(d, {
    sub: !!t?.isSub,
    live: isLive(chat),
    busy: said === 'busy' ? true : said === 'idle' ? false : undefined,
    finished: t?.isSub && (t.metaDone || d.handback) && !d.turnOpen,
    exitCode: l?.exitCode, stoppedByUser: l?.stoppedByUser,
  });
  const tool = Object.values(d.pending).at(-1);
  const failed = l?.stoppedByUser ? 'Stopped by you' : l?.exitCode ? readTail(l.log) : '';
  return {
    id, status: st, parentId: t?.isSub ? bossOf(t, chat) : l?.parentId || null, isSub: !!t?.isSub,
    name: (t?.isSub ? t.name : l?.name || d.title) || text(d.firstPrompt) || 'Untitled chat',
    cwd: project, folder: folderName(project), told: { from: d.task?.from || null, text: text(clip(d.task?.text, 300)) }, report: text(d.report), model: d.model || t?.metaModel || '', firstAt: d.firstAt || l?.startedAt || 0, lastAt: d.lastAt || l?.startedAt || 0,
    now: text(failed || d.apiError || (st === 'working' || st === 'stuck' ? (tool ? toolText(tool.name, tool.what) : 'Thinking') : d.events.at(-1)?.text) || ''),
    plan: t?.isSub ? [] : (d.plan || []).map((x) => ({ ...x, text: text(x.text) })), saying: t?.isSub ? '' : text(d.saying),
    toolCalls: d.toolCalls || 0, errors: d.errors || 0, tokens: d.tokens || { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }, context: d.contextTokens || 0, window: windowFor(d.model, d.contextTokens),
    repeats: d.repeats || 0, compactions: d.compactions || [],
    tools: Object.entries(d.tools || {}).map(([name, x]) => ({ ...x, name: toolText(name), slowest: text(x.slowest), why: text(x.why) })),
    skills: Object.keys(d.skills || {}).sort((a, b) => d.skills[b] - d.skills[a]).map((name) => ({ name, active: name === d.skillNow && st === 'working' })),
    events: t?.isSub ? [] : d.events.slice(-14).map((e) => ({ ...e, text: text(clip(e.text, 180)) })),
    canStop: launcher.canStop(id), launched: !!l, readAt: t?.okAt || 0, readError: t?.error || '',
  };
}

function readTail(file) { try { return clip(fs.readFileSync(file, 'utf8').slice(-400)); } catch { return 'Agent exited with an error'; } }

// A bug or bad data in one agent falls back to that agent's last good view.
function safeView(id) {
  try { const v = view(id); lastGood.set(id, v); return v; }
  catch (e) { return { name: id, status: 'error', ...lastGood.get(id), id, readError: `View error: ${e.message}` }; }
}

function snapshot() {
  const ids = new Set([...tails.keys(), ...Object.keys(board.launched)]);
  const agents = [], available = [];
  projects = [...new Set([...ids].filter((id) => !id.includes('/')).map(projectFor))].filter(Boolean).sort((a, b) => b.length - a.length);
  for (const id of ids) {
    const chat = id.split('/')[0];
    if (onBoard(chat)) agents.push(safeView(id));
    else if (id === chat) { const v = safeView(id); available.push({ id, name: v.name, folder: v.folder, lastAt: v.lastAt }); }
  }
  available.sort((a, b) => b.lastAt - a.lastAt);
  return { at: Date.now(), agents, available };
}

// ---------- loops: each schedules its next run no matter what happened ----------
const clients = new Set();
let closing = false, unused = 0;
process.on('message', (m) => { if (m === 'closing') closing = true; });
let current = JSON.stringify({ at: Date.now(), agents: [], available: [] });

function loop(ms, fn) {
  const next = async () => {
    try { await fn(); } catch (e) { console.error(`${fn.name}:`, e.message); }
    setTimeout(next, ms);
  };
  next();
}
loop(2000, async function discover() { await findLive(); await findChats(); });
loop(1000, function poll() { for (const t of tails.values()) t.poll(); }); // not awaited, on purpose
loop(1000, function broadcast() {
  current = JSON.stringify(snapshot());
  for (const res of clients) {
    if (res.writableLength > 4 << 20) { res.destroy(); continue; } // stalled tab: drop it, it will reconnect
    res.write(`data: ${current}\n\n`);
  }
  if (process.connected) process.send('beat');
  // Window closed: quit, unless another window is open or an agent launched here is still working.
  unused = closing && !clients.size && !launcher.anyRunning() ? unused + 1 : 0;
  if (unused >= 5) process.exit(0); // 5 seconds in a row, so a page reload doesn't count
});

// ---------- http ----------
const body = (req) => new Promise((ok, no) => {
  let s = '';
  req.on('data', (c) => { s += c; if (s.length > 1e6) { no(new Error('Too large')); req.destroy(); } });
  req.on('end', () => { try { ok(JSON.parse(s || '{}')); } catch { no(new Error('Bad JSON')); } });
  req.on('error', no);
});

const actions = {
  '/api/plug'({ id }) {
    id = String(id || '').trim().replace(/^"|"$/g, '');
    if (path.isAbsolute(id)) {
      if (!id.endsWith('.jsonl') || !fs.existsSync(id)) throw new Error('No chat log at that path');
      const file = id;
      id = path.basename(file, '.jsonl');
      board.plugged[id] = file;
      track(id, file, false);
    } else {
      if (!tails.has(id)) {
        const hit = /^[\w-]+$/.test(id) && fs.readdirSync(path.join(ROOT, 'projects')).map((p) => path.join(ROOT, 'projects', p, `${id}.jsonl`)).find((f) => fs.existsSync(f));
        if (!hit) throw new Error('No chat with that ID on this computer');
        track(id, hit, false);
      }
      board.plugged[id] = true;
    }
    delete board.hidden[id];
    save();
    return { id };
  },
  '/api/hide'({ id }) { delete board.plugged[id]; board.hidden[id] = true; save(); return {}; },
  '/api/launch'(req) {
    const rec = launcher.launch(req, path.join(DATA, 'logs'), (id, code) => { board.launched[id].exitCode = code; save(); });
    board.launched[rec.id] = rec;
    save();
    return { id: rec.id };
  },
  async '/api/pick-folder'({ start }) { const dir = await pickFolder(start); return { path: dir, folder: dir && folderName(dir) }; },
  '/api/icon': (req) => setIcon(req, DATA),
  '/api/stop'({ id }) { launcher.stop(id); board.launched[id].stoppedByUser = true; save(); return {}; },
};

const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const server = http.createServer(async (req, res) => {
  const json = (code, o) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };
  try {
    // Chats are private and /launch starts programs, so other websites must not reach this server.
    if (!HOSTS.has(req.headers.host)) return json(403, { error: 'Local use only' });
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'POST') {
      if (req.headers['x-vision'] !== '1') return json(403, { error: 'Local use only' });
      const act = Object.hasOwn(actions, url.pathname) && actions[url.pathname];
      if (!act) return json(404, { error: 'Not found' });
      try { return json(200, await act(await body(req))); } catch (e) { return json(400, { error: e.message }); }
    }
    if (url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'self' 'unsafe-inline'; img-src data:; frame-ancestors 'none'" });
      return res.end(globalThis.VISION_PAGE || await fsp.readFile(path.join(__dirname, 'public', 'index.html')));
    }
    if (url.pathname === '/api/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.on('error', () => {});
      res.on('close', () => clients.delete(res));
      res.write(`retry: 1000\ndata: ${current}\n\n`);
      return clients.add(res);
    }
    if (url.pathname === '/api/usage') { fs.mkdirSync(DATA, { recursive: true }); return json(200, await getUsage(DATA)); }
    if (url.pathname === '/api/agent') {
      const id = url.searchParams.get('id');
      return json(200, { ...safeView(id), task: shorten(tails.get(id)?.data.task?.text || '', projects), badLines: tails.get(id)?.data.badLines || 0, events: (tails.get(id)?.data.events || []).map((e) => ({ ...e, text: shorten(e.text, projects) })) });
    }
    json(404, { error: 'Not found' });
  } catch (e) { if (!res.headersSent) json(500, { error: e.message }); else res.end(); }
});
server.on('error', (e) => { console.error(e.message); process.exit(e.code === 'EADDRINUSE' ? 98 : 1); });
server.listen(PORT, '127.0.0.1', () => console.log(`Vision Control: http://localhost:${PORT}`));
