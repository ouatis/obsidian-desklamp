# AGENTS.md — Desk Lamp

Obsidian 单灯专注写作插件（`manifest.json` id `desklamp`，`isDesktopOnly: false`，已入官方社区库）：调暗当前工作行/句/段/节以外的一切。遵循 **Desk over panel**（https://ouatis.com/2026/11/desk-over-panel/）：3 条核心命令、极简设置、嵌入/公式/表格行默认点亮、原生处理中英标点与中文 frontmatter 粒度名（`行`/`句`/`段落`/`小节`）、不写回用户笔记。

## 构建与验证

```bash
npm run verify        # 全链：audit:deps → check:readme → typecheck → lint → engine 测试 → build → bundle 冒烟
npm run install:vault # 显式安装构建产物到本地 vault（默认探测 ~/Documents/JARDIN 或 DL_VAULT）
npm run dev           # esbuild watch
```

CI 的 `verify`（外加性能探针）以 `needs: verify` 把守 `release` 作业——**verify 不过，发版不启动**。

## 不可破坏的约定

- **阅读视图刻意不支持**：没有光标，焦点只能靠猜，边读边调暗反而难读——不要“修”它。
- **不加回非聚焦窗口开关**：Obsidian 不暴露可靠的按窗口焦点状态，靠猜会导致误判。
- **构建产物断言写法**：esbuild 经 minify 会剥除属性引号、将逗号变空格，对 `main.js` 的任何 grep 必须与引号和顺序无关。
- **三语同步与发版**：`README.md` / `README.zh-CN.md` / `README.ja.md` 同步更新；发版前按 `fix:` → `patch`、`feat:`/默认行为变化 → `minor` 运行 `npm version patch|minor --no-git-tag-version` 同步 package/manifest/versions，提交并打与 manifest 一致的 tag（`release.yml` 挂 `dist/` 三件套）。
