import { app, BrowserWindow, ipcMain, dialog, shell, Menu, Tray, nativeImage, net } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { TransmissionClient } from './transmission';
import { TORRENT_FIELDS, DETAIL_FIELDS } from '../shared/types';
import type { ServerConfig, RpcResult, OpenAddPayload, TorrentPreview, OpenPathResult, UpdateInfo, AppNotification } from '../shared/types';
import { Notifier, NativeSink } from './notify';
import { parseTorrentFile } from './bencode';
import { importProfiles } from './importTransgui';
import { DEMO, demoConfig, demoHandle } from './demo';

let win: BrowserWindow | null = null;
let client: TransmissionClient | null = null;
let pendingOpen: OpenAddPayload[] = [];
let tray: Tray | null = null;
let minimizeToTray = false;
let notifier: Notifier | null = null;
/** = build.appId; Windows ties toasts and the taskbar to it */
const APP_ID = 'dev.transam.app';

// --- local config (kept in userData, never in the repo) ---------------------
function configPath(): string {
  return path.join(app.getPath('userData'), 'config.json');
}
function loadConfig(): ServerConfig | null {
  try {
    return JSON.parse(fs.readFileSync(configPath(), 'utf8')) as ServerConfig;
  } catch {
    return null;
  }
}
function saveConfig(cfg: ServerConfig): void {
  fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2), 'utf8');
}

// --- app prefs that the main process owns (tray; autostart is the OS login item) ---
interface MainPrefs {
  minimizeToTray: boolean;
}
function prefsPath(): string {
  return path.join(app.getPath('userData'), 'prefs.json');
}
function loadPrefs(): MainPrefs {
  try {
    return { minimizeToTray: false, ...(JSON.parse(fs.readFileSync(prefsPath(), 'utf8')) as Partial<MainPrefs>) };
  } catch {
    return { minimizeToTray: false };
  }
}
function savePrefs(p: MainPrefs): void {
  fs.writeFileSync(prefsPath(), JSON.stringify(p, null, 2), 'utf8');
}

// --- system tray (only present while "minimize to tray" is on) ---------------
function trayIcon(): Electron.NativeImage {
  const img = nativeImage.createFromPath(path.join(__dirname, '../../dist/icon.png'));
  // The macOS menu bar wants a ~18pt glyph; a full-size icon would overflow it.
  return process.platform === 'darwin' ? img.resize({ width: 18, height: 18 }) : img;
}
function showWindow(): void {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
function ensureTray(): void {
  if (tray) return;
  tray = new Tray(trayIcon());
  tray.setToolTip('Transam');
  tray.on('click', showWindow);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Show Transam', click: showWindow },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]),
  );
}
function destroyTray(): void {
  tray?.destroy();
  tray = null;
}
function applyMinimizeToTray(enabled: boolean): void {
  minimizeToTray = enabled;
  if (enabled) ensureTray();
  else {
    destroyTray();
    if (win && !win.isVisible()) showWindow(); // don't strand a hidden window
  }
}

// --- path mapping (local mounted path <-> daemon path) ----------------------
function localToRemote(cfg: ServerConfig, local: string): string {
  for (const m of cfg.pathMappings ?? []) {
    if (local.toLowerCase().startsWith(m.local.toLowerCase())) {
      const rest = local.slice(m.local.length).replace(/\\/g, '/');
      return (m.remote.replace(/\/+$/, '') + '/' + rest.replace(/^\/+/, '')).replace(/\/+/g, '/');
    }
  }
  return local;
}

/** A daemon path → the local path through the first matching mapping, or null. */
function remoteToLocal(cfg: ServerConfig, remote: string): string | null {
  for (const m of cfg.pathMappings ?? []) {
    const r = m.remote.replace(/\/+$/, '');
    const head = remote.slice(0, r.length);
    const after = remote.charAt(r.length);
    // match whole path segments only: /mnt/down must not cover /mnt/downloads
    if (head.toLowerCase() === r.toLowerCase() && (after === '' || after === '/')) {
      const rest = remote.slice(r.length).replace(/^\/+/, '');
      const win = /^[A-Za-z]:/.test(m.local) || m.local.includes('\\');
      const sep = win ? '\\' : '/';
      const tail = win ? rest.replace(/\//g, '\\') : rest;
      return m.local.replace(/[\\/]+$/, '') + sep + tail;
    }
  }
  return null;
}

/**
 * Resolve a daemon path to an existing local one before handing it to the OS
 * (which otherwise answers an unmapped "/mnt/…" with a cryptic shell error).
 * No mapping is fine only when the daemon path exists here as-is (daemon on
 * this machine).
 */
async function resolveLocal(
  daemonPath: string,
  downloadDir?: string,
): Promise<{ local: string } | Extract<OpenPathResult, { ok: false }>> {
  const cfg = loadConfig();
  const mapped = cfg ? remoteToLocal(cfg, daemonPath) : null;
  if (mapped == null && !(path.isAbsolute(daemonPath) && fs.existsSync(daemonPath)))
    return { ok: false, reason: 'unmapped', daemonPath };
  for (const p of await daemonCandidates(daemonPath, downloadDir)) {
    const local = cfg ? remoteToLocal(cfg, p) ?? p : p;
    if (fs.existsSync(local)) return { local };
  }
  return { ok: false, reason: 'missing', daemonPath, localPath: mapped ?? daemonPath };
}

/**
 * Where a torrent's file may actually be on the daemon right now: as named, or
 * — while incomplete — with Transmission's ".part" suffix (rename-partial-files)
 * and/or under the incomplete-dir instead of the download dir.
 */
async function daemonCandidates(daemonPath: string, downloadDir?: string): Promise<string[]> {
  const out = [daemonPath, `${daemonPath}.part`];
  const dd = downloadDir?.replace(/\/+$/, '');
  if (!dd || DEMO || !daemonPath.startsWith(dd + '/')) return out;
  try {
    const r = await ensureClient().call('session-get', { fields: ['incomplete-dir', 'incomplete-dir-enabled'] });
    const s = r.arguments as { 'incomplete-dir'?: string; 'incomplete-dir-enabled'?: boolean } | undefined;
    const inc = s?.['incomplete-dir-enabled'] ? s['incomplete-dir']?.replace(/\/+$/, '') : undefined;
    if (inc) {
      const moved = inc + daemonPath.slice(dd.length);
      out.push(moved, `${moved}.part`);
    }
  } catch {
    /* offline: the plain candidates are all we can try */
  }
  return out;
}

/**
 * "Reveal" of a file that isn't there (yet): its own folder, else the torrent's
 * download folder — never something further up.
 */
function revealFallbackDir(local: string, downloadDir?: string): string | null {
  const cfg = loadConfig();
  const dd = downloadDir && cfg ? remoteToLocal(cfg, downloadDir) : null;
  for (const d of [path.dirname(local), dd]) if (d && fs.existsSync(d)) return d;
  return null;
}

// --- update check (GitHub releases) -----------------------------------------
const REPO = 'artyfarty/transam';
const RELEASES_URL = `https://api.github.com/repos/${REPO}/releases/latest`;

/** "v1.2.3" / "1.2.3" → [1,2,3]; compares numerically, missing parts = 0. */
function newerThan(a: string, b: string): boolean {
  const pa = a.replace(/^v/, '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = b.replace(/^v/, '').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d > 0;
  }
  return false;
}

async function checkUpdate(): Promise<UpdateInfo | null> {
  if (DEMO) return null;
  const res = await net.fetch(RELEASES_URL, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': `Transam/${app.getVersion()}` },
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const rel = (await res.json()) as { tag_name: string; html_url: string };
  const current = app.getVersion();
  return newerThan(rel.tag_name, current)
    ? { current, latest: rel.tag_name.replace(/^v/, ''), url: rel.html_url }
    : null;
}

const pexec = promisify(execFile);
async function registerTorrentAssoc(): Promise<void> {
  const exe = process.execPath;
  const root = 'HKCU\\Software\\Classes';
  const cmds: string[][] = [
    [`${root}\\.torrent`, '/ve', '/d', 'Transam.torrent', '/f'],
    [`${root}\\Transam.torrent`, '/ve', '/d', 'BitTorrent file', '/f'],
    [`${root}\\Transam.torrent\\DefaultIcon`, '/ve', '/d', `${exe},0`, '/f'],
    [`${root}\\Transam.torrent\\shell\\open\\command`, '/ve', '/d', `"${exe}" "%1"`, '/f'],
  ];
  for (const c of cmds) await pexec('reg', ['add', ...c]);
}

function ensureClient(): TransmissionClient {
  if (!client) {
    const cfg = loadConfig();
    if (!cfg) throw new Error('not configured');
    client = new TransmissionClient(cfg);
  }
  return client;
}

// --- IPC --------------------------------------------------------------------
function registerIpc(): void {
  ipcMain.handle('config:get', () => (DEMO ? demoConfig() : loadConfig()));

  ipcMain.handle('config:set', (_e, cfg: ServerConfig) => {
    saveConfig(cfg);
    client = new TransmissionClient(cfg);
    return true;
  });

  // Standard places a legacy transgui install keeps its config.
  function transguiSearchDirs(): string[] {
    const roaming = app.getPath('appData'); // %APPDATA% (Roaming)
    const local = path.join(roaming, '..', 'Local'); // %LOCALAPPDATA%
    return [local, roaming, app.getPath('home')];
  }

  ipcMain.handle('config:importTransgui', (_e, explicitPath?: string) =>
    importProfiles(transguiSearchDirs(), explicitPath),
  );

  ipcMain.handle('app:getPrefs', () => ({
    openAtLogin: app.getLoginItemSettings().openAtLogin,
    minimizeToTray,
  }));

  ipcMain.handle('app:setAutostart', (_e, enabled: boolean) => {
    app.setLoginItemSettings({ openAtLogin: enabled });
    return app.getLoginItemSettings().openAtLogin;
  });

  ipcMain.handle('app:setMinimizeToTray', (_e, enabled: boolean) => {
    savePrefs({ minimizeToTray: enabled });
    applyMinimizeToTray(enabled);
    return enabled;
  });

  ipcMain.handle('dialog:pickImportFile', async (): Promise<string | null> => {
    const r = await dialog.showOpenDialog({
      title: 'Select transgui.ini',
      properties: ['openFile'],
      filters: [
        { name: 'transgui settings', extensions: ['ini'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
  });

  ipcMain.handle('rpc:test', async (): Promise<RpcResult> => {
    if (DEMO) return demoHandle('session:get');
    try {
      const c = ensureClient();
      return await c.call('session-get', { fields: ['rpc-version', 'version'] });
    } catch (e) {
      return { ok: false, result: (e as Error).message };
    }
  });

  ipcMain.handle('torrents:get', async (_e, ids?: number[]): Promise<RpcResult> => {
    if (DEMO) return demoHandle('torrents:get');
    const c = ensureClient();
    const args: Record<string, unknown> = { fields: TORRENT_FIELDS };
    if (ids && ids.length) args.ids = ids;
    return c.call('torrent-get', args);
  });

  ipcMain.handle('session:stats', async (): Promise<RpcResult> => {
    if (DEMO) return demoHandle('session:stats');
    return ensureClient().call('session-stats');
  });

  ipcMain.handle('session:get', async (_e, fields?: string[]): Promise<RpcResult> => {
    if (DEMO) return demoHandle('session:get');
    return ensureClient().call('session-get', fields ? { fields } : {});
  });

  ipcMain.handle('session:set', async (_e, args: Record<string, unknown>): Promise<RpcResult> => {
    return ensureClient().call('session-set', args);
  });

  ipcMain.handle('session:portTest', async (): Promise<RpcResult> => {
    return ensureClient().call('port-test');
  });

  ipcMain.handle('torrents:detail', async (_e, id: number): Promise<RpcResult> => {
    if (DEMO) return demoHandle('torrents:detail', id);
    return ensureClient().call('torrent-get', { ids: [id], fields: DETAIL_FIELDS });
  });

  // Generic torrent-set passthrough (file priorities, location, labels, limits).
  ipcMain.handle('torrents:set', async (_e, ids: number[], args: Record<string, unknown>): Promise<RpcResult> => {
    return ensureClient().call('torrent-set', { ids, ...args });
  });

  ipcMain.handle(
    'torrents:setLocation',
    async (_e, ids: number[], location: string, move: boolean): Promise<RpcResult> => {
      return ensureClient().call('torrent-set-location', { ids, location, move });
    },
  );

  ipcMain.handle('torrents:action', async (_e, action: string, ids: number[]): Promise<RpcResult> => {
    const c = ensureClient();
    switch (action) {
      case 'start':
        return c.call('torrent-start', { ids });
      case 'start-now':
        return c.call('torrent-start-now', { ids });
      case 'stop':
        return c.call('torrent-stop', { ids });
      case 'verify':
        return c.call('torrent-verify', { ids });
      case 'reannounce':
        return c.call('torrent-reannounce', { ids });
      case 'remove':
        return c.call('torrent-remove', { ids, 'delete-local-data': false });
      case 'remove-data':
        return c.call('torrent-remove', { ids, 'delete-local-data': true });
      default:
        return { ok: false, result: `unknown action: ${action}` };
    }
  });

  ipcMain.handle(
    'torrents:add',
    async (
      _e,
      opts: { url?: string; metainfo?: string; downloadDir?: string; paused?: boolean; labels?: string[] },
    ): Promise<RpcResult> => {
      const c = ensureClient();
      const args: Record<string, unknown> = {};
      if (opts.url) args.filename = opts.url;
      if (opts.metainfo) args.metainfo = opts.metainfo;
      if (opts.downloadDir) args['download-dir'] = opts.downloadDir;
      if (opts.paused != null) args.paused = opts.paused;
      if (opts.labels?.length) args.labels = opts.labels;
      return c.call('torrent-add', args);
    },
  );

  // Rename a torrent's top-level name (path = its current name) or one of its
  // files/folders (path = the file's path inside the torrent). `name` is the
  // new last component only.
  ipcMain.handle('torrents:rename', async (_e, id: number, oldPath: string, name: string): Promise<RpcResult> =>
    ensureClient().call('torrent-rename-path', { ids: [id], path: oldPath, name }),
  );

  // Open a file/folder that lives on the daemon, via its mapped local path.
  ipcMain.handle('shell:openPath', async (_e, daemonPath: string, downloadDir?: string): Promise<OpenPathResult> => {
    const r = await resolveLocal(daemonPath, downloadDir);
    if (!('local' in r)) return r;
    const err = await shell.openPath(r.local); // '' on success, else an error message
    return err ? { ok: false, reason: 'failed', daemonPath, localPath: r.local, message: err } : { ok: true };
  });

  // Reveal a file/folder in the OS file manager (selects it).
  ipcMain.handle('shell:showItem', async (_e, daemonPath: string, downloadDir?: string): Promise<OpenPathResult> => {
    const r = await resolveLocal(daemonPath, downloadDir);
    if (!('local' in r)) {
      // the file itself isn't there (yet), but its folder is: show that instead
      const dir = r.reason === 'missing' && r.localPath ? revealFallbackDir(r.localPath, downloadDir) : null;
      if (!dir) return r;
      const err = await shell.openPath(dir);
      return err ? { ok: false, reason: 'failed', daemonPath, localPath: dir, message: err } : { ok: true };
    }
    shell.showItemInFolder(r.local);
    return { ok: true };
  });

  // Renderer-decided notifications (src/notify.ts) → every available sink.
  // A click brings the window back (also from the tray) and tells the renderer.
  ipcMain.handle('app:notify', (_e, n: AppNotification): string[] => {
    notifier ??= new Notifier([new NativeSink(APP_ID, path.join(__dirname, '../../dist/icon.png'))], (clicked) => {
      showWindow();
      win?.webContents.send('notification-click', clicked);
    });
    return notifier.notify(n);
  });

  ipcMain.handle('app:checkUpdate', async (): Promise<UpdateInfo | null> => checkUpdate());
  // only ever our own GitHub release pages
  ipcMain.handle('shell:openRelease', (_e, url: string) => {
    if (url.startsWith(`https://github.com/${REPO}/releases/`)) void shell.openExternal(url);
  });

  // Destination-guess log: one JSON line per add (what was suggested, why, and
  // where it actually went), so a bad guess can be looked at afterwards. Local
  // only; rotated to destination.1.jsonl past 1 MB.
  const destLogDir = () => path.join(app.getPath('userData'), 'logs');
  ipcMain.handle('log:dest', (_e, entry: Record<string, unknown>) => {
    if (DEMO) return;
    try {
      const dir = destLogDir();
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'destination.jsonl');
      if (fs.existsSync(file) && fs.statSync(file).size > 1024 * 1024)
        fs.renameSync(file, path.join(dir, 'destination.1.jsonl'));
      fs.appendFileSync(file, JSON.stringify(entry) + '\n');
    } catch {
      /* logging must never break adding */
    }
  });
  ipcMain.handle('log:open', async (): Promise<string> => {
    const dir = destLogDir();
    fs.mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  });

  // OS regional locale (for date/number formatting in the renderer).
  ipcMain.handle('app:getLocale', () => app.getSystemLocale());

  // interface scale (accessibility) — zoom the whole renderer
  ipcMain.handle('app:setZoom', (_e, factor: number) => {
    win?.webContents.setZoomFactor(factor);
  });

  // Register as the magnet: protocol handler and the .torrent file association.
  ipcMain.handle('app:associate', async (): Promise<string> => {
    const out: string[] = [];
    out.push(app.setAsDefaultProtocolClient('magnet') ? 'magnet: registered' : 'magnet: failed');
    if (process.platform === 'win32') {
      try {
        await registerTorrentAssoc();
        out.push('.torrent: registered');
      } catch (e) {
        out.push(`.torrent: ${(e as Error).message}`);
      }
    } else {
      out.push('.torrent: only on Windows (use the packaged installer elsewhere)');
    }
    return out.join('\n');
  });

  // Pick a local .torrent file → base64 metainfo for the add preview.
  ipcMain.handle('dialog:pickTorrent', async (): Promise<{ metainfo: string; name: string } | null> => {
    if (!win) return null;
    const r = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: 'Torrent', extensions: ['torrent'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const file = r.filePaths[0];
    return { metainfo: fs.readFileSync(file).toString('base64'), name: path.basename(file) };
  });

  // Parse a magnet/.torrent (file or URL) into a preview, without adding it.
  ipcMain.handle(
    'add:parse',
    async (_e, input: { url?: string; metainfo?: string }): Promise<TorrentPreview | { error: string }> => {
      try {
        if (input.metainfo) {
          const p = parseTorrentFile(input.metainfo);
          return { kind: 'metainfo', name: p.name, totalSize: p.totalSize, files: p.files, source: { metainfo: input.metainfo } };
        }
        const url = (input.url ?? '').trim();
        if (/^magnet:/i.test(url)) {
          const u = new URL(url);
          const xt = u.searchParams.get('xt') ?? '';
          const hash = xt.replace(/^urn:btih:/i, '') || undefined;
          const name = u.searchParams.get('dn') || hash || 'magnet';
          return { kind: 'magnet', name, hash, trackers: u.searchParams.getAll('tr'), source: { url } };
        }
        if (/^https?:\/\//i.test(url)) {
          const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
          if (!res.ok) return { error: `HTTP ${res.status}` };
          const b64 = Buffer.from(await res.arrayBuffer()).toString('base64');
          const p = parseTorrentFile(b64);
          return { kind: 'metainfo', name: p.name, totalSize: p.totalSize, files: p.files, source: { metainfo: b64 } };
        }
        return { error: 'Unrecognized link (expected a magnet: or http(s) .torrent)' };
      } catch (e) {
        return { error: (e as Error).message };
      }
    },
  );

  // Native folder picker that maps the chosen local path to the daemon path.
  ipcMain.handle('dialog:pickFolder', async (): Promise<{ local: string; remote: string } | null> => {
    if (!win) return null;
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const local = r.filePaths[0];
    const cfg = loadConfig();
    return { local, remote: cfg ? localToRemote(cfg, local) : local };
  });
}

// --- OS magnet/.torrent handoff --------------------------------------------
function sendOpen(p: OpenAddPayload): void {
  // macOS keeps the app alive with no window; reopen one to show the dialog.
  if (!win && app.isReady()) createWindow();
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
    if (!win.webContents.isLoading()) {
      win.webContents.send('open-add', p);
      return;
    }
  }
  pendingOpen.push(p); // flushed on did-finish-load
}

function openTorrentFile(file: string): void {
  try {
    const metainfo = fs.readFileSync(file).toString('base64');
    sendOpen({ metainfo, name: path.basename(file) });
  } catch {
    /* ignore unreadable file */
  }
}

/** Pull a magnet link or a .torrent path out of process argv. */
function handleArgv(argv: string[]): void {
  for (const a of argv.slice(1)) {
    if (/^magnet:/i.test(a)) sendOpen({ url: a });
    else if (a.toLowerCase().endsWith('.torrent') && fs.existsSync(a)) openTorrentFile(a);
  }
}

// The menu lives in the renderer's toolbar row, so drop the native menu bar.
// macOS always has a global menu bar, and without one Cmd+Q/C/V/A stop
// working, so keep the stock app/edit/window menus there.
function buildMenu(): void {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]),
  );
}

// --- window state persistence ----------------------------------------------
interface WinState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized: boolean;
}
function winStatePath(): string {
  return path.join(app.getPath('userData'), 'window.json');
}
function loadWinState(): WinState | null {
  try {
    return JSON.parse(fs.readFileSync(winStatePath(), 'utf8')) as WinState;
  } catch {
    return null;
  }
}
function saveWinState(): void {
  if (!win) return;
  const b = win.getNormalBounds();
  try {
    fs.writeFileSync(
      winStatePath(),
      JSON.stringify({ x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() }),
    );
  } catch {
    /* ignore */
  }
}

// Screenshot driver (TRANSAM_SHOT=<png path>): seed a personal label so the
// gold chip shows, let the demo data populate, select a row to fill the details
// pane, then capture the page and quit. Used only for docs screenshots.
function captureScreenshot(w: BrowserWindow): void {
  const out = process.env.TRANSAM_SHOT!;
  const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let loads = 0;
  w.webContents.on('did-finish-load', async () => {
    loads += 1;
    if (loads === 1) {
      // personalLabel "Alice" so torrents tagged Alice render in the gold frame
      await w.webContents.executeJavaScript(
        `localStorage.setItem('personalLabel','"Alice"');localStorage.setItem('theme','"dark"');true`,
      );
      w.reload();
      return;
    }
    await delay(2000); // let the poll loop fetch demo torrents
    await w.webContents.executeJavaScript(
      `(()=>{const r=document.querySelector('.tbody .row');if(r){r.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));}return !!r;})()`,
    );
    await delay(1200); // let the detail fetch + render settle
    const img = await w.webContents.capturePage();
    fs.writeFileSync(out, img.toPNG());
    app.quit();
  });
}

// --- window -----------------------------------------------------------------
function createWindow(): void {
  const ws = loadWinState();
  win = new BrowserWindow({
    width: ws?.width ?? 1180,
    height: ws?.height ?? 720,
    x: ws?.x,
    y: ws?.y,
    minWidth: 760,
    minHeight: 420,
    backgroundColor: '#1b1d22',
    icon: path.join(__dirname, '../../dist/icon.png'),
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (ws?.maximized && !process.env.TRANSAM_SHOT) win.maximize();
  if (process.env.TRANSAM_SHOT) {
    win.setSize(1320, 840);
    win.center();
  }

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    win.loadURL(devUrl);
  } else {
    win.loadFile(path.join(__dirname, '../../dist/index.html'));
  }

  // A file dropped outside the renderer's drop handler would navigate the
  // window to it; the UI is a single page, so never navigate.
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  win.webContents.on('did-finish-load', () => {
    const queued = pendingOpen;
    pendingOpen = [];
    for (const p of queued) win?.webContents.send('open-add', p);
  });

  if (process.env.TRANSAM_SHOT) captureScreenshot(win);

  // Minimize-to-tray: when enabled, a minimize hides the window (off the
  // taskbar) and leaves only the tray icon; clicking the tray restores it.
  win.on('minimize', () => {
    if (minimizeToTray) {
      ensureTray();
      win?.hide();
    }
  });

  win.on('close', saveWinState);
  win.on('closed', () => {
    win = null;
  });
}

// Single-instance: route a magnet/.torrent opened while we're already running
// into the existing window instead of spawning a second app.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => handleArgv(argv));
  app.setAsDefaultProtocolClient('magnet');

  // macOS hands off via events rather than argv.
  app.on('open-url', (e, url) => {
    e.preventDefault();
    sendOpen({ url });
  });
  app.on('open-file', (e, file) => {
    e.preventDefault();
    openTorrentFile(file);
  });

  app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
    registerIpc();
    buildMenu();
    createWindow();
    applyMinimizeToTray(loadPrefs().minimizeToTray); // restore the tray setting
    handleArgv(process.argv);
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
