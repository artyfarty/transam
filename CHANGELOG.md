# Changelog

Each `## <version>` section becomes the notes of the matching GitHub release
(`.github/workflows/release.yml` on tagging, `release-notes.yml` when this file
changes later). Write for users: what changed for them, not the diff.

## 0.5.0 — 2026-12-14

### New
- **Notifications when downloads finish.** Off by default — pick what you want in Preferences: *all torrents*, *only mine* (the ones with your personal label), or *only long downloads* (taking a week or more; adjustable). *Test* shows whether notifications reach you.
- **Per-torrent choice.** Right-click → *Notify when done* (or the new field in the Add dialog) to always or never get one for a particular torrent, whatever the general setting. A bell next to the name shows it.
- "Long" counts from when the torrent was added — or from when you last selected more of its files, so picking one more episode in an old torrent doesn't count as a long download.
- Clicking a notification opens Transam (also from the tray) and selects the torrent. Downloads that finished while Transam was closed are reported the next time it starts.
- On Windows, a portable copy of Transam adds itself to the Start menu the first time it shows a notification (Windows only shows notifications of apps that are there).

## 0.4.2 — 2026-10-24

### Improved
- **Better download-folder guesses.** New episodes still go next to the rest of the show. When the name doesn't match anything you already have, Transam no longer just offers the last folder you used (which put movies into whatever show you'd downloaded last). A movie or other single item now gets the last folder used for one; a new series gets the folder where your shows live (e.g. *Anime* or *TV Shows*), so you only add the show's own folder. Names that are close to an existing torrent's name count too, and a new season of a known show gets that show's folder.
- **See why.** The Add dialog shows why it picked the folder, and a **▾** button next to it lists the five best matching recent folders first, then the rest.
- **Can be turned off** in Preferences (*Guess the download folder…*). Every add is written to a local log (*Open guess log* in Preferences), so a bad guess can be looked into later.

### Fixed
- **The personal label is actually applied now.** Transmission 3.x silently ignores labels sent with a new torrent, so on those servers torrents never got it. Transam now sets it right after adding (together with the label rules).

## 0.4.1 — 2026-10-12

### Fixed
- **Show in Explorer works for files that are still downloading.** Transmission keeps those as `name.part` (and possibly in a separate incomplete-downloads folder), so Transam reported them as unreachable. It now finds them there; and if a file isn't on disk yet, it opens the download folder instead of showing an error.
- The "can't reach" message is shorter and names the file and folder instead of repeating the full path twice.

## 0.4.0 — 2026-10-09

### New
- **Rename while adding.** The Add dialog has a *Save as* field: give the file (single-file torrents) or the top folder a proper name before it lands on disk, instead of keeping the release name. For single files, focusing the field selects just the name, so the extension stays.
- **Magnets too.** For a magnet link the new name is remembered and applied as soon as the metadata arrives (even across a restart of Transam).
- **Rename later.** *Rename…* in a torrent's right-click menu (or **F2**), and in the Files tab for individual files.

## 0.3.0 — 2026-10-06

### New
- **Drag and drop.** Drop `.torrent` files or magnet links onto the window to add them; several at once go through the Add dialog one by one.
- **Update check.** On startup Transam looks for a newer release here and shows a banner with *Download* / *Skip this version*. Can be turned off in Preferences; *Help → Check for Updates* checks on demand.

### Fixed
- **Clear "can't open" errors.** Opening or revealing a file whose server path has no path mapping used to produce a confusing system error. Now Transam says what's wrong (no mapping, or the mapped share isn't reachable) and offers a **Path mappings…** button that takes you straight to the setting, with a row already started for that folder.
- A path mapping for `/mnt/down` no longer also matches `/mnt/downloads`.

## 0.2.0 — 2026-10-05

### New
- **macOS builds** — DMGs for Apple Silicon and Intel. They aren't notarized: on first launch allow Transam in *System Settings → Privacy & Security → Open Anyway*, or run `xattr -dr com.apple.quarantine /Applications/Transam.app`.
- macOS niceties: the standard app menu (Cmd+Q/C/V work), a menu-bar sized tray icon, "Show in Finder".

### Fixed
- Right-clicking a multi-selection no longer collapses it to a single torrent (torrent list and Files tab).
- Windows search and Task Manager show the app as **Transam** rather than its tagline.
