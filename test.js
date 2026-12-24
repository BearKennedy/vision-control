// node --test : breaks things on purpose and checks the other agents keep updating.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const PORT = Number(process.env.TEST_PORT) || 4899, root = fs.mkdtempSync(path.join(os.tmpdir(), 'vision-'));
const proj = path.join(root, 'projects', 'p'), H = { 'x-vision': '1' };
fs.mkdirSync(proj, { recursive: true });
const file = (id) => path.join(proj, id + '.jsonl');
const rec = (type, content, extra = {}) => JSON.stringify({ type, timestamp: new Date().toISOString(), cwd: root, message: { id: Math.random() + '', content, ...extra } }) + '\n';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const url = `http://127.0.0.1:${PORT}`;
const state = async () => { const r = await fetch(url + '/api/stream'); const rd = r.body.getReader(); let s = ''; while (!s.includes('\n\ndata') && !/data: .*\n\n/.test(s)) s += Buffer.from((await rd.read()).value).toString(); await rd.cancel(); return JSON.parse(s.match(/data: (.*)/)[1]); };
const until = async (fn, ms = 12000) => { const end = Date.now() + ms; let last; while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await sleep(200); } throw new Error('Timed out: ' + last); };
const agent = async (id) => (await state()).agents.find((a) => a.id === id);
const beat = async (n) => { fs.appendFileSync(file('good'), rec('assistant', [{ type: 'text', text: 'beat ' + n }], { stop_reason: 'tool_use' }));
  await until(async () => (await (await fetch(url + '/api/agent?id=good')).json()).events.at(-1)?.text === 'beat ' + n); };

let sup;
test.before(async () => {
  fs.writeFileSync(file('good'), rec('user', 'hello'));
  const exe = process.env.TEST_EXE; // set it to test the built app instead of the source
  sup = spawn(exe || process.execPath, exe ? [] : [path.join(__dirname, 'start.js')], { env: { ...process.env, VISION_NO_WINDOW: '1', PORT, CLAUDE_CONFIG_DIR: root, VISION_DATA: path.join(root, 'data'), CLAUDE_BIN: process.execPath }, stdio: ['ignore', 'pipe', 'pipe'] });
  sup.log = ''; sup.stdout.on('data', (d) => sup.log += d); sup.stderr.on('data', (d) => sup.log += d);
  await until(() => agent('good'));
});
test.after(() => { spawn('taskkill', ['/T', '/F', '/PID', String(sup.pid)]); });

test('garbage and half-written lines are skipped', async () => {
  fs.writeFileSync(file('bad'), 'not json\n{"type":"assistant","message":null}\n[]\nnull\n' + rec('user', 'still here é🙂') + '{"half":');
  await until(async () => (await agent('bad'))?.name.includes('🙂'));
  await beat(1);
});
test('a deleted log keeps its last info and is flagged', async () => {
  fs.rmSync(file('bad'));
  const a = await until(async () => { const v = await agent('bad'); return v.readError && v; });
  assert.match(a.name, /still here/);
  await beat(2);
});
test('a rewritten log is read again from the start', async () => {
  fs.writeFileSync(file('bad'), rec('user', 'new'));
  await until(async () => (await agent('bad')).name === 'new');
});
test('subagents appear and finish', async () => {
  const dir = path.join(proj, 'good', 'subagents'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agent-x.jsonl'), rec('user', 'go'));
  fs.writeFileSync(path.join(dir, 'agent-x.meta.json'), '{"description":"Helper"');
  await until(async () => (await agent('good/agent-x'))?.status === 'working');
  fs.writeFileSync(path.join(dir, 'agent-x.meta.json'), '{"description":"Helper","finished":true}');
  fs.appendFileSync(path.join(dir, 'agent-x.jsonl'), rec('assistant', [{ type: 'text', text: 'bye' }], { stop_reason: 'end_turn' }));
  const a = await until(async () => { const v = await agent('good/agent-x'); return v.status === 'done' && v; });
  assert.equal(a.name, 'Helper'); assert.equal(a.parentId, 'good');
});
test('shows who told whom, including a subagent started by a subagent', async () => {
  const dir = path.join(proj, 'good', 'subagents');
  const put = (n, call, body) => { fs.writeFileSync(path.join(dir, `agent-${n}.meta.json`), JSON.stringify({ description: n, toolUseId: call, model: 'claude-haiku-5-5' })); fs.writeFileSync(path.join(dir, `agent-${n}.jsonl`), body); };
  put('boss', 'c1', rec('user', 'plan it') + rec('assistant', [{ type: 'tool_use', id: 'c2', name: 'Agent', input: {} }], { stop_reason: 'tool_use' }));
  put('worker', 'c2', rec('user', 'do part 1'));
  const w = await until(async () => { const v = await agent('good/agent-worker'); return v?.parentId === 'good/agent-boss' && v; });
  assert.equal(w.told.text, 'do part 1');
  assert.equal(w.model, 'claude-haiku-5-5'); // known before its first reply
  assert.ok(w.firstAt > 0);
  assert.equal((await agent('good/agent-boss')).parentId, 'good');
  assert.deepEqual((await agent('good')).told, { from: 'You', text: 'hello' });
});
test('folder names match the sidebar', () => {
  const { projectOf, folderName, shorten } = require('./lib/folders');
  const p = 'C:\\Users\\x\\Code\\Card Tracker';
  assert.equal(projectOf([p + '\\src', p], 'C:\\l\\C--Users-x-Code-Card-Tracker\\a.jsonl'), p);
  assert.equal(folderName(p), 'Card Tracker');
  assert.equal(folderName('C:\\a\\scratch-workspaces\\b\\scratch-1'), 'No folder');
  assert.equal(shorten('Folder is ' + p + '. Next', [p]), 'Folder is Card Tracker. Next');
  assert.equal(shorten('Read ' + p + '\\src\\a.js and "c:/users/x/code/card tracker/b.js" not ' + p + '2', [p]), 'Read Card Tracker/src/a.js and "Card Tracker/b.js" not ' + p + '2');
});
test('a failed launch shows as an error', async () => {
  const r = await fetch(url + '/api/launch', { method: 'POST', headers: H, body: JSON.stringify({ prompt: 'x', cwd: root }) }); // node is not claude, so it exits with an error
  const { id } = await r.json();
  await until(async () => (await agent(id))?.status === 'error');
  await beat(3);
});
test('unplug and plug back in', async () => {
  const post = (p, b) => fetch(url + p, { method: 'POST', headers: H, body: JSON.stringify(b) });
  await post('/api/hide', { id: 'bad' }); await until(async () => !(await agent('bad')));
  await post('/api/plug', { id: 'bad' }); await until(() => agent('bad'));
  assert.equal((await post('/api/plug', { id: 'nope' })).status, 400);
});
test('other websites are refused', async () => {
  assert.equal((await fetch(url + '/api/launch', { method: 'POST', body: '{}' })).status, 403);
  const code = await new Promise((ok) => http.get({ port: PORT, host: '127.0.0.1', headers: { host: 'evil.com' } }, (r) => { r.resume(); ok(r.statusCode); }));
  assert.equal(code, 403);
});
test('server crash: restarts and picks up what it missed', async () => {
  const pid = require('child_process').execFileSync('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${sup.pid}" | ? Name -in 'node.exe','Vision Control.exe').ProcessId`]).toString().trim();
  process.kill(Number(pid), 'SIGKILL');
  await beat(4);
  assert.match(sup.log, /restarting/);
});
