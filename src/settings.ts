import {
  App,
  Platform,
  PluginSettingTab,
  Setting,
  SettingDefinitionItem,
  setIcon,
} from "obsidian";
import {
  DEFAULT_CONFIG,
  DEFAULT_SCOPE,
  type EngineConfig,
  type ScopeRules,
} from "./engine";
import { DEFAULT_LANG, LANGUAGES, type Lang, dict } from "./strings";
import type DeskLampPlugin from "./main";

export interface DeskLampSettings extends EngineConfig, ScopeRules {
  showStatusBar: boolean;
  statusText: string;
  /** UI language, remembered in the vault. */
  lang: Lang;
  /** Set once the one-time settings hand-off has happened. */
  migratedFromStille?: boolean;
}

export const DEFAULTS: DeskLampSettings = {
  ...DEFAULT_CONFIG,
  ...DEFAULT_SCOPE,
  showStatusBar: true,
  statusText: dict(DEFAULT_LANG).pluginName,
  lang: DEFAULT_LANG,
};

/* ----------------------------- settings tab ----------------------------- */

export class DeskLampSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private plugin: DeskLampPlugin,
  ) {
    super(app, plugin);
  }

  private async set(p: Partial<DeskLampSettings>) {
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
          ...(Platform.isMobile
            ? []
            : [
                {
                  name: t.sectionStatusBar,
                  searchable: false,
                  render: (setting: Setting) => {
                    setting.setName(t.sectionStatusBar).setHeading();
                  },
                },
                {
                  name: t.showStatusBar,
                  control: {
                    type: "toggle" as const,
                    key: "showStatusBar",
                    defaultValue: DEFAULTS.showStatusBar,
                  },
                },
                {
                  name: t.statusTextName,
                  control: {
                    type: "text" as const,
                    key: "statusText",
                    defaultValue: DEFAULTS.statusText,
                  },
                },
              ]),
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
