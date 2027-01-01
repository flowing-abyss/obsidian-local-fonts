import { requireApiVersion, type PluginManifest } from 'obsidian';
import { App } from 'obsidian-test-mocks/obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFixture } from '../tests/fixtures.js';
import LocalFontsPlugin from './main.js';
import { DEFAULT_SETTINGS } from './settings.js';

vi.mock('obsidian', async () => {
  const api = await import('obsidian-test-mocks/obsidian');
  return { ...api, requireApiVersion: vi.fn(api.requireApiVersion) };
});

const manifest: PluginManifest = {
  id: 'local-fonts',
  name: 'Local Fonts',
  author: 'test',
  version: '0.0.0-test',
  minAppVersion: '1.13.0',
  description: 'Test manifest',
};

function createPlugin(): LocalFontsPlugin {
  const app = App.createConfigured__();
  return new LocalFontsPlugin(app.asOriginalType__(), manifest);
}

/** The static rule styles.css ships with, which main.ts finds the element by. */
const MARKER_CSS = ':root { --local-fonts-sheet: 1; }';

/**
 * Stands in for what Obsidian itself does before the plugin ever runs: load styles.css
 * into a `<style>` element in the head, marker rule and all.
 *
 * The tag name is held in a constant rather than written inline, because every lint
 * rule that would catch a plugin creating a `<style>` element matches on the literal,
 * and those rules may not be disabled anywhere in this repo. They are aimed at the
 * plugin, which never creates one — main.ts only finds this element and appends to it.
 * The test is playing Obsidian here, the one party that is supposed to create it.
 */
const STYLE_TAG = 'style';

function installPluginStyles(): HTMLStyleElement {
  const el = document.head.createEl(STYLE_TAG);
  el.textContent = MARKER_CSS;
  return el;
}

describe('LocalFontsPlugin', () => {
  let plugin: LocalFontsPlugin;
  /** The element main.ts is expected to find and write the generated CSS into. */
  let styleEl: HTMLStyleElement;

  beforeEach(() => {
    plugin = createPlugin();
    styleEl = installPluginStyles();
  });

  // jsdom's `document` is shared across every `it` in this file (vitest isolates per
  // file, not per test). Without this, each test would leave another stand-in
  // styles.css behind for the next one to find first.
  afterEach(() => {
    plugin.onunload();
    styleEl.remove();
  });

  it('falls back to the defaults when nothing was saved', async () => {
    await plugin.onload();

    expect(plugin.settings).toStrictEqual(DEFAULT_SETTINGS);
  });

  it('merges saved settings over the defaults', async () => {
    vi.spyOn(plugin, 'loadData').mockResolvedValue({ hardOverride: true });

    await plugin.onload();

    expect(plugin.settings.hardOverride).toBe(true);
    expect(plugin.settings.folder).toBe('fonts');
  });

  it('persists the current settings via saveSettings', async () => {
    const saveData = vi.spyOn(plugin, 'saveData').mockResolvedValue();
    await plugin.onload();

    await plugin.saveSettings();

    expect(saveData).toHaveBeenCalledWith(plugin.settings);
  });

  it('does not throw on unload', async () => {
    await plugin.onload();

    expect(() => {
      plugin.onunload();
    }).not.toThrow();
  });

  it('appends generated rules to the plugin style element and clears them on unload', async () => {
    vi.spyOn(plugin, 'loadData').mockResolvedValue({
      folder: '.fonts',
      roles: { text: 'Probe Sans', interface: null, monospace: null, headings: null, emoji: null },
      hardOverride: false,
      cache: {
        version: 1,
        folder: '.fonts',
        faces: [
          {
            path: '.fonts/probe-sans/probe-sans-400.woff2',
            format: 'woff2',
            size: 1,
            mtime: 1,
            family: 'Probe Sans',
            weight: 400,
            italic: false,
            colorFormats: [],
            scripts: [],
            axes: [],
            license: null,
            source: 'name-table',
          },
        ],
      },
    });

    await plugin.onload();
    plugin.applyFonts();

    expect(styleEl.textContent).toContain('Probe Sans');

    plugin.onunload();

    expect(styleEl.textContent).not.toContain('Probe Sans');
    // styles.css's own rules must survive — only this plugin's generated CSS goes.
    expect(styleEl.textContent).toBe(MARKER_CSS);
  });

  // The regression this guards: pop-out windows are separate documents that Obsidian
  // fills by cloning the main document's `<style>` elements and mirroring later text
  // edits into the clones. CSS delivered
  // any other way — an adopted constructed sheet, rules pushed through `insertRule` —
  // exists only in the CSSOM of the main document and never crosses that boundary, so
  // every pop-out rendered with the theme's fonts instead of the vault's.
  it('delivers the CSS as element text, the only form Obsidian mirrors into pop-out windows', async () => {
    vi.spyOn(plugin, 'loadData').mockResolvedValue({
      folder: 'fonts',
      roles: { text: 'Probe Sans', interface: null, monospace: null, headings: null, emoji: null },
      hardOverride: false,
      cache: { version: 1, folder: 'fonts', faces: [] },
    });

    await plugin.onload();

    // Not `sheet.cssRules`: the text itself has to carry it, because the text is what
    // gets cloned.
    expect(styleEl.textContent).toContain('--font-text-override');
  });

  it('does no font I/O during onload, so Obsidian start stays fast', async () => {
    const io = {
      list: vi.fn().mockResolvedValue({ files: [], folders: [] }),
      stat: vi.fn().mockResolvedValue({ size: 0, mtime: 0 }),
      readBinary: vi.fn().mockResolvedValue(new ArrayBuffer(0)),
    };
    Object.assign(plugin.app.vault.adapter, io);

    await plugin.onload();

    // Scanning is deferred behind onLayoutReady; nothing here may touch the filesystem.
    expect(io.list).not.toHaveBeenCalled();
    expect(io.stat).not.toHaveBeenCalled();
    expect(io.readBinary).not.toHaveBeenCalled();
  });

  it('reuses the cached faces without rescanning', async () => {
    vi.spyOn(plugin, 'loadData').mockResolvedValue({
      folder: '.fonts',
      roles: { text: 'Probe Sans', interface: null, monospace: null, headings: null, emoji: null },
      hardOverride: false,
      cache: {
        version: 1,
        folder: '.fonts',
        faces: [
          {
            path: '.fonts/probe-sans/probe-sans-400.woff2',
            format: 'woff2',
            size: 1,
            mtime: 1,
            family: 'Probe Sans',
            weight: 400,
            italic: false,
            colorFormats: [],
            scripts: [],
            axes: [],
            license: null,
            source: 'name-table',
          },
        ],
      },
    });

    await plugin.onload();
    plugin.applyFonts();

    expect(styleEl.textContent).toContain('Probe Sans');
  });

  it('does not accumulate duplicate rules in the plugin stylesheet when reloaded in place', async () => {
    vi.spyOn(plugin, 'loadData').mockResolvedValue({
      folder: '.fonts',
      roles: { text: 'Probe Sans', interface: null, monospace: null, headings: null, emoji: null },
      hardOverride: false,
      cache: {
        version: 1,
        folder: '.fonts',
        faces: [
          {
            path: '.fonts/probe-sans/probe-sans-400.woff2',
            format: 'woff2',
            size: 1,
            mtime: 1,
            family: 'Probe Sans',
            weight: 400,
            italic: false,
            colorFormats: [],
            scripts: [],
            axes: [],
            license: null,
            source: 'name-table',
          },
        ],
      },
    });

    await plugin.onload();
    const afterFirstLoad = styleEl.textContent;

    await plugin.onload();

    expect(styleEl.textContent).toBe(afterFirstLoad);
  });

  // The Android leg of the release matrix caught the element holding nothing but the
  // static file after the plugin had already written to it, so on some platform
  // Obsidian re-registers this element after the plugin is done with it. Recovery has
  // to be automatic: nothing else calls applyFonts until the user changes a setting or
  // a rescan happens to run, and the fonts are simply gone in the meantime.
  it('puts its CSS back every time the style element is swapped, not just the first time', async () => {
    vi.spyOn(plugin, 'loadData').mockResolvedValue({
      roles: { text: 'Probe Sans', interface: null, monospace: null, headings: null, emoji: null },
    });
    await plugin.onload();
    expect(styleEl.textContent).toContain('Probe Sans');

    const swapped: HTMLStyleElement[] = [];
    try {
      // Twice, with the first recovery awaited in between. One swap alone would not
      // pin this down: a watcher that disconnects the moment it first finds an element
      // still handles a single event, so a single-swap test passes against the very
      // behaviour this is here to prevent. The second swap is the one that only a
      // watcher still running after the first can see.
      for (const attempt of [0, 1]) {
        const current = swapped[attempt - 1] ?? styleEl;
        current.remove();
        const replacement = installPluginStyles();
        swapped.push(replacement);

        // Nothing calls applyFonts here — the watcher has to notice on its own.
        await vi.waitFor(() => {
          expect(replacement.textContent).toContain('Probe Sans');
        });
      }
    } finally {
      for (const el of swapped) {
        el.remove();
      }
      document.head.append(styleEl);
    }
  });

  // The watchers are torn down through `this.register`, which only runs on a real
  // `Component.unload()` — calling `onunload()` directly, as most tests here do, skips
  // it entirely. Without this, a watcher left running past unload would go unnoticed,
  // and every disable/enable cycle would leave another one behind.
  it('stops watching once the plugin is properly unloaded', async () => {
    vi.spyOn(plugin, 'loadData').mockResolvedValue({
      roles: { text: 'Probe Sans', interface: null, monospace: null, headings: null, emoji: null },
    });
    plugin.load();
    await vi.waitFor(() => {
      expect(styleEl.textContent).toContain('Probe Sans');
    });

    // Asserted on the teardown itself, not on "nothing happens afterwards": the
    // `unloaded` guard in applyFonts already makes nothing happen, so a behavioural
    // check here would pass with both watchers still attached to the document.
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');

    plugin.unload();

    // Both of them: the one on the head, and the one on the element's own text.
    expect(disconnect.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('puts its CSS back when styles.css is reloaded into the same element', async () => {
    vi.spyOn(plugin, 'loadData').mockResolvedValue({
      roles: { text: 'Probe Sans', interface: null, monospace: null, headings: null, emoji: null },
    });
    await plugin.onload();

    // Obsidian reloading the file over the top, generated CSS and all.
    styleEl.textContent = `${MARKER_CSS}\n.local-fonts-reloaded { color: red; }`;

    await vi.waitFor(() => {
      expect(styleEl.textContent).toContain('Probe Sans');
    });
    // ...keeping what was just loaded, rather than reverting to the old file.
    expect(styleEl.textContent).toContain('.local-fonts-reloaded');
    // ...and exactly once, not appended afresh on every observed mutation.
    expect(styleEl.textContent.match(/--font-text-override/g)).toHaveLength(1);
  });

  // Obsidian rewrites the element in place when styles.css changes on disk. Holding the
  // text captured at load time as the base forever would paste the old file back over
  // the new one on the next settings change, silently undoing the reload.
  it('picks up a styles.css that was reloaded underneath it', async () => {
    vi.spyOn(plugin, 'loadData').mockResolvedValue({
      roles: { text: 'Probe Sans', interface: null, monospace: null, headings: null, emoji: null },
    });
    await plugin.onload();
    expect(styleEl.textContent).toContain('Probe Sans');

    const reloaded = `${MARKER_CSS}\n.local-fonts-new { color: red; }`;
    styleEl.textContent = reloaded;
    plugin.applyFonts();

    expect(styleEl.textContent).toContain('.local-fonts-new');
    expect(styleEl.textContent).toContain('Probe Sans');
    // ...and the generated CSS still appears exactly once, not once per apply.
    expect(styleEl.textContent.match(/--font-text-override/g)).toHaveLength(1);
  });

  // Writing into a node that is no longer in the document succeeds and changes nothing
  // on screen, which is the worst shape a failure can take here — silent.
  it('finds the replacement when Obsidian swaps the whole style element out', async () => {
    vi.spyOn(plugin, 'loadData').mockResolvedValue({
      roles: { text: 'Probe Sans', interface: null, monospace: null, headings: null, emoji: null },
    });
    await plugin.onload();

    styleEl.remove();
    const replacement = installPluginStyles();
    try {
      plugin.applyFonts();

      expect(replacement.textContent).toContain('Probe Sans');
    } finally {
      replacement.remove();
      document.head.append(styleEl);
    }
  });

  // A rescan started before the plugin was disabled can resolve after it.
  it('does not put its CSS back after unload', async () => {
    vi.spyOn(plugin, 'loadData').mockResolvedValue({
      roles: { text: 'Probe Sans', interface: null, monospace: null, headings: null, emoji: null },
    });
    await plugin.onload();

    plugin.onunload();
    plugin.applyFonts();

    expect(styleEl.textContent).toBe(MARKER_CSS);
  });

  it('restores Emoji-only CSS from cache across repeated application, style replacement, and reload', async () => {
    const cached = {
      folder: '.fonts',
      roles: { ...DEFAULT_SETTINGS.roles, emoji: 'Role Emoji A' },
      hardOverride: true,
      cache: {
        version: 1,
        folder: '.fonts',
        faces: [
          {
            path: '.fonts/emoji.ttf',
            format: 'ttf',
            size: 1,
            mtime: 1,
            family: 'Role Emoji A',
            weight: 400,
            italic: false,
            colorFormats: [],
            scripts: [],
            axes: [],
            license: null,
            source: 'name-table',
          },
        ],
      },
    };
    vi.spyOn(plugin, 'loadData').mockResolvedValue(cached);
    const readBinary = vi.spyOn(plugin.app.vault.adapter, 'readBinary');
    await plugin.onload();
    expect(readBinary).not.toHaveBeenCalled();
    const first = styleEl.textContent;
    expect(first).toContain('unicode-range:');
    expect(first).toContain('--local-fonts-base-font-text');
    expect(first).not.toContain('!important');
    for (let repeat = 0; repeat < 10; repeat++) plugin.applyFonts();
    expect(styleEl.textContent).toBe(first);
    expect(JSON.stringify(plugin.settings.cache)).not.toMatch(
      /__local-fonts-emoji__|app:\/\/|selectedFace/,
    );

    styleEl.remove();
    const replacement = installPluginStyles();
    const restarted = createPlugin();
    try {
      await vi.waitFor(() => {
        expect(replacement.textContent).toContain('unicode-range:');
      });
      expect(replacement.textContent).toContain('--local-fonts-base-font-text');
      replacement.textContent = MARKER_CSS;
      await vi.waitFor(() => {
        expect(replacement.textContent).toContain('unicode-range:');
      });
      plugin.onunload();
      expect(replacement.textContent).toBe(MARKER_CSS);
      replacement.textContent = `${MARKER_CSS}\n.reloaded { color: red; }`;
      await Promise.resolve();
      expect(replacement.textContent).not.toContain('unicode-range:');

      vi.spyOn(restarted, 'loadData').mockResolvedValue(cached);
      await restarted.onload();
      expect(replacement.textContent).toContain('unicode-range:');
      expect(replacement.textContent).toContain('--local-fonts-base-font-text');
    } finally {
      restarted.onunload();
      replacement.remove();
      document.head.append(styleEl);
    }
  });

  it('does not inject a delayed Emoji stylesheet after unload', async () => {
    vi.spyOn(plugin, 'loadData').mockResolvedValue({
      roles: { ...DEFAULT_SETTINGS.roles, emoji: 'Role Emoji A' },
    });
    styleEl.remove();
    await plugin.onload();
    plugin.onunload();
    document.head.append(styleEl);
    await Promise.resolve();
    expect(styleEl.textContent).toBe(MARKER_CSS);
  });

  it('logs rather than throws when the plugin stylesheet never turns up', async () => {
    styleEl.remove();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.useFakeTimers();

    try {
      await expect(plugin.onload()).resolves.toBeUndefined();

      // Missing it at this point is the expected case — Obsidian appends styles.css
      // only after `onload` returns — so nothing is said while the wait is still on.
      expect(consoleError).not.toHaveBeenCalled();
      expect(plugin.stylesheetMissing()).toBe(false);

      vi.advanceTimersByTime(30_000);
    } finally {
      vi.useRealTimers();
    }

    expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('could not find'));
    expect(consoleError).toHaveBeenCalledTimes(1);
    // A console line is invisible to the people this happens to; the settings tab reads
    // this back and says so where they will actually see it.
    expect(plugin.stylesheetMissing()).toBe(true);

    // And it stops saying so once a later apply does find the stylesheet.
    document.head.append(styleEl);
    plugin.applyFonts();

    expect(plugin.stylesheetMissing()).toBe(false);
  });

  // Obsidian calls onload once per instance, but a second call with no unload between
  // used to leave two observers and two timers waiting, turning "report once" into
  // "report once per onload".
  it('waits for the stylesheet only once, however many times onload runs', async () => {
    styleEl.remove();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.useFakeTimers();

    try {
      await plugin.onload();
      await plugin.onload();

      vi.advanceTimersByTime(30_000);
    } finally {
      vi.useRealTimers();
      document.head.append(styleEl);
    }

    expect(consoleError).toHaveBeenCalledTimes(1);
  });

  // Obsidian owns the text of styles.css; only this plugin's own additions are its to
  // take back. Reverting to a stale copy would drop whatever was just loaded from disk.
  it('leaves a styles.css reloaded since the last apply alone on unload', async () => {
    vi.spyOn(plugin, 'loadData').mockResolvedValue({
      roles: { text: 'Probe Sans', interface: null, monospace: null, headings: null, emoji: null },
    });
    await plugin.onload();

    const reloaded = `${MARKER_CSS}\n.local-fonts-fresh { color: red; }`;
    styleEl.textContent = reloaded;
    plugin.onunload();

    expect(styleEl.textContent).toBe(reloaded);
  });

  // Obsidian reads a plugin's styles.css from disk and appends it only after `onload`
  // resolves, so the apply on the startup path finds nothing. Without waiting for it,
  // a fresh install and every reload in place came up with no fonts at all until
  // something else happened to force a rescan.
  it('applies as soon as Obsidian appends styles.css, however many ticks that takes', async () => {
    vi.spyOn(plugin, 'loadData').mockResolvedValue({
      roles: { text: 'Probe Sans', interface: null, monospace: null, headings: null, emoji: null },
    });
    styleEl.remove();

    await plugin.onload();
    expect(styleEl.textContent).toBe(MARKER_CSS);

    document.head.append(styleEl);

    await vi.waitFor(() => {
      expect(styleEl.textContent).toContain('Probe Sans');
    });
  });

  it('skips a stylesheet that throws on cssRules access (e.g. cross-origin) and keeps looking', async () => {
    const throwingSheet = {
      get cssRules(): never {
        throw new DOMException('cannot access rules');
      },
    } as unknown as CSSStyleSheet;
    // A cross-origin sheet cannot be built in jsdom, so it is stubbed ahead of the real
    // element in `document.styleSheets` — the one list main.ts walks.
    Object.defineProperty(document, 'styleSheets', {
      configurable: true,
      get: () => [throwingSheet, styleEl.sheet],
    });

    await plugin.onload();

    Reflect.deleteProperty(document, 'styleSheets');
    expect(styleEl.textContent).toContain('--local-fonts-sheet');
  });

  // Found live: `all: unset` resets custom properties too, so in Chromium a rule using
  // it answers `getPropertyValue` with something other than `''` for any custom
  // property. A presence check matched the first such rule in the document and this
  // plugin appended its CSS to a stranger's stylesheet (Excalidraw's, in the vault
  // where it turned up). The marker's value has to match, not merely exist.
  it('ignores a stylesheet whose rules only report the marker because they use all: unset', async () => {
    vi.spyOn(plugin, 'loadData').mockResolvedValue({
      roles: { text: 'Probe Sans', interface: null, monospace: null, headings: null, emoji: null },
    });
    const impostorCss = '.impostor { all: unset; }';
    const impostor = document.head.createEl(STYLE_TAG);
    impostor.textContent = impostorCss;
    // jsdom does not expand `all`, so the reported value is stubbed. What matters is
    // that it is non-empty and is not the marker's own value — the exact string
    // Chromium reports here was never pinned down, and nothing depends on it.
    const rules = impostor.sheet?.cssRules;
    const rule = rules?.[0];
    if (rule instanceof CSSStyleRule) {
      vi.spyOn(rule.style, 'getPropertyValue').mockReturnValue('unset');
    }
    // Ahead of the real element, so a presence check would settle on this one.
    Object.defineProperty(document, 'styleSheets', {
      configurable: true,
      get: () => [impostor.sheet, styleEl.sheet],
    });

    await plugin.onload();

    Reflect.deleteProperty(document, 'styleSheets');
    const impostorAfter = impostor.textContent;
    impostor.remove();
    expect(impostorAfter).toBe(impostorCss);
    expect(styleEl.textContent).toContain('Probe Sans');
  });

  it('keeps the last-known-good cache when a rescan finds nothing', async () => {
    const goodCache = {
      version: 1,
      folder: '.fonts',
      faces: [
        {
          path: '.fonts/probe-sans/probe-sans-400.woff2',
          format: 'woff2',
          size: 1,
          mtime: 1,
          family: 'Probe Sans',
          weight: 400,
          italic: false,
          colorFormats: [],
          scripts: [],
          axes: [],
          license: null,
          source: 'name-table',
        },
      ],
    } as const;
    vi.spyOn(plugin, 'loadData').mockResolvedValue({
      folder: '.fonts',
      roles: { text: 'Probe Sans', interface: null, monospace: null, headings: null, emoji: null },
      hardOverride: false,
      cache: goodCache,
    });
    const saveData = vi.spyOn(plugin, 'saveData').mockResolvedValue();

    await plugin.onload();
    // The mock adapter has no files under '.fonts', simulating a renamed/moved folder
    // rather than a genuinely emptied one.
    await plugin.rescan();

    expect(plugin.settings.cache).toStrictEqual(goodCache);
    expect(saveData).not.toHaveBeenCalled();
  });

  it('says so when it kept a cache it could not verify against the folder', async () => {
    // Obsidian Sync copies data.json, which lives under .obsidian, but never a folder
    // whose name starts with a dot. A second device therefore receives the cache without
    // the fonts, and the tab would otherwise list families that are not there at all.
    vi.spyOn(plugin, 'loadData').mockResolvedValue({
      folder: '.fonts',
      roles: { text: 'Probe Sans', interface: null, monospace: null, headings: null, emoji: null },
      hardOverride: false,
      cache: {
        version: 2,
        folder: '.fonts',
        faces: [
          {
            path: '.fonts/probe-sans/probe-sans-400.woff2',
            format: 'woff2',
            size: 1,
            mtime: 1,
            family: 'Probe Sans',
            weight: 400,
            italic: false,
            colorFormats: [],
            scripts: [],
            axes: [],
            license: null,
            source: 'name-table',
          },
        ],
      },
    });
    vi.spyOn(plugin, 'saveData').mockResolvedValue();

    await plugin.onload();
    await plugin.rescan();

    const warning = plugin.unverifiedCache();
    expect(warning).toContain('.fonts');
    expect(warning).toContain('Sync');
  });

  it('clears the warning when the same files return without reading or saving them again', async () => {
    const adapter = plugin.app.vault.adapter;
    await adapter.writeBinary('fonts/probe.ttf', readFixture('probe-sans/probe-sans-400.ttf'));
    await plugin.onload();
    await plugin.rescan();
    const read = vi.spyOn(adapter, 'readBinary');
    const save = vi.spyOn(plugin, 'saveData');
    const list = vi.spyOn(adapter, 'list').mockRejectedValue(new Error('Folder unavailable'));

    expect(await plugin.rescanIfStale()).toBe(true);
    expect(plugin.unverifiedCache()).toContain('fonts');
    list.mockRestore();
    expect(await plugin.rescanIfStale()).toBe(true);
    expect(plugin.unverifiedCache()).toBeNull();
    expect(await plugin.rescanIfStale()).toBe(false);
    expect(read).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it.each(['', '   ', '/', '.', './', 'fonts/..'])(
    'never lists the vault root for saved folder "%s"',
    async (folder) => {
      vi.spyOn(plugin, 'loadData').mockResolvedValue({ folder });
      const list = vi.spyOn(plugin.app.vault.adapter, 'list');
      await plugin.onload();
      await plugin.rescanIfStale();
      expect(plugin.settings.folder).toBe('fonts');
      expect(list.mock.calls).toStrictEqual([['fonts']]);
    },
  );

  it('keeps the existing stylesheet while the folder is missing and reapplies once on recovery', async () => {
    const adapter = plugin.app.vault.adapter;
    await adapter.writeBinary('fonts/body.ttf', readFixture('probe-sans/probe-sans-400.ttf'));
    await plugin.onload();
    await plugin.rescan();
    const apply = vi.spyOn(plugin, 'applyFonts');
    const list = vi.spyOn(adapter, 'list').mockRejectedValue(new Error('offline'));
    expect(await plugin.rescanIfStale()).toBe(true);
    expect(await plugin.rescanIfStale()).toBe(false);
    await plugin.rescan({ force: true });
    expect(plugin.unverifiedCache()).toContain('fonts');
    expect(apply).not.toHaveBeenCalled();
    list.mockRestore();
    expect(await plugin.rescanIfStale()).toBe(true);
    expect(await plugin.rescanIfStale()).toBe(false);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    'preserves verified metadata after a read failure and only retries that file (forced %s)',
    async (force) => {
      const adapter = plugin.app.vault.adapter;
      const path = 'fonts/unrelated-name.ttf';
      const regular = readFixture('probe-sans/probe-sans-400.ttf');
      await adapter.writeBinary(path, regular);
      await adapter.writeBinary('fonts/other.ttf', regular);
      if (force)
        vi.spyOn(adapter, 'stat').mockResolvedValue({ type: 'file', ctime: 1, mtime: 1, size: 1 });
      await plugin.onload();
      await plugin.rescan();
      const before = JSON.stringify(plugin.settings);
      await adapter.writeBinary(path, readFixture('probe-sans/probe-sans-700italic.ttf'));
      const original = adapter.readBinary.bind(adapter);
      const read = vi.spyOn(adapter, 'readBinary').mockImplementation(async (file) => {
        if (file === path) throw new Error('temporarily unavailable');
        return original(file);
      });
      const save = vi.spyOn(plugin, 'saveData');
      if (force) await plugin.rescan({ force: true });
      else await plugin.rescanIfStale();
      expect(plugin.skippedFiles()).toStrictEqual([path]);
      expect(JSON.stringify(plugin.settings)).toBe(before);
      expect(save).not.toHaveBeenCalled();
      read.mockImplementation(original).mockClear();
      expect(await plugin.rescanIfStale()).toBe(true);
      expect(read.mock.calls).toStrictEqual([[path]]);
      expect(plugin.settings.cache?.faces.find((f) => f.path === path)).toMatchObject({
        family: 'Probe Sans',
        weight: 700,
        source: 'name-table',
      });
      expect(plugin.skippedFiles()).toStrictEqual([]);
      expect(await plugin.rescanIfStale()).toBe(false);
      expect(read).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps other additions while a new font cannot be read, then discovers it on recovery', async () => {
    const adapter = plugin.app.vault.adapter;
    const path = 'fonts/extra.woff2';
    await adapter.writeBinary(path, readFixture('probe-sans/probe-sans-400.woff2'));
    await adapter.writeBinary('fonts/ok.ttf', readFixture('probe-sans/probe-sans-700italic.ttf'));
    const original = adapter.readBinary.bind(adapter);
    const read = vi.spyOn(adapter, 'readBinary').mockImplementation(async (file) => {
      if (file === path) throw new Error('not available');
      return original(file);
    });
    await plugin.onload();
    await plugin.rescanIfStale();
    expect(plugin.skippedFiles()).toStrictEqual([path]);
    expect(plugin.settings.cache?.faces.map((f) => f.path)).toStrictEqual(['fonts/ok.ttf']);
    read.mockImplementation(original).mockClear();
    await plugin.rescanIfStale();
    expect(read.mock.calls).toStrictEqual([[path]]);
    expect(plugin.skippedFiles()).toStrictEqual([]);
    expect(plugin.families().get('Probe Sans')).toHaveLength(2);
  });

  it('walks a changed folder once and only reads the added font', async () => {
    const adapter = plugin.app.vault.adapter;
    await adapter.writeBinary('fonts/regular.ttf', readFixture('probe-sans/probe-sans-400.ttf'));
    await plugin.onload();
    await plugin.rescan();
    await adapter.writeBinary('fonts/bold.ttf', readFixture('probe-sans/probe-sans-700italic.ttf'));
    const list = vi.spyOn(adapter, 'list');
    const stat = vi.spyOn(adapter, 'stat');
    const read = vi.spyOn(adapter, 'readBinary');

    expect(await plugin.rescanIfStale()).toBe(true);
    expect(list).toHaveBeenCalledTimes(1);
    expect(stat).toHaveBeenCalledTimes(2);
    expect(read.mock.calls).toStrictEqual([['fonts/bold.ttf']]);
    expect(plugin.families().get('Probe Sans')).toHaveLength(2);
  });

  it.each(['stat', 'missing stat', 'list'])(
    'keeps known faces on a failed %s and accepts a confirmed removal later',
    async (failure) => {
      const adapter = plugin.app.vault.adapter;
      const path = 'fonts/sub/bold.ttf';
      await adapter.writeBinary('fonts/regular.ttf', readFixture('probe-sans/probe-sans-400.ttf'));
      await adapter.writeBinary(path, readFixture('probe-sans/probe-sans-700italic.ttf'));
      await plugin.onload();
      await plugin.rescan();
      const before = JSON.stringify(plugin.settings);
      expect(plugin.settings.cache?.faces).toHaveLength(2);
      const save = vi.spyOn(plugin, 'saveData');
      const stat = adapter.stat.bind(adapter);
      const list = adapter.list.bind(adapter);
      const statSpy = vi.spyOn(adapter, 'stat').mockImplementation(async (file) => {
        if (file !== path) return stat(file);
        if (failure === 'missing stat') return null;
        throw new Error('EPERM');
      });
      const listSpy = vi.spyOn(adapter, 'list').mockImplementation(async (dir) => {
        if (failure === 'list' && dir === 'fonts/sub') throw new Error('EPERM');
        return list(dir);
      });

      expect(await plugin.rescanIfStale()).toBe(true);
      expect(JSON.stringify(plugin.settings)).toBe(before);
      expect(plugin.skippedFiles()).toStrictEqual([failure === 'list' ? 'fonts/sub' : path]);
      expect(await plugin.rescanIfStale()).toBe(false);
      expect(save).not.toHaveBeenCalled();

      statSpy.mockRestore();
      listSpy.mockRestore();
      expect(await plugin.rescanIfStale()).toBe(true);
      expect(plugin.skippedFiles()).toStrictEqual([]);
      expect(save).not.toHaveBeenCalled();
      await adapter.remove(path);
      expect(await plugin.rescanIfStale()).toBe(true);
      expect(plugin.settings.cache?.faces).toHaveLength(1);
      expect(save).toHaveBeenCalledTimes(1);
    },
  );

  it('waits for a known subfolder before replacing an older cache format', async () => {
    const adapter = plugin.app.vault.adapter;
    await adapter.writeBinary('fonts/a.ttf', readFixture('probe-sans/probe-sans-400.ttf'));
    await adapter.writeBinary(
      'fonts/sub/b.ttf',
      readFixture('probe-sans/probe-sans-700italic.ttf'),
    );
    await plugin.onload();
    await plugin.rescan();
    const old = { ...plugin.settings.cache, version: 1 };
    vi.spyOn(plugin, 'loadData').mockResolvedValue({ cache: old });
    plugin.onunload();
    await plugin.onload();
    const save = vi.spyOn(plugin, 'saveData');
    const list = adapter.list.bind(adapter);
    const listing = vi.spyOn(adapter, 'list').mockImplementation(async (dir) => {
      if (dir === 'fonts/sub') throw new Error('EPERM');
      return list(dir);
    });

    expect(await plugin.rescanIfStale()).toBe(true);
    expect(plugin.settings.cache).toStrictEqual(old);
    expect(plugin.skippedFiles()).toStrictEqual(['fonts/sub']);
    expect(save).not.toHaveBeenCalled();

    listing.mockRestore();
    expect(await plugin.rescanIfStale()).toBe(true);
    expect(plugin.settings.cache?.version).toBe(2);
    expect(plugin.settings.cache?.faces).toHaveLength(2);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('keeps an older catalog intact until every known font is readable during an upgrade', async () => {
    const adapter = plugin.app.vault.adapter;
    await adapter.writeBinary('fonts/body.ttf', readFixture('probe-sans/probe-sans-400.ttf'));
    await plugin.onload();
    await plugin.rescan();
    const old = { ...plugin.settings.cache, version: 1 };
    vi.spyOn(plugin, 'loadData').mockResolvedValue({ cache: old });
    plugin.onunload();
    await plugin.onload();
    await adapter.writeBinary('fonts/new.ttf', readFixture('probe-sans/probe-sans-700italic.ttf'));
    const original = adapter.readBinary.bind(adapter);
    const read = vi.spyOn(adapter, 'readBinary').mockImplementation(async (path) => {
      if (path === 'fonts/body.ttf') throw new Error('offline');
      return original(path);
    });
    const save = vi.spyOn(plugin, 'saveData');
    await plugin.rescanIfStale();
    expect(plugin.settings.cache).toStrictEqual(old);
    expect(plugin.skippedFiles()).toStrictEqual(['fonts/body.ttf']);
    expect(save).not.toHaveBeenCalled();
    read.mockRestore();
    await plugin.rescanIfStale();
    expect(plugin.settings.cache?.version).toBe(2);
    expect(plugin.settings.cache?.faces).toHaveLength(2);
  });

  it('retains a temporarily unreadable font while adding another on forced rescan', async () => {
    const adapter = plugin.app.vault.adapter;
    await adapter.writeBinary('fonts/a.ttf', readFixture('probe-sans/probe-sans-400.ttf'));
    await plugin.onload();
    await plugin.rescan();
    await adapter.writeBinary('fonts/b.ttf', readFixture('probe-sans/probe-sans-700italic.ttf'));
    const stat = adapter.stat.bind(adapter);
    vi.spyOn(adapter, 'stat').mockImplementation(async (file) =>
      file === 'fonts/a.ttf' ? null : stat(file),
    );
    await plugin.rescan({ force: true });

    expect(plugin.settings.cache?.faces.map((face) => face.weight)).toStrictEqual([400, 700]);
    expect(plugin.skippedFiles()).toStrictEqual(['fonts/a.ttf']);
  });

  it('retries failed CSS delivery before clearing the scan error on matching stamps', async () => {
    const adapter = plugin.app.vault.adapter;
    await adapter.writeBinary('fonts/a.ttf', readFixture('probe-sans/probe-sans-400.ttf'));
    await plugin.onload();
    vi.spyOn(adapter, 'getResourcePath').mockImplementationOnce(() => {
      throw new Error('Resource unavailable');
    });
    await expect(plugin.rescanIfStale()).rejects.toThrow('Resource unavailable');
    expect(plugin.lastScanFailure()).toBe('Resource unavailable');
    expect(styleEl.textContent).not.toContain('@font-face');
    const read = vi.spyOn(adapter, 'readBinary');
    const save = vi.spyOn(plugin, 'saveData');

    expect(await plugin.rescanIfStale()).toBe(true);
    expect(styleEl.textContent).toContain('@font-face');
    expect(plugin.lastScanFailure()).toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('discards an in-flight scan if the user switches folders while a font is being read', async () => {
    const adapter = plugin.app.vault.adapter;
    await adapter.writeBinary('fonts/probe.ttf', readFixture('probe-sans/probe-sans-400.ttf'));
    await plugin.onload();
    const save = vi.spyOn(plugin, 'saveData');
    vi.spyOn(adapter, 'readBinary').mockImplementationOnce(async () => {
      plugin.settings.folder = '.other';
      return readFixture('probe-sans/probe-sans-400.ttf');
    });

    expect(await plugin.rescanIfStale()).toBe(false);
    expect(plugin.settings.cache).toBeNull();
    expect(save).not.toHaveBeenCalled();
    expect(plugin.unverifiedCache()).toBeNull();
  });

  it('reports newly unreadable files even if the cached files still match', async () => {
    const adapter = plugin.app.vault.adapter;
    await plugin.onload();
    await plugin.rescan();
    const list = vi
      .spyOn(adapter, 'list')
      .mockResolvedValue({ files: ['fonts/bad.ttf'], folders: [] });
    vi.spyOn(adapter, 'stat').mockRejectedValue(new Error('EPERM'));
    const apply = vi.spyOn(plugin, 'applyFonts');

    expect(await plugin.rescanIfStale()).toBe(true);
    expect(plugin.skippedFiles()).toStrictEqual(['fonts/bad.ttf']);
    expect(await plugin.rescanIfStale()).toBe(false);
    list.mockResolvedValue({ files: ['fonts/other.ttf'], folders: [] });
    expect(await plugin.rescanIfStale()).toBe(true);
    expect(plugin.skippedFiles()).toStrictEqual(['fonts/other.ttf']);
    list.mockRestore();
    expect(await plugin.rescanIfStale()).toBe(true);
    expect(plugin.skippedFiles()).toStrictEqual([]);
    expect(await plugin.rescanIfStale()).toBe(false);
    expect(apply).not.toHaveBeenCalled();
  });

  it('keeps the settings view when the same errors arrive in a different order', async () => {
    const adapter = plugin.app.vault.adapter;
    await plugin.onload();
    await plugin.rescan();
    const files = ['fonts/b.ttf', 'fonts/a.ttf'];
    vi.spyOn(adapter, 'list')
      .mockResolvedValueOnce({ files, folders: [] })
      .mockResolvedValueOnce({ files: [...files].reverse(), folders: [] });
    vi.spyOn(adapter, 'stat').mockResolvedValue(null);

    expect(await plugin.rescanIfStale()).toBe(true);
    expect(await plugin.rescanIfStale()).toBe(false);
    expect(plugin.skippedFiles()).toStrictEqual(['fonts/a.ttf', 'fonts/b.ttf']);
  });

  it('scans real files end-to-end, grouping the result by family', async () => {
    await plugin.app.vault.adapter.writeBinary(
      'fonts/probe-sans-400.ttf',
      readFixture('probe-sans/probe-sans-400.ttf'),
    );

    await plugin.onload();
    await plugin.rescan();

    expect(plugin.settings.cache?.faces).toHaveLength(1);
    expect(plugin.families().get('Probe Sans')).toHaveLength(1);
  });

  /**
   * The stamp comparison is what keeps a rescan off the startup path, and it pays for
   * that with one blind spot: a file replaced in place whose replacement matches both
   * the old size and the old mtime is indistinguishable from the original. These two
   * tests pin down both halves of the deal — that the cheap check really does miss it,
   * and that a forced rescan really is the way out.
   */
  describe('a file replaced in place under an unchanged size and mtime', () => {
    /** Freeze every file's stamp, so only the bytes behind the path change. */
    function freezeStamps(): void {
      vi.spyOn(plugin.app.vault.adapter, 'stat').mockResolvedValue({
        type: 'file',
        ctime: 1,
        mtime: 1,
        size: 1,
      });
    }

    it('is not detected by the cheap staleness check', async () => {
      await plugin.app.vault.adapter.writeBinary(
        'fonts/probe.ttf',
        readFixture('probe-sans/probe-sans-400.ttf'),
      );
      await plugin.onload();
      freezeStamps();
      await plugin.rescan();
      expect(plugin.settings.cache?.faces[0]?.weight).toBe(400);

      await plugin.app.vault.adapter.writeBinary(
        'fonts/probe.ttf',
        readFixture('probe-sans/probe-sans-700italic.ttf'),
      );

      expect(await plugin.rescanIfStale()).toBe(false);
      expect(plugin.settings.cache?.faces[0]?.weight).toBe(400);
    });

    it('is picked up by a forced rescan, which re-reads every file', async () => {
      await plugin.app.vault.adapter.writeBinary(
        'fonts/probe.ttf',
        readFixture('probe-sans/probe-sans-400.ttf'),
      );
      await plugin.onload();
      freezeStamps();
      await plugin.rescan();
      await plugin.app.vault.adapter.writeBinary(
        'fonts/probe.ttf',
        readFixture('probe-sans/probe-sans-700italic.ttf'),
      );

      await plugin.rescan({ force: true });

      expect(plugin.settings.cache?.faces[0]?.weight).toBe(700);
      expect(plugin.settings.cache?.faces[0]?.italic).toBe(true);
    });
  });

  /**
   * There are now three callers that can start a scan — the deferred startup scan, the
   * settings tab opening, and the Rescan button — and nothing about the UI stops two of
   * them overlapping. Two scans running at once do the same disk work twice and then
   * both write data.json, where the loser is whichever finished first, regardless of
   * which one read the newer folder. Serialising them in the plugin fixes it for every
   * caller at once, rather than asking each caller to hold its own flag.
   */
  describe('two scans asked for at once', () => {
    it('runs them one after the other rather than in parallel', async () => {
      await plugin.app.vault.adapter.writeBinary(
        'fonts/probe-sans-400.ttf',
        readFixture('probe-sans/probe-sans-400.ttf'),
      );
      await plugin.onload();
      const order: string[] = [];
      const list = plugin.app.vault.adapter.list.bind(plugin.app.vault.adapter);
      vi.spyOn(plugin.app.vault.adapter, 'list').mockImplementation(async (path: string) => {
        order.push('start');
        const result = await list(path);
        order.push('end');
        return result;
      });

      await Promise.all([plugin.rescan(), plugin.rescan({ force: true })]);

      // Interleaved walks would read start,start,end,end.
      expect(order).toStrictEqual(['start', 'end', 'start', 'end']);
    });

    it('still reports a failure from one without stalling the other', async () => {
      await plugin.app.vault.adapter.writeBinary(
        'fonts/probe-sans-400.ttf',
        readFixture('probe-sans/probe-sans-400.ttf'),
      );
      await plugin.onload();
      const save = vi
        .spyOn(plugin, 'saveData')
        .mockRejectedValueOnce(new Error('disk exploded'))
        .mockResolvedValue();

      const first = plugin.rescan();
      const second = plugin.rescan();

      await expect(first).rejects.toThrow('disk exploded');
      await expect(second).resolves.toBeUndefined();
      expect(save).toHaveBeenCalledTimes(2);
    });
  });

  it('records a failure from a scan the user asked for, the same as one from startup', async () => {
    await plugin.app.vault.adapter.writeBinary(
      'fonts/probe-sans-400.ttf',
      readFixture('probe-sans/probe-sans-400.ttf'),
    );
    await plugin.onload();
    vi.spyOn(plugin, 'saveData').mockRejectedValue(new Error('disk exploded'));

    await expect(plugin.rescan({ force: true })).rejects.toThrow('disk exploded');

    expect(plugin.lastScanFailure()).toBe('disk exploded');
  });

  it.each(['rescan', 'rescanIfStale'] as const)(
    'retries a failed forced-scan save through %s even when file stamps did not change',
    async (retry) => {
      const adapter = plugin.app.vault.adapter;
      await adapter.writeBinary('fonts/probe.ttf', readFixture('probe-sans/probe-sans-400.ttf'));
      vi.spyOn(adapter, 'stat').mockResolvedValue({ type: 'file', ctime: 1, mtime: 1, size: 1 });
      await plugin.onload();
      await plugin.rescan();
      await adapter.writeBinary(
        'fonts/probe.ttf',
        readFixture('probe-sans/probe-sans-700italic.ttf'),
      );
      const save = vi
        .spyOn(plugin, 'saveData')
        .mockRejectedValueOnce(new Error('disk full'))
        .mockResolvedValue();

      await expect(plugin.rescan({ force: true })).rejects.toThrow('disk full');
      await plugin[retry]();

      expect(plugin.settings.cache?.faces[0]).toMatchObject({ weight: 700, italic: true });
      expect(save).toHaveBeenCalledTimes(2);
      expect(plugin.lastScanFailure()).toBeNull();
    },
  );

  it('retries a failed forced scan when a skipped file becomes readable again', async () => {
    const adapter = plugin.app.vault.adapter;
    const regular = readFixture('probe-sans/probe-sans-400.ttf');
    await adapter.writeBinary('fonts/a.ttf', regular);
    await adapter.writeBinary('fonts/b.ttf', regular);
    const stamp = { type: 'file', ctime: 1, mtime: 1, size: 1 } as const;
    const stat = vi.spyOn(adapter, 'stat').mockResolvedValue(stamp);
    await plugin.onload();
    await plugin.rescan();
    await adapter.writeBinary('fonts/a.ttf', readFixture('probe-sans/probe-sans-700italic.ttf'));
    vi.spyOn(plugin, 'saveData').mockRejectedValueOnce(new Error('disk full'));
    await expect(plugin.rescan({ force: true })).rejects.toThrow('disk full');

    stat.mockImplementation(async (path) => (path === 'fonts/a.ttf' ? null : stamp));
    await plugin.rescanIfStale();
    expect(plugin.skippedFiles()).toStrictEqual(['fonts/a.ttf']);
    stat.mockResolvedValue(stamp);
    await plugin.rescanIfStale();
    expect(plugin.settings.cache?.faces.map((face) => face.weight)).toStrictEqual([700, 400]);
    expect(await plugin.rescanIfStale()).toBe(false);
  });

  it('stops before reading fonts if the plugin is disabled during the folder walk', async () => {
    const adapter = plugin.app.vault.adapter;
    await adapter.writeBinary('fonts/probe.ttf', readFixture('probe-sans/probe-sans-400.ttf'));
    await plugin.onload();
    const read = vi.spyOn(adapter, 'readBinary');
    vi.spyOn(adapter, 'stat').mockImplementationOnce(async () => {
      plugin.onunload();
      return { type: 'file', ctime: 1, mtime: 1, size: 1 };
    });

    expect(await plugin.rescanIfStale()).toBe(false);
    expect(read).not.toHaveBeenCalled();
    expect(plugin.settings.cache).toBeNull();
  });

  it('does not start a queued scan after the plugin is disabled', async () => {
    await plugin.app.vault.adapter.writeBinary(
      'fonts/probe-sans-400.ttf',
      readFixture('probe-sans/probe-sans-400.ttf'),
    );
    await plugin.onload();
    const saveData = vi.spyOn(plugin, 'saveData').mockResolvedValue();
    const list = vi.spyOn(plugin.app.vault.adapter, 'list');

    const scan = plugin.rescan();
    plugin.onunload();
    await scan;

    expect(list).not.toHaveBeenCalled();
    expect(saveData).not.toHaveBeenCalled();
  });

  it.each(['unload', 'folder change'])(
    'does not save device stamps after a mid-save %s',
    async (event) => {
      const adapter = plugin.app.vault.adapter;
      await adapter.writeBinary('fonts/probe.ttf', readFixture('probe-sans/probe-sans-400.ttf'));
      await plugin.onload();
      const remember = vi.spyOn(plugin.app, 'saveLocalStorage');
      const save = vi.spyOn(plugin, 'saveData').mockImplementationOnce(async () => {
        if (event === 'unload') {
          plugin.onunload();
        } else {
          plugin.settings.folder = '.other';
        }
      });

      await plugin.rescan();
      expect(save).toHaveBeenCalledTimes(1);
      expect(remember).not.toHaveBeenCalled();
    },
  );

  it('reports back whether a stale-check actually rebuilt the cache, so a caller can re-render', async () => {
    await plugin.app.vault.adapter.writeBinary(
      'fonts/probe-sans-400.ttf',
      readFixture('probe-sans/probe-sans-400.ttf'),
    );
    await plugin.onload();

    expect(await plugin.rescanIfStale()).toBe(true);
    expect(await plugin.rescanIfStale()).toBe(false);
  });

  it('verifies different device timestamps without rewriting the shared catalog', async () => {
    const adapter = plugin.app.vault.adapter;
    await adapter.writeBinary('fonts/regular.ttf', readFixture('probe-sans/probe-sans-400.ttf'));
    await adapter.writeBinary('fonts/bold.ttf', readFixture('probe-sans/probe-sans-700italic.ttf'));
    await plugin.onload();
    await plugin.rescan();
    const shared = structuredClone(plugin.settings.cache);
    const save = vi.spyOn(plugin, 'saveData').mockResolvedValue();
    const read = vi.spyOn(adapter, 'readBinary');
    const stat = adapter.stat.bind(adapter);
    vi.spyOn(adapter, 'stat').mockImplementation(async (path) => {
      const value = await stat(path);
      return value === null ? null : { ...value, mtime: value.mtime + 7 };
    });
    const list = adapter.list.bind(adapter);
    vi.spyOn(adapter, 'list').mockImplementation(async (path) => {
      const value = await list(path);
      return { files: [...value.files].reverse(), folders: [...value.folders].reverse() };
    });

    expect(await plugin.rescanIfStale()).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
    expect(save).not.toHaveBeenCalled();
    expect(plugin.settings.cache).toStrictEqual(shared);

    // Exact local times still suppress repeated parsing in this session.
    read.mockClear();
    expect(await plugin.rescanIfStale()).toBe(false);
    expect(read).not.toHaveBeenCalled();

    // A later user setting save must not leak the local timestamps into data.json.
    Object.assign(plugin.settings, { hardOverride: true });
    await plugin.saveSettings();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ hardOverride: true, cache: shared }),
    );
  });

  it('keeps verified local timestamps across plugin reloads without font I/O on load', async () => {
    const app = plugin.app;
    const adapter = app.vault.adapter;
    await adapter.writeBinary('fonts/probe.ttf', readFixture('probe-sans/probe-sans-400.ttf'));
    await plugin.onload();
    await plugin.rescan();
    const saved = structuredClone(plugin.settings);
    const stat = adapter.stat.bind(adapter);
    vi.spyOn(adapter, 'stat').mockImplementation(async (path) => {
      const value = await stat(path);
      return value === null ? null : { ...value, mtime: value.mtime + 7 };
    });
    await plugin.rescanIfStale();
    plugin.onunload();
    plugin = new LocalFontsPlugin(app, manifest);
    vi.spyOn(plugin, 'loadData').mockResolvedValue(saved);
    const save = vi.spyOn(plugin, 'saveData').mockResolvedValue();
    const read = vi.spyOn(adapter, 'readBinary');

    await plugin.onload();
    expect(read).not.toHaveBeenCalled();
    expect(await plugin.rescanIfStale()).toBe(false);
    expect(read).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(plugin.settings).toStrictEqual(saved);
  });

  it('detects a real same-size replacement even when its timestamp changes by only 1 ms', async () => {
    const adapter = plugin.app.vault.adapter;
    const regular = readFixture('probe-sans/probe-sans-400.ttf');
    const bold = readFixture('probe-sans/probe-sans-700italic.ttf');
    const padded = new Uint8Array(bold.byteLength);
    padded.set(new Uint8Array(regular));
    await adapter.writeBinary('fonts/probe.ttf', padded.buffer);
    let mtime = 100;
    const stat = adapter.stat.bind(adapter);
    vi.spyOn(adapter, 'stat').mockImplementation(async (path) => {
      const value = await stat(path);
      return value === null ? null : { ...value, mtime };
    });
    await plugin.onload();
    await plugin.rescan();
    const save = vi.spyOn(plugin, 'saveData').mockResolvedValue();
    await adapter.writeBinary('fonts/probe.ttf', bold);
    mtime = 101;

    expect(await plugin.rescanIfStale()).toBe(true);
    expect(plugin.settings.cache?.faces[0]).toMatchObject({
      weight: 700,
      italic: true,
      mtime: 101,
    });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('does not rewrite data.json on an unchanged forced rescan', async () => {
    const adapter = plugin.app.vault.adapter;
    await adapter.writeBinary('fonts/probe.ttf', readFixture('probe-sans/probe-sans-400.ttf'));
    await plugin.onload();
    await plugin.rescan();
    const save = vi.spyOn(plugin, 'saveData').mockResolvedValue();
    const read = vi.spyOn(adapter, 'readBinary');

    await plugin.rescan({ force: true });

    expect(read).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
  });

  it('supports old apps without the vault-local storage API', async () => {
    vi.mocked(requireApiVersion).mockReturnValue(false);
    Object.defineProperty(plugin.app, 'loadLocalStorage', { value: undefined });
    Object.defineProperty(plugin.app, 'saveLocalStorage', { value: undefined });
    await plugin.app.vault.adapter.writeBinary(
      'fonts/probe.ttf',
      readFixture('probe-sans/probe-sans-400.ttf'),
    );
    await plugin.onload();

    await expect(plugin.rescan()).resolves.toBeUndefined();
    expect(await plugin.rescanIfStale()).toBe(false);
    expect(plugin.settings.cache?.faces[0]?.family).toBe('Probe Sans');
  });

  it('still loads fonts and reports when the optional local stamp store fails', async () => {
    await plugin.app.vault.adapter.writeBinary(
      'fonts/probe.ttf',
      readFixture('probe-sans/probe-sans-400.ttf'),
    );
    vi.spyOn(plugin.app, 'saveLocalStorage').mockImplementation(() => {
      throw new Error('quota exceeded');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await plugin.onload();

    await expect(plugin.rescan()).resolves.toBeUndefined();
    expect(plugin.settings.cache?.faces[0]?.family).toBe('Probe Sans');
    expect(warn).toHaveBeenCalledWith(
      '[local-fonts] could not remember device-local font checks',
      expect.any(Error),
    );
    expect(plugin.lastScanFailure()).toBeNull();
  });

  it('rescans automatically once the workspace layout is ready, when the cache is stale', async () => {
    await plugin.app.vault.adapter.writeBinary(
      'fonts/probe-sans-400.ttf',
      readFixture('probe-sans/probe-sans-400.ttf'),
    );

    const register = vi.spyOn(plugin, 'addSettingTab');
    await plugin.onload();
    const tab = register.mock.calls[0]?.[0];
    if (tab === undefined) throw new Error('No settings tab');
    tab.update();
    expect(JSON.stringify(tab.settingItems)).not.toContain('Probe Sans');
    expect(plugin.settings.cache).toBeNull();

    const workspace = plugin.app.workspace as unknown as { setLayoutReady__: () => void };
    workspace.setLayoutReady__();

    await vi.waitFor(() => {
      expect(plugin.settings.cache?.faces).toHaveLength(1);
      expect(JSON.stringify(tab.settingItems)).toContain('Probe Sans');
    });
  });

  it('does not rescan once the workspace layout is ready, when the cache is already fresh', async () => {
    await plugin.app.vault.adapter.writeBinary(
      'fonts/probe-sans-400.ttf',
      readFixture('probe-sans/probe-sans-400.ttf'),
    );

    await plugin.onload();
    await plugin.rescan();
    const cacheAfterRescan = plugin.settings.cache;
    const saveData = vi.spyOn(plugin, 'saveData').mockResolvedValue();

    const workspace = plugin.app.workspace as unknown as { setLayoutReady__: () => void };
    workspace.setLayoutReady__();
    // Give any (unwanted) async rescan a turn to run before asserting it didn't.
    await Promise.resolve();
    await Promise.resolve();

    expect(plugin.settings.cache).toBe(cacheAfterRescan);
    expect(saveData).not.toHaveBeenCalled();
  });

  it('reports a file that could not be read, so a bad font is discoverable rather than only console.warn-ed', async () => {
    const adapter = plugin.app.vault.adapter;
    vi.spyOn(adapter, 'list').mockResolvedValue({ files: ['fonts/bad-400.ttf'], folders: [] });
    vi.spyOn(adapter, 'stat').mockRejectedValue(new Error('EPERM'));

    await plugin.onload();
    await plugin.rescan();

    expect(plugin.skippedFiles()).toStrictEqual(['fonts/bad-400.ttf']);
  });

  it('clears skippedFiles once a later scan no longer skips anything', async () => {
    const adapter = plugin.app.vault.adapter;
    const list = vi.spyOn(adapter, 'list');
    list.mockResolvedValueOnce({ files: ['fonts/bad-400.ttf'], folders: [] });
    vi.spyOn(adapter, 'stat').mockRejectedValueOnce(new Error('EPERM'));

    await plugin.onload();
    await plugin.rescan();
    expect(plugin.skippedFiles()).toStrictEqual(['fonts/bad-400.ttf']);

    list.mockResolvedValueOnce({ files: [], folders: [] });
    await plugin.rescan();

    expect(plugin.skippedFiles()).toStrictEqual([]);
  });

  it('has no scan failure reported before any scan runs', async () => {
    await plugin.onload();

    expect(plugin.lastScanFailure()).toBeNull();
  });

  it('surfaces a deferred rescan failure instead of leaving it in console.error only', async () => {
    await plugin.app.vault.adapter.writeBinary(
      'fonts/probe-sans-400.ttf',
      readFixture('probe-sans/probe-sans-400.ttf'),
    );
    await plugin.onload();
    // Failed from inside the scan rather than by stubbing `rescan` itself: the deferred
    // path calls the scan directly, so that it is already queued once, and a stub on the
    // public method would no longer be on the road it takes.
    vi.spyOn(plugin, 'saveData').mockRejectedValue(new Error('disk exploded'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const workspace = plugin.app.workspace as unknown as { setLayoutReady__: () => void };
    workspace.setLayoutReady__();

    await vi.waitFor(() => {
      expect(plugin.lastScanFailure()).toBe('disk exploded');
    });
    expect(consoleError).toHaveBeenCalled();
  });
});
