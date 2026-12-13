import { useEffect, useMemo, useState } from 'react';
import type { OpenAddPayload, TorrentPreview } from '../../shared/types';
import { humanSize } from '../format';
import { describeReason, type DestReason, type DestSuggestion } from '../series';
import { badName, selectStem } from './RenameDialog';
import { NOTIFY_POLICY_LABEL, type NotifyOverride, type NotifyPolicy } from '../notify';

interface Props {
  prefill?: OpenAddPayload | null;
  suggestions?: string[];
  defaultDir?: string;
  /** destination guess from the torrent's name; absent when guessing is off */
  suggest?: (name: string) => DestSuggestion;
  /** the Preferences policy, shown as the "default" choice */
  notifyDefault: NotifyPolicy;
  /**
   * `name` is set only when the user renamed it (the daemon renames right after
   * adding); `guess` is what was suggested, for the destination log
   */
  onAdd: (opts: {
    url?: string;
    metainfo?: string;
    downloadDir?: string;
    paused: boolean;
    name?: string;
    /** per-torrent notification override; absent = follow Preferences */
    notify?: NotifyOverride;
    guess?: { dir?: string; reason: DestReason; release: string };
  }) => Promise<void>;
  onCancel: () => void;
}

// dropdown heading for the top group, per kind of guess
const TOP_GROUP: Partial<Record<DestReason['kind'], string>> = {
  single: 'Recent folders for non-series',
  seriesParent: 'Where recent series live',
  otherSeason: 'This show',
};

export function AddDialog({ prefill, suggestions = [], defaultDir = '', suggest, notifyDefault, onAdd, onCancel }: Props) {
  const opened = !!(prefill?.url || prefill?.metainfo);
  const [step, setStep] = useState<'source' | 'preview'>(opened ? 'preview' : 'source');
  const [url, setUrl] = useState(prefill?.url ?? '');
  const [preview, setPreview] = useState<TorrentPreview | null>(null);
  const [parsing, setParsing] = useState(false);
  const [err, setErr] = useState('');

  const [dir, setDir] = useState(defaultDir);
  const [dirTouched, setDirTouched] = useState(false);
  const [paused, setPaused] = useState(false);
  const [notify, setNotify] = useState<NotifyOverride | ''>('');
  // what the torrent (single file) or its top folder will be called on disk
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirMenu, setDirMenu] = useState(false);

  async function parse(input: { url?: string; metainfo?: string }) {
    setParsing(true);
    setErr('');
    const r = await window.api.parseTorrent(input);
    setParsing(false);
    if ('error' in r) {
      setErr(r.error);
      setStep('source');
      return;
    }
    setPreview(r);
    setName(r.name);
    setStep('preview');
  }

  // OS-opened magnet/.torrent → parse straight away
  useEffect(() => {
    if (prefill?.metainfo) parse({ metainfo: prefill.metainfo });
    else if (prefill?.url) parse({ url: prefill.url });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // suggest a destination from the parsed name until the user edits it
  // (a renamed "Show S01E02" can match the series better than the release name)
  const guess = useMemo(
    () => (preview && suggest ? suggest(name.trim() || preview.name) : null),
    [preview, name, suggest],
  );
  useEffect(() => {
    if (!preview || dirTouched) return;
    setDir(guess?.dir ?? defaultDir);
  }, [preview, guess, dirTouched, defaultDir]);
  const groups: { title: string; dirs: string[] }[] = guess
    ? [
        { title: TOP_GROUP[guess.reason.kind] ?? 'Suggested', dirs: guess.top },
        { title: 'Other recent folders', dirs: guess.rest },
      ]
    : [{ title: 'Recent folders', dirs: suggestions }];

  async function pickFile() {
    const r = await window.api.pickTorrent();
    if (r) parse({ metainfo: r.metainfo });
  }

  async function submit() {
    if (!preview) return;
    const n = name.trim();
    const renamed = n !== preview.name;
    if (renamed && badName(n)) return setErr(badName(n));
    setBusy(true);
    setErr('');
    try {
      await onAdd({
        ...preview.source,
        downloadDir: dir.trim() || undefined,
        paused,
        name: renamed ? n : undefined,
        notify: notify || undefined,
        guess: guess ? { dir: guess.dir, reason: guess.reason, release: preview.name } : undefined,
      });
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
      return;
    }
    onCancel();
  }

  const singleFile = preview?.kind === 'metainfo' && preview.files?.length === 1;

  return (
    <div className="modal-back">
      <div className="modal add">
        {step === 'source' ? (
          <>
            <h2>Add torrent</h2>
            <div className="field">
              <label>Magnet link or .torrent URL</label>
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="magnet:?xt=…"
                autoFocus
                onKeyDown={(e) => e.key === 'Enter' && url.trim() && parse({ url })}
              />
            </div>
            <div className="or">— or —</div>
            <button className="file-btn" onClick={pickFile}>
              Choose a .torrent file…
            </button>
            <div className="err">{err}</div>
            <div className="actions">
              <button onClick={onCancel}>Cancel</button>
              <button className="primary" disabled={!url.trim() || parsing} onClick={() => parse({ url })}>
                {parsing ? 'Reading…' : 'Next'}
              </button>
            </div>
          </>
        ) : (
          <>
            <h2>Add torrent</h2>
            {parsing || !preview ? (
              <div className="empty">Reading…</div>
            ) : (
              <>
                <div className="prev-name" title={preview.name}>
                  {preview.name}
                </div>
                <div className="prev-meta">
                  {preview.kind === 'metainfo' ? (
                    <>
                      <span>{humanSize(preview.totalSize ?? 0)}</span>
                      <span>{preview.files?.length ?? 0} file(s)</span>
                    </>
                  ) : (
                    <>
                      <span className="tag">magnet</span>
                      {preview.hash && <span className="mono">{preview.hash.slice(0, 16)}…</span>}
                      {preview.trackers?.length ? <span>{preview.trackers.length} tracker(s)</span> : null}
                    </>
                  )}
                </div>

                <div className="field">
                  <label>
                    {singleFile ? 'Save file as' : preview.kind === 'magnet' ? 'Save as (applied once the metadata arrives)' : 'Save folder as'}
                  </label>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    onFocus={(e) => singleFile && selectStem(e.currentTarget)}
                    spellCheck={false}
                  />
                </div>

                {preview.files && preview.files.length > 1 && (
                  <div className="prev-files">
                    {preview.files.slice(0, 200).map((f, i) => (
                      <div key={i} className="prev-file">
                        <span className="ellip">{f.name}</span>
                        <span className="num">{humanSize(f.length)}</span>
                      </div>
                    ))}
                    {preview.files.length > 200 && <div className="prev-file dim">…and {preview.files.length - 200} more</div>}
                  </div>
                )}

                <div className="field">
                  <label>Download to (server path)</label>
                  <div className="field row2">
                    <input
                      style={{ flex: 1 }}
                      list="destDirs"
                      value={dir}
                      onChange={(e) => {
                        setDir(e.target.value);
                        setDirTouched(true);
                      }}
                      placeholder="default"
                    />
                    <datalist id="destDirs">
                      {groups.flatMap((g) => g.dirs).map((s) => (
                        <option key={s} value={s} />
                      ))}
                    </datalist>
                    <button
                      className="dest-toggle"
                      title="Pick a recent folder"
                      onClick={() => setDirMenu((v) => !v)}
                      style={{ padding: '6px 8px' }}
                    >
                      ▾
                    </button>
                    <button
                      onClick={async () => {
                        const r = await window.api.pickFolder();
                        if (r) {
                          setDir(r.remote);
                          setDirTouched(true);
                        }
                      }}
                      style={{ padding: '6px 10px' }}
                    >
                      Browse…
                    </button>
                  </div>
                  {dirMenu && (
                    <div className="dest-menu">
                      {groups
                        .filter((g) => g.dirs.length)
                        .map((g) => (
                          <div key={g.title}>
                            <div className="dest-group">{g.title}</div>
                            {g.dirs.map((d) => (
                              <div
                                key={d}
                                className={`dest-item ${d === dir ? 'on' : ''}`}
                                title={d}
                                onClick={() => {
                                  setDir(d);
                                  setDirTouched(true);
                                  setDirMenu(false);
                                }}
                              >
                                {d}
                              </div>
                            ))}
                          </div>
                        ))}
                    </div>
                  )}
                  {guess && !dirTouched && guess.dir && dir === guess.dir && (
                    <div className="dest-why">{describeReason(guess.reason)}</div>
                  )}
                </div>
                <div className="field row2">
                  <input id="paused" type="checkbox" checked={paused} onChange={(e) => setPaused(e.target.checked)} />
                  <label htmlFor="paused" style={{ cursor: 'pointer' }}>
                    Add paused
                  </label>
                </div>
                <div className="field">
                  <label htmlFor="notify">Notify when done</label>
                  <select id="notify" value={notify} onChange={(e) => setNotify(e.target.value as NotifyOverride | '')}>
                    <option value="">As in Preferences ({NOTIFY_POLICY_LABEL[notifyDefault].toLowerCase()})</option>
                    <option value="always">Yes</option>
                    <option value="never">No</option>
                  </select>
                </div>
                <div className="err">{err}</div>
                <div className="actions">
                  {!opened && (
                    <button onClick={() => setStep('source')} disabled={busy}>
                      Back
                    </button>
                  )}
                  <button onClick={onCancel} disabled={busy}>
                    Cancel
                  </button>
                  <button className="primary" onClick={submit} disabled={busy}>
                    {busy ? 'Adding…' : 'Add'}
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
