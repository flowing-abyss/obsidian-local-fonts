import {
  Platform,
  PluginSettingTab,
  type App,
  type Setting,
  type SettingDefinitionControl,
  type SettingDefinitionItem,
  type SettingGroupItem,
} from 'obsidian';
import { resolveEmojiAlias } from './fonts/css.js';
import { quote } from './fonts/family.js';
import { canRender, OS_ENGINES, SUPPORTED_OSES, type Engine, type OS } from './fonts/platform.js';
import {
  inspectStack,
  loadLocalFont,
  type FontLoadStatus,
  type StackStatus,
} from './fonts/probe.js';
import {
  explainSelection,
  selectFaces,
  type FaceVerdict,
  type SelectionReason,
} from './fonts/select.js';
import { findFontSurfaces } from './fonts/surfaces.js';
import type { FaceRecord, VariableAxis } from './fonts/types.js';
import type LocalFontsPlugin from './main.js';
import { fontFolder, type RoleName } from './settings.js';
import { isHiddenPath } from './utils/hidden-path.js';

const ROLES: ReadonlyArray<readonly [RoleName, string, string]> = [
  ['text', 'Text', 'Body text in notes'],
  ['interface', 'Interface', 'Menus, sidebars and dialogs'],
  ['monospace', 'Monospace', 'Code blocks and inline code'],
  ['headings', 'Headings', 'Levels 1 to 6'],
  [
    'emoji',
    'Emoji',
    'Replaces emoji throughout Obsidian, independently of the other font choices.',
  ],
];

const LOAD_COPY: Record<FontLoadStatus, string> = {
  loaded: 'Local font loaded',
  failed: 'Local font could not be loaded',
  unverified: 'Could not verify this font',
};
const STACK_COPY: Record<StackStatus, string> = {
  first: 'Selected font is first in the checked stack',
  preceded: 'Another font is listed first here',
  absent: 'Selected font is absent from the checked stack',
};

interface CheckedSurface {
  role: Exclude<RoleName, 'emoji'>;
  name: string;
  stack: string;
}

function isCurrentResult(results: HTMLElement): boolean {
  return results.isConnected;
}

async function loadForRole(
  doc: Document,
  input: { selected: readonly FaceRecord[]; role: RoleName; family: string; alias: string | null },
): Promise<FontLoadStatus> {
  const { selected, role, family, alias } = input;
  if (role === 'emoji') {
    return alias === null ? 'unverified' : loadLocalFont(doc, alias, '😀');
  }
  if (!selected.some((face) => face.family === family)) return 'unverified';
  return loadLocalFont(doc, family, 'ABCАБя0123');
}

function renderStacks(
  row: HTMLElement,
  input: {
    surfaces: readonly CheckedSurface[];
    role: RoleName;
    family: string | null;
    alias: string | null;
  },
): void {
  const { surfaces, role, family, alias } = input;
  const matching = surfaces.filter((surface) => role === 'emoji' || surface.role === role);
  if (matching.length === 0) {
    row.createEl('p', { text: 'No matching open surface to check' });
    return;
  }
  if (family === null) {
    row.createEl('p', { text: 'Could not verify this font' });
    return;
  }
  const ignored = role !== 'emoji' && alias !== null ? [alias] : [];
  for (const surface of matching) {
    const status = inspectStack(surface.stack, family, ignored);
    row.createEl('p', { text: `${surface.name}: ${STACK_COPY[status]} (${surface.stack})` });
  }
}

const NONE = '';

const FOLDER_DESC = 'Vault-relative. May be hidden, for example .fonts';

const SYNC_HELP_URL = 'https://obsidian.md/help/sync/settings#Hidden+files+and+folders';

/**
 * The Fonts folder field's description, with a warning appended when the current value
 * lies inside a hidden folder at any depth (see `isHiddenPath`). Obsidian Sync excludes
 * every folder whose name starts with a dot, with no setting to change it, and
 * `.obsidian` is its only exception. This is the one moment a warning can reach someone
 * before they lose fonts to it, rather than after a scan on a second device already came
 * back empty (see `unverifiedCache`).
 */
function folderDescription(folder: string): DocumentFragment {
  return createFragment((frag) => {
    frag.appendText(FOLDER_DESC);
    if (isHiddenPath(folder)) {
      frag.appendText('. ');
      const warning = frag.createDiv({ cls: 'local-fonts-warning' });
      warning.appendText('Obsidian Sync will not sync .folders. ');
      warning.createEl('a', { href: SYNC_HELP_URL, text: 'More info' });
      warning.appendText('.');
    }
  });
}

const OS_LABELS: Record<OS, string> = {
  macos: 'macOS',
  windows: 'Windows',
  linux: 'Linux',
  android: 'Android',
  ios: 'iOS',
};

/**
 * Which OS this device is running, for the diagnostics card's "you are here" marker.
 *
 * `Platform.isMacOS` alone can't tell macOS apart from iOS/iPadOS: Obsidian's own docs
 * say it is also true "on a device that pretends to be one (like iPhones and iPads)".
 * Checking `isIosApp`/`isAndroidApp`/`isWin`/`isLinux` first and falling back to macOS
 * sidesteps that ambiguity entirely.
 */
function currentOS(): OS {
  if (Platform.isIosApp) {
    return 'ios';
  }
  if (Platform.isAndroidApp) {
    return 'android';
  }
  if (Platform.isWin) {
    return 'windows';
  }
  if (Platform.isLinux) {
    return 'linux';
  }
  return 'macos';
}

/** The `getSettingDefinitions()` control key for a role dropdown, namespaced so it can
 *  never collide with `folder` or `hardOverride`. */
function roleControlKey(role: RoleName): string {
  return `role:${role}`;
}

/**
 * The Emoji role is filtered to families with at least one colour-glyph face — only
 * those are plausible emoji fonts. `scripts.includes('emoji')` is not used for this:
 * that probe covers U+2600-26FF (miscellaneous symbols), which ordinary text fonts
 * also cover, so it would let nearly everything through. The other four roles are
 * unfiltered.
 */
function roleOptions(
  role: RoleName,
  desc: string,
  familyNames: readonly string[],
  emojiFamilyNames: readonly string[],
): { options: readonly string[]; desc: string } {
  const isEmoji = role === 'emoji';
  const options = isEmoji ? emojiFamilyNames : familyNames;
  const description =
    isEmoji && emojiFamilyNames.length === 0
      ? 'No colour-emoji font found in the folder — add one with COLR, CBDT, sbix or SVG glyphs to enable this role.'
      : desc;
  return { options, desc: description };
}

export class LocalFontsSettingTab extends PluginSettingTab {
  /**
   * `runCheck` is async (it awaits each family's font load), so a second click before the first run finishes would race
   * it: the second run's `results.empty()` can execute before the first run has
   * finished appending its rows, leaving both runs' rows behind instead of just the
   * second's. Ignoring a click while one is already in flight is simpler and safer
   * than trying to make two concurrent DOM-mutating runs commute.
   */
  private checkInFlight = false;

  /** Suppress duplicate folder checks during a scan or an update of the current view. */
  private refreshInFlight = false;

  /** Set while a user-requested full rescan runs, so a second click cannot start another. */
  private rescanInFlight = false;

  constructor(
    app: App,
    private readonly plugin: LocalFontsPlugin,
  ) {
    super(app, plugin);
  }

  /**
   * Obsidian indexes the definitions at registration and reuses them on every open.
   * Only the per-open hook should check the folder. It is absent from the typings.
   */
  renderTab(...args: unknown[]): unknown {
    this.refreshFromDisk();
    const base = Object.getPrototypeOf(LocalFontsSettingTab.prototype) as {
      renderTab?: (this: LocalFontsSettingTab, ...args: unknown[]) => unknown;
    };
    return base.renderTab?.apply(this, args);
  }

  override getSettingDefinitions(): SettingDefinitionItem[] {
    const families = this.plugin.families();
    const familyNames = this.familyNames(families);
    const emojiFamilyNames = this.emojiFamilyNames(families);

    return [
      {
        type: 'group',
        heading: 'Font source',
        items: [
          {
            name: 'Fonts folder',
            desc: folderDescription(this.plugin.settings.folder),
            render: (setting) => this.renderFolder(setting),
          },
        ],
      },
      {
        type: 'group',
        heading: 'Font assignments',
        items: [
          ...ROLES.map(([role, name, desc]) =>
            this.roleDefinition(role, name, desc, { familyNames, emojiFamilyNames }),
          ),
          {
            name: 'Hard override',
            desc: 'Force fonts onto themes that set font-family directly. Icons are left alone.',
            control: { type: 'toggle', key: 'hardOverride' },
          },
        ],
      },
      { type: 'group', heading: 'Diagnostics', items: this.diagnostics(families) },
    ];
  }

  private diagnostics(families: Map<string, FaceRecord[]>): SettingGroupItem[] {
    const items: SettingGroupItem[] = [
      {
        name: 'Font checks',
        desc: 'Test the selected fonts or scan the folder again.',
        aliases: ['Rescan'],
        render: (setting) => this.renderChecks(setting, families.size > 0),
      },
    ];
    if (families.size > 0) {
      const count = families.size === 1 ? '1 family' : `${families.size} families`;
      items.push({
        type: 'page',
        name: 'Font details',
        desc: `${count}. Preview fonts and check file formats and device support.`,
        items: [
          {
            name: 'Font families',
            desc: 'Expand a family to see its sample, weights and files.',
            render: (setting) => this.renderFamilies(setting, families),
          },
        ],
      });
    }
    return items;
  }

  override getControlValue(key: string): unknown {
    if (key === 'hardOverride') {
      return this.plugin.settings.hardOverride;
    }
    const role = ROLES.find(([r]) => roleControlKey(r) === key)?.[0];
    return role === undefined ? undefined : (this.plugin.settings.roles[role] ?? NONE);
  }

  override setControlValue(key: string, value: unknown): void | Promise<void> {
    if (key === 'hardOverride') {
      return this.commitHardOverride(value === true);
    }
    const role = ROLES.find(([r]) => roleControlKey(r) === key)?.[0];
    if (role !== undefined) {
      return this.commitRoleChange(role, String(value));
    }
    return undefined;
  }

  private familyNames(families: Map<string, FaceRecord[]>): string[] {
    return [...families.keys()].sort((a, b) => a.localeCompare(b));
  }

  private emojiFamilyNames(families: Map<string, FaceRecord[]>): string[] {
    return [...families]
      .filter(([, faces]) => faces.some((face) => face.colorFormats.length > 0))
      .map(([family]) => family)
      .sort((a, b) => a.localeCompare(b));
  }

  /**
   * Obsidian's Platform flags come from the native app shell itself, not a sniffed UA
   * string, and eslint-plugin-obsidianmd bans reading `navigator` directly. WKWebView
   * (the iOS/iPadOS app) is the only WebKit target this plugin ships to; Electron
   * (desktop) and the Android WebView are both Chromium.
   */
  private engine(): Engine {
    return Platform.isIosApp ? 'webkit' : 'chromium';
  }

  private roleDefinition(
    role: RoleName,
    name: string,
    desc: string,
    families: {
      readonly familyNames: readonly string[];
      readonly emojiFamilyNames: readonly string[];
    },
  ): SettingDefinitionControl {
    const { options, desc: description } = roleOptions(
      role,
      desc,
      families.familyNames,
      families.emojiFamilyNames,
    );
    const controlOptions: Record<string, string> = { [NONE]: 'Leave the theme alone' };
    for (const family of options) {
      controlOptions[family] = family;
    }
    return {
      name,
      desc: description,
      control: {
        type: 'dropdown',
        key: roleControlKey(role),
        options: controlOptions,
        defaultValue: this.plugin.settings.roles[role] ?? NONE,
      },
    };
  }

  // The standard text binding saves each keystroke. A folder change triggers a
  // scan, so accept the full path (including hidden folders) once on blur.
  private renderFolder(setting: Setting): () => void {
    let input: HTMLInputElement;
    setting.addText((text) => {
      text.setValue(this.plugin.settings.folder);
      input = text.inputEl;
      input.onblur = () => {
        input.value = fontFolder(input.value) ?? this.plugin.settings.folder;
        this.commitFolderChange(input.value).catch((error: unknown) => {
          console.error('[local-fonts] failed to apply the new fonts folder', error);
          this.showRecordedFailure();
        });
      };
    });
    return () => {
      input.onblur = null;
    };
  }

  // Draw from the cache immediately and update only after a change.
  private refreshFromDisk(): void {
    if (this.refreshInFlight) {
      return;
    }
    this.refreshInFlight = true;
    this.plugin
      .rescanIfStale()
      .then((changed) => {
        if (changed) {
          this.rerender();
        }
      })
      .catch((error: unknown) => {
        console.error('[local-fonts] could not refresh the font list', error);
        this.showRecordedFailure();
      })
      .finally(() => {
        this.refreshInFlight = false;
      });
  }

  private async commitFolderChange(folder: string): Promise<void> {
    if (folder === this.plugin.settings.folder) {
      return;
    }
    this.plugin.settings.folder = folder;
    await this.plugin.saveSettings();
    await this.plugin.rescan();
    this.rerender();
  }

  /**
   * Put a scan failure the plugin has already recorded on screen, by rebuilding the tab
   * so its diagnostics section reads `lastScanFailure()` again.
   *
   * Every caller is an error handler on a promise chain nothing awaits — the folder
   * field's blur, the settings-open refresh, the Rescan button. A throw from the render
   * itself would leave those chains rejected with no consumer, so the one place a
   * failure is least affordable would report it as an unhandled rejection and nothing
   * else. Hence a second failure is logged and swallowed rather than propagated.
   */
  private showRecordedFailure(): void {
    try {
      this.rerender();
    } catch (error) {
      console.error('[local-fonts] could not show the scan failure', error);
    }
  }

  private rerender(): void {
    const wasRefreshing = this.refreshInFlight;
    // See `refreshInFlight`: a re-render always follows a scan, so the render it performs
    // must not go back to disk to check whether that scan is already out of date.
    this.refreshInFlight = true;
    try {
      this.update();
    } finally {
      this.refreshInFlight = wasRefreshing;
    }
  }

  private async commitRoleChange(role: RoleName, value: string): Promise<void> {
    this.plugin.settings.roles[role] = value === NONE ? null : value;
    // Check reads the in-memory selection immediately. Keep its stylesheet in
    // sync while persistence is pending; a rejected save still rejects this call.
    this.plugin.applyFonts();
    await this.plugin.saveSettings();
  }

  private async commitHardOverride(value: boolean): Promise<void> {
    this.plugin.settings.hardOverride = value;
    await this.plugin.saveSettings();
    this.plugin.applyFonts();
  }

  private renderChecks(setting: Setting, hasFamilies: boolean): () => void {
    setting.settingEl.addClass('local-fonts-checks');
    const section = setting.settingEl.createDiv({ cls: 'local-fonts-diagnostics' });
    this.renderWarnings(section);
    if (hasFamilies) {
      let results: HTMLElement | undefined;
      setting.addButton((button) =>
        button.setButtonText('Check').onClick(() => {
          results ??= section.createDiv({ cls: 'local-fonts-check-results' });
          this.check(results);
        }),
      );
    } else {
      section.createEl('p', {
        cls: 'local-fonts-empty',
        text: `No fonts found in ${this.plugin.settings.folder}. Put font files there, one folder per family.`,
      });
    }
    setting.addButton((button) =>
      button.setButtonText('Rescan').onClick(() => {
        this.rescan();
      }),
    );
    return () => {
      section.remove();
      setting.settingEl.removeClass('local-fonts-checks');
    };
  }

  private renderWarnings(section: HTMLElement): void {
    // Listed first because it outranks every other diagnostic here: when the stylesheet
    // was never found, nothing below it took effect either, however healthy the scan
    // results look. Without this the failure is a console line nobody reads, under a
    // settings tab cheerfully listing every family it found.
    if (this.plugin.stylesheetMissing()) {
      section.createEl('p', {
        cls: 'local-fonts-warning',
        text: "The plugin's own stylesheet was not found in this window, so no local fonts are being applied. Restarting Obsidian usually fixes it; if it does not, please report it.",
      });
    }
    if (this.plugin.deviceCacheUnavailable()) {
      section.createEl('p', {
        cls: 'local-fonts-warning',
        text: 'This device could not store font checks. Fonts still work, but the next startup may scan them again.',
      });
    }
    const unverified = this.plugin.unverifiedCache();
    if (unverified !== null) {
      section.createEl('p', { cls: 'local-fonts-warning', text: unverified });
    }
    const failure = this.plugin.lastScanFailure();
    if (failure !== null) {
      section.createEl('p', {
        cls: 'local-fonts-warning',
        text: `Last scan failed: ${failure}`,
      });
    }
    const skipped = this.plugin.skippedFiles();
    if (skipped.length > 0) {
      section.createEl('p', {
        cls: 'local-fonts-warning',
        text: `Could not read ${skipped.join(', ')}. Previously scanned fonts may still appear in Font details.`,
      });
    }
  }

  private renderFamilies(setting: Setting, families: Map<string, FaceRecord[]>): () => void {
    setting.settingEl.addClass('local-fonts-diagnostics-row');
    const section = setting.settingEl.createDiv({ cls: 'local-fonts-families' });
    const engine = this.engine();
    for (const [family, faces] of [...families].sort(([a], [b]) => a.localeCompare(b))) {
      this.renderFamilyCard(section, family, faces, engine);
    }
    return () => {
      section.remove();
      setting.settingEl.removeClass('local-fonts-diagnostics-row');
    };
  }

  /**
   * Re-read and re-parse every file in the folder, ignoring the cache.
   *
   * The automatic check compares each file's size and mtime, which misses a font
   * replaced in place by one that happens to match both — `touch -r`, `rsync -t`, an
   * archive unpacked with its timestamps and a restore from backup all produce exactly
   * that. Detecting it automatically would mean reading every font on every start, which
   * is the cost the cache exists to avoid, so it lives behind this button instead.
   */
  private rescan(): void {
    if (this.rescanInFlight) {
      return;
    }
    this.rescanInFlight = true;
    this.plugin
      .rescan({ force: true })
      .then(() => {
        this.rerender();
      })
      .catch((error: unknown) => {
        console.error('[local-fonts] rescan failed', error);
        this.showRecordedFailure();
      })
      .finally(() => {
        this.rescanInFlight = false;
      });
  }

  private renderFamilyCard(
    parent: HTMLElement,
    family: string,
    faces: readonly FaceRecord[],
    engine: Engine,
  ): void {
    const card = parent.createEl('details', { cls: 'local-fonts-family' });
    card.createEl('summary', { cls: 'local-fonts-family-name', text: family });
    const badgesRow = renderOsBadges(card, faces);
    renderSample(card, family, badgesRow);

    const verdicts = explainSelection(faces, engine);
    const usable = faces.filter((face) => verdicts.get(face.path)?.status !== 'unrenderable');
    if (usable.length === 0) {
      card.createEl('p', {
        cls: 'local-fonts-warning',
        text: 'This family cannot render on this platform: every face uses a colour format this engine does not support. Add a build in a format it does support.',
      });
    }

    renderWeightChips(card, faces);

    const scripts = [...new Set(faces.flatMap((face) => face.scripts))].sort((a, b) =>
      a.localeCompare(b),
    );
    card.createEl('p', {
      text: scripts.length > 0 ? `Scripts: ${scripts.join(', ')}` : 'Scripts: unknown',
    });

    const list = card.createEl('ul', { cls: 'local-fonts-faces' });
    for (const face of faces) {
      // Always present: `verdicts` was built from this exact `faces` array.
      const verdict = verdicts.get(face.path) ?? { status: 'unrenderable' as const };
      renderFaceRow(list, face, verdict);
    }

    const licence = faces.find((face) => face.license !== null)?.license ?? null;
    if (licence !== null) {
      card.createEl('p', { cls: 'local-fonts-licence', text: licence });
    }
  }

  private check(results: HTMLElement): void {
    if (this.checkInFlight) {
      return;
    }
    this.checkInFlight = true;
    this.runCheck(results)
      .catch((error: unknown) => {
        console.error('[local-fonts] check failed', error);
      })
      .finally(() => {
        this.checkInFlight = false;
      });
  }

  private async runCheck(results: HTMLElement): Promise<void> {
    results.empty();
    const doc = results.ownerDocument;
    const selected = selectFaces(this.plugin.settings.cache?.faces ?? [], this.engine());
    const roles = { ...this.plugin.settings.roles };
    const alias = resolveEmojiAlias(selected, roles.emoji);
    const surfaces = findFontSurfaces(doc).map((surface) => ({
      role: surface.role,
      name: surface.name,
      stack: doc.defaultView?.getComputedStyle(surface.element).fontFamily ?? '',
    }));
    if (!isCurrentResult(results)) return;
    results.createEl('p', {
      text: 'Checks font loading and the font stacks of open views. Results do not verify every rendered character.',
    });
    for (const [role, name] of ROLES) {
      const family = roles[role];
      if (family === null) continue;
      const probeFamily = role === 'emoji' ? alias : family;
      const load = await loadForRole(doc, { selected, role, family, alias });
      if (!isCurrentResult(results)) return;
      const row = results.createDiv({ cls: 'local-fonts-check-role' });
      row.createEl('p', { text: `${name}: ${family} — ${LOAD_COPY[load]}` });
      renderStacks(row, { surfaces, role, family: probeFamily, alias });
    }
  }
}

/**
 * Whether at least one of the family's faces can render on the engine `os` runs.
 * Reuses `canRender` (the same rule `selectFaces`/`explainSelection` use) rather than
 * reimplementing the capability matrix here — this file must never decide what a
 * platform can draw on its own.
 */
function familySupportsOS(faces: readonly FaceRecord[], os: OS): boolean {
  const engine = OS_ENGINES[os];
  return faces.some((face) => canRender(engine, face.colorFormats));
}

/**
 * One pill per OS this plugin ships to, green when at least one face renders there and
 * red otherwise. Colour alone never carries the meaning: each pill's own text says
 * "supported"/"not supported" too, so it reads the same to a colour-blind user. The
 * OS matching this device gets `local-fonts-os-current` plus a `title`, a marker that
 * is deliberately not a third colour.
 */
function renderOsBadges(card: HTMLElement, faces: readonly FaceRecord[]): HTMLElement {
  const here = currentOS();
  const row = card.createDiv({ cls: 'local-fonts-os-badges' });
  for (const os of SUPPORTED_OSES) {
    const supported = familySupportsOS(faces, os);
    row.createSpan({
      cls: [
        'local-fonts-os-badge',
        supported ? 'local-fonts-os-supported' : 'local-fonts-os-unsupported',
        ...(os === here ? ['local-fonts-os-current'] : []),
      ],
      // U+2713 CHECK MARK and U+00D7 MULTIPLICATION SIGN are both present in the text
      // fonts this UI is likely to run in; U+2715 MULTIPLICATION X, used here before, is
      // absent from IBM Plex and would have been drawn by an unrelated fallback font.
      text: `${supported ? '✓' : '×'} ${OS_LABELS[os]}`,
      attr: { 'data-os': os },
      ...(os === here && { title: 'Your current platform' }),
    });
  }
  return row;
}

/**
 * One chip per distinct weight present, plus a distinctly-styled "missing" chip for
 * 400 when the family has no regular weight — the gap `describeWeights` used to spell
 * out in prose ("300, 700; no 400") is exactly as visible here, just scannable rather
 * than read as a sentence.
 */
function renderWeightChips(card: HTMLElement, faces: readonly FaceRecord[]): void {
  const row = card.createDiv({ cls: 'local-fonts-weight-chips' });
  const present = [...new Set(faces.map((face) => face.weight))].sort((a, b) => a - b);
  for (const weight of present) {
    row.createSpan({ cls: 'local-fonts-weight-chip', text: String(weight) });
  }
  if (!present.includes(400)) {
    row.createSpan({
      cls: 'local-fonts-weight-chip local-fonts-weight-chip-missing',
      text: 'no 400',
    });
  }
}

/** A pangram-ish sample, wide enough in character variety to show off a typeface. */
const SAMPLE_TEXT = 'The quick brown fox jumps over the lazy dog · 0123456789';

/**
 * Render the family's own sample text lazily, only once the card is actually expanded.
 *
 * This is the whole performance premise of the plugin applied to the diagnostics UI
 * too: every family's @font-face is already declared globally (selectFaces already
 * narrowed the cache to one file per family/weight/style, and buildCss emits a rule
 * for each), but `font-display: swap` means nothing is actually fetched until an
 * element on screen requests that family. Creating the sample element eagerly for
 * every card would request every family's face the moment the tab opens — the exact
 * 43-declared-12-fetched gap this plugin exists to keep small. Listening for the
 * `<details>` element's own `toggle` event (rather than a click on the summary) means
 * this also fires for keyboard-driven opens, not just mouse clicks.
 */
function renderSample(card: HTMLDetailsElement, family: string, after: HTMLElement): void {
  let rendered = false;
  card.addEventListener('toggle', () => {
    if (!card.open || rendered) {
      return;
    }
    rendered = true;
    const sample = card.createEl('p', { cls: 'local-fonts-sample', text: SAMPLE_TEXT });
    // Data-driven, not a hardcoded literal — `family` comes from the scanned font, so
    // this can't live in styles.css (see `quote`'s own doc comment for why it's exported).
    sample.style.fontFamily = `${quote(family)}, sans-serif`;
    // createEl always appends at the end; move it right under the OS badges instead,
    // so it reads as part of "what is this family", not as an afterthought below the
    // per-face detail list.
    card.insertBefore(sample, after.nextSibling);
  });
}

function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024)).toString()} KB`;
}

function describeReason(reason: SelectionReason): string {
  switch (reason) {
    case 'format':
      return 'preferred format';
    case 'size':
      return 'smaller file';
    case 'tie-break':
      return 'tie-break';
  }
}

function describeAxes(axes: readonly VariableAxis[]): string {
  return axes
    .map(
      (axis) =>
        `${axis.tag} ${String(axis.min)}–${String(axis.max)} (default ${String(axis.default)})`,
    )
    .join(', ');
}

function renderFaceColour(li: HTMLElement, face: FaceRecord, verdict: FaceVerdict): void {
  if (face.colorFormats.length === 0) {
    return;
  }
  const supported = verdict.status !== 'unrenderable';
  li.createSpan({
    cls: 'local-fonts-face-colour',
    text: ` · [${face.colorFormats.join(', ')}] — ${supported ? 'supported' : 'unsupported'} on this engine`,
  });
}

function renderFaceAxes(li: HTMLElement, face: FaceRecord): void {
  if (face.axes.length === 0) {
    return;
  }
  li.createSpan({ cls: 'local-fonts-face-axes', text: ` · Axes: ${describeAxes(face.axes)}` });
}

function renderFaceVerdict(li: HTMLElement, verdict: FaceVerdict): void {
  if (verdict.status === 'unrenderable') {
    return;
  }
  const detail = verdict.reason === null ? '' : ` (${describeReason(verdict.reason)})`;
  li.createSpan({
    cls: 'local-fonts-face-verdict',
    text: verdict.status === 'selected' ? ` — selected${detail}` : ` — not selected${detail}`,
  });
}

function renderFaceSource(li: HTMLElement, face: FaceRecord): void {
  const guessed = face.source === 'filename';
  const description = guessed ? 'guessed from filename' : `parsed from ${face.source}`;
  li.createSpan({
    cls: guessed
      ? 'local-fonts-face-source local-fonts-face-source-guessed'
      : 'local-fonts-face-source',
    text: ` · ${description}`,
  });
}

/** One `<li>` per face: what it is, whether this engine can draw its colour glyphs,
 *  whether `selectFaces` chose it and why (or why not), its variable axes if any, and
 *  which extraction level supplied its data — a guess must never look parsed. */
function renderFaceRow(list: HTMLElement, face: FaceRecord, verdict: FaceVerdict): void {
  const li = list.createEl('li');
  li.createSpan({
    cls: 'local-fonts-face-summary',
    text: `${String(face.weight)}${face.italic ? ' italic' : ''} · ${face.format} · ${formatSize(face.size)}`,
  });

  renderFaceColour(li, face, verdict);
  renderFaceAxes(li, face);
  renderFaceVerdict(li, verdict);
  renderFaceSource(li, face);
}
