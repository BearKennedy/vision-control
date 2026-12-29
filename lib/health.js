// Decides what each agent's status badge says. Pure functions: no I/O.

/**
 * Is a running agent stuck? Only called while an agent is mid-task.
 * @param {object} a
 * @param {number} a.quietMs      ms since the agent last wrote anything
 * @param {string|null} a.tool    tool it is waiting on ("Bash", "Agent", ...) or null if thinking
 * @param {number} a.errorStreak  failed tool calls in a row
 * @param {number} a.repeats      times in a row it has made the exact same tool call
 * @returns {boolean}
 */
function isStuck({ quietMs, tool, errorStreak, repeats }) {
  // TODO(human): replace this one-size-fits-all rule with your own.
  return quietMs > 5 * 60_000 || repeats >= 5;
}

// d = data read from the log, ctx = { live, busy, finished, exitCode }
function status(d, ctx, now = Date.now()) {
  if (ctx.stoppedByUser) return 'stopped';
  if (ctx.exitCode) return 'error';
  if (d.apiError) return 'error';
  if (ctx.finished) return 'done';
  if (!d.lastAt) return ctx.live ? 'starting' : 'stopped';
  const working = ctx.busy ?? d.turnOpen;
  if (!working) return ctx.live && !ctx.sub ? 'idle' : 'done';
  const quietMs = now - d.lastAt;
  // No live process on record: allow a grace period, then call it stopped.
  if (!ctx.live && quietMs > 2 * 60_000) return 'stopped';
  const tool = Object.values(d.pending).at(-1)?.name ?? null;
  return isStuck({ quietMs, tool, errorStreak: d.errorStreak, repeats: d.repeats }) ? 'stuck' : 'working';
}

module.exports = { status, isStuck };
