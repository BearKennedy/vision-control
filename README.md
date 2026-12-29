# Vision Control

A live board for Claude Code on Windows. Each chat is a panel showing what it's doing, tokens used, how full its context window is, the skills it uses and its recent activity. Its agents branch off in a chart, with arrows showing who gave whom the work. **Usage limits** slides up your plan's 5-hour and weekly limits.

## Use it

- **From source:** `npm start`, then open http://localhost:4823 (or double-click `start.cmd`)
- **As a desktop app:** `npm run build` makes `dist/Vision Control.exe`, a single file with its own window
- **Tests:** `npm test`

Needs Node 25.5 or newer, and nothing else to install. The built app needs neither. Launching agents needs Claude Code installed and signed in. If it isn't found, set `CLAUDE_BIN` to the full path of `claude.exe`.

## How it works

| File | Job |
|---|---|
| `start.js` | Starts the server and restarts it if it crashes or freezes |
| `server.js` | Finds chats, works out who started whom, sends the board to the page every second |
| `lib/tail.js` | Follows one chat log. A problem with one log can't affect the others |
| `lib/health.js` | Decides each status, including the "Stuck?" rule in `isStuck()` |
| `lib/launch.js` | Starts and stops agents |
| `lib/usage.js` | Asks Claude Code for your plan limits, only while that panel is open |
| `lib/folders.js` | Shows project folder names instead of full paths |
| `lib/pick.js` | Opens the File Explorer folder picker |
| `public/index.html` | The page |
| `app/`, `build.js` | The desktop window, icon and `.exe` build |

Watching only reads the logs Claude Code saves in `~/.claude`, so it uses no tokens. Checking usage limits doesn't either. Launched agents use your Claude plan as usual.

## Privacy

The server only accepts connections from your own computer, and it sends nothing anywhere itself. Launched agents and usage checks go through Claude Code. Board settings are saved in `data/` from source, or `~/.vision-control` for the app. Neither is part of this repo.
