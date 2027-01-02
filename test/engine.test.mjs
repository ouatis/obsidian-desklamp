/*
 * Engine tests — exercise the REAL functions exported from src/engine.ts
 * against real CodeMirror state and the real markdown parser, outside
 * Obsidian. Nothing is re-implemented here, so the tests cannot drift.
 *
 * Run with:  npm test
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EditorSelection, EditorState } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import { defineLanguageFacet, Language, syntaxTree } from "@codemirror/language";
import { Decoration } from "@codemirror/view";
import { NodeType, Parser, Tree } from "@lezer/common";
import {
	buildForTest,
	DEFAULT_CONFIG,
	deadSettingKeys,
	focusedLinesForTest as focusedLines,
	focusEngineSpec,
	pathInScope,
	pathlessLeafInScope,
	readFocusOverride,
	sentenceBoundaries,
} from "../src/engine.ts";

const DOC = [
	"preamble line one", // 1
	"preamble line two", // 2
	"", // 3
	"# Title", // 4
	"intro para A", // 5
	"intro para A cont", // 6
	"", // 7
	"## Section One", // 8
	"body of one", // 9
	"body of one cont", // 10
	"", // 11
	"### Sub", // 12
	"sub body", // 13
	"", // 14
	"## Section Two", // 15
	"body of two", // 16
].join("\n");

function at(s, line) {
	return EditorSelection.cursor(s.doc.line(line).from);
}

function withCaret(line) {
	return (s) => at(s, line);
}

function lit(cfg, line) {
	const s0 = EditorState.create({ doc: DOC, extensions: [markdown()] });
	const s = EditorState.create({
		doc: DOC,
		extensions: [markdown()],
		selection: EditorSelection.create([withCaret(line)(s0)]),
	});
	return [...focusedLines(s, cfg)].sort((a, b) => a - b);
}

let pass = 0;
let fail = 0;
function t(name, fn) {
	try {
		fn();
		pass++;
		console.log("  ok   " + name);
	} catch (e) {
		fail++;
		console.log("  FAIL " + name + "\n       " + String(e.message).split("\n")[0]);
	}
}

console.log("Desk Lamp — engine tests\n");

/* ----------------------------- granularity ----------------------------- */

t("line: lights exactly the caret line", () => {
	assert.deepEqual(lit({ granularity: "line" }, 16), [16]);
});

t("paragraph: spans soft-wrapped lines", () => {
	assert.deepEqual(lit({ granularity: "paragraph" }, 10), [9, 10]);
});

t("paragraph: stops at a heading", () => {
	assert.deepEqual(lit({ granularity: "paragraph" }, 6), [5, 6]);
});

t("paragraph: does not cross a blank line", () => {
	assert.ok(!lit({ granularity: "paragraph" }, 5).includes(4));
});

/* ------------------------------- lists ------------------------------- */

const LIST_DOC = [
	"- first item", // 1
	"- second item", // 2
	"- third item", // 3
	"", // 4
	"plain paragraph", // 5
	"", // 6
	"- alpha", // 7
	"  continued alpha", // 8
	"- beta", // 9
].join("\n");

function litIn(doc, cfg, line) {
	const s0 = EditorState.create({ doc, extensions: [markdown()] });
	const s = EditorState.create({
		doc,
		extensions: [markdown()],
		selection: EditorSelection.create([at(s0, line)]),
	});
	return [...focusedLines(s, cfg)].sort((a, b) => a - b);
}

t("paragraph: one bullet is one unit — neighbouring items stay dark", () => {
	assert.deepEqual(litIn(LIST_DOC, { granularity: "paragraph" }, 2), [2]);
});

t("paragraph: an item's own continuation lines light with it", () => {
	assert.deepEqual(litIn(LIST_DOC, { granularity: "paragraph" }, 8), [7, 8]);
});

t("paragraph: an item does not swallow an adjacent plain paragraph", () => {
	assert.deepEqual(litIn(LIST_DOC, { granularity: "paragraph" }, 5), [5]);
});

t("sentence: clamped to the item, not the whole list", () => {
	assert.deepEqual(litIn(LIST_DOC, { granularity: "sentence" }, 2), [2]);
});

t("section L2: heading + body, stops before the next H2", () => {
	assert.deepEqual(
		lit({ granularity: "section", sectionLevel: 2, keepHeading: true }, 9),
		[8, 9, 10, 11, 12, 13, 14]
	);
});

t("section: keepHeading=false drops the heading line", () => {
	const r = lit({ granularity: "section", sectionLevel: 2, keepHeading: false }, 9);
	assert.ok(!r.includes(8), "heading should be dimmed");
	assert.ok(r.includes(9), "body still lit");
});

t("sectionLevel=1: the H1 owns everything to EOF", () => {
	const r = lit({ granularity: "section", sectionLevel: 1, keepHeading: true }, 13);
	assert.ok(r.includes(4) && r.includes(13) && r.includes(16));
});

t("sectionLevel=3: the H3 owns its own subsection", () => {
	assert.deepEqual(
		lit({ granularity: "section", sectionLevel: 3, keepHeading: true }, 13),
		[12, 13, 14]
	);
});

t("section: caret above the first heading lights the preamble", () => {
	const r = lit({ granularity: "section", sectionLevel: 2, keepHeading: true }, 1);
	assert.ok(r.includes(1) && r.includes(2));
});

t("section: a different section is not lit", () => {
	const r = lit({ granularity: "section", sectionLevel: 2, keepHeading: true }, 16);
	assert.ok(r.includes(16));
	assert.ok(!r.includes(9), "line 9 belongs to Section One");
});

t("paragraph does not swallow a fenced code block", () => {
	const doc = ["before", "```js", "const a = 1;", "const b = 2;", "```", "after"].join(
		"\n"
	);
	const s0 = EditorState.create({ doc, extensions: [markdown()] });
	const s = EditorState.create({
		doc,
		extensions: [markdown()],
		selection: EditorSelection.create([at(s0, 3)]),
	});
	assert.deepEqual([...focusedLines(s, { granularity: "paragraph" })], [3]);
});

/* ------------------------------ selection ------------------------------ */

/**
 * Two cursors on one editor. CodeMirror drops extra ranges unless the
 * allowMultipleSelections facet is set — Obsidian enables it, so the test
 * must too, otherwise every multi-caret assertion would pass vacuously.
 */
function twoCaretState() {
	const s0 = EditorState.create({ doc: DOC, extensions: [markdown()] });
	const s = EditorState.create({
		doc: DOC,
		extensions: [markdown(), EditorState.allowMultipleSelections.of(true)],
		selection: EditorSelection.create([at(s0, 9), at(s0, 16)], 0),
	});
	assert.equal(
		s.selection.ranges.length,
		2,
		"harness: state must actually carry 2 ranges"
	);
	return s;
}

t("multi-caret: both lines lit", () => {
	const s = twoCaretState();
	assert.equal(s.selection.ranges.length, 2, "state really has 2 ranges");
	const got = [...focusedLines(s, { granularity: "line" })].sort((a, b) => a - b);
	assert.deepEqual(got, [9, 16], `got ${JSON.stringify(got)}`);
});

t("multi-caret + section: both sections and both headings lit", () => {
	const s = twoCaretState();
	assert.equal(s.selection.ranges.length, 2, "state really has 2 ranges");
	const l = focusedLines(s, {
		granularity: "section",
		sectionLevel: 2,
		keepHeading: true,
	});
	assert.ok(l.has(9) && l.has(16), `carets, got ${JSON.stringify([...l])}`);
	assert.ok(l.has(8) && l.has(15), `headings, got ${JSON.stringify([...l])}`);
});

t("a non-empty selection lights every line it spans", () => {
	const s0 = EditorState.create({ doc: DOC, extensions: [markdown()] });
	const s = EditorState.create({
		doc: DOC,
		extensions: [markdown()],
		selection: EditorSelection.single(
			s0.doc.line(9).from,
			s0.doc.line(10).to
		),
	});
	const l = focusedLines(s, { granularity: "line" });
	assert.ok(l.has(9) && l.has(10));
});

t("an empty document does not throw", () => {
	focusedLines(EditorState.create({ doc: "", extensions: [markdown()] }), {
		granularity: "section",
		sectionLevel: 2,
		keepHeading: true,
	});
});

/* ------------------------------ scope rules ---------------------------- */

const RULES = { onlyPaths: [], exceptPaths: [], frontmatterKey: "focus" };

t("scope: empty only-list means everything is in scope", () => {
	assert.equal(pathInScope("any/note.md", RULES), true);
});

t("scope: only-list restricts to that folder", () => {
	const r = { ...RULES, onlyPaths: ["10-创作"] };
	assert.equal(pathInScope("10-创作/a.md", r), true);
	assert.equal(pathInScope("00-MEMORTE/a.md", r), false);
});

t("scope: a bare folder name matches at any depth", () => {
	const r = { ...RULES, onlyPaths: ["novels"] };
	assert.equal(pathInScope("a/b/novels/c.md", r), true);
	assert.equal(pathInScope("a/b/other/c.md", r), false);
});

t("scope: except beats only", () => {
	const r = { ...RULES, onlyPaths: ["10-创作"], exceptPaths: ["10-创作/草稿"] };
	assert.equal(pathInScope("10-创作/a.md", r), true);
	assert.equal(pathInScope("10-创作/草稿/b.md", r), false);
});

t("scope: frontmatter focus:false wins over only-list", () => {
	const r = { ...RULES, onlyPaths: ["10-创作"] };
	assert.equal(pathInScope("10-创作/a.md", r, false), false);
	assert.equal(pathInScope("10-创作/a.md", r, "off"), false);
});

t("scope: a granularity override does NOT bypass the only-list", () => {
	// Earlier behaviour let `focus: true` force a note into scope, which
	// meant one frontmatter key could sidestep the user's folder rules.
	// Now only `false` has any scope effect.
	const r = { ...RULES, onlyPaths: ["10-创作"] };
	assert.equal(pathInScope("00-MEMORTE/a.md", r, true), false);
	assert.equal(pathInScope("00-MEMORTE/a.md", r, "section"), false);
	assert.equal(pathInScope("10-创作/a.md", r, "section"), true);
});

t("scope: paths match case-insensitively and slash-normalised", () => {
	const r = { ...RULES, onlyPaths: ["10-Creative"] };
	assert.equal(pathInScope("10-creative\\sub\\a.md", r), true);
});

/* ------------------------------ extension ------------------------------ */

t("the ViewPlugin spec exposes decorations", () => {
	// Regression guard: assigning this.decorations inside the class is not
	// enough. CodeMirror only reads it when the spec says so, and when it
	// does not the plugin renders nothing with no error at all.
	const spec = focusEngineSpec();
	assert.ok(spec, "the extension must be a ViewPlugin with a spec");
	assert.equal(typeof spec.decorations, "function");
});

t("the spec's decorations getter returns a DecorationSet", () => {
	const spec = focusEngineSpec();
	const stub = { decorations: Decoration.none };
	const out = spec.decorations(stub);
	// DecorationSet exposes .size; anything else means we returned junk.
	assert.equal(typeof out.size, "number");
	assert.equal(out.size, 0);
});

t("a disabled config produces no decorations", () => {
	const s = EditorState.create({ doc: "a\nb\nc", extensions: [markdown()] });
	const set = buildForTest(s, { enabled: false }, [
		{ from: 0, to: s.doc.length },
	]);
	assert.equal(set.size, 0, "must be empty while disabled");
});

t("an enabled config produces one decoration per unfocused line", () => {
	const doc = "one\ntwo\nthree";
	const s0 = EditorState.create({ doc, extensions: [markdown()] });
	const s = EditorState.create({
		doc,
		extensions: [markdown()],
		selection: EditorSelection.create([at(s0, 2)]),
	});
	const set = buildForTest(s, { enabled: true, granularity: "line" }, [
		{ from: 0, to: s.doc.length },
	]);
	// 3 lines, caret on line 2 -> lines 1 and 3 dimmed.
	assert.equal(set.size, 2, `expected 2 dimmed lines, got ${set.size}`);
});

t("rich lines: inline math dims with its prose paragraph", () => {
	// A paragraph in Markdown is one line; exempting inline $...$ would leave
	// whole prose paragraphs lit in math-heavy notes.
	const doc = "intro\nthe value $x^2$ matters";
	const s = EditorState.create({ doc, extensions: [markdown()] });
	const set = buildForTest(
		s,
		{ enabled: true, granularity: "line", exemptRich: true },
		[{ from: 0, to: s.doc.length }],
	);
	assert.equal(set.size, 1, "inline math line should dim like ordinary prose");
});

t("rich lines: display math (single & multi-line), non-image embeds and tables stay lit", () => {
	const doc = [
		"intro",
		"$$x^2 + y^2 = z^2$$",
		"$$",
		"a = q \\cdot b + r",
		"$$",
		"![[Other Note]]",
		"| a | b |",
	].join("\n");
	const s = EditorState.create({ doc, extensions: [markdown()] });
	const set = buildForTest(
		s,
		{ enabled: true, granularity: "line", exemptRich: true },
		[{ from: 0, to: s.doc.length }],
	);
	assert.equal(set.size, 0, "block rich lines must keep their exemption");
});

t("rich lines: plain wikilink dims, and wikilink images obey exemptImages", () => {
	const doc = ["intro", "[[Plain Note]]", "![[diagram.png]]"].join("\n");
	const s = EditorState.create({ doc, extensions: [markdown()] });
	const richOnly = buildForTest(
		s,
		{ enabled: true, granularity: "line", exemptRich: true, exemptImages: false },
		[{ from: 0, to: s.doc.length }],
	);
	assert.equal(
		richOnly.size,
		2,
		"plain wikilink and wikilink image must both dim when exemptImages is off",
	);
	const withImages = buildForTest(
		s,
		{ enabled: true, granularity: "line", exemptRich: true, exemptImages: true },
		[{ from: 0, to: s.doc.length }],
	);
	assert.equal(
		withImages.size,
		1,
		"plain wikilink still dims while wikilink image stays lit",
	);
});

t("defaults: a fresh install starts with the lamp on", () => {
	assert.equal(DEFAULT_CONFIG.enabled, true);
	assert.equal(DEFAULT_CONFIG.exemptImages, true);
	assert.equal(DEFAULT_CONFIG.exemptCode, true);
	assert.equal(DEFAULT_CONFIG.exemptProperties, true);
});

t("images: a Markdown image line can be exempted from dimming", () => {
	const doc = "intro\n![alt](photo.png)\noutro";
	const s0 = EditorState.create({ doc, extensions: [markdown()] });
	const s = EditorState.create({
		doc,
		extensions: [markdown()],
		selection: EditorSelection.create([at(s0, 1)]),
	});
	const on = buildForTest(
		s,
		{ enabled: true, granularity: "line", exemptImages: true },
		[{ from: 0, to: s.doc.length }],
	);
	// Line 2 is the image; only line 3 still dims.
	assert.equal(on.size, 1, "the image line must stay lit");
	const off = buildForTest(
		s,
		{ enabled: true, granularity: "line", exemptImages: false },
		[{ from: 0, to: s.doc.length }],
	);
	assert.equal(off.size, 2, "turning the exemption off must dim it again");
});

t("code: every line of a fenced block can be exempted", () => {
	const doc = "intro\n```js\nconst x = 1;\n```\noutro";
	const s0 = EditorState.create({ doc, extensions: [markdown()] });
	const s = EditorState.create({
		doc,
		extensions: [markdown()],
		selection: EditorSelection.create([at(s0, 1)]),
	});
	const on = buildForTest(
		s,
		{ enabled: true, granularity: "line", exemptCode: true },
		[{ from: 0, to: s.doc.length }],
	);
	// Lines 2-4 are the fence; only line 5 dims.
	assert.equal(on.size, 1, "the whole fence must stay lit");
	const off = buildForTest(
		s,
		{ enabled: true, granularity: "line", exemptCode: false },
		[{ from: 0, to: s.doc.length }],
	);
	assert.equal(off.size, 4, "turning the exemption off must dim the fence");
});

t("quotes: a blockquote line can be exempted", () => {
	const doc = "intro\n> quoted line\noutro";
	const s0 = EditorState.create({ doc, extensions: [markdown()] });
	const s = EditorState.create({
		doc,
		extensions: [markdown()],
		selection: EditorSelection.create([at(s0, 1)]),
	});
	const on = buildForTest(
		s,
		{ enabled: true, granularity: "line", exemptCallouts: true },
		[{ from: 0, to: s.doc.length }],
	);
	// The caret rests on line 1, so lines 2 and 3 would dim — unless the
	// quote is exempted. Both must stay lit.
	assert.equal(on.size, 0, "the quote line must stay lit");
	const off = buildForTest(
		s,
		{ enabled: true, granularity: "line", exemptCallouts: false },
		[{ from: 0, to: s.doc.length }],
	);
	assert.equal(off.size, 2, "turning the exemption off must dim it again");
});

t("properties: the frontmatter block can be exempted", () => {
	const doc = "---\ntitle: x\ntags: [a]\n---\nbody";
	const s0 = EditorState.create({ doc, extensions: [markdown()] });
	const s = EditorState.create({
		doc,
		extensions: [markdown()],
		selection: EditorSelection.create([at(s0, 5)]),
	});
	const on = buildForTest(
		s,
		{ enabled: true, granularity: "line", exemptProperties: true },
		[{ from: 0, to: s.doc.length }],
	);
	assert.equal(on.size, 0, "frontmatter must stay lit above the body");
	const off = buildForTest(
		s,
		{ enabled: true, granularity: "line", exemptProperties: false },
		[{ from: 0, to: s.doc.length }],
	);
	assert.equal(off.size, 4, "turning the exemption off must dim the block");
});

/* ----------------------------- sentence ----------------------------- */

t("sentence: splits on a full stop", () => {
	// "One.[4] Two.[9] Three.[16]" — the final period ends a sentence too.
	assert.deepEqual(sentenceBoundaries("One. Two. Three."), [4, 9, 16]);
});

t("sentence: splits on ! and ?", () => {
	assert.deepEqual(sentenceBoundaries("Hi! Ok? Yes."), [3, 7, 12]);
});

t("sentence: splits on CJK terminators", () => {
	assert.deepEqual(sentenceBoundaries("第一句。第二句！第三句？"), [4, 8, 12]);
});

t("sentence: a CJK terminator needs no trailing space", () => {
	// "。后面" — no whitespace, but the period still ends the sentence.
	assert.deepEqual(sentenceBoundaries("结束。后面"), [3]);
});

t("sentence: does not split on a decimal", () => {
	// The dot in 3.14 is rejected; the two real boundaries are at 19 and 25.
	assert.deepEqual(sentenceBoundaries("Pi is 3.14 exactly. Done."), [19, 25]);
});

t("sentence: does not split on an abbreviation", () => {
	assert.deepEqual(sentenceBoundaries("Mr. Smith left. He stayed."), [15, 26]);
});

t("sentence: does not split on e.g.", () => {
	assert.deepEqual(sentenceBoundaries("Use e.g. this one. Not that."), [18, 28]);
});

t("sentence: does not split on a single initial", () => {
	assert.deepEqual(sentenceBoundaries("J. R. Smith wrote it. Yes."), [21, 26]);
});

t("sentence: an ellipsis is one boundary", () => {
	assert.deepEqual(sentenceBoundaries("Wait... what? Yes."), [7, 13, 18]);
});

t("sentence: no terminator means one sentence", () => {
	assert.deepEqual(sentenceBoundaries("no terminator here"), []);
});

t("sentence: empty text does not throw", () => {
	assert.deepEqual(sentenceBoundaries(""), []);
});

// The abbreviation guard reads only the token just before the dot, so a
// fixed-size tail must give the same answer as the whole prefix. These
// cases are the reason: a long run of words would otherwise make the
// per-dot prefix slice quadratic, and a 5 000-line paragraph with no
// blank line cost ~175ms per keystroke in sentence granularity.
t("sentence: abbreviation still detected deep into a long text", () => {
	const filler = "one two three four five six seven eight nine ten ";
	const text = filler.repeat(40) + "Mr. Smith left. " + filler.repeat(40) + "e.g. this.";
	const bounds = sentenceBoundaries(text);
	// Both guarded dots must be absent from the boundaries; the two real
	// terminators (after "Smith left" and "this.") must be present.
	assert.equal(bounds.length, 2, `expected 2 boundaries, got ${bounds.length}`);
});

t("sentence: a single initial is still skipped after a long prefix", () => {
	const filler = "alpha beta gamma delta epsilon zeta eta theta ";
	const text = filler.repeat(30) + "J. Smith arrived.";
	const bounds = sentenceBoundaries(text);
	assert.equal(bounds.length, 1, `expected 1 boundary, got ${bounds.length}`);
});

t("sentence: a decimal is not a boundary however long the prefix", () => {
	const filler = "x y z ";
	const text = filler.repeat(50) + "pi is 3.14159 and more text.";
	const bounds = sentenceBoundaries(text);
	assert.equal(bounds.length, 1, `expected 1 boundary, got ${bounds.length}`);
});

t("sentence: dense terminators stay linear and correct", () => {
	// 3000 sentences in one string: the case that used to cost ~450ms.
	const text = "word word word word word. ".repeat(3000);
	const bounds = sentenceBoundaries(text);
	assert.equal(bounds.length, 3000);
	assert.equal(bounds[bounds.length - 1], text.length - 1);
});

// The abbreviation guard now reads a fixed-size tail instead of the whole
// prefix. That is only safe if the two always agree, so compare them on
// inputs built to stress the seam: guarded dots, initials, decimals,
// ellipses, CJK terminators, closing quotes, and a long unbroken token
// right before the dot. wholePrefixBoundaries() is the pre-window
// implementation, kept here as the oracle.
const ABBREV_LIST = new Set([
	"mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "eg", "ie",
	"fig", "no", "vol", "pp", "ed", "eds", "al", "inc", "ltd", "co", "approx",
	"dept", "univ", "cf", "ca", "circa",
]);

function wholePrefixBoundaries(text) {
	const out = [];
	const CLOSING_PUNCT = /["'”’」』）)\]】》]/;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (!/[.!?。！？…]/.test(ch)) continue;
		if (ch === "." && text[i + 1] === "." && text[i + 2] === ".") {
			i += 2;
			while (text[i + 1] === ".") i++;
		}
		const next = text[i + 1];
		const nextIsEnd = next === undefined || /\s/.test(next);
		const cjk = /[。！？…]/.test(ch);
		const nextIsCloser = next !== undefined && CLOSING_PUNCT.test(next);
		if (!cjk && !nextIsEnd && !nextIsCloser) continue;
		if (ch === ".") {
			const before = text.slice(0, i);
			const m = /([A-Za-zÀ-ÿ.]+)$/.exec(before);
			const word = (m?.[1] ?? "").replace(/\./g, "").toLowerCase();
			if (word && ABBREV_LIST.has(word)) continue;
			if (word.length === 1 && /^[A-Z]$/.test(m?.[1] ?? "")) continue;
			if (/\d$/.test(before) && next !== undefined && /\d/.test(next)) continue;
		}
		let end = i + 1;
		while (end < text.length && CLOSING_PUNCT.test(text[end])) end++;
		i = end - 1;
		out.push(end);
	}
	return out;
}

t("sentence: the tail window agrees with the whole prefix on every case", () => {
	const cases = [
		"Mr. Smith left.",
		"Dr. Who? Yes.",
		"e.g. this and i.e. that.",
		"J. Smith arrived. K. Jones left.",
		"pi is 3.14159 exactly.",
		"version 1.2.3 released.",
		"Wait... what? Yes.",
		"他说：「走吧。」我说好。",
		'quote ends." Then more.',
		"bracket.) done",
		"a".repeat(200) + "e.g. done.", // long unbroken token before the dot
		"word ".repeat(50) + "approx. ten",
		"no space before.and after",
		"",
		"just one sentence no terminator",
	];
	for (const c of cases) {
		assert.deepEqual(
			sentenceBoundaries(c),
			wholePrefixBoundaries(c),
			`diverged on: ${JSON.stringify(c.slice(0, 40))}`,
		);
	}
});

t("sentence: lights only the caret's sentence", () => {
	// Each sentence is on its own line inside one paragraph, so the line
	// granularity has something real to distinguish: only the caret's line
	// stays lit even though the paragraph spans three.
	const doc = ["First one.", "Second one.", "Third one."].join("\n");
	const s0 = EditorState.create({ doc, extensions: [markdown()] });
	const caret = s0.doc.line(2).from + 2; // inside "Second"
	const s = EditorState.create({
		doc,
		extensions: [markdown()],
		selection: EditorSelection.create([EditorSelection.cursor(caret)]),
	});
	const r = [...focusedLines(s, { granularity: "sentence" })].sort(
		(a, b) => a - b
	);
	assert.deepEqual(r, [2], "only the sentence's own line is lit");
});

t("sentence: paragraph granularity would light all three lines", () => {
	// The contrast that proves sentence granularity actually does something.
	const doc = ["First one.", "Second one.", "Third one."].join("\n");
	const s0 = EditorState.create({ doc, extensions: [markdown()] });
	const caret = s0.doc.line(2).from + 2;
	const s = EditorState.create({
		doc,
		extensions: [markdown()],
		selection: EditorSelection.create([EditorSelection.cursor(caret)]),
	});
	const r = [...focusedLines(s, { granularity: "paragraph" })].sort(
		(a, b) => a - b
	);
	assert.deepEqual(r, [1, 2, 3]);
});

t("sentence: two sentences on one line both light that line", () => {
	// The honest limit: decorations are line-granular, so an intra-line
	// sentence boundary cannot dim part of a line.
	const doc = "First one. Second one.";
	const s0 = EditorState.create({ doc, extensions: [markdown()] });
	const s = EditorState.create({
		doc,
		extensions: [markdown()],
		selection: EditorSelection.create([EditorSelection.cursor(s0.doc.line(1).from)]),
	});
	const r = [...focusedLines(s, { granularity: "sentence" })].sort(
		(a, b) => a - b
	);
	assert.deepEqual(r, [1]);
});

t("sentence: does not spill into the next paragraph", () => {
	const doc = "One. Two.\n\nThree. Four.";
	const s0 = EditorState.create({ doc, extensions: [markdown()] });
	const caret = s0.doc.line(3).from + 2;
	const s = EditorState.create({
		doc,
		extensions: [markdown()],
		selection: EditorSelection.create([EditorSelection.cursor(caret)]),
	});
	const r = [...focusedLines(s, { granularity: "sentence" })].sort(
		(a, b) => a - b
	);
	assert.deepEqual(r, [3], "must not light the earlier paragraph");
});

t("sentence: multi-line sentence keeps every line it spans", () => {
	const doc = ["First sentence starts here", "and continues here. Next one."].join(
		"\n"
	);
	const s0 = EditorState.create({ doc, extensions: [markdown()] });
	const caret = s0.doc.line(2).from + 2;
	const s = EditorState.create({
		doc,
		extensions: [markdown()],
		selection: EditorSelection.create([EditorSelection.cursor(caret)]),
	});
	const r = [...focusedLines(s, { granularity: "sentence" })].sort(
		(a, b) => a - b
	);
	// "and continues here." ends on line 2, so the sentence covers both.
	assert.deepEqual(r, [1, 2]);
});

/* ------------------------- frontmatter override ------------------------ */

t("override: false / off / no turns focus off", () => {
	for (const v of [false, 0, "off", "false", "no", "OFF", " off "]) {
		assert.equal(
			readFocusOverride(v),
			false,
			`${JSON.stringify(v)} should turn focus off`
		);
	}
});

t("override: an English granularity pins the granularity", () => {
	assert.equal(readFocusOverride("line"), "line");
	assert.equal(readFocusOverride("sentence"), "sentence");
	assert.equal(readFocusOverride("paragraph"), "paragraph");
	assert.equal(readFocusOverride("section"), "section");
	assert.equal(readFocusOverride("Section"), "section", "case-insensitive");
	assert.equal(readFocusOverride(" section "), "section", "trims");
});

t("override: a Chinese granularity is accepted", () => {
	assert.equal(readFocusOverride("行"), "line");
	assert.equal(readFocusOverride("句"), "sentence");
	assert.equal(readFocusOverride("段落"), "paragraph");
	assert.equal(readFocusOverride("段"), "paragraph");
	assert.equal(readFocusOverride("小节"), "section");
	assert.equal(readFocusOverride("节"), "section");
});

t("override: bare true means on but no granularity opinion", () => {
	for (const v of [true, 1, "on", "true"]) {
		assert.equal(readFocusOverride(v), null, `${JSON.stringify(v)} -> null`);
	}
});

t("override: absent or unrecognised falls through to the global setting", () => {
	for (const v of [undefined, null, "", "nonsense", {}, 42]) {
		assert.equal(readFocusOverride(v), null, `${JSON.stringify(v)} -> null`);
	}
});

t("scope: a granularity override does not remove the note from scope", () => {
	const r = { onlyPaths: [], exceptPaths: [], frontmatterKey: "focus" };
	assert.equal(pathInScope("a.md", r, "section"), true);
});

// The pathless leaf. Obsidian's TextFileView sets allowNoFile = true, so a
// blank tab legitimately keeps file === null, and main.ts hands the engine
// "". pathInScope("") would answer by accident; pathlessLeafInScope() is the
// real decision configFor() calls, so that is what these cases drive.
t("scope: pathless leaf is in scope when no only-list is set", () => {
	assert.equal(
		pathlessLeafInScope({ onlyPaths: [], exceptPaths: [], frontmatterKey: "focus" }),
		true,
	);
});

t("scope: pathless leaf is out of scope once an only-list exists", () => {
	assert.equal(
		pathlessLeafInScope({
			onlyPaths: ["10-创作"],
			exceptPaths: [],
			frontmatterKey: "focus",
		}),
		false,
		"a blank tab matches no whitelist entry",
	);
});

t("scope: an except-list cannot drag the pathless leaf back in", () => {
	// exceptPaths only narrows, and is irrelevant here: the only-list is
	// what the pathless leaf fails, so no except entry may rescue it.
	assert.equal(
		pathlessLeafInScope({
			onlyPaths: ["10-创作"],
			exceptPaths: ["zzz"],
			frontmatterKey: "focus",
		}),
		false,
	);
});

t("scope: an only-list holding an empty string is still a whitelist", () => {
	// A stray empty entry from a hand-edited data.json must not be read as
	// "no only-list", which would silently dim every note again.
	assert.equal(
		pathlessLeafInScope({ onlyPaths: [""], exceptPaths: [], frontmatterKey: "focus" }),
		false,
	);
});

t("override: CJK names work regardless of UI language", () => {
  // Japanese users get the same frontmatter keys; 小節 is the kanji form
  // of the Chinese 小节 and is what a Japanese writer would type.
  assert.equal(readFocusOverride("小節"), "section", "traditional 節");
  assert.equal(readFocusOverride("節"), "section", "traditional short 節");
  assert.equal(readFocusOverride("小节"), "section", "simplified 节");
  assert.equal(readFocusOverride("行"), "line");
  assert.equal(readFocusOverride("句"), "sentence");
  assert.equal(readFocusOverride("センテンス"), "sentence");
});

t("sentence: closing quotes stay attached to the sentence they close", () => {
	assert.deepEqual(sentenceBoundaries("他说：「走吧。」我说好。"), [8, 12]);
	assert.deepEqual(sentenceBoundaries('quote ends." Then more.'), [12, 23]);
});

/* --------------------------- dead setting keys --------------------------- */
// Keys nothing reads. The interesting half of these cases is what must NOT
// be reported: a live setting merely sharing a prefix with a dead one.

t("dead keys: a fresh install has none to prune", () => {
	assert.deepEqual(deadSettingKeys({}), []);
});

t("dead keys: null-like input does not throw", () => {
	assert.deepEqual(deadSettingKeys(null), []);
	assert.deepEqual(deadSettingKeys(undefined), []);
});

t("dead keys: every retired key is reported", () => {
	assert.deepEqual(
		deadSettingKeys({
			readingView: true,
			rememberState: true,
			debugReading: true,
		}),
		["readingView", "rememberState", "debugReading"],
	);
});

t("dead keys: onlyFocusedWindow is deliberately left alone", () => {
	// It was removed alongside a smoke guard that fails if that name
	// reappears in the bundle. Pruning the key would mean naming it again,
	// so it stays in the file, inert. This case pins that choice.
	assert.deepEqual(deadSettingKeys({ onlyFocusedWindow: true }), []);
	assert.deepEqual(
		deadSettingKeys({ onlyFocusedWindow: false, readingView: true }),
		["readingView"],
	);
});

t("dead keys: only the keys that are present are reported", () => {
	assert.deepEqual(deadSettingKeys({ readingView: false }), ["readingView"]);
	assert.deepEqual(deadSettingKeys({ debugReading: true }), ["debugReading"]);
});

t("dead keys: a live setting is never mistaken for a dead one", () => {
	// Everything a current install actually writes. None of these may be
	// reported, or the migration would delete real settings.
	const live = {
		enabled: false,
		granularity: "sentence",
		dimOpacity: 0.3,
		sectionLevel: 2,
		keepHeading: true,
		exemptRich: true,
		exemptImages: true,
		exemptCode: true,
		exemptCallouts: false,
		exemptProperties: true,
		transitionMs: 140,
		dimTitle: true,
		onlyPaths: [],
		exceptPaths: [],
		frontmatterKey: "focus",
		showStatusBar: true,
		statusText: "Desk Lamp",
		lang: "zh",
		migratedFromStille: true,
	};
	assert.deepEqual(deadSettingKeys(live), []);
});

t("dead keys: an inherited property is not a dead key", () => {
	// `in` would see the prototype chain, so a settings object built with
	// Object.create(withDefaults) — or any refactor that parks a default on
	// a prototype — must not be reported. The four names are absent from
	// Object.prototype itself, so this needs a prototype carrying one.
	const proto = { readingView: true };
	const saved = Object.create(proto);
	saved.granularity = "line";
	assert.deepEqual(deadSettingKeys(saved), []);
});

t("dead keys: a false value is still a key worth pruning", () => {
	// readingView defaulted to off, so "it's already false" is not a reason
	// to leave the key sitting in the file looking configurable.
	assert.deepEqual(deadSettingKeys({ readingView: false }), ["readingView"]);
});

t("section: resolves ATX headings beyond Lezer's initial parse frontier", () => {
	const out = [];
	for (let s = 1; s <= 120; s++) {
		out.push(`## Section ${s}`);
		for (let i = 0; i < 10; i++) {
			out.push(`Line ${i + 1} of section ${s}, with some prose.`);
		}
		out.push("");
	}
	const doc = out.join("\n");
	const s0 = EditorState.create({ doc, extensions: [markdown()] });
	const lastSectionLine = s0.doc.lines - 5;
	const s = EditorState.create({
		doc,
		extensions: [markdown()],
		selection: EditorSelection.create([
			EditorSelection.cursor(s0.doc.line(lastSectionLine).from),
		]),
	});
	const lit = focusedLines(s, {
		granularity: "section",
		sectionLevel: 2,
		keepHeading: true,
	});
	assert.equal(lit.size, 12, "only the 12 lines of the final section should light");
});

/* ------------------------- Obsidian's own syntax tree ------------------------- */
/*
 * Everything above runs Lezer's markdown parser. Obsidian's editor does not:
 * it wraps each line in a node named after the line's classes
 * (HyperMD-header_HyperMD-header-2, HyperMD-list-line_…). The fixture is that
 * tree, recorded in Obsidian 1.16.0 for one note, and OBSIDIAN replays it as
 * the document language, so these tests see what the plugin sees in the app.
 * Originally the engine read only Lezer's names: inside Obsidian every
 * heading was level 0, section mode lit the whole note, and paragraph mode
 * ran across list items, quotes and code.
 */

const RECORDED = JSON.parse(
	readFileSync(new URL("./fixtures/obsidian-1.16.0-tree.json", import.meta.url), "utf8"),
);
const OBSIDIAN_DOC = RECORDED.doc.join("\n");

function replay(recorded) {
	const types = new Map();
	const typeOf = (name, top) => {
		if (!types.has(name)) types.set(name, NodeType.define({ id: types.size + 1, name, top }));
		return types.get(name);
	};
	const build = ([name, from, to, kids], top = false) =>
		new Tree(
			typeOf(name, top),
			kids.map((k) => build(k)),
			kids.map((k) => k[1] - from),
			to - from,
		);
	const tree = build(recorded.tree, true);
	class Replay extends Parser {
		createParse(input) {
			return { parsedPos: input.length, stoppedAt: null, stopAt() {}, advance: () => tree };
		}
	}
	return new Language(defineLanguageFacet(), new Replay(), [], "obsidian-1.16.0").extension;
}
const OBSIDIAN = replay(RECORDED);

function litWith(language, cfg, line) {
	const s0 = EditorState.create({ doc: OBSIDIAN_DOC, extensions: [language] });
	const s = EditorState.create({
		doc: OBSIDIAN_DOC,
		extensions: [language],
		selection: EditorSelection.create([at(s0, line)]),
	});
	return [...focusedLines(s, cfg)].sort((a, b) => a - b);
}

const span = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

t("obsidian tree: the replay hands the engine Obsidian's node names", () => {
	const s = EditorState.create({ doc: OBSIDIAN_DOC, extensions: [OBSIDIAN] });
	const tree = syntaxTree(s);
	assert.equal(tree.length, s.doc.length);
	const node = tree.resolveInner(s.doc.line(4).to, -1);
	assert.equal(node.name, "header_header-1");
	assert.equal(node.parent?.name, "HyperMD-header_HyperMD-header-1");
});

t("obsidian tree: section L2 runs from its heading to the next H2", () => {
	const cfg = { granularity: "section", sectionLevel: 2, keepHeading: true };
	// Line 29-30 is a Setext H2; the whole note is 39 lines.
	assert.deepEqual(litWith(OBSIDIAN, cfg, 13), span(9, 28));
});

t("obsidian tree: section L1 stops at the next H1, section L3 owns its subsection", () => {
	const l1 = { granularity: "section", sectionLevel: 1, keepHeading: true };
	const l3 = { granularity: "section", sectionLevel: 3, keepHeading: true };
	assert.deepEqual(litWith(OBSIDIAN, l1, 13), span(4, 31));
	assert.deepEqual(litWith(OBSIDIAN, l3, 36), span(35, 39));
});

t("obsidian tree: paragraph lights one list item with its own continuation", () => {
	const p = { granularity: "paragraph" };
	assert.deepEqual(litWith(OBSIDIAN, p, 11), [11, 12]);
	assert.deepEqual(litWith(OBSIDIAN, p, 12), [11, 12]);
	assert.deepEqual(litWith(OBSIDIAN, p, 13), [13]);
	assert.deepEqual(litWith(OBSIDIAN, p, 14), [14]);
	assert.deepEqual(litWith(OBSIDIAN, p, 16), [15, 16]);
	assert.deepEqual(litWith(OBSIDIAN, p, 18), [18]);
});

t("obsidian tree: paragraph stays out of headings, quotes, code and frontmatter", () => {
	const p = { granularity: "paragraph" };
	assert.deepEqual(litWith(OBSIDIAN, p, 6), [6, 7]);
	assert.deepEqual(litWith(OBSIDIAN, p, 36), [36]);
	assert.deepEqual(litWith(OBSIDIAN, p, 21), [21]);
	assert.deepEqual(litWith(OBSIDIAN, p, 25), [25]);
	assert.deepEqual(litWith(OBSIDIAN, p, 2), [2]);
	assert.deepEqual(litWith(OBSIDIAN, p, 38), [38, 39]);
});

t("obsidian tree: lights the same lines as Lezer's tree, in every mode", () => {
	const cfgs = [
		{ granularity: "line" },
		{ granularity: "sentence" },
		{ granularity: "paragraph" },
		...[1, 2, 3].flatMap((sectionLevel) =>
			[true, false].map((keepHeading) => ({ granularity: "section", sectionLevel, keepHeading })),
		),
	];
	const lezer = markdown();
	const diffs = [];
	// Lines 1-3 are frontmatter, which Lezer's markdown reads as a rule and a
	// Setext heading, so the comparison starts below it.
	for (const cfg of cfgs) {
		for (let line = 4; line <= RECORDED.doc.length; line++) {
			const a = litWith(OBSIDIAN, cfg, line);
			const b = litWith(lezer, cfg, line);
			if (a.join() !== b.join()) {
				diffs.push(`${JSON.stringify(cfg)} line ${line}: obsidian [${a}], lezer [${b}]`);
			}
		}
	}
	assert.deepEqual(diffs, []);
});

t("sentences: CJK double ellipsis and repeated punctuation stay one boundary", () => {
	assert.deepEqual(sentenceBoundaries("等等……真的吗！？是的。"), [4, 9, 12]);
	assert.deepEqual(sentenceBoundaries("Really?! Yes!!"), [8, 14]);
});

t("images: standalone image line stays lit while inline image in prose dims", () => {
	const doc = ["intro", "![alt](photo.png)", "prose with ![icon](i.png) inline"].join("\n");
	const s0 = EditorState.create({ doc, extensions: [markdown()] });
	const s = EditorState.create({
		doc,
		extensions: [markdown()],
		selection: EditorSelection.create([at(s0, 1)]),
	});
	const set = buildForTest(
		s,
		{ enabled: true, granularity: "line", exemptImages: true },
		[{ from: 0, to: s.doc.length }],
	);
	assert.equal(set.size, 1, "only the prose line with an inline image should dim");
});

t("rich lines: display math inside blockquote or callout stays lit", () => {
	const doc = ["intro", "> $$", "> a + b = c", "> $$", "outro"].join("\n");
	const s0 = EditorState.create({ doc, extensions: [markdown()] });
	const s = EditorState.create({
		doc,
		extensions: [markdown()],
		selection: EditorSelection.create([at(s0, 1)]),
	});
	const set = buildForTest(
		s,
		{ enabled: true, granularity: "line", exemptRich: true, exemptCallouts: false },
		[{ from: 0, to: s.doc.length }],
	);
	assert.equal(set.size, 1, "quoted display math lines should be exempted, leaving only outro dimmed");
});

/* ----------------------- P0 & P1 audit regressions ----------------------- */

t("P0-1 scope: trailing slashes, leading slashes, and bare wildcards work in onlyPaths and exceptPaths", () => {
	// The settings UI itself gives "novels/" and "drafts/" as examples.
	assert.equal(pathInScope("novels/ch1.md", { ...RULES, onlyPaths: ["novels/"] }), true);
	assert.equal(pathInScope("a/novels/ch1.md", { ...RULES, onlyPaths: ["novels/"] }), true);
	assert.equal(pathInScope("other/ch1.md", { ...RULES, onlyPaths: ["novels/"] }), false);
	assert.equal(pathInScope("drafts/wip.md", { ...RULES, exceptPaths: ["drafts/"] }), false);
	assert.equal(pathInScope("10-创作/草稿/b.md", { ...RULES, onlyPaths: ["10-创作/"], exceptPaths: ["10-创作/草稿/"] }), false);
	assert.equal(pathInScope("novels/ch1.md", { ...RULES, onlyPaths: ["/novels/"] }), true);
	assert.equal(pathInScope("novels/draft-01.md", { ...RULES, exceptPaths: ["draft-*"] }), false);
	assert.equal(pathInScope("novels/ch1.md", { ...RULES, onlyPaths: ["*.md"] }), true);
	assert.equal(pathInScope("novels/ch1.txt", { ...RULES, onlyPaths: ["*.md"] }), false);
});

t("P0-2 anchor: caret on blank line, heading, or quote never pulls adjacent paragraphs into focus", () => {
	const blankDoc = "para one\n\npara two";
	assert.deepEqual(litIn(blankDoc, { granularity: "paragraph" }, 2), [2]);
	assert.deepEqual(litIn(blankDoc, { granularity: "sentence" }, 2), [2]);

	const headingDoc = "# Heading\npara below";
	assert.deepEqual(litIn(headingDoc, { granularity: "paragraph" }, 1), [1]);
	assert.deepEqual(litIn(headingDoc, { granularity: "sentence" }, 1), [1]);

	const quoteDoc = "> quote line\npara below";
	assert.deepEqual(litIn(quoteDoc, { granularity: "paragraph" }, 1), [1]);
});

t("P0-3 Setext: section mode lights title, underline, and body together on both Lezer and Obsidian trees", () => {
	const setextDoc = [
		"Intro", // 1
		"", // 2
		"Section One", // 3 (Setext H2)
		"-----------", // 4
		"body one", // 5
		"body two", // 6
		"", // 7
		"Section Two", // 8 (Setext H1)
		"===========", // 9
		"body three", // 10
	].join("\n");
	const l2Keep = { granularity: "section", sectionLevel: 2, keepHeading: true };
	const l2Drop = { granularity: "section", sectionLevel: 2, keepHeading: false };
	// Caret on title line, underline line, or body lights the full Setext heading + body.
	assert.deepEqual(litIn(setextDoc, l2Keep, 3), [3, 4, 5, 6, 7]);
	assert.deepEqual(litIn(setextDoc, l2Keep, 4), [3, 4, 5, 6, 7]);
	assert.deepEqual(litIn(setextDoc, l2Keep, 5), [3, 4, 5, 6, 7]);
	assert.deepEqual(litIn(setextDoc, l2Drop, 5), [5, 6, 7]);

	// Obsidian 1.16 recorded tree: lines 29-30 are Setext H2, line 31 is body before Setext H1 on 32-33.
	assert.deepEqual(litWith(OBSIDIAN, l2Keep, 29), [29, 30, 31]);
	assert.deepEqual(litWith(OBSIDIAN, l2Keep, 30), [29, 30, 31]);
	assert.deepEqual(litWith(OBSIDIAN, l2Keep, 31), [29, 30, 31]);
	assert.deepEqual(litWith(OBSIDIAN, l2Drop, 31), [31]);

	// Preamble with deeper ### sub-heading before the first ## section heading stays one preamble.
	const preambleDoc = ["preamble", "### Sub in preamble", "sub body", "## First H2", "after"].join("\n");
	assert.deepEqual(litIn(preambleDoc, l2Keep, 1), [1, 2, 3]);
	assert.deepEqual(litIn(preambleDoc, l2Keep, 3), [1, 2, 3]);
});

t("P0-4 exemptions: block-ID math, inline triple backticks, and leading --- rules never leak exemptions", () => {
	const mathBlockIdDoc = ["intro", "$$x^2$$ ^eq1", "prose after math"].join("\n");
	const s1 = EditorState.create({ doc: mathBlockIdDoc, extensions: [markdown()] });
	const set1 = buildForTest(s1, { ...DEFAULT_CONFIG, granularity: "line" }, [{ from: 0, to: s1.doc.length }]);
	assert.equal(set1.size, 1, "prose after `$$x^2$$ ^eq1` must still dim");

	const inlineTripleTickDoc = ["intro", "```inline code```", "$$a + b$$", "prose"].join("\n");
	const s2 = EditorState.create({ doc: inlineTripleTickDoc, extensions: [markdown()] });
	const set2 = buildForTest(s2, { ...DEFAULT_CONFIG, granularity: "line" }, [{ from: 0, to: s2.doc.length }]);
	assert.equal(set2.size, 2, "inline triple backticks must not swallow following display math exemption");

	const hrDoc = ["---", "", "Normal paragraph between two rules.", "", "---", "after"].join("\n");
	const s3 = EditorState.create({ doc: hrDoc, extensions: [markdown()] });
	const set3 = buildForTest(
		EditorState.create({
			doc: hrDoc,
			extensions: [markdown()],
			selection: EditorSelection.create([at(s3, 6)]),
		}),
		{ ...DEFAULT_CONFIG, granularity: "line" },
		[{ from: 0, to: s3.doc.length }],
	);
	assert.equal(set3.size, 3, "leading --- horizontal rule must not be exempted as frontmatter");

	const blockScalarFm = ["\uFEFF---", "title: x", "notes: |", "  paragraph inside yaml", "---", "body"].join("\n");
	const s4 = EditorState.create({ doc: blockScalarFm, extensions: [markdown()] });
	const set4 = buildForTest(
		EditorState.create({
			doc: blockScalarFm,
			extensions: [markdown()],
			selection: EditorSelection.create([at(s4, 6)]),
		}),
		{ ...DEFAULT_CONFIG, granularity: "line" },
		[{ from: 0, to: s4.doc.length }],
	);
	assert.equal(set4.size, 0, "valid YAML frontmatter with BOM and block scalar stays exempted");
});

t("P0-5 & P1 sentence: end-of-sentence caret, hard breaks, No./Dr..., markdown emphasis, links, and ordered lists", () => {
	// Caret right after terminator at end of a multi-line sentence keeps that sentence lit, not the next.
	const multiSent = ["First part", "second part.", "Next sentence."].join("\n");
	const s0 = EditorState.create({ doc: multiSent, extensions: [markdown()] });
	const afterDot = s0.doc.line(2).to;
	const sEnd = EditorState.create({
		doc: multiSent,
		extensions: [markdown()],
		selection: EditorSelection.create([EditorSelection.cursor(afterDot)]),
	});
	assert.deepEqual([...focusedLines(sEnd, { granularity: "sentence" })].sort((a, b) => a - b), [1, 2]);

	// Trailing two-space hard break on line 1 must not leak line 1 when caret is on line 2.
	const hardBreak = "First sentence.  \nSecond sentence.";
	const sh0 = EditorState.create({ doc: hardBreak, extensions: [markdown()] });
	const sh = EditorState.create({
		doc: hardBreak,
		extensions: [markdown()],
		selection: EditorSelection.create([EditorSelection.cursor(sh0.doc.line(2).from + 2)]),
	});
	assert.deepEqual([...focusedLines(sh, { granularity: "sentence" })].sort((a, b) => a - b), [2]);

	// Sentence segmentation edge cases.
	assert.deepEqual(sentenceBoundaries("No. I disagree."), [3, 15]);
	assert.deepEqual(sentenceBoundaries("See No. 5 now."), [14]);
	assert.deepEqual(sentenceBoundaries("Dr... wait."), [5, 11]);
	assert.deepEqual(sentenceBoundaries("It is **important.** Next."), [20, 26]);
	assert.deepEqual(sentenceBoundaries("See [foo.](#bar) here."), [22]);
	assert.deepEqual(sentenceBoundaries("1. First item."), [14]);
});

t("P1 exemptions: indented code blocks and list-nested fences and callouts stay exempted under Lezer", () => {
	const indentedCode = ["intro", "", "    const a = 1;", "    const b = 2;", "", "outro"].join("\n");
	const s1 = EditorState.create({ doc: indentedCode, extensions: [markdown()] });
	const set1 = buildForTest(
		s1,
		{ ...DEFAULT_CONFIG, granularity: "line", exemptCode: true },
		[{ from: 0, to: s1.doc.length }],
	);
	assert.equal(set1.size, 1, "only outro should dim; 4-space indented code block must stay lit");

	const nestedFenceAndQuote = [
		"intro",
		"- item",
		"  ```js",
		"  const x = 1;",
		"  ```",
		"  > [!note]",
		"  > callout body",
	].join("\n");
	const s2 = EditorState.create({ doc: nestedFenceAndQuote, extensions: [markdown()] });
	const set2 = buildForTest(
		s2,
		{ ...DEFAULT_CONFIG, granularity: "line", exemptCode: true, exemptCallouts: true },
		[{ from: 0, to: s2.doc.length }],
	);
	// Only line 2 ("- item") should dim; lines 3-5 (list-nested fence) and 6-7 (list-nested callout) stay lit.
	assert.equal(set2.size, 1, "list-nested fence and callout lines must all stay lit");
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
