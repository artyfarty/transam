// Heuristic: collapse the variable numbering of a torrent name to a "series
// key" so episodes/parts that differ only by their number map to the same key.
// Used to suggest the folder where the rest of a series already lives.

const EXT = /\.(mkv|mp4|avi|m4v|mov|wmv|flv|webm|ts|mp3|flac|m4a|iso|zip|rar|7z|pdf|epub|cbz|cbr)$/i;

export function seriesKey(name: string): string {
  let s = name.toLowerCase().trim();
  s = s.replace(/\.torrent$/, '');
  s = s.replace(EXT, '');
  // Drop bracketed/parenthesized groups: release group + per-file CRC like
  // "[SubsPlease]" / "[EC8F1EBF]", and "(1080p)" / "(2023)" noise. The CRC is
  // unique per episode, so leaving it in would break the series key entirely.
  s = s.replace(/\[[^\]]*\]/g, ' ');
  s = s.replace(/\([^)]*\)/g, ' ');
  s = s.replace(/\bs\d{1,2}\s*[ex]\d{1,3}\b/g, '#'); // S01E05 / 1x05-ish
  s = s.replace(/\b(e|ep|episode|part|pt|vol|volume|disc|cd|chapter|ch)\s*\.?\s*\d{1,4}\b/g, '#');
  s = s.replace(/\b\d{3,4}p\b/g, ''); // 1080p/720p resolution noise
  // common scene/quality/source tags, so episodes that differ only in these
  // (e.g. 1080p WEB-DL vs 720p) still share a key
  s = s.replace(
    /\b(web[\s._-]?dl|web[\s._-]?rip|web|blu[\s._-]?ray|bd[\s._-]?rip|br[\s._-]?rip|bd[\s._-]?remux|remux|hdtv|dvd[\s._-]?rip|hd[\s._-]?rip|x264|x265|h264|h265|hevc|avc|xvid|divx|aac|ac3|eac3|ddp|dts|truehd|flac|opus|10bit|8bit|hdr|sdr|dolby|atmos|repack|proper|internal|extended|remastered|multi|dual[\s._-]?audio|hardsub|softsub|uncensored|bdrip)\b/g,
    ' ',
  );
  s = s.replace(/\b\d{1,4}\b/g, '#'); // any remaining standalone number (episode #)
  s = s.replace(/[._\-\s]+/g, ' ').trim();
  return s;
}

/** Best-effort display name from a magnet link or .torrent URL. */
export function extractName(input: string): string {
  const m = input.match(/[?&]dn=([^&]+)/i);
  if (m) {
    try {
      return decodeURIComponent(m[1].replace(/\+/g, ' '));
    } catch {
      return m[1];
    }
  }
  try {
    const base = new URL(input).pathname.split('/').pop() ?? '';
    return decodeURIComponent(base);
  } catch {
    return input;
  }
}

/**
 * Find the torrent of the same series. When several match (e.g. S2 and S3 of
 * the same show), prefer the most recently added one — that's normally the
 * latest season you're still grabbing.
 */
export function matchSeries<T extends DirItem>(name: string, items: T[]): T | undefined {
  const key = seriesKey(name);
  if (key.length < 3) return undefined;
  let best: T | undefined;
  for (const t of items) {
    if (!t.downloadDir || seriesKey(t.name) !== key) continue;
    if (!best || (t.addedDate ?? 0) >= (best.addedDate ?? 0)) best = t;
  }
  return best;
}

export function suggestDir(name: string, items: DirItem[]): string | undefined {
  return matchSeries(name, items)?.downloadDir;
}

export interface DirItem {
  name: string;
  downloadDir: string;
  addedDate?: number;
}

/** Does the name look like part of a series (episodes, seasons, a range)? */
export function isSeriesName(name: string): boolean {
  return [
    /\bs\d{1,2}(?:\s*e\d{1,4})?\b/i, // S03, S01E05
    /\b\d{1,2}x\d{2,3}\b/i, // 1x05
    /\b(season|сезон|серии|серия)\b/i,
    /\bep(isodes?)?\s*\.?\s*\d/i,
    / - \d{1,4}(v\d)?(\s|\[|\(|$)/, // anime "Show - 05 [1080p]"
    /\b\d{1,4}\s*[~-]\s*\d{1,4}\b/, // (01-13), 01 ~ 12, (2014-2026)
    /\[batch\]|\bcomplete\b/i,
  ].some((r) => r.test(name));
}

const trimSlash = (d: string) => (d.length > 1 ? d.replace(/[\\/]+$/, '') : d);
const dirname = (d: string) => d.replace(/[\\/][^\\/]*$/, '') || d;
const lastSeg = (d: string) => d.split(/[\\/]/).pop() ?? '';
// a season / disc sub-folder inside a show's folder
const SEASON_SEG = /^(s\d{1,2}\b|season\s*\d+|сезон\s*\d+|\d+\s*сезон|specials?$|extras?$|bd$)/i;
const seasonOf = (name: string) => {
  const m = name.match(/\bs(\d{1,2})(?:\s*e\d+)?\b|\bseason\s*(\d+)/i);
  return m ? Number(m[1] ?? m[2]) : undefined;
};
const tokens = (name: string) => new Set(seriesKey(name).split(' ').filter((w) => w !== '#' && w.length >= 2 && !/^s\d+$/.test(w)));

/** Drop trailing season-like segments: ".../Show/Season 3" → ".../Show". */
export function showFolder(dir: string): string {
  let d = trimSlash(dir);
  while (SEASON_SEG.test(lastSeg(d)) && dirname(d) !== d) d = dirname(d);
  return d;
}

export type DestReason =
  | { kind: 'series'; match: string } // same series key as a known torrent
  | { kind: 'remembered' } // same series key, from the local history
  | { kind: 'similar'; match: string } // most words in common
  | { kind: 'otherSeason'; match: string } // similar, but a different season → the show folder
  | { kind: 'single' } // not a series: the last folder used for one
  | { kind: 'seriesParent' } // an unknown series: where series folders live
  | { kind: 'recent' }; // nothing to go on

export interface DestSuggestion {
  dir?: string;
  reason: DestReason;
  /** dropdown order: the top group for this kind of torrent first, then other recent folders */
  top: string[];
  rest: string[];
}

const TOP = 5;

/**
 * Pick a destination for a new torrent. Same series → its folder; a near match
 * → its folder (or the show folder, when it's another season). Otherwise split
 * by the kind of torrent: a single (movie, program, …) goes to the last folder a
 * single went to; an unknown series to the parent of the most recent series
 * folder (the user then adds the show's own folder). `recentDirs` is the local
 * MRU, used for the tail of the dropdown.
 */
export function suggestDest(
  name: string,
  items: DirItem[],
  recentDirs: string[],
  remembered?: string,
): DestSuggestion {
  const sorted = items.filter((t) => t.downloadDir).sort((a, b) => (b.addedDate ?? 0) - (a.addedDate ?? 0));
  const uniq = (ds: (string | undefined)[]) => [...new Set(ds.filter((d): d is string => !!d).map(trimSlash))];
  const allRecent = uniq([...recentDirs, ...sorted.map((t) => t.downloadDir)]);
  const done = (dir: string | undefined, reason: DestReason, top: string[]): DestSuggestion => {
    const t = uniq([dir, ...top]).slice(0, TOP);
    return { dir: dir && trimSlash(dir), reason, top: t, rest: allRecent.filter((d) => !t.includes(d)) };
  };

  const exact = matchSeries(name, sorted);
  if (exact) return done(exact.downloadDir, { kind: 'series', match: exact.name }, []);
  if (remembered) return done(remembered, { kind: 'remembered' }, []);

  // near match: ≥2 shared words covering ≥¾ of the shorter name
  const mine = tokens(name);
  let near: DirItem | undefined;
  let nearScore = 0;
  if (mine.size >= 2) {
    for (const t of sorted) {
      const theirs = tokens(t.name);
      let shared = 0;
      for (const w of mine) if (theirs.has(w)) shared++;
      const score = shared / Math.min(mine.size, theirs.size);
      if (shared >= 2 && score >= 0.75 && score > nearScore) {
        near = t;
        nearScore = score;
      }
    }
  }
  if (near) {
    const s1 = seasonOf(name);
    const s2 = seasonOf(near.name);
    if (s1 !== undefined && s1 !== s2) {
      const show = showFolder(near.downloadDir);
      return done(show, { kind: 'otherSeason', match: near.name }, [near.downloadDir]);
    }
    return done(near.downloadDir, { kind: 'similar', match: near.name }, []);
  }

  if (!isSeriesName(name)) {
    // skip a show's own folder, even when the torrent in it didn't look like a
    // series ("Show.Pack" in ".../TV Shows/Show") — a movie doesn't belong there
    const singles = uniq(
      sorted.filter((t) => !isSeriesName(t.name) && !inShowFolder(t)).map((t) => t.downloadDir),
    ).slice(0, TOP);
    if (singles.length) return done(singles[0], { kind: 'single' }, singles);
  } else {
    const parents = uniq(
      // a name with no usable words (e.g. all-CJK) can't tell a show folder apart
      sorted.filter((t) => isSeriesName(t.name) && tokens(t.name).size).map(seriesParent),
    ).slice(0, TOP);
    if (parents.length) return done(parents[0], { kind: 'seriesParent' }, parents);
  }
  return done(allRecent[0], { kind: 'recent' }, []);
}

/** Is the torrent in a folder named after itself (a show's folder)? */
function inShowFolder(t: DirItem): boolean {
  const folder = tokens(lastSeg(showFolder(t.downloadDir)));
  const own = tokens(t.name);
  let shared = 0;
  for (const w of folder) if (own.has(w)) shared++;
  return shared >= 2 || (folder.size > 0 && shared === folder.size);
}

/**
 * Where a series folder lives: a show folder's parent (".../Anime/Show/S2" →
 * ".../Anime"), or the folder itself when the torrent sat right in a category
 * folder (a whole show packed into one torrent, ".../TV Shows").
 */
function seriesParent(t: DirItem): string {
  const show = showFolder(t.downloadDir);
  return inShowFolder(t) ? dirname(show) : show;
}

/** A one-line, human explanation for the Add dialog and the log. */
export function describeReason(r: DestReason): string {
  switch (r.kind) {
    case 'series':
      return `Same series as “${r.match}”`;
    case 'remembered':
      return 'Same series as an earlier download';
    case 'similar':
      return `Similar to “${r.match}”`;
    case 'otherSeason':
      return `Another season of “${r.match}” — the show's folder`;
    case 'single':
      return 'Not a series — the last folder used for one';
    case 'seriesParent':
      return "Looks like a new series — where series folders live; add the show's own folder";
    case 'recent':
      return 'The most recently used folder';
  }
}
