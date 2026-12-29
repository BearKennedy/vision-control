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

const { shortcuts } = require('./lib/icon'), desk = path.join(root, 'desk');
let sup;
test.before(async () => {
  fs.writeFileSync(file('good'), rec('user', 'hello'));
  const exe = process.env.TEST_EXE; // set it to test the built app instead of the source
  fs.mkdirSync(desk);
  await shortcuts({ exe: exe || process.execPath, name: 'mine.lnk', dir: desk }); await shortcuts({ exe: 'C:\\Windows\\notepad.exe', name: 'other.lnk', dir: desk });
  sup = spawn(exe || process.execPath, exe ? [] : [path.join(__dirname, 'start.js')], { env: { ...process.env, VISION_NO_WINDOW: '1', VISION_SHORTCUTS: desk, PORT, CLAUDE_CONFIG_DIR: root, VISION_DATA: path.join(root, 'data'), CLAUDE_BIN: process.execPath }, stdio: ['ignore', 'pipe', 'pipe'] });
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
test('counts tokens once, tracks context and skills', () => {
  const { Tail } = require('./lib/tail');
  const t = new Tail('x', 'x.jsonl');
  const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 1000, cache_creation_input_tokens: 100 };
  const line = (id, content, extra = {}, u = usage) => JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), ...extra, message: { id, model: 'claude-opus-5-6', usage: u, content } }) + '\n';
  t.feed(Buffer.from(line('a', [{ type: 'tool_use', id: '1', name: 'Skill', input: { skill: 'pdf' } }]) + line('a', [], {}, { ...usage, output_tokens: 8 }) + line('b', [], { attributionSkill: 'dataviz' })));
  assert.deepEqual(t.data.tokens, { in: 20, out: 13, cacheRead: 2000, cacheWrite: 200 });
  assert.equal(t.data.contextTokens, 1115);
  assert.deepEqual(Object.keys(t.data.skills), ['pdf', 'dataviz']);
  assert.equal(t.data.skillNow, 'dataviz');
  t.feed(Buffer.from(JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: new Date().toISOString(), compactMetadata: { postTokens: 300 } }) + '\n'));
  assert.equal(t.data.contextTokens, 300);
});
test('tracks failures, slow and repeated steps, compactions', () => {
  const { Tail } = require('./lib/tail');
  const { status } = require('./lib/health');
  const t = new Tail('x', 'x.jsonl'), t0 = Date.now() - 200_000;
  let n = 0, clock = 0; // each step starts when the one before it ends
  const step = (name, input, secs, error) => { const id = 'c' + n++, from = clock; clock += secs;
    for (const [type, at, b] of [['assistant', 0, { type: 'tool_use', id, name, input }], ['user', secs, { type: 'tool_result', tool_use_id: id, is_error: !!error, content: error || 'ok' }]])
      t.feed(Buffer.from(JSON.stringify({ type, timestamp: new Date(t0 + (from + at) * 1000).toISOString(), message: { id, content: [b] } }) + '\n')); };
  step('Bash', { command: 'a' }, 2); step('Bash', { command: 'b' }, 8, '<tool_use_error>Exit code 1</tool_use_error>'); step('AskUserQuestion', {}, 50);
  const { Bash, AskUserQuestion } = t.data.tools;
  assert.deepEqual([Bash.calls, Bash.errors, Bash.ms, Bash.max, Bash.slowest, Bash.why], [2, 1, 10000, 8000, 'b', 'Exit code 1']);
  assert.equal(AskUserQuestion.timed, 0); // waiting for you isn't slowness
  const put = (secs, o) => t.feed(Buffer.from(JSON.stringify({ timestamp: new Date(t0 + secs * 1000).toISOString(), ...o }) + '\n'));
  for (const [id, name] of [['q1', 'Glob'], ['q2', 'Grep']]) put(100, { type: 'assistant', message: { id: 'q', content: [{ type: 'tool_use', id, name, input: {} }] } });
  put(100, { type: 'call-started', toolUseId: 'q1' });
  for (const id of ['q1', 'q2']) put(120, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
  assert.deepEqual([t.data.tools.Glob.max, t.data.tools.Grep.max], [20000, 0]); // Grep only waited its turn
  clock = 120;
  for (let i = 0; i < 4; i++) step('Read', { file_path: 'x' }, 1);
  const now = () => status(t.data, { live: true });
  assert.equal(t.data.repeats, 4); assert.equal(now(), 'working');
  step('Read', { file_path: 'x' }, 1); assert.equal(now(), 'stuck');
  step('Read', { file_path: 'y' }, 1); assert.equal(now(), 'working');
  t.feed(Buffer.from(JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: new Date().toISOString(), compactMetadata: { preTokens: 900, postTokens: 300 } }) + '\n'));
  assert.deepEqual([t.data.compactions[0].from, t.data.compactions[0].to], [900, 300]);
});
test('slash commands read normally', () => {
  const { Tail } = require('./lib/tail');
  const t = new Tail('x', 'x.jsonl');
  t.feed(Buffer.from(rec('user', '<command-name>/review</command-name>\n <command-message>review</command-message>\n <command-args>my code</command-args>')));
  assert.equal(t.data.task.text, '/review my code');
  t.feed(Buffer.from(rec('user', '<command-name>/model</command-name><command-args>opus</command-args><local-command-stdout>Set</local-command-stdout>')));
  assert.equal(t.data.task.text, '/review my code');
  assert.equal(t.data.turnOpen, false);
});
test('reads usage limits', () => {
  const { parseUsage } = require('./lib/usage');
  const now = new Date(2026, 11, 29, 10, 0);
  const got = parseUsage('You are using your subscription\n\nCurrent session: 9% used · 45m of 5h · resets Dec 29, 2:50pm (America/New_York)\nCurrent week (all models): 10% used · day 3 of 7 · resets Jan 2, 2027, 2pm (America/New_York)\n  45%  Start fresh', now);
  assert.deepEqual(got, [
    { name: '5-hour limit', percent: 9, resetsAt: new Date(2026, 11, 29, 14, 50).getTime() },
    { name: 'Weekly limit, all models', percent: 10, resetsAt: new Date(2027, 0, 2, 14).getTime() }]);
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
test('follows the current step of a task list', () => {
  const { Tail } = require('./lib/tail');
  const t = new Tail('x', 'x.jsonl'), say = (...c) => t.feed(Buffer.from(rec('assistant', c, { stop_reason: 'tool_use' })));
  const plan = (input) => say({ type: 'tool_use', id: 'p', name: 'mcp__ccd_turn__update_plan', input });
  const on = () => t.data.plan.map((x) => x.status[0]).join('');
  t.feed(Buffer.from(rec('user', 'go')));
  plan({ items: [{ content: 'one', status: 'in_progress' }, { content: 'two', status: 'pending' }, { content: 'three', status: 'pending' }] });
  plan({ advance: true }); assert.equal(on(), 'cip');
  plan({ done: [2], start: 3 }); assert.equal(on(), 'cci');
  t.feed(Buffer.from(rec('user', 'also this'))); assert.equal(on(), 'cci'); // sent mid-task: the plan stays
  plan({ items: 'junk' }); assert.equal(t.data.badLines, 0);
  t.feed(Buffer.from(rec('assistant', [{ type: 'text', text: 'All done' }], { stop_reason: 'end_turn' })));
  assert.equal(t.data.saying, 'All done');
  t.feed(Buffer.from(rec('user', 'next'))); assert.equal(on(), ''); assert.equal(t.data.saying, '');
});
test("changing color recolors only the app's own shortcut", async () => {
  const png = Buffer.alloc(40); png.writeUInt32BE(0x89504e47, 0); png.writeUInt32BE(256, 16); png.writeUInt32BE(256, 20);
  const post = (b) => fetch(url + '/api/icon', { method: 'POST', headers: H, body: JSON.stringify(b) });
  const uses = (f, ico) => fs.readFileSync(path.join(desk, f)).includes(Buffer.from(ico, 'utf16le'));
  const r = await post({ color: 'blue', images: [png.toString('base64')] });
  assert.deepEqual(await r.json(), { changed: 1 });
  assert.ok(uses('mine.lnk', 'icon-blue.ico')); assert.ok(!uses('other.lnk', 'icon-blue.ico'));
  const ico = fs.readFileSync(path.join(root, 'data', 'icon-blue.ico'));
  assert.equal(ico.readUInt32LE(18), 22); assert.equal(ico.length, 62);
  assert.equal((await post({ color: '../x', images: [png.toString('base64')] })).status, 400);
  assert.equal((await post({ color: 'blue', images: ['bm90IGEgcG5n'] })).status, 400);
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
