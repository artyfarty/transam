import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import type { ServerConfig, RpcResult, OpenAddPayload, TorrentPreview, ImportResult, AppPrefs, OpenPathResult, UpdateInfo, AppNotification } from '../shared/types';

// The typed surface exposed to the renderer as window.api.
const api = {
  platform: process.platform as string,
  getConfig: (): Promise<ServerConfig | null> => ipcRenderer.invoke('config:get'),
  setConfig: (cfg: ServerConfig): Promise<boolean> => ipcRenderer.invoke('config:set', cfg),
  importTransgui: (explicitPath?: string): Promise<ImportResult> =>
    ipcRenderer.invoke('config:importTransgui', explicitPath),
  pickImportFile: (): Promise<string | null> => ipcRenderer.invoke('dialog:pickImportFile'),
  getPrefs: (): Promise<AppPrefs> => ipcRenderer.invoke('app:getPrefs'),
  setAutostart: (enabled: boolean): Promise<boolean> => ipcRenderer.invoke('app:setAutostart', enabled),
  setMinimizeToTray: (enabled: boolean): Promise<boolean> => ipcRenderer.invoke('app:setMinimizeToTray', enabled),
  test: (): Promise<RpcResult> => ipcRenderer.invoke('rpc:test'),
  getTorrents: (ids?: number[]): Promise<RpcResult> => ipcRenderer.invoke('torrents:get', ids),
  sessionStats: (): Promise<RpcResult> => ipcRenderer.invoke('session:stats'),
  sessionGet: (fields?: string[]): Promise<RpcResult> => ipcRenderer.invoke('session:get', fields),
  portTest: (): Promise<RpcResult> => ipcRenderer.invoke('session:portTest'),
  sessionSet: (args: Record<string, unknown>): Promise<RpcResult> => ipcRenderer.invoke('session:set', args),
  detail: (id: number): Promise<RpcResult> => ipcRenderer.invoke('torrents:detail', id),
  set: (ids: number[], args: Record<string, unknown>): Promise<RpcResult> =>
    ipcRenderer.invoke('torrents:set', ids, args),
  rename: (id: number, oldPath: string, name: string): Promise<RpcResult> =>
    ipcRenderer.invoke('torrents:rename', id, oldPath, name),
  setLocation: (ids: number[], location: string, move: boolean): Promise<RpcResult> =>
    ipcRenderer.invoke('torrents:setLocation', ids, location, move),
  action: (action: string, ids: number[]): Promise<RpcResult> =>
    ipcRenderer.invoke('torrents:action', action, ids),
  add: (opts: { url?: string; metainfo?: string; downloadDir?: string; paused?: boolean; labels?: string[] }): Promise<RpcResult> =>
    ipcRenderer.invoke('torrents:add', opts),
  pickFolder: (): Promise<{ local: string; remote: string } | null> =>
    ipcRenderer.invoke('dialog:pickFolder'),
  pickTorrent: (): Promise<{ metainfo: string; name: string } | null> => ipcRenderer.invoke('dialog:pickTorrent'),
  parseTorrent: (input: { url?: string; metainfo?: string }): Promise<TorrentPreview | { error: string }> =>
    ipcRenderer.invoke('add:parse', input),
  openPath: (daemonPath: string, downloadDir?: string): Promise<OpenPathResult> =>
    ipcRenderer.invoke('shell:openPath', daemonPath, downloadDir),
  showItem: (daemonPath: string, downloadDir?: string): Promise<OpenPathResult> =>
    ipcRenderer.invoke('shell:showItem', daemonPath, downloadDir),
  checkUpdate: (): Promise<UpdateInfo | null> => ipcRenderer.invoke('app:checkUpdate'),
  openRelease: (url: string): Promise<void> => ipcRenderer.invoke('shell:openRelease', url),
  associate: (): Promise<string> => ipcRenderer.invoke('app:associate'),
  getLocale: (): Promise<string> => ipcRenderer.invoke('app:getLocale'),
  logDest: (entry: Record<string, unknown>): Promise<void> => ipcRenderer.invoke('log:dest', entry),
  openLogs: (): Promise<string> => ipcRenderer.invoke('log:open'),
  setZoom: (factor: number): Promise<void> => ipcRenderer.invoke('app:setZoom', factor),
  onOpenAdd: (cb: (p: OpenAddPayload) => void): (() => void) => {
    const handler = (_e: IpcRendererEvent, p: OpenAddPayload) => cb(p);
    ipcRenderer.on('open-add', handler);
    return () => ipcRenderer.removeListener('open-add', handler);
  },
  notify: (n: AppNotification): Promise<string[]> => ipcRenderer.invoke('app:notify', n),
  onNotificationClick: (cb: (n: AppNotification) => void): (() => void) => {
    const handler = (_e: IpcRendererEvent, n: AppNotification) => cb(n);
    ipcRenderer.on('notification-click', handler);
    return () => ipcRenderer.removeListener('notification-click', handler);
  },
  onMenuAction: (cb: (action: string) => void): (() => void) => {
    const handler = (_e: IpcRendererEvent, action: string) => cb(action);
    ipcRenderer.on('menu-action', handler);
    return () => ipcRenderer.removeListener('menu-action', handler);
  },
};

contextBridge.exposeInMainWorld('api', api);

export type Api = typeof api;
