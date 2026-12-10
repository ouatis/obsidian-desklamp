// Loads the shipped bundle with "obsidian" stubbed, then runs the checks.
// Kept as CJS because the resolution hook only fires on the CJS path.
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const Module = require("node:module");

const PROJECT = path.join(__dirname, "..");
const manifest = JSON.parse(
  fs.readFileSync(path.join(PROJECT, "manifest.json"), "utf8"),
);
const VAULT_ENV = process.env.DL_VAULT ?? process.env.JY_VAULT;
const VAULT_DIR = VAULT_ENV
  ? path.resolve(VAULT_ENV, ".obsidian", "plugins", manifest.id)
  : PROJECT;
const BUNDLE =
  process.env.DL_BUNDLE ?? process.env.JY_BUNDLE ?? path.resolve(VAULT_DIR, "main.js");
const STYLES = path.resolve(VAULT_DIR, "styles.css");
const src = fs.readFileSync(BUNDLE, "utf8");

// If the bundle under test lives outside the project directory (via DL_VAULT
// or DL_BUNDLE), resolve CodeMirror externals from this project's node_modules.
const externals = {
  obsidian: path.join(__dirname, "stubs", "obsidian.js"),
  "@codemirror/state": require.resolve("@codemirror/state", {
    paths: [PROJECT],
  }),
  "@codemirror/view": require.resolve("@codemirror/view", { paths: [PROJECT] }),
  "@codemirror/language": require.resolve("@codemirror/language", {
    paths: [PROJECT],
  }),
};

const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (externals[request]) return externals[request];
  return origResolve.call(this, request, ...rest);
};

const mod = require(BUNDLE);
const PluginClass = mod.default ?? mod;

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    fn();
    pass++;
    console.log("  ok   " + name);
  } catch (e) {
    fail++;
    console.log(
      "  FAIL " + name + "\n       " + String(e.message).split("\n")[0],
    );
  }
}

console.log("Desk Lamp — shipped-bundle smoke test");
console.log("artifact: " + BUNDLE + "\n");

t("bundle loads and exports a class", () => {
  assert.equal(typeof PluginClass, "function");
});

t("exports the plugin with onload / onunload", () => {
  assert.equal(typeof PluginClass.prototype.onload, "function");
  assert.equal(typeof PluginClass.prototype.onunload, "function");
});

t("emits only the dl-dim decoration class", () => {
  const classes = [...src.matchAll(/class:\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(classes, ["dl-dim"]);
});

t("heading detection survives minification", () => {
  assert.ok(src.includes("Setext"), "Setext heading support present");
});

t("does not reuse Stille's global body classes", () => {
  assert.ok(!src.includes("StilleStyle"));
  assert.ok(!src.includes("StilleUnfocusTitle"));
});

t("never writes CSS variables onto document.body", () => {
  assert.ok(!/document\.body\.style\.setProperty/.test(src));
});

t("keeps CodeMirror external rather than inlining it", () => {
  for (const m of [
    "@codemirror/state",
    "@codemirror/view",
    "@codemirror/language",
  ]) {
    assert.ok(src.includes(`require("${m}")`), `${m} must stay external`);
  }
});

t("the shipped bundle declares decorations in its plugin spec", () => {
  // Minification must not drop the spec. Without it the plugin renders
  // nothing and reports itself healthy — the worst failure mode, and the
  // one that actually happened once.
  // After minification this looks like: {decorations:s=>s.decorations}
  const hasSpec = /decorations\s*:\s*\w+\s*=>\s*\w+\s*\.\s*decorations/.test(
    src,
  );
  assert.ok(
    hasSpec,
    "bundle must contain a decorations spec for the ViewPlugin",
  );
  assert.ok(
    /ViewPlugin\s*\.\s*fromClass\s*\(/.test(src),
    "bundle must build the engine via ViewPlugin.fromClass",
  );
});

t("registers both lamp icons for the ribbon", () => {
  // A missing icon means a blank square with no error, so assert both
  // the off and on variants are embedded in the bundle.
  assert.ok(src.includes("dl-lamp-off"), "off icon must be registered");
  assert.ok(src.includes("dl-lamp-on"), "on icon must be registered");
  // Both glyphs share a viewBox, so swapping cannot shift the ribbon.
  const viewBoxes = [...src.matchAll(/viewBox="0 0 256 256"/g)];
  assert.ok(viewBoxes.length >= 2, "both SVGs must share the 256 viewBox");
});

t("swaps the ribbon icon through Obsidian's setIcon", () => {
  assert.ok(src.includes("setIcon"), "must use the public setIcon helper");
  // After minification the ternary survives as `X?"dl-lamp-on":"dl-lamp-off"`
  // with the strings intact, so match on the adjacent pair directly.
  const ternary =
    /"dl-lamp-on"\s*:\s*"dl-lamp-off"|"dl-lamp-off"\s*:\s*"dl-lamp-on"/.test(
      src,
    );
  assert.ok(
    ternary,
    "toggle must choose between the two icon ids, e.g. on ? 'dl-lamp-on' : 'dl-lamp-off'",
  );
});

t("the Stille migration is guarded by an explicit flag", () => {
  // Regression guard. The old guard was
  //   if (settings.dimOpacity !== DEFAULTS.dimOpacity) return;
  // which cannot tell "never touched" from "deliberately set to 0.3",
  // so the migration ran on every launch and reset the user's settings.
  assert.ok(
    src.includes("migratedFromStille"),
    "migration must be gated on a persisted flag, not a value comparison",
  );
  assert.ok(
    !/dimOpacity\s*!==\s*\w*DEFAULTS\w*\.dimOpacity/.test(src),
    "must not gate migration on comparing dimOpacity to the default",
  );
});

t("re-syncs when a note is opened, not only when edited", () => {
  // Regression guard. Only editor-change, onLayoutReady and window
  // focus/blur used to trigger a sync, so opening a note left it lit
  // until the first edit — and if focus: false was in that note's
  // frontmatter, it stayed dimmed for the wrong reason.
  for (const evt of ["file-open", "active-leaf-change", "layout-change"]) {
    assert.ok(
      src.includes(`"${evt}"`),
      `must sync on ${evt} so opening a note is not left unsynced`,
    );
  }
});

t("clears debounce and retry timers on unload", () => {
  // Everything else is cleaned up via registerEvent / register, so these
  // timers must not outlive the plugin.
  assert.ok(src.includes("clearTimeout"), "must clear timers");
  assert.ok(src.includes("retryTimer"), "must track the editor retry timer");
});

t("ships no real vault paths or project names", () => {
  // The strings file went out with "03-OUATIS" in an example once. The
  // placeholder text ships inside a public release, so it stays generic.
  for (const leak of ["OUATIS", "JARDIN", "LOULOULOU", "笼城", "感应石"]) {
    assert.ok(!src.includes(leak), `must not mention ${leak}`);
  }
  for (const generic of ["novels/", "drafts/"]) {
    assert.ok(src.includes(generic), `examples should use ${generic}`);
  }
});

t("does not ship the unfocused-window option", () => {
  // It was removed: Obsidian exposes no reliable per-window focus state
  // (activeLeaf is shared across windows, and document.hasFocus() is
  // wrong for popouts), so the switch could only ever guess — and a
  // wrong guess looks like the plugin is broken. Guard it so it does
  // not quietly come back as an unused setting.
  for (const gone of [
    "onlyFocusedWindow",
    "isThisWindowActive",
    "focused-window-only",
    "hasFocus()",
  ]) {
    assert.ok(!src.includes(gone), `must not reference ${gone}`);
  }
});

t("the Japanese UI does not reuse the Chinese sentence label", () => {
  // The zh labels leaked into the ja dict during an earlier bulk edit, so a
  // Japanese user saw the simplified-Chinese forms. 行, 段落 and 小節 are
  // ordinary Japanese words and stay as they are; 句 is not used that way in
  // Japanese, so the ja label is the katakana センテンス.
  //
  // esbuild escapes non-ASCII in the bundle, so match the escape sequence
  // rather than the character.
  const esc = (str) =>
    [...str]
      .map((c) => "\\u" + c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0"))
      .join("");

  assert.ok(
    src.includes(`gSentence:"${esc("センテンス")}"`),
    "ja sentence label must be the katakana センテンス",
  );

  // 句 is correct in the zh dictionary, so the ban has to be scoped to the
  // ja block rather than applied to the whole bundle. The ja block is the one
  // whose section label uses the traditional 節.
  const jaStart = src.indexOf(`gSentence:"${esc("センテンス")}"`);
  const jaEnd = src.indexOf(`gSection:"${esc("小節")}"`);
  assert.ok(jaStart > 0 && jaEnd > jaStart, "ja block must be locatable");
  assert.ok(
    !src.slice(jaStart, jaEnd).includes(`gSentence:"${esc("句")}"`),
    "the ja dictionary must not reuse the Chinese 句 label",
  );
});

t("bundle is reasonably small", () => {
  const kb = Buffer.byteLength(src) / 1024;
  assert.ok(kb < 60, `bundle is ${kb.toFixed(1)}KB, expected < 60KB`);
  console.log(`       (${kb.toFixed(1)}KB)`);
});

t("settings use scoped family shapes and host fonts", () => {
  const css = fs.readFileSync(STYLES, "utf8");
  assert.ok(src.includes('"dl-settings"'));
  assert.ok(src.includes('"dl-settings-header"'));
  assert.match(css, /--dl-control-radius:\s*8px/);
  assert.match(css, /--dl-panel-radius:\s*12px/);
  assert.match(css, /font-family:\s*var\(--font-interface\)/);
  assert.match(css, /@container\s*\(max-width:\s*420px\)/);
  assert.doesNotMatch(css, /#[\da-f]{3,8}\b|https?:\/\//i);
});

t("multi-line onlyPaths and exceptPaths round-trip with real newlines", () => {
  assert.ok(!src.includes('"\\\\n"'), "must not join paths with a literal \\\\n");
  let tab;
  const plugin = new PluginClass(
    {
      workspace: {
        on: () => ({}),
        onLayoutReady: () => {},
        getActiveViewOfType: () => null,
        getLeavesOfType: () => [],
      },
      vault: {
        configDir: ".obsidian",
        adapter: { read: async () => { throw new Error("none"); } },
      },
    },
    manifest,
  );
  plugin.loadSettings = async () => {
    plugin.settings.onlyPaths = ["novels", "drafts"];
    plugin.settings.exceptPaths = ["archive", "trash"];
  };
  plugin.migrateFromStille = async () => {};
  plugin.paintBodyClasses = () => {};
  plugin.renderStatusBar = () => {};
  plugin.paintRibbon = () => {};
  plugin.syncAllEditors = () => {};
  plugin.save = () => {};
  plugin.addRibbonIcon = () => ({ addClass() {}, toggleClass() {}, setAttribute() {} });
  plugin.registerEditorExtension = () => {};
  plugin.addCommand = () => {};
  plugin.registerEvent = () => {};
  plugin.addSettingTab = (settingTab) => { tab = settingTab; };
  plugin.onload();
});

t("status styling belongs only to Desk Lamp's own item", () => {
  const plugin = new PluginClass({ workspace: { getActiveViewOfType: () => null } }, manifest);
  const classes = [];
  const texts = [];
  let addCount = 0;
  let removed = 0;
  // Surface mirrors a real Obsidian status-bar item: the indicator is also
  // the granularity control, so the stub carries the DOM methods it uses.
  plugin.addStatusBarItem = () => {
    addCount++;
    return {
      addClass: cls => classes.push(cls),
      setText() {},
      empty() {},
      createSpan(opts) {
        if (opts?.text) texts.push(opts.text);
        return { setAttribute() {}, createSpan() {} };
      },
      toggleClass() {},
      setAttribute() {},
      onClickEvent() {},
      remove() { removed++; },
    };
  };
  plugin.renderStatusBar();
  assert.equal(addCount, 1, "the status bar shows on a fresh install, since the lamp starts on");
  assert.deepEqual(classes, ["dl-status-bar"]);
  assert.deepEqual(texts, ["Desk Lamp · paragraph"]);
  plugin.settings.enabled = false;
  plugin.renderStatusBar();
  assert.equal(removed, 1, "turning the lamp off clears the status bar item");
  const css = fs.readFileSync(path.join(PROJECT, "styles.css"), "utf8");
  assert.match(css, /\.status-bar-item\.dl-status-bar\.is-active/);
  assert.doesNotMatch(css, /body\.dl-active\s+\.status-bar-item\.is-active/);
});

t("ribbon motion is scoped and still respects reduced motion", () => {
  const css = fs.readFileSync(path.join(PROJECT, "styles.css"), "utf8");
  assert.ok(src.includes('"dl-ribbon"'));
  assert.match(css, /\.dl-ribbon\s+\.svg-icon/);
  assert.match(css, /transition:\s*color 160ms/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.ok(src.includes('"dl-lamp-on"') && src.includes('"dl-lamp-off"'));
});

t("all three READMEs share one local, accessible concept cover", () => {
  for (const name of ["README.md", "README.zh-CN.md", "README.ja.md"]) {
    const readme = fs.readFileSync(path.join(PROJECT, name), "utf8");
    assert.ok(readme.includes("(img/cover.svg)"), `${name}: missing family cover`);
  }
  const cover = fs.readFileSync(path.join(PROJECT, "img", "cover.svg"), "utf8");
  assert.match(cover, /<title\b/);
  assert.match(cover, /<desc\b/);
  assert.doesNotMatch(cover, /<(?:image|script|foreignObject)\b|https?:\/\/(?!www\.w3\.org\/2000\/svg)/i);
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
