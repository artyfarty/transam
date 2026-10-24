<p align="center">
  <img src="icons/logo.svg" alt="Transam" width="120" height="120">
</p>

<h1 align="center">Transam</h1>

<p align="center">
  A fast, dark, modern desktop remote for <b>Transmission 4.x</b> — a replacement
  for Transmission Remote GUI, with native OS integration.<br>
  Dark theme by default, with a light theme available. English-only UI.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-blue.svg" alt="License: GPL-3.0"></a>
</p>

![Transam](docs/screenshot.png)

<sub>Screenshot uses fictional demo data (`TRANSAM_DEMO=1`).</sub>

## Features

- **Torrent list** — a dense, uTorrent-style table: sort by any column, drag to
  resize, right-click the header to show/hide columns, navigate with the arrow
  keys. Coloured status badges, a red bar for errored torrents, an *Added*
  date, and a ratio cell that fills toward your seed-ratio limit.
- **Labels** — shown as coloured tag chips after the name; edit them from the
  right-click menu. **Auto-labelling rules** (path wildcard → label, e.g.
  `*/Movies/*` → Movie) tag new torrents automatically, with a one-click
  *Apply to existing* in settings.
- **Sidebar** — collapsible filters by category (Downloading, Seeding, Paused,
  Error, …) and by label; plus a search box.
- **Add** — paste a magnet / .torrent link or pick a file, then see a **preview**
  (name, size, file list) before adding, choose where to save, and **rename**
  it (the file or top folder — magnets are renamed once their metadata arrives).
  Torrents and individual files can be renamed later too (right-click / F2). Picks the
  destination smartly: new episodes go next to the rest of the show (newest
  season wins); a movie goes to the last folder used for one, and a new series
  to where your shows live. The dialog says why it picked the folder, and **▾**
  lists the best-matching recent folders first. Can be turned off; every guess
  is logged locally so a bad one can be looked into.
- **Details** — overview with a piece-availability map and per-torrent seeding
  limits; Files (with per-file progress, priorities, double-click to open);
  Peers; Trackers.
- **Server parameters** — a full daemon-settings editor (File → Server
  Parameters): downloads, network (with a port test), bandwidth incl. the
  scheduled alternate "turtle" limits, queueing, and the torrent script hooks —
  every editable Transmission session setting, adapting to the server's version.
- **Open from anywhere** — handles `magnet:` links and `.torrent` files clicked
  in your browser/Explorer, or **dropped onto the window** (several at once are
  queued); double-click a file to open it (or *Show in Explorer*) on the mapped
  network drive — if no path mapping covers it, the error offers a one-click
  jump to the mapping settings.
- **Save where it lives on the server** — pick the destination through a native
  folder dialog on your mounted share; Transam maps it to the daemon's path.
- **Import from Transmission Remote GUI** — the Connect dialog finds your old
  `transgui.ini` automatically and imports its connection profiles (host, port,
  auth, HTTPS, and path mappings); pick one if you had several.
- **Preferences** — theme (**dark by default, light available**), interface
  **scale** (for bigger text), **launch at login**, **minimize to the system
  tray**, label rules, register file associations, **check for updates** on
  startup (against GitHub releases; also Help → Check for Updates).
- **Personal label** — set a label that's stamped on every torrent you add, so
  family members sharing one server can tell their torrents apart; your own
  label stands out **bold in a gold frame** in the list.
- **Stays responsive** — never freezes waiting on the server: it reconnects on
  its own, shows errors as toasts, and animates a row while its action is in
  flight. Remembers your layout (columns, panels, sort, window size) and shows
  dates in your regional format.

## Under the hood

Electron + React + TypeScript + Vite. The Transmission RPC runs in the Electron
**main process** (no browser CORS limits); the renderer is a pure view that
sends intents over a typed IPC bridge. The torrent table is virtualized for
thousands of rows, the durability behaviour (timeouts, non-overlapping polls,
error boundary) is deliberate, and `.torrent`/magnet previews are parsed locally
without touching the daemon. Targets Transmission RPC ≥ 17. Details in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/RPC.md](docs/RPC.md).

## Run / develop

From a WSL terminal (WSLg provides `DISPLAY=:0`):

```sh
pnpm install
pnpm dev        # vite + electron; window shows on Windows via WSLg
pnpm build      # compile main + renderer
pnpm dist       # package with electron-builder (Windows needs wine on Linux)
pnpm dist:mac   # macOS DMGs — macOS only; CI builds them (.github/workflows/release.yml)
```

To regenerate the screenshot from fictional demo data (no server needed):

```sh
TRANSAM_DEMO=1 TRANSAM_SHOT=docs/screenshot.png xvfb-run -a electron .
```

`TRANSAM_DEMO=1` serves a canned set of fictional torrents in every status;
adding `TRANSAM_SHOT=<png>` captures the window and exits. Neither is reachable
in a normal launch.

First launch shows the **Connect** dialog → enter your Transmission host, port
(9091), and auth. Add **path mappings** there too (e.g. `Z:\downloads` →
`/mnt/downloads`) so the folder picker and "open/reveal" translate Windows paths
to daemon paths. Connection config lives in Electron `userData` (never in the
repo, no hardcoded hosts).

**macOS:** the DMGs are ad-hoc signed, not notarized, so Gatekeeper blocks the
first launch ("damaged" / "can't be opened"). After dragging Transam to
Applications, either allow it under *System Settings → Privacy & Security →
Open Anyway*, or run `xattr -dr com.apple.quarantine /Applications/Transam.app`.

A native Windows build can also be assembled without wine — see
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#packaging).

## Docs

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — process model, IPC surface,
  data flow, path mapping, destination guess, durability, packaging.
- [docs/RPC.md](docs/RPC.md) — Transmission RPC methods and fields used.

Dependencies are pinned to specific, well-aged versions; `.npmrc` sets
`minimum-release-age` to refuse very fresh publishes.

## License

[GNU General Public License v3.0](LICENSE) (or later). You may use, study, share,
and modify it; derivative works must stay under the GPL.
