// Reads your plan limits by running Claude Code's own /usage command. It answers locally: no message is sent, 0 tokens.
const { execFile } = require('child_process');
const { findClaude, cleanEnv } = require('./launch');
const FRESH_MS = 30_000;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// "Dec 29, 2:50pm" or "Jan 2, 2027, 2pm" or "2:50pm", in this computer's time zone.
function resetTime(s, now = new Date()) {
  const m = /^(?:([A-Z][a-z]{2}) (\d+)(?:, (\d{4}))?(?:,| at) )?(\d+)(?::(\d\d))?(am|pm)/.exec(s);
  if (!m) return 0;
  const hour = (Number(m[4]) % 12) + (m[6] === 'pm' ? 12 : 0), min = Number(m[5] || 0);
  if (m[1]) return new Date(Number(m[3]) || now.getFullYear(), MONTHS.indexOf(m[1]), Number(m[2]), hour, min).getTime();
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, min).getTime();
  return at < now ? at + 86400_000 : at;
}

function parseUsage(text, now) {
  const limits = [];
  for (const line of text.split('\n')) {
    const m = /^(.+?): (\d+(?:\.\d+)?)% used(?:.*?resets (.+))?$/.exec(line.trim());
    if (!m) continue;
    const week = /^Current week(?: \((.+)\))?/.exec(m[1]);
    limits.push({ name: m[1] === 'Current session' ? '5-hour limit' : week ? `Weekly limit, ${week[1] || 'all models'}` : m[1], percent: Number(m[2]), resetsAt: m[3] ? resetTime(m[3], now) : 0 });
  }
  return limits;
}

let last = null, running = null;
function ask(cwd) {
  return new Promise((ok, no) => {
    const bin = findClaude();
    if (!bin) return no(new Error('Could not find Claude on this computer'));
    const child = execFile(bin, ['-p', '/usage', '--no-session-persistence', '--output-format', 'json'], { cwd, env: cleanEnv(), windowsHide: true, timeout: 30_000 }, (err, out) => {
      try {
        const limits = parseUsage(JSON.parse(out).result);
        if (!limits.length) throw new Error();
        ok(last = { at: Date.now(), limits });
      } catch { no(new Error(err?.killed ? 'Claude took too long to answer' : 'Claude did not report any limits. Check that you are signed in')); }
    });
    child.stdin.end();
  });
}

// One check at a time, at most every 30 seconds. If a check fails, the last good answer comes back with the reason.
async function getUsage(cwd) {
  if (last && Date.now() - last.at < FRESH_MS) return last;
  running ||= ask(cwd).finally(() => { running = null; });
  try { return await running; } catch (e) { return { at: 0, limits: [], ...last, error: e.message }; }
}
module.exports = { getUsage, parseUsage };
