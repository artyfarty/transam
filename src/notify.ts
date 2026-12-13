// "Download finished" notifications: detecting a finish from the poll, the
// policy that decides which finishes are worth a notification, and the
// notification text. Delivery is main's business (electron/notify.ts).
import { TorrentStatus, type AppNotification, type Torrent } from '../shared/types';
import { eta, humanSize } from './format';

/** Preferences → which finished downloads to notify about. */
export type NotifyPolicy = 'off' | 'all' | 'mine' | 'long';
/** Per-torrent override; absent = follow the policy. */
export type NotifyOverride = 'always' | 'never';

export const NOTIFY_POLICY_LABEL: Record<NotifyPolicy, string> = {
  off: "Don't notify",
  all: 'All torrents',
  mine: 'Only mine (with my personal label)',
  long: 'Only long downloads',
};

export const LONG_DAYS_CHOICES = [1, 3, 7, 14, 30];

export interface Finish {
  t: Torrent;
  /** seconds from the start of this download run to its finish */
  took: number;
}

export interface PolicyCtx {
  policy: NotifyPolicy;
  longDays: number;
  personalLabel: string;
  override?: NotifyOverride;
}

export function wantsNotify({ t, took }: Finish, c: PolicyCtx): boolean {
  if (c.override) return c.override === 'always';
  switch (c.policy) {
    case 'all':
      return true;
    case 'mine': {
      const mine = c.personalLabel.trim();
      return !!mine && (t.labels ?? []).includes(mine);
    }
    case 'long':
      return took >= c.longDays * 86400;
    default:
      return false;
  }
}

interface Sample {
  done: boolean;
  /** wanted bytes (sizeWhenDone); drops when files are deselected */
  size: number;
  downloaded: number;
}

const checking = (s: TorrentStatus) => s === TorrentStatus.Check || s === TorrentStatus.CheckWait;
const isDone = (t: Torrent) => t.metadataPercentComplete >= 1 && t.sizeWhenDone > 0 && t.leftUntilDone === 0;

/**
 * Watches successive torrent lists for downloads that finish.
 *
 * A finish is an incomplete → complete transition where data actually arrived
 * (`downloadedEver` grew) and the wanted size didn't shrink. That leaves out
 * the other ways a torrent becomes "complete": deselecting the files that were
 * still missing (`sizeWhenDone` drops), and a verify that finds the data
 * already there (nothing downloaded; check states are skipped entirely).
 *
 * How long a download took is measured from the start of the current *run*:
 * `addedDate` for a torrent that has never been complete, otherwise the moment
 * it was seen going incomplete again (more files selected). That way a weeks
 * old torrent getting one more episode ticked isn't a "long download". Those
 * restart times are kept in `since` (persisted by the caller) so they survive
 * a restart of the app; when the restart wasn't observed (it happened while the
 * app was closed) the run counts from when it was first seen — the short side,
 * as a false "long" is worse than a missed one.
 */
export class FinishTracker {
  private last = new Map<string, Sample>();
  private dirty = false;

  constructor(private since: Record<string, number>) {}

  /** Restart times to persist, or null when unchanged since the last call. */
  takeSince(): Record<string, number> | null {
    if (!this.dirty) return null;
    this.dirty = false;
    return { ...this.since };
  }

  /**
   * Feed one poll. `nowSec` is the current time; `seenUntil` (first call only)
   * is when the app last watched this server, to catch up on downloads that
   * finished while it wasn't running.
   */
  update(list: Torrent[], nowSec: number, seenUntil?: number): Finish[] {
    const first = this.last.size === 0;
    const out: Finish[] = [];
    const present = new Set<string>();
    for (const t of list) {
      const h = t.hashString;
      if (!h) continue;
      present.add(h);
      if (checking(t.status)) continue; // keep the pre-check sample
      const done = isDone(t);
      const prev = this.last.get(h);
      const start = () => this.since[h] ?? t.addedDate;
      if (prev) {
        if (!prev.done && done && t.downloadedEver > prev.downloaded && t.sizeWhenDone >= prev.size)
          out.push({ t, took: Math.max(0, (t.doneDate || nowSec) - start()) });
        if (prev.done && !done && t.doneDate > 0) this.setSince(h, nowSec);
      } else if (!done && t.doneDate > 0 && this.since[h] === undefined) {
        this.setSince(h, nowSec);
      } else if (first && done && seenUntil && t.doneDate > seenUntil && t.doneDate > t.addedDate && t.downloadedEver > 0) {
        out.push({ t, took: Math.max(0, t.doneDate - start()) });
      }
      if (done && this.since[h] !== undefined) this.setSince(h, undefined);
      this.last.set(h, { done, size: t.sizeWhenDone, downloaded: t.downloadedEver });
    }
    for (const h of this.last.keys()) if (!present.has(h)) this.last.delete(h);
    if (list.length) for (const h of Object.keys(this.since)) if (!present.has(h)) this.setSince(h, undefined);
    return out;
  }

  private setSince(h: string, v: number | undefined) {
    if (v === undefined) delete this.since[h];
    else this.since[h] = v;
    this.dirty = true;
  }
}

/** More finishes than this at once (e.g. catching up after a restart) → one summary notification. */
const GROUP_OVER = 3;

export function finishNotifications(finishes: Finish[], longDays: number): AppNotification[] {
  if (finishes.length > GROUP_OVER) {
    const names = finishes.slice(0, GROUP_OVER).map((f) => f.t.name);
    const more = finishes.length - names.length;
    return [
      {
        kind: 'torrents-done',
        title: `${finishes.length} downloads finished`,
        body: `${names.join('\n')}\n…and ${more} more`,
        hashes: finishes.map((f) => f.t.hashString),
      },
    ];
  }
  return finishes.map(({ t, took }) => ({
    kind: 'torrent-done',
    title: 'Download finished',
    body: `${t.name}\n${humanSize(t.sizeWhenDone)}${took >= longDays * 86400 ? ` · took ${eta(took)}` : ''}`,
    hash: t.hashString,
  }));
}
