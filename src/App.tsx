import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ServerConfig, Torrent, TorrentDetail, OpenAddPayload, SpeedLimits, OpenPathResult, UpdateInfo } from '../shared/types';
import { Toolbar } from './components/Toolbar';
import { TorrentTable } from './components/TorrentTable';
import { DetailsPane } from './components/DetailsPane';
import { StatusBar } from './components/StatusBar';
import { ConnectDialog } from './components/ConnectDialog';
import { AddDialog } from './components/AddDialog';
import { AboutModal } from './components/AboutModal';
import { PreferencesModal } from './components/PreferencesModal';
import { ServerParamsModal } from './components/ServerParamsModal';
import { LabelsDialog } from './components/LabelsDialog';
import { RenameDialog } from './components/RenameDialog';
import { Sidebar } from './components/Sidebar';
import { Splitter } from './components/Splitter';
import { ContextMenu, type MenuItem } from './components/ContextMenu';
import { matchesFilter, type Filter } from './filters';
import { sortTorrents, type SortState } from './sort';
import { seriesKey, suggestDest } from './series';
import { DEFAULT_LABEL_RULES, labelsForPath, type LabelRule } from './labelRules';
import { setDateLocale, REVEAL_LABEL } from './format';
import { loadJSON, saveJSON } from './persist';
import {
  FinishTracker,
  finishNotifications,
  wantsNotify,
  NOTIFY_POLICY_LABEL,
  type NotifyOverride,
  type NotifyPolicy,
} from './notify';

const POLL_MS = 1500;

type Toast = string | { text: string; info?: boolean; action?: { label: string; run: () => void } };

/** Human wording for a failed open/reveal of a torrent's files. */
function pathErrorToast(r: Extract<OpenPathResult, { ok: false }>, fix: { label: string; run: () => void }): Toast {
  if (r.reason === 'unmapped')
    return { text: `${r.daemonPath} is on the server, and no path mapping says where it is on this computer.`, action: fix };
  if (r.reason === 'missing') {
    const local = r.localPath ?? r.daemonPath;
    const cut = Math.max(local.lastIndexOf('\\'), local.lastIndexOf('/'));
    return {
      text: `Can't reach “${local.slice(cut + 1)}” in ${local.slice(0, cut) || local}. Is the drive connected, and does the path mapping point to the right folder?`,
      action: fix,
    };
  }
  return `Couldn't open ${r.localPath ?? r.daemonPath}: ${r.message}`;
}

/** A dropped File → base64 (what torrent-add's metainfo wants). */
function fileBase64(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const rd = new FileReader();
    rd.onload = () => resolve(String(rd.result).replace(/^data:[^,]*,/, ''));
    rd.onerror = () => reject(rd.error);
    rd.readAsDataURL(f);
  });
}

export function App() {
  const [config, setConfig] = useState<ServerConfig | null | undefined>(undefined);
  const [connected, setConnected] = useState(false);
  const [serverVersion, setServerVersion] = useState<string>();
  const [torrents, setTorrents] = useState<Torrent[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>(() => loadJSON<Filter>('filter', { kind: 'cat', id: 'all' }));
  const [sort, setSort] = useState<SortState>(() => loadJSON<SortState>('sort', { key: 'queue', dir: 'asc' }));
  useEffect(() => saveJSON('filter', filter), [filter]);
  useEffect(() => saveJSON('sort', sort), [sort]);
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const [sidebarW, setSidebarW] = useState<number>(() => loadJSON('sidebarW', 168));
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => loadJSON('sidebarOpen', true));
  useEffect(() => saveJSON('sidebarW', sidebarW), [sidebarW]);
  useEffect(() => saveJSON('sidebarOpen', sidebarOpen), [sidebarOpen]);

  // Details pane height is stored as a fraction of the main column so the
  // top/bottom split scales smoothly when the window is maximized/restored.
  const mainRef = useRef<HTMLDivElement>(null);
  const [mainH, setMainH] = useState(560);
  useLayoutEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setMainH(el.clientHeight));
    ro.observe(el);
    setMainH(el.clientHeight);
    return () => ro.disconnect();
  }, []);
  const [detailsFrac, setDetailsFrac] = useState<number>(() => loadJSON('detailsFrac', 0.3));
  useEffect(() => saveJSON('detailsFrac', detailsFrac), [detailsFrac]);
  const detailsH = Math.round(clamp(mainH * detailsFrac, 110, Math.max(140, mainH - 110)));

  // recently-used download destinations (MRU) for the Add dialog
  const [recentDirs, setRecentDirs] = useState<string[]>(() => loadJSON('recentDirs', []));
  const recordDir = (d?: string) => {
    if (!d) return;
    setRecentDirs((prev) => {
      const next = [d, ...prev.filter((x) => x !== d)].slice(0, 12);
      saveJSON('recentDirs', next);
      return next;
    });
  };
  // Persistent series-key → folder history, so suggestions survive a torrent
  // being removed from the list (the live torrents only know about current ones).
  const [seriesHist, setSeriesHist] = useState<Record<string, string>>(() => loadJSON('seriesHist', {}));
  useEffect(() => {
    if (!torrents.length) return;
    setSeriesHist((prev) => {
      // per series key, remember the folder of the most recently added torrent
      const latest = new Map<string, { dir: string; ts: number }>();
      for (const t of torrents) {
        if (!t.downloadDir) continue;
        const k = seriesKey(t.name);
        if (k.length < 3) continue;
        const cur = latest.get(k);
        if (!cur || (t.addedDate ?? 0) > cur.ts) latest.set(k, { dir: t.downloadDir, ts: t.addedDate ?? 0 });
      }
      let changed = false;
      const next = { ...prev };
      for (const [k, v] of latest) {
        if (next[k] !== v.dir) {
          next[k] = v.dir;
          changed = true;
        }
      }
      if (!changed) return prev;
      const capped =
        Object.keys(next).length > 600 ? Object.fromEntries(Object.entries(next).slice(-600)) : next;
      saveJSON('seriesHist', capped);
      return capped;
    });
  }, [torrents]);

  const suggestFor = useCallback(
    (name: string) => suggestDest(name, torrents, recentDirs, seriesHist[seriesKey(name)]),
    [torrents, recentDirs, seriesHist],
  );
  const dirSuggestions = useMemo(() => {
    const freq = new Map<string, number>();
    for (const t of torrents) if (t.downloadDir) freq.set(t.downloadDir, (freq.get(t.downloadDir) ?? 0) + 1);
    const distinct = [...freq.entries()].sort((a, b) => b[1] - a[1]).map(([d]) => d);
    return [...new Set([...recentDirs, ...distinct])];
  }, [torrents, recentDirs]);

  // path → label rules (auto-applied to new torrents; run-on-all from settings)
  const [labelRules, setLabelRules] = useState<LabelRule[]>(() => loadJSON('labelRules', DEFAULT_LABEL_RULES));
  useEffect(() => saveJSON('labelRules', labelRules), [labelRules]);
  const seenIds = useRef<Set<number> | null>(null);
  // auto-apply rules to torrents that appear after launch (baseline the first
  // batch so existing torrents aren't mass-relabelled without asking)
  useEffect(() => {
    if (!torrents.length) return;
    if (seenIds.current === null) {
      seenIds.current = new Set(torrents.map((t) => t.id));
      return;
    }
    const fresh = torrents.filter((t) => !seenIds.current!.has(t.id));
    fresh.forEach((t) => seenIds.current!.add(t.id));
    if (!labelRules.length || !fresh.length) return;
    void (async () => {
      for (const t of fresh) {
        const missing = labelsForPath(t.downloadDir, labelRules).filter((l) => !(t.labels ?? []).includes(l));
        if (missing.length) await window.api.set([t.id], { labels: [...(t.labels ?? []), ...missing] });
      }
    })();
  }, [torrents, labelRules]);

  const [down, setDown] = useState(0);
  const [up, setUp] = useState(0);
  const [limits, setLimits] = useState<SpeedLimits | null>(null);
  const [globalRatio, setGlobalRatio] = useState<{ enabled: boolean; limit: number }>({ enabled: false, limit: 0 });
  const [showConnect, setShowConnect] = useState(false);
  // daemon dir to offer a path mapping for when Connection settings open from a path error
  const [mapFor, setMapFor] = useState<string | undefined>();
  const [showAdd, setShowAdd] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const [showPrefs, setShowPrefs] = useState(false);
  const [showServer, setShowServer] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => loadJSON('theme', 'dark'));
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    saveJSON('theme', theme);
  }, [theme]);
  const [zoom, setZoom] = useState<number>(() => loadJSON('zoom', 1));
  useEffect(() => {
    void window.api.setZoom(zoom);
    saveJSON('zoom', zoom);
  }, [zoom]);
  // A label stamped on every torrent added from this client, so family members
  // can tell their own torrents apart. Highlighted gold in the list (it's mine).
  const [personalLabel, setPersonalLabel] = useState<string>(() => loadJSON('personalLabel', ''));
  useEffect(() => saveJSON('personalLabel', personalLabel), [personalLabel]);

  // "Download finished" notifications (src/notify.ts). Policy + per-torrent
  // overrides are local to this client (keyed by info-hash), not on the server:
  // they're about who sits at this computer.
  const [notifyPolicy, setNotifyPolicy] = useState<NotifyPolicy>(() => loadJSON('notifyPolicy', 'off'));
  useEffect(() => saveJSON('notifyPolicy', notifyPolicy), [notifyPolicy]);
  const [notifyLongDays, setNotifyLongDays] = useState<number>(() => loadJSON('notifyLongDays', 7));
  useEffect(() => saveJSON('notifyLongDays', notifyLongDays), [notifyLongDays]);
  const [notifyOverrides, setNotifyOverrides] = useState<Record<string, { mode: NotifyOverride; seen: number }>>(() =>
    loadJSON('notifyOverrides', {}),
  );
  useEffect(() => saveJSON('notifyOverrides', notifyOverrides), [notifyOverrides]);
  const setOverride = useCallback((hashes: string[], mode: NotifyOverride | undefined) => {
    const seen = Math.floor(Date.now() / 1000);
    setNotifyOverrides((prev) => {
      const next = { ...prev };
      for (const h of hashes) {
        if (!h) continue;
        if (mode) next[h] = { mode, seen };
        else delete next[h];
      }
      return next;
    });
  }, []);
  // Torrents waiting for the Add dialog (OS handoff, drag-and-drop); shown one
  // at a time — the dialog remounts per item (keyed by id).
  const [addQueue, setAddQueue] = useState<{ id: number; p: OpenAddPayload }[]>([]);
  const addSeq = useRef(0);
  const queueAdd = useCallback((ps: OpenAddPayload[]) => {
    if (!ps.length) return;
    setAddQueue((q) => [...q, ...ps.map((p) => ({ id: ++addSeq.current, p }))]);
    setShowAdd(true);
  }, []);
  const closeAdd = () => {
    setAddQueue((q) => {
      const rest = q.slice(1);
      if (!rest.length) setShowAdd(false);
      return rest;
    });
  };

  // OS opened a magnet link or .torrent file with us → open the Add dialog.
  useEffect(() => window.api.onOpenAdd((p) => queueAdd([p])), [queueAdd]);

  // Drag-and-drop .torrent files (or magnet links) anywhere onto the window.
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    let depth = 0; // dragenter/leave fire per child element; count to know when we really left
    const accepts = (e: DragEvent) =>
      !!e.dataTransfer && [...e.dataTransfer.types].some((t) => t === 'Files' || t === 'text/uri-list' || t === 'text/plain');
    const enter = (e: DragEvent) => {
      if (!accepts(e)) return;
      e.preventDefault();
      if (depth++ === 0) setDragging(true);
    };
    const over = (e: DragEvent) => {
      if (!accepts(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const leave = () => {
      if (depth > 0 && --depth === 0) setDragging(false);
    };
    const drop = async (e: DragEvent) => {
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const dt = e.dataTransfer;
      if (!dt) return;
      const files = [...dt.files].filter((f) => f.name.toLowerCase().endsWith('.torrent'));
      if (files.length) {
        queueAdd(await Promise.all(files.map(async (f) => ({ metainfo: await fileBase64(f), name: f.name }))));
        return;
      }
      const text = (dt.getData('text/uri-list') || dt.getData('text/plain')).trim();
      const magnets = text.split(/\s+/).filter((s) => s.startsWith('magnet:'));
      if (magnets.length) queueAdd(magnets.map((url) => ({ url })));
      else if (dt.files.length) setToast('Only .torrent files can be dropped here');
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [queueAdd]);

  // Update check against GitHub releases (on startup, unless turned off).
  const [checkUpdates, setCheckUpdates] = useState<boolean>(() => loadJSON('checkUpdates', true));
  useEffect(() => saveJSON('checkUpdates', checkUpdates), [checkUpdates]);
  // guess the Add dialog's destination from the torrent's name (src/series.ts)
  const [guessDest, setGuessDest] = useState<boolean>(() => loadJSON('guessDest', true));
  useEffect(() => saveJSON('guessDest', guessDest), [guessDest]);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const runUpdateCheck = useCallback(async (manual: boolean) => {
    try {
      const u = await window.api.checkUpdate();
      if (u && (manual || u.latest !== loadJSON<string>('skippedVersion', ''))) setUpdate(u);
      else if (manual) setToast({ text: `Transam ${__APP_VERSION__} is the latest version`, info: true });
    } catch (e) {
      if (manual) setToast(`Update check failed: ${(e as Error).message}`);
    }
  }, []);
  useEffect(() => {
    if (checkUpdates) void runUpdateCheck(false);
    // startup only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // pick up the OS regional locale for date formatting
  const [, setLocaleTick] = useState(0);
  useEffect(() => {
    window.api.getLocale().then((l) => {
      setDateLocale(l);
      setLocaleTick((x) => x + 1);
    });
  }, []);

  // initial config load
  useEffect(() => {
    window.api.getConfig().then((cfg) => {
      setConfig(cfg);
      if (!cfg) setShowConnect(true);
    });
  }, []);

  const poll = useCallback(async () => {
    const [tr, st, sg] = await Promise.all([
      window.api.getTorrents(),
      window.api.sessionStats(),
      window.api.sessionGet([
        'speed-limit-down',
        'speed-limit-down-enabled',
        'speed-limit-up',
        'speed-limit-up-enabled',
        'seedRatioLimit',
        'seedRatioLimited',
      ]),
    ]);
    if (tr.ok && tr.arguments) {
      const list = (tr.arguments as { torrents: Torrent[] }).torrents ?? [];
      list.sort((a, b) => a.queuePosition - b.queuePosition || a.addedDate - b.addedDate);
      setTorrents(list);
      setConnected(true);
    } else {
      setConnected(false);
    }
    if (st.ok && st.arguments) {
      const s = st.arguments as { downloadSpeed: number; uploadSpeed: number };
      setDown(s.downloadSpeed ?? 0);
      setUp(s.uploadSpeed ?? 0);
    }
    if (sg.ok && sg.arguments) {
      const a = sg.arguments as Record<string, unknown>;
      setLimits({
        downEnabled: !!a['speed-limit-down-enabled'],
        downKbps: Number(a['speed-limit-down'] ?? 0),
        upEnabled: !!a['speed-limit-up-enabled'],
        upKbps: Number(a['speed-limit-up'] ?? 0),
      });
      setGlobalRatio({ enabled: !!a['seedRatioLimited'], limit: Number(a['seedRatioLimit'] ?? 0) });
    }
  }, []);

  async function setLimit(dir: 'down' | 'up', enabled: boolean, kbps: number) {
    const args =
      dir === 'down'
        ? { 'speed-limit-down-enabled': enabled, 'speed-limit-down': kbps }
        : { 'speed-limit-up-enabled': enabled, 'speed-limit-up': kbps };
    await window.api.sessionSet(args);
    poll();
  }

  // (re)connect + polling whenever we have a config.
  // Self-scheduling loop: the next poll is queued only after the current one
  // settles, so a slow/hung server can't pile up overlapping requests.
  useEffect(() => {
    if (!config) return;
    let alive = true;
    let handle: ReturnType<typeof setTimeout>;
    const loop = async () => {
      try {
        await poll();
      } catch {
        setConnected(false);
      }
      if (alive) handle = setTimeout(loop, POLL_MS);
    };
    (async () => {
      const r = await window.api.test();
      if (!alive) return;
      if (r.ok && r.arguments) {
        setServerVersion((r.arguments as { version?: string }).version);
        setConnected(true);
      }
      loop();
    })();
    return () => {
      alive = false;
      clearTimeout(handle);
    };
  }, [config, poll]);

  // Watch each poll for finished downloads and notify per policy/override.
  // Tracking runs even with notifications off, so an override set later (or a
  // policy switched on) knows where each download run started.
  const finishWatch = useRef<{ key: string; tracker: FinishTracker } | null>(null);
  const seenSaved = useRef(0);
  const saveSeen = useCallback((key: string, now: number) => {
    seenSaved.current = now;
    saveJSON('notifySeen', { ...loadJSON<Record<string, number>>('notifySeen', {}), [key]: Math.floor(now) });
  }, []);
  useEffect(() => {
    if (!connected || !config || !torrents.length) return;
    const key = `${config.host}:${config.port}${config.rpcPath}`;
    const now = Date.now() / 1000;
    let seenUntil: number | undefined;
    if (finishWatch.current?.key !== key) {
      const since = loadJSON<Record<string, Record<string, number>>>('notifySince', {})[key] ?? {};
      finishWatch.current = { key, tracker: new FinishTracker(since) };
      seenUntil = loadJSON<Record<string, number>>('notifySeen', {})[key];
      // first look at this server this session: refresh the overrides of its
      // torrents, forget ones whose torrent has been gone for a month
      const present = new Set(torrents.map((t) => t.hashString));
      setNotifyOverrides((prev) => {
        const next: typeof prev = {};
        for (const [h, o] of Object.entries(prev)) {
          if (present.has(h)) next[h] = { ...o, seen: Math.floor(now) };
          else if (now - o.seen < 30 * 86400) next[h] = o;
        }
        return next;
      });
    }
    const { tracker } = finishWatch.current;
    const finishes = tracker.update(torrents, now, seenUntil);
    const since = tracker.takeSince();
    if (since) saveJSON('notifySince', { ...loadJSON('notifySince', {}), [key]: since });
    // remember how far we've watched, so a restart only catches up on what it missed
    if (finishes.length || now - seenSaved.current > 30) saveSeen(key, now);
    const wanted = finishes.filter((f) =>
      wantsNotify(f, {
        policy: notifyPolicy,
        longDays: notifyLongDays,
        personalLabel,
        override: notifyOverrides[f.t.hashString]?.mode,
      }),
    );
    for (const n of finishNotifications(wanted, notifyLongDays)) void window.api.notify(n);
    // runs per poll result; the prefs are read as they are at that moment
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [torrents]);
  useEffect(() => {
    const flush = () => finishWatch.current && saveSeen(finishWatch.current.key, Date.now() / 1000);
    window.addEventListener('beforeunload', flush);
    return () => window.removeEventListener('beforeunload', flush);
  }, [saveSeen]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = torrents.filter(
      (t) => matchesFilter(t, filter) && (!q || t.name.toLowerCase().includes(q)),
    );
    return sortTorrents(list, sort);
  }, [torrents, search, filter, sort]);

  const onSort = useCallback((key: string) => {
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }));
  }, []);

  const ids = useMemo(() => [...selected], [selected]);

  // A clicked notification (main already brought the window up) selects its torrents.
  const torrentsRef = useRef(torrents);
  torrentsRef.current = torrents;
  useEffect(
    () =>
      window.api.onNotificationClick((n) => {
        const hashes = n.kind === 'torrent-done' ? [n.hash] : n.kind === 'torrents-done' ? n.hashes : [];
        const hit = torrentsRef.current.filter((t) => hashes.includes(t.hashString));
        if (!hit.length) return;
        // make sure the list shows them
        setSearch('');
        setFilter({ kind: 'cat', id: 'all' });
        setSelected(new Set(hit.map((t) => t.id)));
      }),
    [],
  );

  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  // ids with an in-flight action → row shows a shimmer until it settles
  const [busy, setBusy] = useState<Set<number>>(new Set());
  const [toast, setToast] = useState<Toast | null>(null);
  useEffect(() => {
    if (!toast) return;
    // give an actionable toast time to be clicked
    const h = setTimeout(() => setToast(null), typeof toast === 'object' && toast.action ? 10000 : 4500);
    return () => clearTimeout(h);
  }, [toast]);

  const markBusy = (targets: number[]) => setBusy((p) => new Set([...p, ...targets]));
  const clearBusy = (targets: number[]) =>
    setBusy((p) => {
      const n = new Set(p);
      targets.forEach((i) => n.delete(i));
      return n;
    });

  async function act(action: string) {
    if (!ids.length) return;
    if (action === 'remove' && !confirm(`Remove ${ids.length} torrent(s)? (data kept on disk)`)) return;
    if (action === 'remove-data' && !confirm(`Remove ${ids.length} torrent(s) AND delete data from disk?`)) return;
    const targets = ids;
    markBusy(targets);
    try {
      const r = await window.api.action(action, targets);
      if (!r.ok) setToast(r.result);
      await poll();
    } finally {
      clearBusy(targets);
    }
  }

  async function relocate() {
    if (!ids.length) return;
    const r = await window.api.pickFolder();
    if (!r) return;
    const targets = ids;
    markBusy(targets);
    try {
      const res = await window.api.setLocation(targets, r.remote, true);
      if (!res.ok) setToast(res.result);
      await poll();
    } finally {
      clearBusy(targets);
    }
  }

  // native menu (File/Edit/Help) actions arrive over IPC; dispatch with the
  // latest closures via a ref so the one-time subscription stays fresh.
  const onMenu = (a: string) => {
    if (a === 'add') setShowAdd(true);
    else if (a === 'settings') setShowConnect(true);
    else if (a === 'about') setShowAbout(true);
    else if (a === 'check-updates') void runUpdateCheck(true);
    else if (a === 'preferences') setShowPrefs(true);
    else if (a === 'server-params') setShowServer(true);
    else if (a === 'relocate') relocate();
    else if (a === 'quit') window.close();
    else act(a);
  };
  const onMenuRef = useRef(onMenu);
  onMenuRef.current = onMenu;
  useEffect(() => window.api.onMenuAction((a) => onMenuRef.current(a)), []);

  const [labelsEdit, setLabelsEdit] = useState<{ ids: number[]; initial: string } | null>(null);
  const [renaming, setRenaming] = useState<Torrent | null>(null);
  function renameTorrent() {
    const t = ids.length === 1 ? ctxTarget() : undefined;
    if (t && t.metadataPercentComplete >= 1) setRenaming(t);
  }

  // Renames chosen in the Add dialog for magnets: Transmission can only rename
  // once the metadata (real names) has arrived, so they wait here, keyed by
  // info-hash and persisted across restarts, and are applied from the poll.
  const [pendingRenames, setPendingRenames] = useState<Record<string, { name: string; at: number }>>(() =>
    loadJSON('pendingRenames', {}),
  );
  useEffect(() => saveJSON('pendingRenames', pendingRenames), [pendingRenames]);
  const renamingNow = useRef(new Set<string>());
  useEffect(() => {
    const hashes = Object.keys(pendingRenames);
    if (!hashes.length || !connected) return;
    const stale = Date.now() - 24 * 3600 * 1000;
    for (const h of hashes) {
      const t = torrents.find((x) => x.hashString === h);
      const done = (msg?: string) => {
        renamingNow.current.delete(h);
        setPendingRenames(({ [h]: _, ...rest }) => rest);
        if (msg) setToast(msg);
      };
      if (!t) {
        if (pendingRenames[h].at < stale) done(); // removed meanwhile
        continue;
      }
      if (t.metadataPercentComplete < 1 || renamingNow.current.has(h)) continue;
      renamingNow.current.add(h);
      const want = pendingRenames[h].name;
      if (t.name === want) {
        done();
        continue;
      }
      void window.api.rename(t.id, t.name, want).then((r) => {
        done(r.ok ? undefined : `Couldn't rename “${t.name}”: ${r.result}`);
        if (r.ok) poll();
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [torrents, connected]);

  async function runLabelRules() {
    let n = 0;
    for (const t of torrents) {
      const missing = labelsForPath(t.downloadDir, labelRules).filter((l) => !(t.labels ?? []).includes(l));
      if (missing.length) {
        await window.api.set([t.id], { labels: [...(t.labels ?? []), ...missing] });
        n++;
      }
    }
    setToast(`Applied labels to ${n} torrent(s)`);
    poll();
  }

  const ctxTarget = () => torrents.find((t) => t.id === ids[0]);
  function editLabels() {
    if (!ids.length) return;
    setLabelsEdit({ ids: [...ids], initial: (ctxTarget()?.labels ?? []).join(', ') });
  }
  // Open/reveal a daemon path locally; explain a failure and offer the fix.
  const openDaemonPath = useCallback(async (how: 'open' | 'reveal', daemonPath: string, downloadDir: string) => {
    const r = await (how === 'open' ? window.api.openPath(daemonPath, downloadDir) : window.api.showItem(daemonPath, downloadDir));
    if (r.ok) return;
    const fix = {
      label: 'Path mappings…',
      run: () => {
        setMapFor(downloadDir);
        setShowConnect(true);
      },
    };
    setToast(pathErrorToast(r, fix));
  }, []);
  function openFolder() {
    const t = ctxTarget();
    if (t) void openDaemonPath('open', t.downloadDir, t.downloadDir);
  }
  function revealItem() {
    const t = ctxTarget();
    if (t) void openDaemonPath('reveal', `${t.downloadDir.replace(/\/+$/, '')}/${t.name}`, t.downloadDir);
  }

  // per-torrent override: follow the policy / always / never (checked when all selected agree)
  function notifyMenu(): MenuItem[] {
    const hashes = torrents.filter((t) => ids.includes(t.id)).map((t) => t.hashString);
    const modes = new Set<NotifyOverride | undefined>(hashes.map((h) => notifyOverrides[h]?.mode));
    const is = (m: NotifyOverride | undefined) => modes.size === 1 && modes.has(m);
    const policy = NOTIFY_POLICY_LABEL[notifyPolicy].toLowerCase();
    return [
      { label: `As in Preferences (${notifyPolicy === 'long' ? `${policy}, ${notifyLongDays}+ days` : policy})`, checked: is(undefined), onClick: () => setOverride(hashes, undefined) },
      { label: 'Always notify', checked: is('always'), onClick: () => setOverride(hashes, 'always') },
      { label: 'Never notify', checked: is('never'), onClick: () => setOverride(hashes, 'never') },
    ];
  }
  const menuItems: MenuItem[] = [
    { label: 'Start', onClick: () => act('start') },
    { label: 'Start now', onClick: () => act('start-now') },
    { label: 'Pause', onClick: () => act('stop') },
    { separator: true },
    { label: 'Open folder', onClick: openFolder },
    { label: REVEAL_LABEL, onClick: revealItem },
    { label: 'Rename…', onClick: renameTorrent, disabled: ids.length !== 1 || !ctxTarget() || ctxTarget()!.metadataPercentComplete < 1 },
    { label: 'Edit labels…', onClick: editLabels },
    { label: 'Verify', onClick: () => act('verify') },
    { label: 'Reannounce', onClick: () => act('reannounce') },
    { label: 'Set location…', onClick: relocate },
    { label: 'Notify when done', submenu: notifyMenu() },
    { separator: true },
    { label: 'Remove', onClick: () => act('remove') },
    { label: 'Remove + delete data', danger: true, onClick: () => act('remove-data') },
  ];

  // keyboard shortcuts (ignored while typing in a form field)
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === ' ') {
        if (!ids.length) return;
        e.preventDefault();
        const anyActive = torrents.some((t) => ids.includes(t.id) && t.status !== 0);
        act(anyActive ? 'stop' : 'start');
      } else if (e.key === 'Delete') {
        act('remove');
      } else if (e.key === 'F2') {
        e.preventDefault();
        renameTorrent();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!filtered.length) return;
        e.preventDefault();
        const cur = ids.length === 1 ? filtered.findIndex((t) => t.id === ids[0]) : -1;
        let ni: number;
        if (cur === -1) ni = e.key === 'ArrowDown' ? 0 : filtered.length - 1;
        else if (e.key === 'ArrowDown') ni = Math.min(filtered.length - 1, cur + 1);
        else ni = Math.max(0, cur - 1);
        setSelected(new Set([filtered[ni].id]));
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setSelected(new Set(filtered.map((t) => t.id)));
      } else if (e.key === 'Escape') {
        setMenu(null);
        setSelected(new Set());
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids, torrents, filtered]);

  const selId = ids.length === 1 ? ids[0] : null;
  const selectedTorrent = selId != null ? torrents.find((t) => t.id === selId) ?? null : null;

  const [detail, setDetail] = useState<TorrentDetail | null>(null);
  const fetchDetail = useCallback(async () => {
    if (selId == null) {
      setDetail(null);
      return;
    }
    const r = await window.api.detail(selId);
    if (r.ok && r.arguments) {
      const arr = (r.arguments as { torrents: TorrentDetail[] }).torrents;
      setDetail(arr?.[0] ?? null);
    }
  }, [selId]);

  useEffect(() => {
    if (selId == null) {
      setDetail(null);
      return;
    }
    let alive = true;
    let handle: ReturnType<typeof setTimeout>;
    const loop = async () => {
      try {
        await fetchDetail();
      } catch {
        /* keep last detail; try again next tick */
      }
      if (alive) handle = setTimeout(loop, POLL_MS);
    };
    loop();
    return () => {
      alive = false;
      clearTimeout(handle);
    };
  }, [selId, fetchDetail]);

  if (config === undefined) return null; // loading

  return (
    <div className="app">
      <Toolbar
        selectionCount={ids.length}
        search={search}
        onSearch={setSearch}
        onAdd={() => setShowAdd(true)}
        onStart={() => act('start')}
        onPause={() => act('stop')}
        onRemove={() => act('remove')}
        onSettings={() => setShowConnect(true)}
        onAction={onMenu}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
      />
      {config && !connected && <div className="banner">Disconnected — retrying…</div>}
      {update && (
        <div className="banner update">
          Transam {update.latest} is available (you have {update.current}).
          <button onClick={() => void window.api.openRelease(update.url)}>Download</button>
          <button
            onClick={() => {
              saveJSON('skippedVersion', update.latest);
              setUpdate(null);
            }}
          >
            Skip this version
          </button>
          <button className="x" onClick={() => setUpdate(null)} title="Remind me next launch">
            ✕
          </button>
        </div>
      )}
      <div className="body">
        {sidebarOpen && (
          <>
            <Sidebar torrents={torrents} filter={filter} onFilter={setFilter} width={sidebarW} />
            <Splitter orientation="v" onDrag={(d) => setSidebarW((w) => clamp(w + d, 120, 420))} />
          </>
        )}
        <div className="main" ref={mainRef}>
          <TorrentTable
            torrents={filtered}
            selected={selected}
            onSelect={setSelected}
            sort={sort}
            onSort={onSort}
            busy={busy}
            scrollToId={ids.length === 1 ? ids[0] : undefined}
            globalRatio={globalRatio}
            personalLabel={personalLabel}
            notifyOverrides={notifyOverrides}
            onContext={(x, y) => setMenu({ x, y })}
          />
          <Splitter
            orientation="h"
            onDrag={(d) => setDetailsFrac((f) => clamp(f - d / Math.max(1, mainH), 0.1, 0.85))}
          />
          <DetailsPane
            torrent={selectedTorrent}
            detail={selId === detail?.id ? detail : null}
            onRefresh={fetchDetail}
            onOpenPath={openDaemonPath}
            height={detailsH}
          />
        </div>
      </div>
      <StatusBar
        connected={connected}
        serverVersion={serverVersion}
        count={torrents.length}
        downSpeed={down}
        upSpeed={up}
        limits={limits}
        onSetLimit={setLimit}
      />

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />}
      {showAbout && <AboutModal onClose={() => setShowAbout(false)} />}
      {showPrefs && (
        <PreferencesModal
          theme={theme}
          onTheme={setTheme}
          zoom={zoom}
          onZoom={setZoom}
          labelRules={labelRules}
          onLabelRules={setLabelRules}
          onRunLabelRules={runLabelRules}
          personalLabel={personalLabel}
          onPersonalLabel={setPersonalLabel}
          checkUpdates={checkUpdates}
          onCheckUpdates={setCheckUpdates}
          guessDest={guessDest}
          onGuessDest={setGuessDest}
          notifyPolicy={notifyPolicy}
          onNotifyPolicy={setNotifyPolicy}
          notifyLongDays={notifyLongDays}
          onNotifyLongDays={setNotifyLongDays}
          onClose={() => setShowPrefs(false)}
        />
      )}
      {showServer && <ServerParamsModal onClose={() => setShowServer(false)} onSaved={poll} />}
      {labelsEdit && (
        <LabelsDialog
          initial={labelsEdit.initial}
          count={labelsEdit.ids.length}
          onCancel={() => setLabelsEdit(null)}
          onApply={async (labels) => {
            const r = await window.api.set(labelsEdit.ids, { labels });
            setLabelsEdit(null);
            if (!r.ok) setToast(r.result);
            poll();
          }}
        />
      )}
      {renaming && (
        <RenameDialog
          title="Rename torrent"
          initial={renaming.name}
          // a single-file torrent's name is a filename: keep its extension selected-out
          keepExtension={detail?.id === renaming.id && detail.files.length === 1}
          onCancel={() => setRenaming(null)}
          onApply={async (name) => {
            const r = await window.api.rename(renaming.id, renaming.name, name);
            if (!r.ok) return r.result;
            setRenaming(null);
            poll();
          }}
        />
      )}
      {toast &&
        (typeof toast === 'string' ? (
          <div className="toast">{toast}</div>
        ) : (
          <div className={`toast${toast.info ? ' info' : ''}`}>
            {toast.text}
            {toast.action && (
              <button
                onClick={() => {
                  toast.action!.run();
                  setToast(null);
                }}
              >
                {toast.action.label}
              </button>
            )}
          </div>
        ))}
      {dragging && <div className="drop-overlay">Drop .torrent files or magnet links to add</div>}

      {showConnect && (
        <ConnectDialog
          initial={config}
          mapFor={mapFor}
          onSaved={(cfg) => {
            setShowConnect(false);
            setMapFor(undefined);
            setConfig({ ...cfg }); // new ref → triggers reconnect effect
          }}
          onCancel={
            config
              ? () => {
                  setShowConnect(false);
                  setMapFor(undefined);
                }
              : undefined
          }
        />
      )}
      {showAdd && (
        <AddDialog
          key={addQueue[0]?.id ?? 0}
          prefill={addQueue[0]?.p ?? null}
          suggestions={dirSuggestions}
          defaultDir={recentDirs[0] ?? ''}
          suggest={guessDest ? suggestFor : undefined}
          notifyDefault={notifyPolicy}
          onCancel={closeAdd}
          onAdd={async (opts) => {
            const mine = personalLabel.trim();
            const r = await window.api.add({
              url: opts.url,
              metainfo: opts.metainfo,
              downloadDir: opts.downloadDir,
              paused: opts.paused,
              labels: mine ? [mine] : undefined,
            });
            if (!r.ok) throw new Error(r.result);
            recordDir(opts.downloadDir);
            if (opts.guess)
              void window.api.logDest({
                at: new Date().toISOString(),
                release: opts.guess.release,
                renamedTo: opts.name,
                suggested: opts.guess.dir,
                reason: opts.guess.reason,
                chosen: opts.downloadDir,
                overridden: (opts.downloadDir ?? '') !== (opts.guess.dir ?? ''),
              });
            const args = r.arguments as Record<string, { id: number; name: string; hashString: string } | undefined>;
            const added = args?.['torrent-added'];
            const hash = (added ?? args?.['torrent-duplicate'])?.hashString;
            if (opts.notify && hash) setOverride([hash], opts.notify);
            // torrent-add only takes `labels` from rpc-version 17 (Transmission 4);
            // older daemons drop it silently, so set them explicitly. The path
            // rules go in the same call — the auto-apply effect would otherwise
            // race this and overwrite one set of labels with the other.
            if (added) {
              // (with the daemon's default folder the path isn't known here — leave the rules to the effect)
              if (opts.downloadDir) seenIds.current?.add(added.id);
              const ruled = opts.downloadDir ? labelsForPath(opts.downloadDir, labelRules) : [];
              const labels = [...new Set([...(mine ? [mine] : []), ...ruled])];
              if (labels.length) {
                const lr = await window.api.set([added.id], { labels });
                if (!lr.ok) setToast(`Added, but couldn't set labels: ${lr.result}`);
              }
            }
            if (opts.name) {
              if (!added) setToast('That torrent is already on the server — it was not renamed');
              else if (opts.metainfo) {
                // the .torrent carries the real names, so rename right away
                const rr = await window.api.rename(added.id, added.name, opts.name);
                if (!rr.ok) setToast(`Added, but couldn't rename it: ${rr.result}`);
              } else setPendingRenames((p) => ({ ...p, [added.hashString]: { name: opts.name!, at: Date.now() } }));
            }
            poll();
          }}
        />
      )}
    </div>
  );
}
