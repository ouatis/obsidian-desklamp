# Contributing to Desk Lamp

Issues and pull requests are welcome in English or Simplified Chinese.

Desk Lamp follows **Desk over panel**: one focused job (dimming everything outside the active line, sentence, paragraph, or section) with three core commands and minimal settings. Before adding new controls or modes, open an issue to discuss scope.

## Reporting issues

Include your Obsidian version, operating system, active theme, reproduction steps, and the output of **Diagnose: why is nothing dimmed** if dimming does not trigger as expected. For security concerns, see [SECURITY.md](./SECURITY.md).

## Development setup

Requires Node.js 22+.

```bash
npm ci
npm run verify
```

`npm run verify` runs the dependency audit, README check, TypeScript check, ESLint, engine tests, production build, and bundle smoke tests. Keep changes passing `npm run verify` before opening a pull request.

## Boundaries and review expectations

- Read [AGENTS.md](./AGENTS.md) and [REVIEW.md](./REVIEW.md) before changing CodeMirror decorations or focus-range logic.
- Reading view and unfocused-window dimming are intentionally out of scope; do not reintroduce them.
- Keep `README.md`, `README.zh-CN.md`, and `README.ja.md` in sync, and never commit `main.js`, `data.json`, or vault-specific paths.

## License

Contributions are licensed under the MIT License (see [LICENSE](./LICENSE)).
