# mcp-chrome Extension Development Notes

## Extension Reload Pitfall (Critical)

### Problem

After rebuilding the Chrome extension (`pnpm build:dev`), changes may NOT take effect even after pressing Alt+R on `chrome://extensions/`.

### Root Cause

- The Chrome extension uses native messaging (`chrome.runtime.connectNative`) to communicate with the native server.
- The native server (port 12306) keeps a persistent connection to the extension's service worker.
- When the extension is reloaded, the old native messaging connection may be stale.
- Additionally, Chrome may cache the old service worker and not pick up the new `background.js` until the extension is fully removed and re-added.

### Proven Fix

1. **Remove the extension** from `chrome://extensions/` (not just disable — fully remove)
2. **Re-add** it via "Load unpacked" pointing to `.output/chrome-mv3-dev/`
3. **Restart the MCP wrapper/server** to establish a fresh connection chain
4. After reinstall, Chrome opens the extension's welcome page — navigate to a real URL (e.g. `https://example.com`) before testing

### Recommendation

When debugging "changes not taking effect":

- Do NOT just reload — **remove and re-add** the extension
- Restart any MCP servers that connect through the native messaging chain
- Verify the active tab is a real web page, not `chrome-extension://` or `chrome://` URLs (screenshots of those will fail)

## Architecture Chain

```
MCP Client (VS Code/Cursor) → mcp-server-stdio.js (global mcp-chrome-bridge)
  → HTTP StreamableHTTP → native server (port 12306, app/native-server/)
  → native messaging → Chrome extension service worker
```

## MCP Image Content Format

- MCP protocol `ImageContent`: `{ type: 'image', data: string (base64), mimeType: string }`
- NEVER use `type: 'text'` with JSON-encoded base64 for images — VS Code/Cursor won't render them
- The native server and bridge are pure pass-through proxies — all tool logic lives in the Chrome extension

## Singleton Bug (Fixed)

- `getMcpServer()` in mcp-server.ts was a singleton — caused "Already connected to transport" crash
- Changed to factory `createMcpServer()` — fresh Server instance per connection
- This was the root cause of "Failed to connect to MCP server" errors

## Local Bridge Development

- Config: `~/.cursor/mcp.json` chrome entry now points to local `app/native-server/dist/mcp/mcp-server-stdio.js`
- After modifying bridge code: `cd app/native-server && npx ts-node src/scripts/build.ts`
- Then kill old native server: `kill $(lsof -t -i :12306)` — Chrome auto-restarts it
- Stdio bridge logs go to stderr (visible in IDE MCP output panel)

## Build Timestamp Indicator

The extension popup displays a **build timestamp** in the header (e.g., `Apr 5, 17:32:19`).
This shows the date and time of the last build, or the start of the dev server.

**Purpose**: Instantly verify when the extension was last updated. If the timestamp is old,
the extension is still running stale code and needs to be reloaded.

**Implementation**: A custom Vite plugin (`buildTimestampPlugin` in `wxt.config.ts`) provides a
virtual module `virtual:build-timestamp`. The value is generated once per run of the WXT process
(`BUILD_TIMESTAMP`), because WXT builds the background and the pages in separate Vite builds and
both must embed the same value.

- In **build mode** (`wxt build`): the timestamp is embedded at compile time, so it reflects
  the moment the build started.
- In **dev mode** (`pnpm dev:extension`): the value is fixed when the dev server starts; the
  plugin no longer regenerates it on hot updates.

**Stale background check**: after a rebuild the popup page loads the new files at once, while the
background service worker keeps the old code until the extension reloads. On open, the popup asks
the worker for its build time (message `get_build_timestamp`, answered by
`entrypoints/background/build-info.ts`) and compares it with its own
(`common/build-stamp.ts`). If they differ, a warning with the worker's build time appears under
the header; if the worker does not answer (a build older than this message), the popup warns that
the worker's build is unknown. In both cases reload the extension. No warning means both run the
same build.

## Build Commands

- Dev build: `cd app/chrome-extension && pnpm build:dev`
- Watch build: `pnpm dev:extension:watch` (from repo root)
- Native server: `cd app/native-server && npx ts-node src/scripts/build.ts`
- Register native host: `cd app/native-server && node dist/scripts/register-dev.js`

# Copilot Instructions for mcp-chrome

## Chrome Extension Development — Recommended Dev Workflow

### Option 1: WXT Dev Server (recommended for fast iteration)

```bash
# From repo root:
pnpm dev:extension
```

This starts the WXT dev server with **automatic extension reloading**. When you edit source
files, WXT rebuilds and pushes updates to the extension automatically — no manual reload
needed. The popup's build timestamp shows when the dev server started; it does not change on hot
updates.

Load the extension from `.output/chrome-mv3-dev/` as an unpacked extension in Chrome.

**Caveat**: The WXT dev server may reload content scripts across all open tabs on startup.
If you have many tabs open and this causes issues, use Option 2 instead.
See: https://github.com/wxt-dev/wxt/issues/975

### Option 2: Watch-build script (manual reload, no dev server side effects)

```bash
# From repo root:
pnpm dev:extension:watch

# Or from app/chrome-extension/:
pnpm dev:watch
```

This runs `wxt build --mode development` (produces sourcemaps, no dev server hot-reload code)
and watches for file changes to automatically rebuild.

After a rebuild, press **Alt+R** on `chrome://extensions/` (or click the reload button on the
extension card) to reload the extension in Chrome. Each rebuild gets a new **build timestamp**:
the popup shows it at once, and warns under the header until the reload brings the background up
to the same build.

### One-off dev build (no watch)

```bash
# From app/chrome-extension/:
pnpm build:dev
```

### Verifying extension updates

After a rebuild (`pnpm build:dev` or `pnpm dev:watch`):

1. Click the extension icon to open the popup
2. Check the timestamp in the top-right corner of the header (e.g., `Apr 5, 17:32:19`)
3. If the timestamp hasn't changed, the extension has not been updated —
   try removing and re-adding it from `chrome://extensions/`
4. If a warning under the header shows another background build, reload the extension

Under the dev server the timestamp stays at the server's start time, so it cannot confirm a hot
update.

### Installing dependencies

`pnpm install` may fail because `app/native-server/postinstall` requires built artifacts.
Use `pnpm install --ignore-scripts` first, then build the packages manually:

```bash
pnpm install --ignore-scripts
pnpm run build:shared
cd app/native-server && npx ts-node src/scripts/build.ts
```

### Native messaging host

After building the native server, register the native messaging host for Chrome:

```bash
cd app/native-server && node dist/scripts/register-dev.js
```

If using a dev-loaded extension (unpacked), its extension ID will differ from the production ID
(`hbdgbgagpkpjffpklnamcljpakneikee`). You must add the dev extension ID to
`~/.config/google-chrome/NativeMessagingHosts/com.chromemcp.nativehost.json` in the
`allowed_origins` array.
