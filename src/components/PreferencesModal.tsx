import { useEffect, useState } from 'react';
import type { LabelRule } from '../labelRules';
import { labelColor } from '../format';
import { LONG_DAYS_CHOICES, NOTIFY_POLICY_LABEL, type NotifyPolicy } from '../notify';

type Theme = 'dark' | 'light';

interface Props {
  theme: Theme;
  onTheme: (t: Theme) => void;
  zoom: number;
  onZoom: (z: number) => void;
  labelRules: LabelRule[];
  onLabelRules: (rules: LabelRule[]) => void;
  onRunLabelRules: () => void;
  personalLabel: string;
  onPersonalLabel: (s: string) => void;
  checkUpdates: boolean;
  onCheckUpdates: (on: boolean) => void;
  guessDest: boolean;
  onGuessDest: (on: boolean) => void;
  notifyPolicy: NotifyPolicy;
  onNotifyPolicy: (p: NotifyPolicy) => void;
  notifyLongDays: number;
  onNotifyLongDays: (d: number) => void;
  onClose: () => void;
}

export function PreferencesModal({
  theme,
  onTheme,
  zoom,
  onZoom,
  labelRules,
  onLabelRules,
  onRunLabelRules,
  personalLabel,
  onPersonalLabel,
  checkUpdates,
  onCheckUpdates,
  guessDest,
  onGuessDest,
  notifyPolicy,
  onNotifyPolicy,
  notifyLongDays,
  onNotifyLongDays,
  onClose,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [openAtLogin, setOpenAtLogin] = useState(false);
  const [minTray, setMinTray] = useState(false);
  const [testMsg, setTestMsg] = useState('');

  async function testNotification() {
    const used = await window.api.notify({ kind: 'test', title: 'Transam', body: 'Notifications work.' });
    setTestMsg(used.length ? 'Sent — if nothing appeared, check the OS notification settings for Transam.' : "This system doesn't support notifications.");
  }

  // Autostart + tray are owned by the main process; reflect their real state.
  useEffect(() => {
    window.api.getPrefs().then((p) => {
      setOpenAtLogin(p.openAtLogin);
      setMinTray(p.minimizeToTray);
    });
  }, []);

  async function associate() {
    setBusy(true);
    setMsg('');
    try {
      setMsg(await window.api.associate());
    } catch (e) {
      setMsg((e as Error).message);
    }
    setBusy(false);
  }

  const update = (i: number, patch: Partial<LabelRule>) =>
    onLabelRules(labelRules.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <div className="modal-back" onMouseDown={onClose}>
      <div className="modal prefs" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Client Preferences</h2>

        <div className="field">
          <label>Theme</label>
          <select value={theme} onChange={(e) => onTheme(e.target.value as Theme)}>
            <option value="dark">Dark</option>
            <option value="light">Light</option>
          </select>
        </div>

        <div className="field">
          <label>Interface scale</label>
          <select value={zoom} onChange={(e) => onZoom(Number(e.target.value))}>
            <option value={1}>100%</option>
            <option value={1.1}>110%</option>
            <option value={1.25}>125%</option>
            <option value={1.5}>150%</option>
            <option value={1.75}>175%</option>
            <option value={2}>200%</option>
          </select>
        </div>

        <div className="field">
          <label>Startup &amp; window</label>
          <label className="cfg-check">
            <input
              type="checkbox"
              checked={openAtLogin}
              onChange={(e) => {
                setOpenAtLogin(e.target.checked);
                void window.api.setAutostart(e.target.checked);
              }}
            />
            <span>Launch Transam when I sign in</span>
          </label>
          <label className="cfg-check">
            <input
              type="checkbox"
              checked={minTray}
              onChange={(e) => {
                setMinTray(e.target.checked);
                void window.api.setMinimizeToTray(e.target.checked);
              }}
            />
            <span>Minimize to the system tray</span>
          </label>
          <label className="cfg-check">
            <input type="checkbox" checked={checkUpdates} onChange={(e) => onCheckUpdates(e.target.checked)} />
            <span>Check for updates on startup (GitHub releases)</span>
          </label>
        </div>

        <div className="field">
          <label>Adding torrents</label>
          <label className="cfg-check">
            <input type="checkbox" checked={guessDest} onChange={(e) => onGuessDest(e.target.checked)} />
            <span>Guess the download folder from the torrent's name (series, movies, new shows)</span>
          </label>
          <div className="row2" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button onClick={() => void window.api.openLogs()} style={{ padding: '4px 10px' }}>
              Open guess log
            </button>
            <span className="personal-preview">what was suggested for each add, and where it went</span>
          </div>
        </div>

        <div className="field">
          <label>Notify when a download finishes</label>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <select style={{ flex: 1 }} value={notifyPolicy} onChange={(e) => onNotifyPolicy(e.target.value as NotifyPolicy)}>
              {(Object.keys(NOTIFY_POLICY_LABEL) as NotifyPolicy[]).map((p) => (
                <option key={p} value={p}>
                  {NOTIFY_POLICY_LABEL[p]}
                </option>
              ))}
            </select>
            <button onClick={() => void testNotification()} style={{ padding: '4px 10px' }}>
              Test
            </button>
          </div>
          {notifyPolicy === 'long' && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
              <span>Long = taking</span>
              <select style={{ width: 'auto' }} value={notifyLongDays} onChange={(e) => onNotifyLongDays(Number(e.target.value))}>
                {LONG_DAYS_CHOICES.map((d) => (
                  <option key={d} value={d}>
                    {d === 1 ? '1 day' : `${d} days`}
                  </option>
                ))}
              </select>
              <span>or more</span>
            </div>
          )}
          <div className="personal-preview">
            {notifyPolicy === 'mine' && !personalLabel.trim()
              ? 'Set a personal label below — "mine" means torrents carrying it.'
              : notifyPolicy === 'long'
                ? 'Counted from when the torrent was added, or from when more of its files were selected — so ticking one more file in an old torrent doesn\'t count as long.'
                : 'Any torrent can override this: right-click → Notify when done, or when adding it.'}
          </div>
          {testMsg && <div className="personal-preview">{testMsg}</div>}
        </div>

        <div className="field">
          <label>Personal label — stamped on every torrent you add (so family members can tell theirs apart)</label>
          <input
            value={personalLabel}
            placeholder="e.g. your name"
            onChange={(e) => onPersonalLabel(e.target.value)}
          />
          {personalLabel.trim() && (
            <div className="personal-preview">
              Shows as{' '}
              <span className="tag-chip personal" style={{ background: labelColor(personalLabel.trim()) }}>
                {personalLabel.trim()}
              </span>{' '}
              on your torrents.
            </div>
          )}
        </div>

        <div className="field">
          <label>Label rules — path wildcard → label (auto-applied to new torrents)</label>
          {labelRules.map((r, i) => (
            <div className="rule-row" key={i}>
              <input
                placeholder="*/Movies/*"
                value={r.pattern}
                onChange={(e) => update(i, { pattern: e.target.value })}
              />
              <span className="arrow">→</span>
              <input className="rule-label" placeholder="Movie" value={r.label} onChange={(e) => update(i, { label: e.target.value })} />
              <button className="del" title="Remove" onClick={() => onLabelRules(labelRules.filter((_, j) => j !== i))}>
                ✕
              </button>
            </div>
          ))}
          <div className="rule-actions">
            <button className="add-map" onClick={() => onLabelRules([...labelRules, { pattern: '', label: '' }])}>
              + Add rule
            </button>
            <button className="assoc-btn" onClick={onRunLabelRules}>
              Apply to existing torrents
            </button>
          </div>
        </div>

        <div className="field">
          <label>File associations</label>
          <button className="assoc-btn" onClick={associate} disabled={busy}>
            {busy ? 'Registering…' : 'Register magnet links & .torrent files'}
          </button>
          {msg && <pre className="assoc-msg">{msg}</pre>}
        </div>

        <div className="actions">
          <button className="primary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
