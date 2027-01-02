<div align="center">

# Desk Lamp

_主灯を消して、小灯を一つだけ。_

[English](./README.md) | [简体中文](./README.zh-CN.md) | **日本語**

<a href="https://community.obsidian.md/plugins/desklamp"><img src="img/open-in-obsidian-button.svg" alt="Obsidian で Desk Lamp を開く" width="150"></a>

<p>
  <img src="https://img.shields.io/github/v/release/ouatis/obsidian-desklamp?style=flat-square&label=version&color=c24e18" alt="Latest release">
  <img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&query=$.desklamp.downloads&style=flat-square&logo=obsidian&logoColor=white&label=downloads&color=6d665d&cacheSeconds=3600" alt="Gallery downloads">
  <img src="https://img.shields.io/github/license/ouatis/obsidian-desklamp?style=flat-square&label=license&color=406e40" alt="MIT License">
  <a href="https://community.obsidian.md/plugins/desklamp"><img src="https://img.shields.io/badge/Obsidian-1.13.0%2B-6d665d?style=flat-square&logo=obsidian&logoColor=white" alt="Obsidian 1.13.0 or newer"></a>
</p>

</div>

![Desk Lamp：紙、光、フォーカス。プラグインのスクリーンショットではなく、コンセプトイラストです。](img/cover.svg)

書いている行・文・段落・節だけを残し、それ以外はすべて薄暗くする Obsidian プラグイン。

![Desk Lamp：長いチェックリストで、カーソルのある項目だけが明るく、他の行は薄暗くなっています。実際のスクリーンショット。](img/screenshot-list-focus.png)

それ以外の部分は設定した不透明度に沈みます。粒度は frontmatter でノート単位に固定でき、適用範囲はフォルダで絞り込めます。埋め込み・数式・表・画像行・コードブロック・プロパティ領域はデフォルトで明るく保たれ、設定で個別に切り替えられます。プラグインを初めて有効化したときはランプが自動で点灯するので、すぐに効果が確認できます。オン/オフの状態は再起動後も保持され、リボンのアイコンがそれを示します。

静かなパネル、細い線、短い状態遷移は Scriptorium、Faircopy、Collate、Skill Switchboard と共通の視覚リズムです。フォントと配色は Obsidian のテーマに従い、同系の製品は必要ありません。既定の表示言語は英語で、設定から中国語または日本語を選べます。

> [!NOTE]
> 閲覧ビューは意図的に非対応です。閲覧時にはカーソルがないため、フォーカスは前回の位置からの推測になりますし、読んでいる文書の大部分を暗くしては読みにくくなるだけです。この機能は実装し、試し、削除しました。

## インストール

Obsidian 1.13.0 以降が必要です。

**Obsidian から**：コミュニティプラグインを有効にし、**設定 → コミュニティプラグイン → 参照**で「Desk Lamp」を検索。掲載ページは
[community.obsidian.md/plugins/desklamp](https://community.obsidian.md/plugins/desklamp)。直接開く場合は [Obsidian で開く](obsidian://show-plugin?id=desklamp)。

手動の場合：[最新リリース](https://github.com/ouatis/obsidian-desklamp/releases)から
`main.js`・`manifest.json`・`styles.css` をダウンロードし、
`<vault>/.obsidian/plugins/desklamp/` に入れて、**設定 → コミュニティプラグイン**で有効化します。


## 特徴

- **4 段階の粒度**——行、センテンス、段落（ソフトラップ全体）、小節（同レベルの次の見出しまで）
- **ノート単位の上書き**——frontmatter の `focus: false` でそのノートをオフ。`focus: section`
  や `focus: 小節` でそのノートだけ粒度を固定。日本語名（`行` / `センテンス` / `段落` / `小節`）や中国語名（`句` / `小节` など）もそのまま使えます
- **適用範囲ルール**——特定フォルダに限定、特定パスを除外
- **暗くしない対象**——埋め込み・数式・表・画像行・コードブロック・プロパティ領域はデフォルトで明るく保たれます（いずれも個別切替可）。引用 / Callout も設定で追加できます
- **マルチカーソル**——カーソルごとに独立して点灯範囲を計算
- **不透明度スライダー** 0–1、0–500 ms の遷移は `prefers-reduced-motion` を尊重
- **リボンとステータスバーのランプ**——どちらも同じランプの形で、オフはアウトライン、オンは塗りつぶし。ステータスバーの項目は現在の粒度も表示し、クリックで切り替え、設定で非表示にできます。
- 以前使っていたフォーカス系プラグインから不透明度を引き継ぐので、乗り換えが段差になりません

### 限界

CodeMirror の行デコレーションは**行単位**です。センテンス粒度では、現在の文がまたぐ行全体が点灯します（1 行に複数の文があればその行全体が、1 文が複数行にまたがればその複数行が点灯します）。行内で分割するには mark デコレーションが必要ですが、フォーカスツールで「半分だけ明るい行」は読みにくいため採用していません。

文の分割は CJK と西洋の句読点を扱い、よくある落とし穴を避けます：`3.14` のピリオド、`Mr.` や `e.g.` の略称、`J. R.` のような頭文字、そして `...` は 3 つのピリオドではなく 1 つの省略符として扱います。

## コマンド

- **ランプをオン / オフ**
- **粒度を切替**
- **診断：なぜ暗くならないのか**

3 つすべてコマンドパレットにあります。デフォルトのホットキーは設定していません——既存のホットキーとの衝突を避けるためです。必要なら Obsidian のホットキー設定で割り当ててください。

ランプが何もしないように見えるときは **診断：なぜ暗くならないのか** を実行してください——スイッチ・粒度・ノート・適用範囲・接続中のエディタ・実際に装飾クラスの付いた行数という判定の連鎖をクリップボードにコピーし、通知で結論を示します。

## 仕組み

Desk Lamp は CodeMirror 6 の `ViewPlugin` で行デコレーションを行います。点灯範囲は選択範囲が変わるたびに `EditorState` から計算され、装飾クラスが付くのは*可視範囲内*の点灯範囲外の行だけです。

各エディタが自分のフォーカス状態を持つため、分割ペインや複数ウィンドウでもエディタ単位で動きます。任意のタイトル調光、リボン、Desk Lamp 自身のステータスバー項目には、それぞれ別の UI クラスを使います。

## 開発

```bash
npm ci && npm run verify
```

`npm run verify` が唯一のゲートです——依存監査、README チェック、型チェック、lint、実際のエディタ状態に対するエンジンテスト、本番ビルド、そしてバンドルのスモークテストまで。運用ルールは `AGENTS.md` にあります。

作者 [@ouatis](https://github.com/ouatis)。インスピレーション:
[Stille](https://github.com/michaellee/stille)。リボンアイコン:
[Phosphor Icons](https://phosphoricons.com)。

この日本語 README は機械翻訳を整えたものです。母語話者による修正を歓迎します。

## ライセンス

[MIT](LICENSE)。サードパーティ表記は [NOTICE.md](NOTICE.md) を参照してください。

## デスクシリーズ

SigiL の**デスクシリーズ**の一部です。[Desk over panel](https://ouatis.com/2026/11/desk-over-panel/)（英語）の設計思想に沿い、いずれも単体で動作します。

[Scriptorium](https://github.com/ouatis/obsidian-scriptorium)（Obsidian 長文テーマ） · [SIGIL](https://github.com/ouatis/hugo-theme-sigil)（ミニマルな Hugo テーマ） · [Faircopy](https://github.com/ouatis/obsidian-qinggao)（Obsidian 日中英混植整形・入力プラグイン） · [Collate](https://github.com/ouatis/obsidian-bigao)（Obsidian 分割校正プラグイン） · [Skill Switchboard](https://github.com/ouatis/obsidian-skill-switchboard)（Obsidian スキル管理・配布プラグイン） · [プロジェクト一覧](https://ouatis.com/ja/projects/) · [hi@ouatis.com](mailto:hi@ouatis.com)
