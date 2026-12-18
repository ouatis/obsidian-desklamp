# Review instructions

Failure in this repo means modifying user note content, reintroducing reading-view dimming or an unfocused-window toggle, breaking CJK sentence segmentation or Chinese frontmatter granularity (`行`/`句`/`段落`/`小节`), breaking `npm run verify` / bundle smoke, or desyncing the three-language READMEs. Treat any of those as **Important**.

- Every claim about behavior must cite an exact file path and line number.
- If a bug affects dimming boundaries (embeds, math, table rows, quotes), flag the pattern across all granularity modes.
- Remember esbuild minifies `main.js` (drops attribute quotes, alters whitespace); verify bundle assertions remain quote- and order-agnostic.
- Skip `package-lock.json`, minified bundle diff noise, and anything `npm run verify` already enforces.
- Style and naming suggestions are a **Nit**. Report five of those at most.
