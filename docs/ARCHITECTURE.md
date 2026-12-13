# Architecture

## Process model

Two processes, classic Electron:

- **Main** (`electron/`, compiled to CommonJS by `tsc`):
  - `main.ts` — window lifecycle, window-state persistence, the native
    application menu, OS magnet/.torrent handoff, native dialogs, and all IPC
    handlers. Owns the single `TransmissionClient`.
  - `transmission.ts` — the RPC client: builds the endpoint URL, does the
    `X-Transmission-Session-Id` 409 handshake, HTTP basic auth, and aborts
    requests after a timeout.
  - `preload.ts` — `contextBridge` exposes a typed `window.api` to the renderer.
- **Renderer** (`src/`, bundled by Vite): the React UI. It never talks to the
  daemon directly — everything goes through `window.api` (IPC) to the main
  process, which sidesteps browser CORS and keeps credentials out of the page.

`shared/types.ts` holds the types used by both sides.

## Why RPC lives in main

A browser page can't call the Transmission RPC: the daemon doesn't send CORS
headers and gates on a session-id header. The main process is a normal Node
context with `fetch`, so it has neither limitation. The renderer stays a pure
view that issues intents over IPC.

## IPC surface (`window.api`)

| Channel | Purpose |
| --- | --- |
| `config:get` / `config:set` | server connection config (in `userData`) |
| `config:importTransgui` | parse connection profiles from a legacy `transgui.ini` |
| `dialog:pickImportFile` | pick a `transgui.ini` when auto-detect misses |
| `app:getPrefs` | read autostart (OS login item) + minimize-to-tray state |
| `app:setAutostart` | toggle the Windows login item (`setLoginItemSettings`) |
| `app:setMinimizeToTray` | toggle minimize-to-tray (persisted in `prefs.json`) |
| `rpc:test` | `session-get` for version / liveness |
| `torrents:get` | `torrent-get` list (summary fields) |
| `torrents:detail` | `torrent-get` for one id (files/peers/trackers/pieces…) |
| `torrents:action` | start / start-now / stop / verify / reannounce / remove |
| `torrents:set` | generic `torrent-set` (file priorities, seeding limits…) |
| `torrents:setLocation` | `torrent-set-location` (move) |
| `torrents:add` | `torrent-add` (url/magnet or base64 metainfo) |
| `torrents:rename` | `torrent-rename-path` (torrent or file) |
| `session:stats` / `session:get` / `session:set` | speeds + global limits + all server settings |
| `session:portTest` | `port-test` for the Server Parameters dialog |
| `dialog:pickFolder` | native folder picker → `{local, remote}` (mapped) |
| `shell:openPath` / `shell:showItem` | open / reveal a daemon path locally → `OpenPathResult` |
| `app:checkUpdate` | latest GitHub release newer than this build → `UpdateInfo`, else null |
| `shell:openRelease` | open a release page (only this repo's `/releases/` URLs) |
| `app:notify` | show an `AppNotification` through every available sink → ids of the sinks that took it |
| `notification-click` (main→renderer) | a notification was clicked (window already brought up) |
| `menu-action` (main→renderer) | native menu item clicked |
| `open-add` (main→renderer) | OS opened a magnet/.torrent |

## Data flow

`App.tsx` orchestrates state and a **self-scheduling poll loop**: it runs
`torrent-get` + `session-stats` + `session-get` (limits), then schedules the
next run only after the previous settles (no overlap). The selected torrent has
its own detail loop. UI prefs (sort/filter/panel sizes/column widths) are
persisted to `localStorage`; window bounds/maximized state to
`userData/window.json`.

## Path mapping

Transmission speaks in **daemon** paths (e.g. `/mnt/downloads`). The user mounts
the same storage on Windows (e.g. `Z:\downloads`) and configures
`pathMappings` in the connect dialog. Main translates both ways:

- `localToRemote` — a folder picked in the native dialog → the daemon path sent
  in `download-dir` / `torrent-set-location`.
- `remoteToLocal` — a daemon path → the local path for `shell.openPath` /
  `shell.showItemInFolder` (with `/`↔`\` fixup for Windows targets). A mapping
  matches whole path segments only (`/mnt/down` doesn't cover `/mnt/downloads`).

Open/reveal never hands an unresolved path to the OS — Windows answers a raw
`/mnt/…` with a meaningless shell error. `resolveLocal` returns `unmapped` (no
mapping matched and the path doesn't exist here as-is — a daemon on this same
machine needs no mapping) or `missing` (mapped, but the share isn't reachable);
an incomplete file is looked for as named, with Transmission's `.part` suffix
(`rename-partial-files`), and both of those under the session's `incomplete-dir`
when enabled (the renderer passes the torrent's download dir so main can swap the
prefix). A **reveal** of a file that still isn't found opens its folder, else the
torrent's download folder — only when neither is reachable does it fail. The
renderer turns a failure into a toast with a **Path mappings…** button that
opens the Connect dialog scrolled to the mappings, with a row pre-started for
the torrent's download dir when none covers it.

## Updates & drag-and-drop

On startup (pref `checkUpdates`, default on) main asks the GitHub API for the
latest **published** release (drafts/prereleases are ignored by
`/releases/latest`) and compares versions numerically; a newer one shows a
banner with Download (opens the release page) / Skip this version (remembered in
`localStorage`) / dismiss. No auto-install: the builds are unsigned, so the user
downloads the installer/DMG themselves. Disabled in demo mode.

Files dropped anywhere on the window: `.torrent`s are read in the renderer
(base64 metainfo) and `magnet:` links taken from `text/uri-list`/`text/plain`;
each becomes an Add-dialog item in a queue (same queue as OS handoffs), shown
one at a time. Main blocks `will-navigate`, so a drop that misses the handler
can't navigate the window away to the file.

Transmission RPC has no directory-listing method, so this mount + mapping is how
a native folder browser works against the server's filesystem.

## Destination guess (`src/series.ts`)

`suggestDest(name, torrents, recentDirs, remembered)` picks the Add dialog's
folder from the torrent's name (the magnet `dn`, the `.torrent` name, or the
user's *Save as* rename) until the user edits the destination. Steps, first hit
wins:

1. **Same series** — `seriesKey(name)` collapses episode/part numbering
   (`S01E05`, `Part 2`, trailing numbers), `[group]`/`[CRC]`/`(…)` and
   resolution/scene tags to a stable key. Among live torrents with the same key,
   the most recently added one's folder (the latest season you're grabbing).
2. **Remembered** — the same key in `seriesHist` (localStorage, key → folder),
   so a series survives its torrents being removed.
3. **Near match** — ≥2 shared words covering ≥¾ of the shorter name. If both
   names carry a season and it differs, the suggestion is the *show folder*
   (`showFolder` strips trailing `Season 3` / `S2 …` / `BD` segments) rather
   than the other season's folder.
4. **By kind** — `isSeriesName` (S03, S01E05, 1x05, `season`/`сезон`,
   anime `- 05`, ranges like `(01-13)` / `(2014-2026)`, `[Batch]`):
   - *not a series* (movie, program, …): the most recent folder used by a
     non-series torrent, skipping show folders (a folder whose name matches the
     torrent in it — `TV Shows/Show` holding `Show.Pack`), so a movie never
     lands in the show you downloaded last;
   - *an unknown series*: the parent of the most recent series' show folder
     (`Anime/Show/S2` → `Anime`), or that folder itself when the torrent sat
     right in a category folder (a whole-show pack in `TV Shows`). The user then
     adds the show's own folder. Names with no usable words (all-CJK) are
     skipped here, as they can't tell a show folder apart.
5. Otherwise the most recently used folder.

The result also carries the dropdown order: up to 5 folders of the matching kind
(`top`), then the remaining recent folders (`rest`: the local MRU, then all
torrent folders by recency). The dialog shows them under a **▾** button, as the
input's `<datalist>` is filtered by the current value and so can't show a list
when the field is already filled. A line under the field says why the folder was
picked (`describeReason`).

Replaying the heuristic over a real ~100-torrent server (each torrent against
the ones added before it): the exact folder went from 47 to 63 of 107 (plus 4
where a new series got its correct category folder). The series match was and
stays 10/10 — the misses all came from the old fallback (the last used folder),
which put e.g. movies into the show downloaded just before. What's left is mostly names that don't reveal a series (`Show.Pack`) and
one-off folders.

**Off switch** — Preferences → *Guess the download folder…* (`guessDest`,
localStorage). Off: the last used folder and the plain MRU list.

**Log** — every add made with a guess appends a JSON line to
`userData/logs/destination.jsonl` (rotated to `destination.1.jsonl` past 1 MB):
release name, rename, suggested folder, reason, chosen folder, `overridden`.
*Open guess log* in Preferences opens the folder. Local only, not in demo mode.

## Importing from Transmission Remote GUI

The Connect dialog can pull connection profiles from a legacy **Transmission
Remote GUI** install (`electron/importTransgui.ts`). transgui stores its config
in an INI file, auto-located under the standard config dirs (it ships as
`%LOCALAPPDATA%\Transmission Remote GUI\transgui.ini`; Roaming, alternate folder
names, and a portable layout are also probed). If auto-detection misses, the
user can point at the file.

Each `[Connection.<name>]` section (or the legacy single `[Connection]`) becomes
a profile; `[Hosts]` gives the order and the current one. Mapped fields: `Host`,
`Port`, `UserName`, `Password` (base64, or `-` = not stored → blank), `UseSSL` →
`useHttps`, `RpcPath` (default `/transmission/rpc`), and `PathMap` — transgui's
`remote=local` entries joined by `|`, which map to our `{ remote, local }`
pairs. Proxy settings are intentionally not imported (unsupported). With one
profile the form is filled directly; with several the user picks one. Nothing is
saved until they hit Connect.

## Startup, tray, and the personal label

- **Autostart** is the OS login item (`app.setLoginItemSettings`), so it survives
  reinstalls and is read back with `getLoginItemSettings` rather than stored by us.
- **Minimize to tray** is a main-owned pref in `userData/prefs.json` (so it's known
  at launch before the renderer loads). When on, a `Tray` is created and the
  window's `minimize` hides it (off the taskbar); the tray icon/menu restores or
  quits. Both default off.
- **Personal label** is a renderer pref (`localStorage`): a label sent in the
  `labels` array of every `torrent-add` from this client, so family members can
  tell their torrents apart. The list highlights a chip **bold in a gold frame**
  when it equals the local personal label (`TableMeta.personalLabel`); everyone
  else's labels render as normal chips. The label itself lives on the server like
  any other Transmission label. `torrent-add` only accepts `labels` from
  rpc-version 17 (Transmission 4.0); 3.x drops the field silently, so after the
  add we also `torrent-set` the personal label together with the path-rule
  labels in one call (and mark the id as seen so the rule auto-apply effect
  doesn't race it and overwrite one set with the other).

## Notifications

Split in two: the **renderer decides what** is worth telling (`src/notify.ts`),
**main decides how** (`electron/notify.ts`). The renderer sends a typed
`AppNotification` (`shared/types.ts`, a union on `kind`: `torrent-done`,
`torrents-done`, `test`) over `app:notify`; main's `Notifier` hands it to each
`NotificationSink` that is `available()`. The only sink today is `NativeSink`
— Electron's `Notification`, i.e. a Windows toast, macOS Notification Center,
libnotify on Linux. A new channel (push service, webhook…) is one more class
implementing `NotificationSink`; a new event is one more `kind`. A click shows
the window (also from the tray) and sends `notification-click`, and the
renderer selects the torrent(s), resetting the filter/search so they're visible.

Platform notes:
- **Windows** shows toasts only for an app with a Start-menu shortcut carrying
  its AppUserModelID (`dev.transam.app` = `build.appId`, also set with
  `setAppUserModelId`). The NSIS installer creates one; a portable copy doesn't,
  so before the first toast `NativeSink` creates
  `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Transam.lnk` if no shortcut by
  that name exists (not in dev — it would point at `electron.exe`). The very
  first toast right after creating it may still be dropped by Windows.
- **macOS**: the first notification triggers the system permission prompt.
- **WSL / Linux without a notification daemon**: `Notification.isSupported()`
  is false and nothing is shown; Preferences → *Test* says so.
- The Notification object is kept referenced until clicked/closed — on Windows
  a garbage-collected one loses its click handler.

**Finish detection** (`FinishTracker`, fed every poll): a finish is an
incomplete → complete transition (`leftUntilDone` reaches 0) where
`downloadedEver` grew **and** `sizeWhenDone` didn't shrink. That filters out
the other ways a torrent turns "complete": deselecting the files still missing
(`sizeWhenDone` drops, nothing downloaded) and a verify that finds the data
already there (check states are skipped, the pre-check sample is kept).

**Catch-up**: the last time the app watched each server (`notifySeen`,
localStorage, keyed `host:port/rpcPath`, saved every 30 s, on each finish and on
unload) lets the first poll after a restart notify about torrents whose
`doneDate` is newer — only ones that actually downloaded something
(`downloadedEver > 0`, `doneDate > addedDate`). A deselection made while the
app was closed can't be told apart there and may produce a stray notification.
More than 3 finishes at once become one summary notification.

**Policy** (Preferences, `notifyPolicy`, default **off**): `off` / `all` /
`mine` (torrents carrying the personal label) / `long` (took ≥ N days,
`notifyLongDays`, default 7). **Per-torrent override**
(`notifyOverrides`, keyed by info-hash): *always* / *never* / absent = follow
the policy — set from the context menu (*Notify when done ▸*) or the Add dialog,
shown as a bell next to the name. Both are local to this client, not stored on
the daemon: they're about the person at this computer, and the server is
shared. Overrides of torrents gone for 30 days are dropped on the first poll.

**"Long"** is measured from the start of the current *download run*, not from
`addedDate` alone: a torrent that was complete and goes incomplete again (more
files selected) starts a new run at the moment that's observed
(`notifySince`, per server, persisted so it survives a restart). So ticking one
more episode in a months-old torrent isn't a long download. A torrent that has
never been complete runs from `addedDate`. If the re-selection happened while
the app was closed, the run counts from when it was first seen — erring short,
since a false "long" is worse than a missed one. Time spent paused counts.

## Durability

- **Timeouts** — `TransmissionClient` aborts each request via
  `AbortSignal.timeout` so a hung daemon can't leave promises pending forever.
- **No pile-up** — poll loops self-schedule (await, then queue next), so slow
  responses don't stack overlapping requests.
- **Feedback** — a disconnected banner auto-retries; action failures raise a
  transient toast; a row shows a shimmer sweep while its action is in flight,
  cleared once the response + refresh land (no invented pseudo-statuses).

## Packaging

`pnpm dist` builds the Windows **NSIS installer** (`electron-builder --win
nsis`) — `release/Transam Setup <v>.exe`, with desktop + Start-menu shortcuts,
an uninstaller, and the magnet/.torrent associations. On Linux this needs wine
**and 32-bit support** (`dpkg --add-architecture i386 && apt install wine32`),
since electron-builder runs the 32-bit `rcedit` under wine to stamp the exe
icon/metadata. Building on Windows with Node avoids wine entirely.

**Releases:** pushing a `v*` tag to GitHub runs `.github/workflows/release.yml`,
which builds the NSIS setup on `windows-latest` and the DMGs on `macos-latest`,
then publishes them as a GitHub release using the run's own `GITHUB_TOKEN`
(no PAT; only that job gets `contents: write`). electron-builder runs with
`--publish never` — on a tag it would otherwise try to publish by itself and
fail without a token. Bump `version` in package.json before tagging — it names
the artifacts. A manual dispatch only leaves workflow artifacts.

Release notes come from **`CHANGELOG.md`**: the release job publishes the
`## <version>` section (`scripts/changelog-section.sh`; a tag without a section
fails the release rather than shipping empty notes), and
`.github/workflows/release-notes.yml` re-syncs every already-published
release's notes whenever `CHANGELOG.md` changes on master. Write entries for
users, one line per bullet (GitHub renders hard wraps in release notes).

**Renaming** uses `torrent-rename-path` (`torrents:rename`: `path` = the current
name of the torrent or a file's path inside it, `name` = the new last
component). The Add dialog's *Save as* renames right after `torrent-add` for a
.torrent (the names are known); for a magnet the daemon has no names until the
metadata arrives, so the wanted name waits in `localStorage.pendingRenames`
keyed by info-hash and the poll applies it once `metadataPercentComplete`
reaches 1 (entries for torrents gone for a day are dropped).

Windows labels the app by the exe's **FileDescription** (Start-menu search,
Task Manager, "Open with"), not by `productName`. electron-builder fills it
from package.json `description`, so `build.extraMetadata.description` pins it
to `Transam` — otherwise the tagline shows up as the app's name.

**macOS** (`pnpm dist:mac`, arm64 + x64 DMGs) can only be built on a Mac;
`.github/workflows/release.yml` does it on a GitHub macOS runner. There's no Developer ID, so electron-builder signing is off
(`mac.identity: null`) and `scripts/after-pack.cjs` re-seals the bundle with an
**ad-hoc** signature — Apple Silicon refuses to run unsigned arm64 code at all.
Gatekeeper still blocks the first launch of a downloaded copy (see README).
`build/icon-mac.png` is the app icon at Apple's grid (824 px body on a 1024
canvas); the `.icns` is generated from it. Mac-specific runtime bits in
`electron/main.ts`: the stock app/edit/window menu is kept (Cmd+Q/C/V need
it), the tray icon is downsized for the menu bar, magnet/.torrent arrive via
`open-url`/`open-file`, and a handoff with no window open recreates it.

As a wine-free alternative, the native window/taskbar build is assembled by
dropping `dist/` + `dist-electron/` + `package.json` into `resources/app/` of an
extracted Electron Windows prebuilt (the renderer is bundled and the main
process has no third-party runtime deps), renaming `electron.exe` →
`Transam.exe`. The exe's icon and version metadata (otherwise Electron's
defaults) are patched with `rcedit` (a native Windows tool, no wine):
`rcedit Transam.exe --set-icon icon.ico --set-version-string ProductName Transam --set-version-string FileDescription Transam …`.
Iterating only needs the `resources/app/` payload refreshed; a full prebuilt
copy needs the rename + rcedit re-applied. Deploy target: `C:\Progs\Transam`.
