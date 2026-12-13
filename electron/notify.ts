// Notifications: the renderer decides *what* is worth telling (src/notify.ts),
// main decides *how*. Each delivery channel is a NotificationSink; the
// Notifier fans an AppNotification out to every sink that is available here.
// Today there's one sink — the OS's own notifications via Electron (Windows
// toast / macOS Notification Center / libnotify on Linux). Another channel
// (a push service, a webhook…) is one more class implementing the interface.
import { app, Notification, nativeImage, shell } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AppNotification } from '../shared/types';

export interface NotificationSink {
  readonly id: string;
  /** Can this sink deliver on this machine right now? */
  available(): boolean;
  /** `onClick` is called when the user activates the notification (if the channel supports it). */
  show(n: AppNotification, onClick: () => void): void;
}

/**
 * Windows only shows toasts of an app that has a Start-menu shortcut carrying
 * its AppUserModelID. The NSIS installer makes one; a portable copy (unpacked
 * Electron + resources/app) has none and its toasts would vanish silently. So
 * before the first toast, create `Transam.lnk` in the user's Start menu if no
 * shortcut by that name exists. Not in dev (that would point at electron.exe).
 */
let shortcutChecked = false;
function ensureToastShortcut(appId: string): void {
  if (shortcutChecked || process.platform !== 'win32' || process.defaultApp) return;
  shortcutChecked = true;
  try {
    const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Transam.lnk');
    if (fs.existsSync(lnk)) return;
    shell.writeShortcutLink(lnk, 'create', {
      target: process.execPath,
      appUserModelId: appId,
      description: 'Transam',
    });
  } catch {
    /* no shortcut → toasts may not show; nothing else to do */
  }
}

/** OS-native notifications through Electron. */
export class NativeSink implements NotificationSink {
  readonly id = 'native';
  // Windows drops the click handler of a Notification that got garbage
  // collected, so keep each one referenced until it's clicked or dismissed.
  private live = new Set<Notification>();

  constructor(
    private appId: string,
    private iconPath?: string,
  ) {}

  available(): boolean {
    return Notification.isSupported();
  }

  show(n: AppNotification, onClick: () => void): void {
    ensureToastShortcut(this.appId);
    const note = new Notification({
      title: n.title,
      body: n.body,
      icon: this.iconPath ? nativeImage.createFromPath(this.iconPath) : undefined,
      silent: false,
    });
    const drop = () => this.live.delete(note);
    note.on('click', () => {
      drop();
      onClick();
    });
    note.on('close', drop);
    note.on('failed', drop);
    this.live.add(note);
    note.show();
  }
}

export class Notifier {
  constructor(
    private sinks: NotificationSink[],
    private onClick: (n: AppNotification) => void,
  ) {}

  /** Deliver through every available sink; returns the ids that took it. */
  notify(n: AppNotification): string[] {
    const used: string[] = [];
    for (const s of this.sinks) {
      if (!s.available()) continue;
      try {
        s.show(n, () => this.onClick(n));
        used.push(s.id);
      } catch {
        /* one broken channel shouldn't stop the others */
      }
    }
    return used;
  }
}
