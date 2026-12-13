import type { ServerConfig, RpcResult, OpenAddPayload, TorrentPreview, ImportResult, AppPrefs, OpenPathResult, UpdateInfo, AppNotification } from '../shared/types';

declare global {
  interface Window {
    api: {
      platform: string;
      getConfig(): Promise<ServerConfig | null>;
      setConfig(cfg: ServerConfig): Promise<boolean>;
      importTransgui(explicitPath?: string): Promise<ImportResult>;
      pickImportFile(): Promise<string | null>;
      getPrefs(): Promise<AppPrefs>;
      setAutostart(enabled: boolean): Promise<boolean>;
      setMinimizeToTray(enabled: boolean): Promise<boolean>;
      test(): Promise<RpcResult>;
      getTorrents(ids?: number[]): Promise<RpcResult>;
      sessionStats(): Promise<RpcResult>;
      sessionGet(fields?: string[]): Promise<RpcResult>;
      portTest(): Promise<RpcResult>;
      sessionSet(args: Record<string, unknown>): Promise<RpcResult>;
      detail(id: number): Promise<RpcResult>;
      set(ids: number[], args: Record<string, unknown>): Promise<RpcResult>;
      rename(id: number, oldPath: string, name: string): Promise<RpcResult>;
      setLocation(ids: number[], location: string, move: boolean): Promise<RpcResult>;
      action(action: string, ids: number[]): Promise<RpcResult>;
      add(opts: { url?: string; metainfo?: string; downloadDir?: string; paused?: boolean; labels?: string[] }): Promise<RpcResult>;
      pickFolder(): Promise<{ local: string; remote: string } | null>;
      pickTorrent(): Promise<{ metainfo: string; name: string } | null>;
      parseTorrent(input: { url?: string; metainfo?: string }): Promise<TorrentPreview | { error: string }>;
      openPath(daemonPath: string, downloadDir?: string): Promise<OpenPathResult>;
      showItem(daemonPath: string, downloadDir?: string): Promise<OpenPathResult>;
      checkUpdate(): Promise<UpdateInfo | null>;
      openRelease(url: string): Promise<void>;
      associate(): Promise<string>;
      getLocale(): Promise<string>;
      logDest(entry: Record<string, unknown>): Promise<void>;
      openLogs(): Promise<string>;
      setZoom(factor: number): Promise<void>;
      onOpenAdd(cb: (p: OpenAddPayload) => void): () => void;
      /** show a notification; resolves to the sinks that delivered it (empty = none could) */
      notify(n: AppNotification): Promise<string[]>;
      onNotificationClick(cb: (n: AppNotification) => void): () => void;
      onMenuAction(cb: (action: string) => void): () => void;
    };
  }
}

export {};
