# AGENTS.md

给在这台机器上干活的 AI Agent(以及偶尔失忆的人类)。

## 这是什么

Desk Lamp——Obsidian 插件:把你正在工作的行/句/段/节以外的一切调暗。
已进入官方社区插件库(community.obsidian.md/plugins/desklamp)。

## 构建与验证

```bash
npm run verify        # 全链:audit:deps → check:readme → typecheck → lint → engine 测试 → build → bundle 冒烟
npm run install:vault # 显式将构建产物安装到本地 vault（默认探测 ~/Documents/JARDIN 或 JY_VAULT）
npm run dev           # esbuild watch
```

CI 的 verify 作业跑同一条链(外加性能探针),并以 `needs: verify` 把守
release 作业——**verify 不过,发版不启动**。别绕过它。

## 地图

- `src/engine.ts` —— 调暗逻辑本体(纯函数,`test/engine.test.mjs` 单测)。
- `src/main.ts` —— Obsidian 接线(编辑器装饰、ribbon、设置)。
- `src/settings.ts` —— 设置类型、默认值与设置页（`JingyidianSettingTab`）。
- `src/strings.ts` —— 多语言 UI 字符串。
- `test/bundle.smoke.cjs` —— 直接加载根目录构建产物 `main.js` 做冒烟（亦可通过 `JY_VAULT` / `JY_BUNDLE` 指向外部副本；`scripts/install-vault.mjs` 负责显式把插件装进本地 vault）。
- `manifest.json` —— id `desklamp`;`isDesktopOnly: false`。

## 设计理念（Desk over panel）

本项目遵循 **Desk over panel**（https://ouatis.com/2026/11/desk-over-panel/）设计理念：软件应像一张安静的书桌，而不是布满仪表与开关的控制台。

- **主次与静默**：一盏台灯只照亮当前思考的片段，其余内容自然退后；界面遵循宿主主题字族与配色，不添加多余面板或常驻装饰。
- **有立场的默认品味**：保持 3 条核心命令与极简设置，不为边缘场景堆叠开关；嵌入、公式、表格行默认始终保持点亮。
- **顺应母语与媒介**：句子切分原生处理中英文标点与常见缩写/小数陷阱，支持中文 frontmatter 粒度名（`行` / `句` / `段落` / `小节`）。
- **诚实与可逆**：绝不猜测不可靠状态，不写回用户笔记内容；一旦特性妨碍阅读或写作，果断删除。

## 约定

- **阅读视图刻意不支持**:那里没有光标,焦点只能靠猜;边读边调暗只会
  更难读。不要"修"它。
- **不加回非聚焦窗口开关**:Obsidian 不暴露可靠的按窗口焦点状态,靠猜只会导致误判。
- README 三语(en / README.zh-CN.md / README.ja.md)——改动同步三份。
- 发布前按改动选 `npm version patch|minor --no-git-tag-version`（`fix:` → patch，`feat:` 或默认行为变化 → minor）同步 package/manifest/versions，再提交并打与 manifest 版本一致的 tag(release.yml 构建并挂 dist/ 三件套)。
- esbuild 产物经 minify:属性引号会被剥、逗号会变空格——对构建产物的
  任何 grep 必须引号与顺序无关。
