<div align="center">

# Desk Lamp

_房间大灯关掉，只留一盏。_

[English](./README.md) | **简体中文** | [日本語](./README.ja.md)

<a href="https://community.obsidian.md/plugins/desklamp"><img src="img/open-in-obsidian-button.svg" alt="在 Obsidian 中打开 Desk Lamp" width="150"></a>

<p>
  <img src="https://img.shields.io/github/v/release/ouatis/obsidian-desklamp?style=flat-square&label=version&color=c24e18" alt="Latest release">
  <img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&query=$.desklamp.downloads&style=flat-square&logo=obsidian&logoColor=white&label=downloads&color=6d665d&cacheSeconds=3600" alt="Gallery downloads">
  <img src="https://img.shields.io/github/license/ouatis/obsidian-desklamp?style=flat-square&label=license&color=406e40" alt="MIT License">
  <a href="https://community.obsidian.md/plugins/desklamp"><img src="https://img.shields.io/badge/Obsidian-1.13.0%2B-6d665d?style=flat-square&logo=obsidian&logoColor=white" alt="Obsidian 1.13.0 or newer"></a>
</p>

</div>

![Desk Lamp：纸、光与焦点。这是概念插画，不是插件截图。](img/cover.svg)

一款 Obsidian 插件：把你正在写的那一行、那一句、那一段或那一节留下，其余全部调暗。

![Desk Lamp：一段长清单里，光标所在的一项保持清晰，其余全部调暗。真实截图。](img/screenshot-list-focus.png)

其余内容退到你设定的不透明度。粒度可以用 frontmatter 单篇指定，范围可以按文件夹限定；含嵌入块、公式、表格、图片、代码块和属性区的行默认保持清晰，并各自提供独立开关。首次启用插件时台灯会自动点亮，让你立刻看到效果；之后开关状态跨重启记住，丝带图标随明灭。

安静的面板、细线与短促的状态过渡，与 Scriptorium、Faircopy、Collate、Skill Switchboard 共享视觉节奏。界面字体和颜色仍跟随你的 Obsidian 主题，不要求安装任何同类产品。默认英文，可在设置中选择中文或日文。

> [!NOTE]
> 刻意不支持阅读视图。阅读时没有光标，焦点只能靠上次的位置去猜；而且读文档时把大半篇调暗，只会更难读。这个功能做过、试过、删掉了。

## 安装

需要 Obsidian 1.13.0 或更新版本。

**从 Obsidian 安装**：开启第三方插件后，设置 → 第三方插件 → 浏览，搜「Desk Lamp」即可。条目页在
[community.obsidian.md/plugins/desklamp](https://community.obsidian.md/plugins/desklamp)。也可以直接在 Obsidian 里打开：[安装 Desk Lamp](obsidian://show-plugin?id=desklamp)。

手动安装：从
[最新 release](https://github.com/ouatis/obsidian-desklamp/releases)
下载 `main.js`、`manifest.json` 和 `styles.css`，放进
`<vault>/.obsidian/plugins/desklamp/`，再到 **设置 → 第三方插件** 里启用。


## 特性

- **四档粒度**：行、句、段落（整个软换行段）、小节（到同级下一个标题为止）
- **单篇覆盖**：frontmatter 写 `focus: false` 关闭这一篇；写 `focus: section`
  或 `focus: 小节` 为这一篇单独指定粒度，不影响其他笔记。中文粒度名直接可用：
  `行` / `句` / `段落` / `小节`（也兼容日文 `センテンス` / `小節`）
- **范围规则**：按文件夹限定、排除指定路径
- **始终清晰豁免**：默认不调暗含嵌入块、公式、表格、图片、代码块与属性区的行（各项均可独立开关）；引用块 / Callout 也可在设置里加入
- **多光标**：每个光标各算各的亮区
- **不透明度** 0–1 可调，0–500 ms 过渡尊重 `prefers-reduced-motion`
- **丝带与状态栏指示灯**：两处同款灯形，灭时描边，亮时填充。状态栏项还会显示当前粒度；点击切换，也可在设置里隐藏。
- 从你之前装过的聚焦插件继承不透明度，切换过来不是一次跳变

### 止于何处

CodeMirror 的行级装饰是**整行粒度**：句粒度点亮的是当前句子所跨的整行（一行里有几句，就整行一起亮；一句跨多行，就多行一起亮）。行内切分需要 mark 装饰，但对聚焦工具来说「半句亮、半句暗」读起来很怪。

句切分处理中西文标点，并避开常见的坑：`3.14` 的点、`Mr.` 和 `e.g.` 这类缩写、`J. R.` 这样的姓名首字母，以及把 `...` 当作一个省略号而不是三个句点。

## 命令

- **开 / 关台灯**
- **切换粒度**
- **诊断：为什么没有变暗**

三个命令都在命令面板。默认不占用快捷键，避免与你已有的冲突，需要的话在
Obsidian 的快捷键设置里自行指定。

台灯看似没反应时，跑一下 **诊断：为什么没有变暗**：它会把整条链路（总开关、粒度、当前笔记、范围、挂载的编辑器数、实际带装饰类的行数）复制到剪贴板，通知条给出结论。

## 工作原理

Desk Lamp 用 CodeMirror 6 的 `ViewPlugin` 做行级装饰。每次选区变化时从
`EditorState` 算出亮区，可见范围内、亮区之外的行才挂装饰类。

每个编辑器实例自持聚焦状态，分屏和多窗口各管各的。可选的标题调暗、丝带图标和 Desk Lamp 自己的状态栏项，另用界面样式类标记。

## 开发

```bash
npm ci && npm run verify
```

`npm run verify` 是完整的门禁：依赖审计、README 检查、类型检查、lint、跑在真实编辑器状态上的引擎测试、生产构建，以及构建产物冒烟测试。维护约定见 `AGENTS.md`。

作者 [@ouatis](https://github.com/ouatis)。灵感来自
[Stille](https://github.com/michaellee/stille)。丝带图标出自
[Phosphor Icons](https://phosphoricons.com)。

语言选择会随笔记库保存，后续打开仍使用你选择的语言。

## 许可证

[MIT](LICENSE)。第三方声明见 [NOTICE.md](NOTICE.md)。

## 书桌系列

属于 SigiL 的**书桌系列**——遵循 [Desk over panel](https://ouatis.com/2026/11/desk-over-panel/)（英文）的克制工具群，每件只做一件事、均可独立使用。

[Scriptorium](https://github.com/ouatis/obsidian-scriptorium)（Obsidian 长文读写主题） · [SIGIL](https://github.com/ouatis/hugo-theme-sigil)（极简 Hugo 主题） · [Faircopy](https://github.com/ouatis/obsidian-qinggao)（Obsidian 中英文混排与输入插件） · [Collate](https://github.com/ouatis/obsidian-bigao)（Obsidian 原生分屏审校插件） · [Skill Switchboard](https://github.com/ouatis/obsidian-skill-switchboard)（Obsidian 技能维护与分发插件） · [全部项目](https://ouatis.com/projects/) · [hi@ouatis.com](mailto:hi@ouatis.com)
