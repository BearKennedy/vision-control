// Follows ONE chat log. Every failure stays inside this object.
const fsp = require('fs/promises');
const CHUNK = 1 << 20;
const HANG_MS = 10_000;

const fresh = () => ({
  title: '', firstPrompt: '', cwds: [], task: null, report: '', calls: {}, model: '', firstAt: 0, lastAt: 0, turnOpen: false, pending: {},
  toolCalls: 0, errors: 0, errorStreak: 0, tokens: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: 0, msgId: '', msgUse: {}, skills: {}, skillNow: '', tools: {}, lastCall: '', repeats: 0, compactions: [], started: {}, lastResult: 0,
  plan: [], saying: '', apiError: '', handback: false, badLines: 0, events: [],
});

const clip = (s, n = 400) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
const textOf = (c) => typeof c === 'string' ? c : Array.isArray(c) ? c.filter((x) => x?.type === 'text').map((x) => x.text).join(' ') : '';
const describe = (i = {}) => clip(i.description || i.file_path || i.command || i.pattern || i.query || i.url || i.prompt || '', 160);

// "mcp__Claude_Browser__read_page" reads as "read page".
const toolText = (name, what) => { const n = name.replace(/^mcp__.*?__(?=[^_])/, '').replace(/_/g, ' '); return what ? `${n}: ${what}` : n; };

// Time spent here is someone else's: you answering, or another agent working.
const WAITS = new Set(['AskUserQuestion', 'ExitPlanMode', 'Agent', 'Task']);

function event(d, at, kind, text) {
  if (!text) return;
  d.events.push({ at, kind, text });
  if (d.events.length > 60) d.events.shift();
}

// Chats keep a task list by calling a tool. Replaying those calls tells us which step they are on.
function planStep(d, name, i = {}) {
  const items = name === 'TodoWrite' ? i.todos : name.endsWith('__update_plan') ? i.items : null;
  if (Array.isArray(items)) { d.plan = items.slice(0, 30).map((x) => ({ text: clip(x?.content, 160), status: x?.status || 'pending' })); return; }
  if (name.endsWith('__ccd_turn__wrap_up')) { for (const x of d.plan) x.status = 'completed'; return; }
  if (!name.endsWith('__update_plan')) return;
  const finish = () => { for (const x of d.plan) if (x.status === 'in_progress') x.status = 'completed'; };
  if (Array.isArray(i.done)) for (const n of i.done) if (d.plan[n - 1]) d.plan[n - 1].status = 'completed';
  if (i.advance) { finish(); const next = d.plan.find((x) => x.status === 'pending'); if (next) next.status = 'in_progress'; }
  if (d.plan[i.start - 1]) d.plan[i.start - 1].status = 'in_progress';
}

// Fold one log record into the agent's data.
function reduce(d, o, isSub) {
  if (o.type === 'custom-title') { d.title = clip(o.customTitle, 120); return; }
  if (o.type === 'call-started') { d.started[o.toolUseId] = Date.parse(o.timestamp) || 0; return; }
  if (o.type === 'system' && o.subtype === 'compact_boundary') {
    const { preTokens = 0, postTokens = 0 } = o.compactMetadata || {};
    d.compactions.push({ at: Date.parse(o.timestamp) || d.lastAt, from: preTokens, to: postTokens });
    d.contextTokens = postTokens; event(d, Date.parse(o.timestamp) || d.lastAt, 'note', 'Chat was compacted to free up context'); return; }
  if (o.type !== 'user' && o.type !== 'assistant') return;
  if (o.isSidechain && !isSub) return;
  const at = Date.parse(o.timestamp) || d.lastAt;
  d.firstAt ||= at;
  d.lastAt = Math.max(d.lastAt, at);
  if (o.cwd && !d.cwds.includes(o.cwd)) d.cwds.push(o.cwd);
  const m = o.message || {};
  const blocks = Array.isArray(m.content) ? m.content : [];

  if (o.type === 'user') {
    for (const b of blocks) {
      if (b?.type !== 'tool_result') continue;
      const call = d.pending[b.tool_use_id];
      delete d.pending[b.tool_use_id];
      const tool = call && d.tools[call.name];
      if (tool) {
        if (!WAITS.has(call.name)) {
          // Tools asked for together can queue. Count from the real start, not from when they were asked for.
          const ms = Math.max(0, at - (d.started[b.tool_use_id] || Math.max(call.at, d.lastResult)));
          tool.timed++; tool.ms += ms;
          if (ms > tool.max) { tool.max = ms; tool.slowest = call.what; }
        }
        if (b.is_error) { tool.errors++; tool.why = clip(textOf(b.content).replace(/<\/?tool_use_error>/g, '') || 'No reason given', 160); }
      }
      delete d.started[b.tool_use_id];
      d.lastResult = at;
      if (call?.name === 'SubagentHandback' && !b.is_error) { d.handback = true; d.turnOpen = false; }
      if (b.is_error) { d.errors++; d.errorStreak++; event(d, at, 'error', clip(textOf(b.content) || 'Tool failed')); }
      else d.errorStreak = 0;
    }
    const text = textOf(m.content);
    const origin = o.origin || {};
    if (origin.kind === 'peer' && origin.handback) { event(d, at, 'report', `${origin.name || 'An agent'} reported back`); return; }
    if (origin.kind === 'task-notification') { d.turnOpen = true; return; } // automatic wake-up, nobody's instruction
    if (!text || (o.isMeta && origin.kind !== 'peer')) return;
    if (text.startsWith('[Request interrupted')) { d.turnOpen = false; d.pending = {}; event(d, at, 'note', 'Interrupted by user'); return; }
    const clean = clip(text.replace(/<system-reminder[^>]*>[\s\S]*?<\/system-reminder[^>]*>/g, '').replace(/<local-command-caveat>[\s\S]*?<\/local-command-caveat>/g, '')
      .replace(/<command-name>([\s\S]*?)<\/command-name>\s*(?:<command-message>[\s\S]*?<\/command-message>)?\s*(?:<command-args>([\s\S]*?)<\/command-args>)?/g, '$1 $2'), 2000);
    // Built-in commands like /model answer by themselves: nobody was given a task.
    if (/<local-command-std(out|err)>/.test(clean)) { d.turnOpen = false; return; }
    if (!clean) return;
    // Who gave this instruction? Subagents (null) are resolved by the server, which can see every log.
    const from = isSub ? null : origin.kind === 'peer' ? origin.name || 'Another chat' : clean.startsWith('Task (from the session that started this one)') ? 'Another chat' : 'You';
    d.task = { from, text: clean, at };
    d.repeats = 0; d.lastCall = '';
    d.report = ''; d.saying = '';
    if (!d.turnOpen) d.plan = []; // a message sent mid-task doesn't end the plan
    d.turnOpen = true; d.handback = false; d.apiError = ''; d.pending = {};
    d.firstPrompt ||= clip(clean, 120);
    event(d, at, 'told', clip(clean));
    return;
  }

  if (o.isApiErrorMessage) { d.apiError = clip(textOf(m.content)) || 'API error'; d.turnOpen = false; event(d, at, 'error', d.apiError); return; }
  d.apiError = '';
  d.turnOpen = true;
  if (m.model && m.model !== '<synthetic>') d.model = m.model;
  if (m.usage) {
    // One message spans several records that repeat its usage: add only the difference.
    const u = m.usage;
    const use = { in: u.input_tokens || 0, out: u.output_tokens || 0, cacheRead: u.cache_read_input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0 };
    if (m.id !== d.msgId) { d.msgId = m.id; d.msgUse = {}; }
    for (const k of Object.keys(use)) {
      const before = d.msgUse[k] || 0;
      d.tokens[k] += Math.max(0, use[k] - before);
      d.msgUse[k] = Math.max(use[k], before);
    }
    const context = use.in + use.cacheRead + use.cacheWrite;
    if (context) d.contextTokens = context + use.out;
  }
  d.skillNow = o.attributionSkill || '';
  if (d.skillNow) d.skills[d.skillNow] = at;
  for (const b of blocks) {
    if (b?.type === 'text') { event(d, at, 'says', clip(b.text)); d.saying = clip(b.text) || d.saying; }
    if (b?.type === 'tool_use' && b.name === 'SubagentHandback') { // the final report, not real work
      d.pending[b.id] = { name: b.name, what: '' };
      d.report = clip(Object.values(b.input || {}).filter((v) => typeof v === 'string').sort((x, y) => y.length - x.length)[0]);
      event(d, at, 'says', d.report);
    } else if (b?.type === 'tool_use') {
      d.toolCalls++;
      planStep(d, b.name, b.input);
      if (b.name === 'Skill' && b.input?.skill) { d.skillNow = b.input.skill; d.skills[b.input.skill] = at; }
      if (b.name === 'Agent' || b.name === 'Task') d.calls[b.id] = true; // proof that this agent started that subagent
      d.pending[b.id] = { name: b.name, what: describe(b.input), at };
      (d.tools[b.name] ||= { calls: 0, errors: 0, timed: 0, ms: 0, max: 0, slowest: '', why: '' }).calls++;
      const same = b.name + JSON.stringify(b.input); // the same step again, with nothing done in between?
      d.repeats = same === d.lastCall ? d.repeats + 1 : 1;
      d.lastCall = same;
      event(d, at, 'tool', clip(toolText(b.name, describe(b.input))));
    }
  }
  if (['end_turn', 'stop_sequence', 'max_tokens', 'refusal'].includes(m.stop_reason)) { d.turnOpen = false; d.pending = {}; }
}

class Tail {
  constructor(id, file, isSub = false) { Object.assign(this, { id, isSub }); this.reset(file); }

  reset(file) {
    this.gen = (this.gen || 0) + 1; // a read still running for an older file is ignored
    Object.assign(this, { file, offset: 0, rest: Buffer.alloc(0), data: fresh(), busySince: 0, okAt: 0, error: '', metaDone: false, name: '', callId: '', metaModel: '' });
  }

  // Never throws and never overlaps itself. Callers don't wait on it, so one slow file can't delay the others.
  async poll() {
    if (this.busySince) {
      if (Date.now() - this.busySince > HANG_MS) this.error = 'Reading this log is taking too long';
      return;
    }
    const gen = this.gen;
    this.busySince = Date.now();
    try {
      await this.read(gen);
      if (gen === this.gen) { this.okAt = Date.now(); this.error = ''; }
    } catch (e) {
      if (gen === this.gen) this.error = e.code === 'ENOENT' ? 'Log file was removed' : `Can't read log: ${e.code || e.message}`;
    } finally {
      if (gen === this.gen) this.busySince = 0;
    }
  }

  async read(gen) {
    const { size } = await fsp.stat(this.file);
    if (gen !== this.gen) return;
    if (size < this.offset) { this.offset = 0; this.rest = Buffer.alloc(0); this.data = fresh(); } // rewritten
    if (this.isSub && (!this.metaDone || size > this.offset)) await this.readMeta();
    if (size === this.offset) return;
    const fh = await fsp.open(this.file, 'r');
    try {
      while (true) {
        const buf = Buffer.alloc(CHUNK);
        const { bytesRead } = await fh.read(buf, 0, CHUNK, this.offset);
        if (gen !== this.gen || !bytesRead) return;
        this.offset += bytesRead;
        this.feed(buf.subarray(0, bytesRead));
      }
    } finally { await fh.close(); }
  }

  // Split on bytes, so a half-written line or emoji waits for the rest of it.
  feed(chunk) {
    const all = this.rest.length ? Buffer.concat([this.rest, chunk]) : chunk;
    const end = all.lastIndexOf(10);
    this.rest = Buffer.from(all.subarray(end + 1));
    if (end < 0) return;
    for (const line of all.subarray(0, end).toString('utf8').split('\n')) {
      if (!line.trim()) continue;
      try { reduce(this.data, JSON.parse(line), this.isSub); } catch { this.data.badLines++; }
    }
  }

  async readMeta() {
    try {
      const m = JSON.parse(await fsp.readFile(this.file.replace(/\.jsonl$/, '.meta.json'), 'utf8'));
      this.name = clip(m.description || m.agentType, 120);
      this.callId = m.toolUseId || '';
      this.metaModel = m.model || '';
      this.metaDone = !!m.finished;
    } catch { /* optional file, or caught mid-write: try again next time */ }
  }
}

module.exports = { Tail, clip, toolText };
