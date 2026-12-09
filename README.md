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

An Obsidian plugin that dims everything except the line, sentence, paragraph,
or section you are working on.

![Desk Lamp: a long checklist with the item under the caret lit and every other line dimmed. Real screenshot.](img/screenshot-list-focus.png)

The rest of the note falls back at an opacity you set. Granularity can be
pinned per note through frontmatter, scoped to folders, and lines holding an
embed, a formula, or a table always stay lit — images, code blocks, and the
Properties block can stay lit too, each switchable in settings. The lamp
turns itself on the first time you enable the plugin, so you see the effect
immediately; the on/off state is then remembered across restarts, and the
ribbon icon shows it.

Quiet panels, thin rules and small transitions share a visual rhythm with
Scriptorium, Skill Switchboard and Collate. The interface still follows your
Obsidian theme's fonts and colors; no sibling product is required. English is
the default, with Chinese and Japanese available in settings.

> [!NOTE]
> Reading view is deliberately not supported. There is no caret there, so the
> focus has to be guessed from where you last were, and dimming most of a
> document while you are reading it makes the document harder to read. The
> feature was built, tried, and removed.

## Install

Requires Obsidian 1.13.0 or newer.

**From Obsidian:** enable community plugins, then open
**Settings → Community plugins → Browse** and search for **Desk Lamp**. The
listing lives at
[community.obsidian.md/plugins/desklamp](https://community.obsidian.md/plugins/desklamp).
Or [open it directly in Obsidian](obsidian://show-plugin?id=desklamp).

Manual, if you prefer: download `main.js`, `manifest.json` and `styles.css`
from the
[latest release](https://github.com/ouatis/obsidian-desklamp/releases) and put
them in `<vault>/.obsidian/plugins/desklamp/`, then enable it under
**Settings → Community plugins**.


## Features

- **Four granularities** — line, sentence, paragraph (the whole
  soft-wrapped paragraph), section (up to the next heading of the same level)
- **Per-note overrides** — frontmatter `focus: false` switches a note off;
  `focus: section` pins its granularity without touching anything else.
  Chinese granularity names work too: `行` / `句` / `段落` / `小节`
- **Scope rules** — limit to certain folders, exclude others
- **Never dims** lines holding an embed, a formula or a table — and, by
  default, image lines, code blocks and the Properties block too; quotes
  and callouts can join them in settings
- **Multi-caret** — every caret computes its own lit range
- **Opacity slider** 0–1, and a 0–500 ms transition that respects
  `prefers-reduced-motion`
- **Ribbon and status bar lamps** — the same lamp shape in both places,
  outline when off and filled when on. The status bar item also shows the
  current granularity; click it to cycle, or hide it in settings.
- Adopts the opacity from a previously installed focus plugin, so switching over is not a jump

### Where it stops

CodeMirror's line decorations are **line-granular**, so sentence granularity
lights the lines a sentence occupies — a line holding three sentences lights
all three. Splitting inside a line needs mark decorations, which reads oddly
for a focus tool (half a sentence bright, half dim).

Sentence splitting handles CJK and Western punctuation and avoids the usual
traps: the dot in `3.14`, abbreviations like `Mr.` and `e.g.`, single initials
like `J. R.`, and treating `...` as one boundary rather than three.

## Commands

- **Turn the lamp on / off**
- **Cycle granularity**
- **Diagnose: why is nothing dimmed**

All three live in the command palette. The plugin ships without default
hotkeys so it cannot collide with yours — assign shortcuts in Obsidian's
keyboard settings if you want them.

If the lamp seems to do nothing, run **Diagnose: why is nothing dimmed** — it
reports the whole chain (switch, granularity, note, scope, editors attached,
lines actually carrying the decoration class) onto the clipboard and shows the
verdict in a notice.

## How it works

Desk Lamp uses a CodeMirror 6 `ViewPlugin` with line decorations. The lit set
is computed from `EditorState` on every selection change, and only the
*visible* lines outside it get a decoration class.

Each editor instance owns its focus state, so split panes and multiple windows
are handled per editor rather than globally. Separate UI classes mark the
optional title dimming, the ribbon and Desk Lamp's own status bar item.

## Development

```bash
npm ci && npm run verify
```

`npm run verify` is the whole gate: dependency audit, typecheck, lint, engine
tests against real editor state, production build, and the bundle smoke test.
Conventions live in `AGENTS.md`.

Created by [@ouatis](https://github.com/ouatis). Inspired by
[Stille](https://github.com/michaellee/stille) by Michael Lee. Ribbon icon from
[Phosphor Icons](https://phosphoricons.com). Third-party notices:
[NOTICE.md](NOTICE.md).

## More from SigiL

[Scriptorium](https://github.com/ouatis/obsidian-scriptorium) (Obsidian long-form theme) · [Collate (比稿)](https://github.com/ouatis/obsidian-bigao) (Obsidian side-by-side diff plugin) · [Faircopy (清稿)](https://github.com/ouatis/obsidian-qinggao) (Obsidian CJK Markdown formatting plugin) · [Skill Switchboard](https://github.com/ouatis/obsidian-skill-switchboard) (Agent Skills sync plugin) · [SIGIL](https://github.com/ouatis/hugo-theme-sigil) (Minimal Hugo blog theme) · [All projects](https://ouatis.com/en/projects/)
