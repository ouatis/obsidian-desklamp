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
const VAULT_ENV = process.env.DL_VAULT;
const VAULT_DIR = VAULT_ENV
  ? path.resolve(VAULT_ENV, ".obsidian", "plugins", manifest.id)
  : PROJECT;
const BUNDLE =
  process.env.DL_BUNDLE ?? path.resolve(VAULT_DIR, "main.js");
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

const obsidianStub = require("./stubs/obsidian.js");

const tests = [];
function t(name, fn) {
  tests.push([name, fn]);
}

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
  assert.ok(src.includes("dl-lamp-off"), "off icon must be registered");
  assert.ok(src.includes("dl-lamp-on"), "on icon must be registered");
  const viewBoxes = [...src.matchAll(/viewBox="0 0 256 256"/g)];
  assert.ok(viewBoxes.length >= 2, "both SVGs must share the 256 viewBox");
});

t("swaps the ribbon icon through Obsidian's setIcon", () => {
  assert.ok(src.includes("setIcon"), "must use the public setIcon helper");
  const ternary =
    /"dl-lamp-on"\s*:\s*"dl-lamp-off"|"dl-lamp-off"\s*:\s*"dl-lamp-on"/.test(
      src,
    );
  assert.ok(
    ternary,
    "toggle must choose between the two icon ids, e.g. on ? 'dl-lamp-on' : 'dl-lamp-off'",
  );
});

t("the Stille migration is guarded by an explicit flag and freshInstall", async () => {
  assert.ok(
    src.includes("migratedFromStille"),
    "migration must be gated on a persisted flag, not a value comparison",
  );
  assert.ok(
    !/dimOpacity\s*!==\s*\w*DEFAULTS\w*\.dimOpacity/.test(src),
    "must not gate migration on comparing dimOpacity to the default",
  );

  // Existing user (non-null data without migratedFromStille) must NOT be reset to line granularity.
  const existing = new PluginClass(
    {
      workspace: { getLeavesOfType: () => [], getActiveViewOfType: () => null },
      vault: {
        configDir: ".obsidian",
        adapter: { read: async () => JSON.stringify({ unfocusedLevel: 0.2 }) },
      },
    },
    manifest,
  );
  existing.loadData = async () => ({ granularity: "section" });
  existing.save = async () => {};
  await existing.loadSettings();
  await existing.migrateFromStille();
  assert.equal(existing.settings.granularity, "section");
  assert.equal(existing.settings.migratedFromStille, true);

  // Fresh install with empty {} Stille data.json must NOT reset granularity to line.
  const emptyStille = new PluginClass(
    {
      workspace: { getLeavesOfType: () => [], getActiveViewOfType: () => null },
      vault: {
        configDir: ".obsidian",
        adapter: { read: async () => "{}" },
      },
    },
    manifest,
  );
  emptyStille.loadData = async () => null;
  emptyStille.save = async () => {};
  await emptyStille.loadSettings();
  await emptyStille.migrateFromStille();
  assert.equal(emptyStille.settings.granularity, "paragraph");
});

t("re-syncs on workspace, metadataCache, and vault rename events", () => {
  for (const evt of [
    "file-open",
    "active-leaf-change",
    "layout-change",
    "changed",
    "resolved",
    "rename",
  ]) {
    assert.ok(
      src.includes(`"${evt}"`),
      `must sync on ${evt} so notes stay in sync`,
    );
  }
});

t("clears debounce/retry timers, icons, and popout body classes on unload", () => {
  assert.ok(src.includes("clearTimeout"), "must clear timers");
  assert.ok(src.includes("retryTimer"), "must track the editor retry timer");

  const popoutRemoved = [];
  const popoutDoc = {
    body: {
      classList: {
        toggle() {},
        remove: (...cls) => popoutRemoved.push(...cls),
      },
    },
    defaultView: { closed: false },
  };
  const removedIcons = [];
  const origRemoveIcon = obsidianStub.removeIcon;
  try {
    obsidianStub.removeIcon = (id) => removedIcons.push(id);
    const plugin = new PluginClass(
      { workspace: { getLeavesOfType: () => [] } },
      manifest,
    );
    plugin.activeDocs.add(popoutDoc);
    plugin.onunload();
    assert.ok(popoutRemoved.includes("dl-active"));
    assert.deepEqual(removedIcons, ["dl-lamp-off", "dl-lamp-on"]);
  } finally {
    obsidianStub.removeIcon = origRemoveIcon;
  }
});

t("ships no real vault paths or project names", () => {
  for (const leak of ["OUATIS", "JARDIN", "LOULOULOU", "笼城", "感应石", "Jing Yi Dian"]) {
    assert.ok(!src.includes(leak), `must not mention ${leak}`);
  }
  for (const generic of ["novels/", "drafts/"]) {
    assert.ok(src.includes(generic), `examples should use ${generic}`);
  }
});

t("does not ship the unfocused-window option", () => {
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
  const esc = (str) =>
    [...str]
      .map((c) => "\\u" + c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0"))
      .join("");

  assert.ok(
    src.includes(`gSentence:"${esc("センテンス")}"`),
    "ja sentence label must be the katakana センテンス",
  );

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

t("settings use Obsidian 1.16 .setting-items selectors, scoped family shapes, and smooth line brightening", () => {
  const css = fs.readFileSync(STYLES, "utf8");
  assert.ok(src.includes('"dl-settings"'));
  assert.ok(src.includes('"dl-settings-header"'));
  assert.match(css, /\.dl-settings\s*>\s*\.setting-items\s*>\s*\.setting-item/);
  assert.match(css, /body\.dl-active\s+\.cm-editor\s+\.cm-line/);
  assert.match(css, /--dl-control-radius:\s*8px/);
  assert.match(css, /--dl-panel-radius:\s*12px/);
  assert.match(css, /font-family:\s*var\(--font-interface\)/);
  assert.match(css, /@container\s*\(max-width:\s*420px\)/);
  assert.doesNotMatch(css, /#[\da-f]{3,8}\b|https?:\/\//i);
});

t("multi-line onlyPaths and exceptPaths round-trip with real newlines and mobile hides status bar settings", async () => {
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
      metadataCache: { on: () => ({}) },
      vault: {
        configDir: ".obsidian",
        on: () => ({}),
        adapter: { read: async () => { throw new Error("none"); } },
      },
    },
    manifest,
  );
  plugin.loadSettings = async () => {
    plugin.settings.onlyPaths = ["novels/", "drafts/"];
    plugin.settings.exceptPaths = ["archive/", "trash/"];
  };
  plugin.migrateFromStille = async () => {};
  plugin.paintBodyClasses = () => {};
  plugin.renderStatusBar = () => {};
  plugin.paintRibbon = () => {};
  plugin.syncAllEditors = () => {};
  plugin.save = async () => {};
  plugin.addRibbonIcon = () => ({ addClass() {}, toggleClass() {}, setAttribute() {} });
  plugin.registerEditorExtension = () => {};
  plugin.addCommand = () => {};
  plugin.registerEvent = () => {};
  plugin.addSettingTab = (settingTab) => { tab = settingTab; };
  await plugin.onload();
  assert.ok(tab, "setting tab must be registered on onload");
  assert.equal(tab.getControlValue("onlyPaths"), "novels/\ndrafts/");
  assert.equal(tab.getControlValue("exceptPaths"), "archive/\ntrash/");
  tab.update = () => {};
  await tab.setControlValue("onlyPaths", "foo/\n\nbar/\n");
  assert.deepEqual(plugin.settings.onlyPaths, ["foo/", "bar/"]);

  // Mobile hides desktop-only status bar settings.
  const origMobile = obsidianStub.Platform.isMobile;
  try {
    obsidianStub.Platform.isMobile = false;
    const desktopKeys = tab.getSettingDefinitions()[0].items.map((it) => it.control?.key).filter(Boolean);
    assert.ok(desktopKeys.includes("showStatusBar"));
    obsidianStub.Platform.isMobile = true;
    const mobileKeys = tab.getSettingDefinitions()[0].items.map((it) => it.control?.key).filter(Boolean);
    assert.ok(!mobileKeys.includes("showStatusBar"));
    assert.ok(!mobileKeys.includes("statusText"));
  } finally {
    obsidianStub.Platform.isMobile = origMobile;
  }
});

t("diagnose reports Reading view, out-of-scope, full opacity, case-insensitive frontmatter, and clipboard errors accurately", async () => {
  const notices = [];
  const OrigNotice = obsidianStub.Notice;
  const origClipboard = globalThis.navigator?.clipboard;
  const makeView = (path, mode) => {
    const v = new obsidianStub.MarkdownView();
    v.file = { path };
    v.getMode = () => mode;
    v.editor = { cm: { dom: { querySelectorAll: () => [] } } };
    return v;
  };
  const fakeFile = new obsidianStub.TFile();
  try {
    obsidianStub.Notice = class {
      constructor(msg) { notices.push(msg); }
    };
    const buildPlugin = (view, fmObj) => {
      const p = new PluginClass(
        {
          workspace: {
            getActiveViewOfType: () => view,
            getLeavesOfType: () => (view ? [{ view }] : []),
          },
          vault: { getAbstractFileByPath: () => fakeFile },
          metadataCache: { getFileCache: () => ({ frontmatter: fmObj }) },
        },
        manifest,
      );
      return p;
    };

    // Case-insensitive frontmatter key lookup ("Focus" matches configured "focus").
    const fmPlugin = buildPlugin(makeView("a.md", "source"), { Focus: "section" });
    assert.equal(fmPlugin.frontmatterFlag("a.md"), "section");

    // Reading view verdict.
    const rvPlugin = buildPlugin(makeView("a.md", "preview"), {});
    await rvPlugin.diagnose();
    assert.ok(notices.at(-1).includes("Reading view"));

    // Out-of-scope verdict.
    const scopePlugin = buildPlugin(makeView("other/a.md", "source"), {});
    scopePlugin.settings.onlyPaths = ["novels/"];
    await scopePlugin.diagnose();
    assert.ok(notices.at(-1).includes("excluded by scope rules"));

    // Opacity 1.0 verdict + clipboard rejection handling.
    const fullOpacityPlugin = buildPlugin(makeView("a.md", "source"), {});
    fullOpacityPlugin.settings.dimOpacity = 1;
    if (globalThis.navigator) {
      Object.defineProperty(globalThis.navigator, "clipboard", {
        value: { writeText: async () => { throw new Error("denied"); } },
        configurable: true,
      });
    }
    await fullOpacityPlugin.diagnose();
    assert.ok(notices.at(-1).includes("opacity is set to 1"));
    if (globalThis.navigator) {
      assert.ok(notices.at(-1).includes("could not copy report to clipboard"));
    }

    // syncAllEditors schedules a retry when an editing MarkdownView has no editor.cm yet.
    const lateView = new obsidianStub.MarkdownView();
    lateView.file = { path: "late.md" };
    lateView.getMode = () => "source";
    lateView.editor = {};
    lateView.containerEl = {
      classList: { toggle() {}, remove() {} },
      style: { setProperty() {}, removeProperty() {} },
      ownerDocument: null,
    };
    const origWindow = globalThis.window;
    let scheduled = 0;
    try {
      globalThis.window = {
        setTimeout: () => { scheduled++; return 1; },
        clearTimeout() {},
      };
      const retryPlugin = new PluginClass(
        {
          workspace: {
            getActiveViewOfType: () => null,
            getLeavesOfType: () => [{ view: lateView }],
          },
          vault: { getAbstractFileByPath: () => null },
          metadataCache: { getFileCache: () => null },
        },
        manifest,
      );
      retryPlugin.renderStatusBar = () => {};
      retryPlugin.paintBodyClasses = () => {};
      retryPlugin.syncAllEditors();
      assert.equal(scheduled, 1, "must schedule a retry when a MarkdownView has no editor.cm yet");
    } finally {
      globalThis.window = origWindow;
    }
  } finally {
    obsidianStub.Notice = OrigNotice;
    if (origClipboard !== undefined && globalThis.navigator) {
      Object.defineProperty(globalThis.navigator, "clipboard", {
        value: origClipboard,
        configurable: true,
      });
    }
  }
});

t("status styling belongs only to Desk Lamp's own item", () => {
  const plugin = new PluginClass({ workspace: { getActiveViewOfType: () => null } }, manifest);
  const classes = [];
  const texts = [];
  let addCount = 0;
  let removed = 0;
  plugin.addStatusBarItem = () => {
    addCount++;
    return {
      addClass: (cls) => classes.push(cls),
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

(async () => {
  console.log("Desk Lamp — shipped-bundle smoke test");
  console.log("artifact: " + BUNDLE + "\n");
  let pass = 0;
  let fail = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      pass++;
      console.log("  ok   " + name);
    } catch (e) {
      fail++;
      console.log(
        "  FAIL " + name + "\n       " + String(e.message).split("\n")[0],
      );
    }
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
})();
