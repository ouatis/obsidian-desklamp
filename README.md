<div align="center">

# Desk Lamp

_Room lights off, one lamp left on._

**English** | [简体中文](./README.zh-CN.md) | [日本語](./README.ja.md)

<a href="https://community.obsidian.md/plugins/desklamp"><img src="img/open-in-obsidian-button.svg" alt="Open Desk Lamp in Obsidian" width="150"></a>

<p>
  <img src="https://img.shields.io/github/v/release/ouatis/obsidian-desklamp?style=flat-square&label=version&color=c24e18" alt="Latest release">
  <img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&query=$.desklamp.downloads&style=flat-square&logo=obsidian&logoColor=white&label=downloads&color=6d665d&cacheSeconds=3600" alt="Gallery downloads">
  <img src="https://img.shields.io/github/license/ouatis/obsidian-desklamp?style=flat-square&label=license&color=406e40" alt="MIT License">
  <a href="https://community.obsidian.md/plugins/desklamp"><img src="https://img.shields.io/badge/Obsidian-1.13.0%2B-6d665d?style=flat-square&logo=obsidian&logoColor=white" alt="Obsidian 1.13.0 or newer"></a>
</p>

</div>

![Desk Lamp: paper, light and focus. Concept illustration, not a plugin screenshot.](img/cover.svg)

An Obsidian plugin that dims everything except the line, sentence, paragraph, or section you are working on.

![Desk Lamp: a long checklist with the item under the caret lit and every other line dimmed. Real screenshot.](img/screenshot-list-focus.png)

The rest of the note falls back at an opacity you set. Granularity can be pinned per note through frontmatter, scoped to folders, and lines holding an embed, formula, table, image, code block, or Properties block stay lit by default (each category is toggleable). The lamp turns on when first enabled, remembers its state across restarts, and mirrors it in the ribbon icon.

Quiet panels, thin rules, and small transitions share a visual rhythm with Scriptorium, Faircopy, Skill Switchboard, and Collate. Colors and fonts follow your Obsidian theme; English, Chinese, and Japanese are available in settings.

> [!NOTE]
> Reading view is deliberately not supported: there is no caret there, and dimming most of a document while reading makes it harder to read.

## Install

Requires Obsidian 1.13.0 or newer. Install from **Settings → Community plugins → Browse** (search **Desk Lamp**), or [open it directly in Obsidian](obsidian://show-plugin?id=desklamp).

Manual install: download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/ouatis/obsidian-desklamp/releases), place them in `<vault>/.obsidian/plugins/desklamp/`, and enable the plugin.

## Features

- **Four granularities** — line, sentence, paragraph (soft-wrapped), or section (to the next same-level heading)
- **Per-note overrides** — `focus: false` turns dimming off; `focus: section` pins granularity (Chinese and Japanese names such as `行` / `句` / `センテンス` / `段落` / `小节` / `小節` also work)
- **Scope rules** — include or exclude folders
- **Exemptions** — embeds, formulas, tables, images, code blocks, and Properties stay lit by default (all toggleable; quotes and callouts optional)
- **Multi-caret** — each caret computes its own lit range
- **Opacity & transition** — 0–1 opacity slider and 0–500 ms transition respecting `prefers-reduced-motion`
- **Ribbon and status bar** — synced lamp icons; click the status bar item to cycle granularity, or hide it in settings
- **Migration** — adopts the opacity from a previously installed focus plugin

### Where it stops

CodeMirror line decorations are **line-granular**, so sentence granularity lights every line a sentence spans rather than splitting mid-line. Sentence splitting handles CJK and Western punctuation while avoiding `3.14`, `Mr.`, `e.g.`, `J. R.`, and `...`.

## Commands

- **Turn the lamp on / off**
- **Cycle granularity**
- **Diagnose: why is nothing dimmed** (copies the full state chain to the clipboard and shows a notice)

No default hotkeys are bound; assign shortcuts in Obsidian's keyboard settings if needed.

## How it works

Desk Lamp uses a CodeMirror 6 `ViewPlugin` with line decorations, recomputing the lit set from `EditorState` on selection changes and decorating only *visible* lines outside it. Each editor instance owns its focus state, handling splits and multiple windows independently.

## Development

```bash
npm ci && npm run verify
```

`npm run verify` runs dependency audit, README checks, typecheck, lint, engine tests against real editor state, production build, and bundle smoke test. Conventions live in `AGENTS.md`.

## License

MIT. Created by [@ouatis](https://github.com/ouatis), inspired by [Stille](https://github.com/michaellee/stille) by Michael Lee. Ribbon icon from [Phosphor Icons](https://phosphoricons.com); third-party notices live in [NOTICE.md](NOTICE.md).

## Desk Series

Part of SigiL's **Desk Series** — quiet instruments built under [Desk over panel](https://ouatis.com/2026/11/desk-over-panel/). Each tool does one job and works independently.

[Scriptorium](https://github.com/ouatis/obsidian-scriptorium) (Obsidian reading & writing theme) · [SIGIL](https://github.com/ouatis/hugo-theme-sigil) (Minimal Hugo theme) · [Faircopy](https://github.com/ouatis/obsidian-qinggao) (Obsidian CJK Markdown formatting plugin) · [Collate](https://github.com/ouatis/obsidian-bigao) (Obsidian split-view proofreading plugin) · [Skill Switchboard](https://github.com/ouatis/obsidian-skill-switchboard) (Obsidian Agent Skills sync plugin) · [All projects](https://ouatis.com/en/projects/) · [hi@ouatis.com](mailto:hi@ouatis.com)
