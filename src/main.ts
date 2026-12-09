import {
  App,
  MarkdownView,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  SettingDefinitionItem,
  TFile,
  addIcon,
  normalizePath,
  setIcon,
} from "obsidian";
import {
  DEFAULT_CONFIG,
  DEFAULT_SCOPE,
  EngineConfig,
  Granularity,
  ScopeRules,
  applyConfigTo,
  deadSettingKeys,
  focusExtension,
  pathInScope,
  pathlessLeafInScope,
  readFocusOverride,
} from "./engine";
import { DEFAULT_LANG, LANGUAGES, type Lang, dict } from "./strings";

/*
 * Phosphor "lamp" — MIT, (c) 2015-present Phosphor
 *
 * Two weights of the same glyph, so swapping between them changes the
 * read of the icon without any shift in size or position: outline when
 * the lamp is off, filled when it is on.
 */
/* Phosphor "lamp" (regular) */
const LAMP_OFF = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="currentColor"><path d="M247.35,148.85l-48-112A8,8,0,0,0,192,32H64a8,8,0,0,0-7.35,4.85l-48,112A8,8,0,0,0,16,160H120v48H96a8,8,0,0,0,0,16h64a8,8,0,0,0,0-16H136V160h56v32a8,8,0,0,0,16,0V160h32a8,8,0,0,0,7.35-11.15ZM28.13,144,69.28,48H186.72l41.15,96Z"/></svg>`;

/* Phosphor "lamp-fill" */
const LAMP_ON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="currentColor"><path d="M246.68,156.4A8,8,0,0,1,240,160H208v32a8,8,0,0,1-16,0V160H136v48h24a8,8,0,0,1,0,16H96a8,8,0,0,1,0-16h24V160H16a8,8,0,0,1-7.35-11.15l48-112A8,8,0,0,1,64,32H192a8,8,0,0,1,7.35,4.85l48,112A8,8,0,0,1,246.68,156.4Z"/></svg>`;

interface JingyidianSettings extends EngineConfig, ScopeRules {
  showStatusBar: boolean;
  statusText: string;
  /** UI language, remembered in the vault. */
  lang: Lang;
  /** Set once the one-time settings hand-off has happened. */
  migratedFromStille?: boolean;
}

const DEFAULTS: JingyidianSettings = {
  ...DEFAULT_CONFIG,
  ...DEFAULT_SCOPE,
  showStatusBar: true,
  statusText: dict(DEFAULT_LANG).pluginName,
  lang: DEFAULT_LANG,
};

/** Status-bar labels from before the UI moved to English. */
const LEGACY_STATUS_LABELS = new Set(["静一点", "小台灯"]);

const GRANULARITY_CYCLE: Granularity[] = [
  "line",
  "sentence",
  "paragraph",
  "section",
];

export default class JingyidianPlugin extends Plugin {
  settings: JingyidianSettings = { ...DEFAULTS };
  private statusBarEl: HTMLElement | null = null;
  private ribbonEl: HTMLElement | null = null;
  private syncTimer: number | null = null;
  private retryTimer: number | null = null;
  private retryCount = 0;
  /** True when this vault had no Desk Lamp data yet; drives the first-run hint. */
  private freshInstall = false;

  async onload() {
    await this.loadSettings();
    await this.migrateFromStille();

    addIcon("dl-lamp-off", LAMP_OFF);
    addIcon("dl-lamp-on", LAMP_ON);
    this.ribbonEl = this.addRibbonIcon("dl-lamp-off", this.t.cmdToggle, () =>
      this.toggle(),
    );
    this.ribbonEl.addClass("dl-ribbon");
    this.paintRibbon();

    this.registerEditorExtension(focusExtension());

    this.addCommand({
      id: "toggle",
      name: this.t.cmdToggle,
      callback: () => this.toggle(),
    });
    this.addCommand({
      id: "granularity-cycle",
      name: this.t.cmdCycle,
      callback: () => this.cycleGranularity(),
    });
    this.addCommand({
      id: "diagnose",
      name: this.t.cmdDiagnose,
      callback: () => this.diagnose(),
    });
    this.addSettingTab(new JingyidianSettingTab(this.app, this));

    /*
     * Re-apply the config to every open editor whenever the *set of
     * editors, or the file under one of them* changes — not when the
     * text changes. The config depends on the file path (scope rules,
     * frontmatter), so anything that swaps that path needs a sync.
     *
     * editor-change is the one exception, and only because it is when
     * Obsidian refreshes the metadata cache that frontmatterFlag reads.
     * It fires per keystroke, so it is debounced rather than direct.
     */
    this.registerEvent(
      this.app.workspace.on("file-open", () => this.syncAllEditors()),
    );
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => this.syncAllEditors()),
    );
    this.registerEvent(
      this.app.workspace.on("layout-change", () => this.syncAllEditors()),
    );
    this.registerEvent(
      this.app.workspace.on("editor-change", () => this.scheduleSync()),
    );

    // Re-apply config to every open editor now and on any leaf change.
    this.app.workspace.onLayoutReady(() => {
      this.syncAllEditors();
      if (this.freshInstall) {
        this.freshInstall = false;
        // Wait for the workspace to settle so the notice is not buried
        // under Obsidian's own startup messages.
        const timer = window.setTimeout(
          () => new Notice(this.t.noticeFirstRun, 12000),
          1200,
        );
        this.register(() => window.clearTimeout(timer));
      }
    });

    this.renderStatusBar();
    this.syncAllEditors();
  }

  onunload() {
    this.clearStatusBar();
    if (this.syncTimer !== null) {
      window.clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    // Strip anything we put on <body> or editor containers so nothing leaks after disabling.
    activeDocument.body.classList.remove("dl-title-dim", "dl-active");
    for (const { view } of this.editorViews()) {
      view.containerEl.classList.remove("dl-title-dim");
      view.containerEl.style.removeProperty("--dl-dim");
      view.containerEl.style.removeProperty("--dl-transition");
    }
  }

  /** Strings for the selected UI language. */
  get t() {
    return dict(this.settings.lang);
  }

  /** The granularity's display name, in the selected language. */
  private gLabel(g: Granularity): string {
    const t = this.t;
    return {
      line: t.gLine,
      sentence: t.gSentence,
      paragraph: t.gParagraph,
      section: t.gSection,
    }[g];
  }

  /* ----------------------------- settings ----------------------------- */

  private async loadSettings() {
    const data = (await this.loadData()) as Partial<JingyidianSettings> | null;
    // No data.json at all means Desk Lamp has never run in this vault. Do
    // not use an empty object as the test: older builds always wrote one.
    this.freshInstall = data === null;
    this.settings = Object.assign({}, DEFAULTS, data ?? {});
    this.settings.dimOpacity = clamp01(this.settings.dimOpacity);
    this.settings.transitionMs = Math.max(0, this.settings.transitionMs || 0);
    // The status-bar label is user-editable, so only move it off the old
    // Chinese default. Anything the user typed is left alone.
    if (LEGACY_STATUS_LABELS.has(this.settings.statusText)) {
      this.settings.statusText = this.t.pluginName;
    }
    this.pruneDeadSettings(data);
  }

  /**
   * Drop the keys that mean nothing, from both the live settings object
   * and the file.
   *
   * Object.assign copies every key an old install left behind — including
   * removals from earlier versions — and save() writes them all back, so a
   * retired setting can never leave on its own. `readingView: true` is the
   * one that costs the user: it reads like the feature is on, and reading
   * view was removed.
   *
   * The whole step is guarded: a settings migration must never be the
   * reason the plugin fails to load. If anything throws here the keys
   * simply stay, which is the state everything worked in before.
   */
  private pruneDeadSettings(saved: Partial<JingyidianSettings> | null) {
    try {
      const dead = deadSettingKeys(saved ?? {});
      if (dead.length === 0) return;
      for (const key of dead) {
        delete (this.settings as unknown as Record<string, unknown>)[key];
      }
      void this.save();
    } catch {
      // Leave the file alone rather than risk the load path.
    }
  }

  async save() {
    await this.saveData(this.settings);
    this.syncAllEditors();
    this.renderStatusBar();
    this.paintRibbon();
  }

  private async patch(p: Partial<JingyidianSettings>) {
    Object.assign(this.settings, p);
    await this.save();
  }

  /**
   * Adopt the opacity from a sibling focus plugin's data.json, once, so
   * switching over is not a jump from our default.
   *
   * The explicit flag is required: comparing dimOpacity against the
   * default cannot distinguish "never touched" from "deliberately set to
   * the same value", and the second case would silently reset the user's
   * settings on every launch.
   */
  private async migrateFromStille() {
    if (this.settings.migratedFromStille) return;
    // Mark it done regardless of whether anything was found, so we do not
    // probe the disk on every start.
    this.settings.migratedFromStille = true;

    const legacy = await this.readStilleSettings();
    if (!legacy) {
      await this.save();
      return;
    }
    if (typeof legacy.unfocusedLevel === "number") {
      this.settings.dimOpacity = clamp01(legacy.unfocusedLevel);
    }
    if (typeof legacy.unfocusTitle === "boolean") {
      this.settings.dimTitle = legacy.unfocusTitle;
    }
    this.settings.granularity = "line"; // the safest default to land on
    await this.save();
    new Notice(this.t.noticeMigrated);
  }

  private async readStilleSettings(): Promise<{
    unfocusedLevel?: number;
    unfocusTitle?: boolean;
  } | null> {
    try {
      const path = `${this.app.vault.configDir}/plugins/obsidian-stille/data.json`;
      const raw = await this.app.vault.adapter.read(path);
      return JSON.parse(raw) as {
        unfocusedLevel?: number;
        unfocusTitle?: boolean;
      };
    } catch {
      return null; // nothing to inherit from
    }
  }

  /* ------------------------------ engine ------------------------------ */

  /**
   * Config for one editor. `filePath` is "" for a leaf with no file — a
   * blank tab, or a note Obsidian has not put on disk yet. Obsidian's
   * TextFileView sets allowNoFile = true, so such a leaf is allowed to
   * exist and its `.file` really is null.
   *
   * With no `onlyPaths` every note is in scope, so an empty leaf dims like
   * any other. Once `onlyPaths` is set the list is a whitelist, and a
   * pathless leaf matches none of it — treating it as in scope would dim
   * the one editor that can never be named by a rule.
   */
  private configFor(filePath: string): EngineConfig {
    const fmValue =
      filePath === "" ? undefined : this.frontmatterFlag(filePath);
    const override = readFocusOverride(fmValue);
    const inScope =
      filePath === ""
        ? pathlessLeafInScope({
            onlyPaths: this.settings.onlyPaths,
            exceptPaths: this.settings.exceptPaths,
            frontmatterKey: this.settings.frontmatterKey,
          })
        : pathInScope(
            filePath,
            {
              onlyPaths: this.settings.onlyPaths,
              exceptPaths: this.settings.exceptPaths,
              frontmatterKey: this.settings.frontmatterKey,
            },
            fmValue,
          );

    // A granularity in the frontmatter wins over the global setting, so
    // one note can be pinned without changing every other note.
    const granularity =
      override !== null && override !== false
        ? override
        : this.settings.granularity;

    return {
      enabled: this.settings.enabled && inScope,
      granularity,
      dimOpacity: clamp01(this.settings.dimOpacity),
      sectionLevel: Math.min(6, Math.max(1, this.settings.sectionLevel)),
      keepHeading: this.settings.keepHeading,
      exemptRich: this.settings.exemptRich,
      exemptImages: this.settings.exemptImages,
      exemptCode: this.settings.exemptCode,
      exemptCallouts: this.settings.exemptCallouts,
      exemptProperties: this.settings.exemptProperties,
      transitionMs: Math.max(0, this.settings.transitionMs),
      dimTitle: this.settings.dimTitle,
    };
  }

  /**
   * Why the engine is currently dark, or not. Shown in the status bar.
   *
   * Scope violations are per-note, so they are deliberately not reported
   * here: the note you are looking at may be out of scope while others are
   * not, and a global "blocked" message would be wrong most of the time.
   */
  private blockedReason(): string | null {
    if (!this.settings.enabled) return this.t.notOn;
    return null;
  }

  private frontmatterFlag(filePath: string): unknown {
    if (!this.settings.frontmatterKey) return undefined;
    const file = this.app.vault.getAbstractFileByPath(normalizePath(filePath));
    if (!(file instanceof TFile)) return undefined;
    return this.app.metadataCache.getFileCache(file)?.frontmatter?.[
      this.settings.frontmatterKey
    ];
  }

  private editorViews(): Array<{ view: MarkdownView; cm: unknown }> {
    const out: Array<{ view: MarkdownView; cm: unknown }> = [];
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (!(view instanceof MarkdownView)) continue;
      const cm = (view.editor as unknown as { cm?: unknown })?.cm;
      if (cm) out.push({ view, cm });
    }
    return out;
  }

  /**
   * A newly opened note's CodeMirror instance may not exist yet at the
   * moment the event fires, so a first pass can silently find nothing.
   * Retry briefly to cover that window; without it the note stays lit
   * until the next edit.
   */
  private syncAllEditors() {
    let pending = 0;
    for (const { view, cm } of this.editorViews()) {
      const cfg = this.configFor(view.file?.path ?? "");
      const dimTitle =
        cfg.enabled && cfg.dimTitle && view.getMode?.() !== "preview";
      view.containerEl.classList.toggle("dl-title-dim", dimTitle);
      if (dimTitle) {
        view.containerEl.style.setProperty("--dl-dim", String(cfg.dimOpacity));
        view.containerEl.style.setProperty(
          "--dl-transition",
          `${cfg.transitionMs}ms`,
        );
      } else {
        view.containerEl.style.removeProperty("--dl-dim");
        view.containerEl.style.removeProperty("--dl-transition");
      }
      try {
        applyConfigTo(cm as Parameters<typeof applyConfigTo>[0], cfg);
      } catch {
        pending++;
      }
    }
    this.paintBodyClasses();

    if (pending > 0 && this.retryCount < 4) {
      this.retryCount++;
      if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
      this.retryTimer = window.setTimeout(() => {
        this.retryTimer = null;
        this.syncAllEditors();
      }, 60);
      return;
    }
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.retryCount = 0;
  }

  /**
   * Coalesce the per-keystroke editor-change into one sync. Typing cannot
   * change the config, but Obsidian refreshes the metadata cache as you
   * type, so a debounced follow-up keeps frontmatter overrides honest
   * without paying for a full pass on every character.
   */
  private scheduleSync() {
    if (this.syncTimer !== null) return;
    this.syncTimer = window.setTimeout(() => {
      this.syncTimer = null;
      this.syncAllEditors();
    }, 300);
  }

  private paintBodyClasses() {
    activeDocument.body.classList.toggle("dl-active", this.settings.enabled);
  }

  /* ---------------------------- commands ----------------------------- */

  async toggle() {
    await this.patch({ enabled: !this.settings.enabled });
  }

  private async cycleGranularity() {
    const i = GRANULARITY_CYCLE.indexOf(this.settings.granularity);
    const next = GRANULARITY_CYCLE[(i + 1) % GRANULARITY_CYCLE.length];
    await this.patch({ granularity: next });
  }

  /**
   * Report the whole chain that decides whether a line gets dimmed. When
   * the plugin "does nothing" the cause is always in one of these steps,
   * and without this the user has no way to tell which.
   */
  private diagnose() {
    const t = this.t;
    const lines: string[] = [];
    const leaf = this.app.workspace.getActiveViewOfType(MarkdownView);
    const file = leaf?.file?.path ?? t.diagNoNote;

    lines.push(t.diagPlugin(this.manifest.version));
    lines.push(t.diagMasterSwitch(this.settings.enabled));
    lines.push(t.diagGranularity(this.gLabel(this.settings.granularity)));
    lines.push(t.diagOpacity(this.settings.dimOpacity));
    lines.push(t.diagCurrentNote(file));

    if (leaf?.file) {
      const fm = this.frontmatterFlag(leaf.file.path);
      lines.push(
        t.diagFrontmatter(
          this.settings.frontmatterKey,
          fm === undefined ? t.diagNone : JSON.stringify(fm),
        ),
      );
      const inScope = pathInScope(
        leaf.file.path,
        {
          onlyPaths: this.settings.onlyPaths,
          exceptPaths: this.settings.exceptPaths,
          frontmatterKey: this.settings.frontmatterKey,
        },
        fm,
      );
      lines.push(t.diagInScope(inScope));
    } else {
      lines.push(t.diagNoMarkdown);
    }

    const editors = this.editorViews();
    lines.push(t.diagEditors(editors.length));

    // Does the DOM actually carry our class?
    let dimmed = 0;
    for (const { cm } of editors) {
      try {
        const dom = (cm as { dom?: HTMLElement }).dom;
        dimmed += dom?.querySelectorAll(".dl-dim").length ?? 0;
      } catch {
        /* ignore */
      }
    }
    lines.push(t.diagDimmedLines(dimmed));

    const reason = this.blockedReason();
    const verdict = reason ? t.diagVerdictBlocked(reason) : t.diagVerdictOk;
    lines.push(verdict);

    const text = lines.join("\n");
    // The verdict goes to the Notice; the full chain goes to the clipboard
    // so it can be pasted straight into an issue report. Plugin guidelines
    // ask plugins to avoid logging to the console.
    if (navigator.clipboard) {
      void navigator.clipboard.writeText(text).catch(() => {});
      new Notice(verdict + t.diagCopied, 8000);
    } else {
      new Notice(verdict, 8000);
    }
  }

  /* --------------------------- status bar ---------------------------- */

  /**
   * The ribbon icon doubles as the on/off indicator: an outline lamp when
   * off, a filled one when on. Same glyph, same viewBox, so it swaps
   * without shifting. setIcon is Obsidian's own helper for this.
   */
  private paintRibbon() {
    if (!this.ribbonEl) return;
    const on = this.settings.enabled;
    setIcon(this.ribbonEl, on ? "dl-lamp-on" : "dl-lamp-off");
    this.ribbonEl.toggleClass("dl-lamp-lit", on);
    this.ribbonEl.setAttribute(
      "aria-label",
      on ? this.t.ribbonOn : this.t.ribbonOff,
    );
  }

  /**
   * The granularity actually in force for a note: its frontmatter pin if
   * it has one, otherwise the global setting. Split out from configFor so
   * the status bar does not repeat the vault lookup and scope matching on
   * every render.
   */
  private effectiveGranularity(filePath: string): Granularity {
    if (filePath === "") return this.settings.granularity;
    const override = readFocusOverride(this.frontmatterFlag(filePath));
    return override !== null && override !== false
      ? override
      : this.settings.granularity;
  }

  private renderStatusBar() {
    if (!this.settings.showStatusBar || !this.settings.enabled) {
      this.clearStatusBar();
      return;
    }
    // clearStatusBar() nulls the reference, so toggling this off and on
    // re-creates exactly one item rather than stacking them.
    if (!this.statusBarEl) {
      this.statusBarEl = this.addStatusBarItem();
      this.statusBarEl.addClass("dl-status-bar");
      // The indicator is also the control: click to cycle granularity.
      // Registered once, here, so re-renders never stack handlers.
      this.statusBarEl.onClickEvent(() => void this.cycleGranularity());
    }
    this.statusBarEl.setAttribute("aria-label", this.t.statusClickHint);
    this.statusBarEl.setAttribute("title", this.t.statusClickHint);
    // Show the granularity actually in force for the current note, which
    // may have been pinned by that note's frontmatter.
    const leaf = this.app.workspace.getActiveViewOfType(MarkdownView);
    const effective = this.effectiveGranularity(leaf?.file?.path ?? "");
    this.statusBarEl.empty();
    // The lamp glyph rides at the left edge — the same two-weight Phosphor
    // pair as the ribbon, so the object stays recognisable at both ends.
    const lamp = this.statusBarEl.createSpan({ cls: "dl-status-bar-lamp" });
    lamp.setAttribute("aria-hidden", "true");
    setIcon(lamp, "dl-lamp-on");
    this.statusBarEl.createSpan({
      text: `${this.settings.statusText} · ${this.gLabel(effective)}${
        effective !== this.settings.granularity ? ` ${this.t.perNote}` : ""
      }`,
    });
    this.statusBarEl.toggleClass("is-active", true);
  }

  private clearStatusBar() {
    if (this.statusBarEl) {
      this.statusBarEl.remove();
      this.statusBarEl = null;
    }
  }
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return DEFAULTS.dimOpacity;
  return Math.min(1, Math.max(0, n));
}

/* ----------------------------- settings tab ----------------------------- */

class JingyidianSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private plugin: JingyidianPlugin,
  ) {
    super(app, plugin);
  }

  private async set(p: Partial<JingyidianSettings>) {
    Object.assign(this.plugin.settings, p);
    await this.plugin.save();
    this.update();
  }

  getControlValue(key: string): unknown {
    if (key === "onlyPaths" || key === "exceptPaths") {
      return this.plugin.settings[key].join(NL);
    }
    return super.getControlValue(key);
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    if (key === "onlyPaths" || key === "exceptPaths") {
      await this.set({ [key]: splitLines(String(value)) });
      return;
    }
    if (key === "frontmatterKey") {
      await this.set({ frontmatterKey: String(value).trim() });
      return;
    }
    await this.set({ [key]: value });
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    const t = this.plugin.t;
    const s = this.plugin.settings;
    const sectionScope = () => s.granularity === "section";

    return [
      {
        type: "group",
        cls: "dl-settings",
        items: [
          {
            name: t.pluginName,
            searchable: false,
            render: (setting) => {
              setting.infoEl.empty();
              const header = setting.infoEl.createDiv("dl-settings-header");
              const lamp = header.createDiv("dl-settings-lamp");
              lamp.setAttribute("aria-hidden", "true");
              lamp.toggleClass("is-on", s.enabled);
              setIcon(lamp, s.enabled ? "dl-lamp-on" : "dl-lamp-off");
              const heading = header.createDiv("dl-settings-heading");
              new Setting(heading).setName(t.pluginName).setHeading();
              header.createEl("p", {
                text: t.tagline,
                cls: "setting-item-description dl-settings-tagline",
              });
            },
          },
          {
            name: t.languageName,
            desc: t.languageDesc,
            control: {
              type: "dropdown",
              key: "lang",
              options: Object.fromEntries(
                LANGUAGES.map((l) => [l.id, l.flag + "  " + l.label]),
              ),
              defaultValue: DEFAULT_LANG,
            },
          },
          {
            name: t.toggleName,
            desc: t.toggleDesc,
            control: {
              type: "toggle",
              key: "enabled",
              defaultValue: DEFAULTS.enabled,
            },
          },
          {
            name: t.granularityName,
            desc: t.granularityDesc,
            control: {
              type: "dropdown",
              key: "granularity",
              options: {
                line: t.gLine,
                sentence: t.gSentence,
                paragraph: t.gParagraph,
                section: t.gSection,
              },
              defaultValue: DEFAULTS.granularity,
            },
          },
          {
            name: t.opacityName,
            desc: t.opacityDesc,
            control: {
              type: "slider",
              key: "dimOpacity",
              min: 0,
              max: 1,
              step: 0.05,
              defaultValue: DEFAULTS.dimOpacity,
              displayFormat: (v) => Math.round(v * 100) + "%",
            },
          },
          {
            name: t.sectionLevelName,
            desc: t.sectionLevelDesc,
            visible: sectionScope,
            control: {
              type: "slider",
              key: "sectionLevel",
              min: 1,
              max: 6,
              step: 1,
              defaultValue: DEFAULTS.sectionLevel,
            },
          },
          {
            name: t.keepHeadingName,
            desc: t.keepHeadingDesc,
            visible: sectionScope,
            control: {
              type: "toggle",
              key: "keepHeading",
              defaultValue: DEFAULTS.keepHeading,
            },
          },
          {
            name: t.exemptRichName,
            desc: t.exemptRichDesc,
            control: {
              type: "toggle",
              key: "exemptRich",
              defaultValue: DEFAULTS.exemptRich,
            },
          },
          {
            name: t.exemptImagesName,
            desc: t.exemptImagesDesc,
            control: {
              type: "toggle",
              key: "exemptImages",
              defaultValue: DEFAULTS.exemptImages,
            },
          },
          {
            name: t.exemptCodeName,
            desc: t.exemptCodeDesc,
            control: {
              type: "toggle",
              key: "exemptCode",
              defaultValue: DEFAULTS.exemptCode,
            },
          },
          {
            name: t.exemptCalloutsName,
            desc: t.exemptCalloutsDesc,
            control: {
              type: "toggle",
              key: "exemptCallouts",
              defaultValue: DEFAULTS.exemptCallouts,
            },
          },
          {
            name: t.exemptPropertiesName,
            desc: t.exemptPropertiesDesc,
            control: {
              type: "toggle",
              key: "exemptProperties",
              defaultValue: DEFAULTS.exemptProperties,
            },
          },
          {
            name: t.transitionName,
            desc: t.transitionDesc,
            control: {
              type: "slider",
              key: "transitionMs",
              min: 0,
              max: 500,
              step: 10,
              defaultValue: DEFAULTS.transitionMs,
              displayFormat: (v) => v + " ms",
            },
          },
          {
            name: t.dimTitleName,
            desc: t.dimTitleDesc,
            control: {
              type: "toggle",
              key: "dimTitle",
              defaultValue: DEFAULTS.dimTitle,
            },
          },
          {
            name: t.sectionScope,
            searchable: false,
            render: (setting) => {
              setting.setName(t.sectionScope).setHeading();
            },
          },
          {
            name: t.onlyPathsName,
            desc: t.onlyPathsDesc,
            control: {
              type: "textarea",
              key: "onlyPaths",
              defaultValue: DEFAULTS.onlyPaths.join("\n"),
            },
          },
          {
            name: t.exceptPathsName,
            desc: t.exceptPathsDesc,
            control: {
              type: "textarea",
              key: "exceptPaths",
              defaultValue: DEFAULTS.exceptPaths.join("\n"),
            },
          },
          {
            name: t.frontmatterKeyName,
            desc: t.frontmatterKeyDesc,
            control: {
              type: "text",
              key: "frontmatterKey",
              placeholder: "Focus",
              defaultValue: DEFAULTS.frontmatterKey,
            },
          },
          {
            name: t.sectionStatusBar,
            searchable: false,
            render: (setting) => {
              setting.setName(t.sectionStatusBar).setHeading();
            },
          },
          {
            name: t.showStatusBar,
            control: {
              type: "toggle",
              key: "showStatusBar",
              defaultValue: DEFAULTS.showStatusBar,
            },
          },
          {
            name: t.statusTextName,
            control: {
              type: "text",
              key: "statusText",
              defaultValue: DEFAULTS.statusText,
            },
          },
        ],
      },
    ];
  }
}

const NL = "\n";

function splitLines(v: string): string[] {
  return v
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}
