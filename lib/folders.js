// Names folders the way the Claude app's sidebar does: the project folder's own name, never a full path.
const os = require('os');
const path = require('path');
const NONE = 'No folder';

// Claude names each log directory after the project path with symbols turned into dashes.
const encode = (p) => p.replace(/[^a-zA-Z0-9]/g, '-').toLowerCase();

// A chat may wander through subfolders. The project is the one its log directory is named after.
function projectOf(cwds, logFile) {
  const dir = path.basename(path.dirname(logFile || '')).toLowerCase();
  return cwds.find((c) => encode(c) === dir) || cwds[0] || '';
}

function folderName(cwd) {
  if (!cwd || /[\\/]scratch-workspaces[\\/]/.test(cwd)) return NONE;
  return cwd.replace(/[\\/]\.claude[\\/]worktrees[\\/].*$/, '').split(/[\\/]/).filter(Boolean).at(-1) || NONE;
}

// Rewrites full paths inside text: "C:\...\CardTracker\src\a.js" becomes "CardTracker/src/a.js".
const HOME = os.homedir();
const cache = new Map();
function pattern(p) {
  if (!cache.has(p)) cache.set(p, new RegExp(p.split(/[\\/]+/).map((s) => s.replace(/[.*+?^${}()|[\]]/g, '\\$&')).join('[\\\\/]+') + '(?=$|[\\\\/\\s"\'`),:;<]|\\.(?:\\s|$))([\\\\/][^\\s"\'`]*)?', 'gi'));
  return cache.get(p);
}
function shorten(text, projects) {
  for (const p of [...projects, HOME]) { // projects come longest first, so the closest folder wins
    if (p && text) text = text.replace(pattern(p), (_, rest = '') => (p === HOME ? '~' : folderName(p)) + rest.replace(/\\+/g, '/'));
  }
  return text;
}

module.exports = { projectOf, folderName, shorten };
