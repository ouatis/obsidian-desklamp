import { syntaxTree } from "@codemirror/language";
import {
  Compartment,
  EditorState,
  Facet,
  RangeSetBuilder,
  type Extension,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";

/* ------------------------------------------------------------------ *
 * Desk Lamp — focus engine
 *
 * Everything is derived from EditorState (document + selection) and
 * expressed as CodeMirror line decorations. No DOM walking, no global
 * body classes, no injected <style> element.
 * ------------------------------------------------------------------ */

export type Granularity = "line" | "sentence" | "paragraph" | "section";

export interface EngineConfig {
  /** Master switch for the decoration engine. */
  enabled: boolean;
  granularity: Granularity;
  /** Opacity applied to unfocused lines (0..1). */
  dimOpacity: number;
  /** Heading level that starts a new "section" (1 = H1 only). */
  sectionLevel: number;
  /** Keep the heading governing the caret lit along with its body. */
  keepHeading: boolean;
  /** Never dim a line that renders an embed, math or a table. */
  exemptRich: boolean;
  /** Never dim a line whose only content is a Markdown image. */
  exemptImages: boolean;
  /** Never dim any line inside a fenced or indented code block. */
  exemptCode: boolean;
  /** Never dim blockquote / callout lines. */
  exemptCallouts: boolean;
  /** Never dim the note's frontmatter (Properties) block. */
  exemptProperties: boolean;
  /** Animate opacity changes (ms; 0 = off). */
  transitionMs: number;
  /** Dim the file name / tab title as well. */
  dimTitle: boolean;
}

export const DEFAULT_CONFIG: EngineConfig = {
  enabled: true,
  granularity: "paragraph",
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
};

/**
 * Config travels in a Facet so every editor instance carries its own copy
 * and a settings change arrives as a normal CodeMirror transaction.
 */
const configFacet = Facet.define<EngineConfig, EngineConfig>({
  combine: (values) => values[0] ?? DEFAULT_CONFIG,
});

export const configCompartment = new Compartment();

function cfgOf(state: EditorState): EngineConfig {
  return state.facet(configFacet);
}

/**
 * Two parsers name the same structure differently; the engine reads both.
 *
 * Lezer's markdown parser (the one test/engine.test.mjs runs) emits blocks:
 *   "# Title"      -> ATXHeading1 .. ATXHeading6
 *   "Title\n=====" -> SetextHeading1 / SetextHeading2
 *   ListItem, FencedCode, Blockquote
 *
 * Obsidian's editor emits none of those. Its tree wraps each line in one
 * node named after the line's classes, joined with "_" (recorded from
 * Obsidian 1.16.0; the tests replay that tree):
 *   "# Title"         -> HyperMD-header_HyperMD-header-1
 *   Setext underline  -> HyperMD-header-line_HyperMD-header-line-2
 *   "- item"          -> HyperMD-list-line_HyperMD-list-line-1
 *   its later lines   -> …_HyperMD-list-line-nobullet
 *   "> quote"         -> HyperMD-quote_HyperMD-quote-1
 *   fenced code       -> HyperMD-codeblock_…
 *   frontmatter       -> HyperMD-frontmatter
 * Reading only Lezer's names made every heading level 0 inside Obsidian:
 * section mode lit the whole note, and paragraph mode ran across list
 * items, headings and code.
 *
 * A Setext heading spans two lines, so both of its lines report the level.
 */
const HEADING_RE =
  /^(?:ATX|Setext)Heading([1-6])$|(?:^|_)HyperMD-header(?:-line)?-([1-6])(?:_|$)/;
const ATX_RE = /^ {0,3}(#{1,6})(?:[ \t]+.*|[ \t]*)$/;
/** Blocks whose lines keep their own rhythm and never continue a paragraph. */
const OWN_RHYTHM_RE =
  /^(?:FencedCode|Blockquote)$|(?:^|_)HyperMD-(?:codeblock|quote|frontmatter)(?:_|$)/;
/** An Obsidian list line; the lines that continue an item also say nobullet. */
const LIST_LINE_RE = /(?:^|_)HyperMD-list-line(?:_|$)/;
const NO_BULLET_RE = /(?:^|_)HyperMD-list-line-nobullet(?:_|$)/;

function headingLevelAt(state: EditorState, lineNo: number): number {
  const line = state.doc.line(lineNo);
  const tree = syntaxTree(state);
  if (line.to <= tree.length) {
    // Resolve inside the line, biased to the end, so the underline of a
    // Setext heading resolves into the heading node rather than to the
    // following sibling.
    const node = tree.resolveInner(line.to, -1);
    for (let n: typeof node | null = node; n; n = n.parent) {
      const m = HEADING_RE.exec(n.name);
      if (m) return Number(m[1] ?? m[2]);
    }
    return 0;
  }
  const atx = ATX_RE.exec(line.text);
  return atx ? atx[1].length : 0;
}

/** Lines that visually continue the paragraph containing `lineNo`. */
function isContinuation(state: EditorState, lineNo: number): boolean {
	const line = state.doc.line(lineNo);
	if (line.text.trim() === "") return false;
	if (headingLevelAt(state, lineNo) > 0) return false;
	const inner = syntaxTree(state).resolveInner(line.to, -1);
	for (let n: typeof inner | null = inner; n; n = n.parent) {
		// Code fences, block quotes and frontmatter own their own rhythm.
		if (OWN_RHYTHM_RE.test(n.name)) return false;
	}
	return true;
}

/**
 * Identity of the list item a line belongs to, or null when the line is
 * outside any list. Two lines light together only when this identity
 * matches, so one bullet is one focus unit — in a long checklist, the item
 * being written stays lit and every other item dims.
 *
 * Lezer: the innermost ListItem node's start offset. Obsidian has no node
 * that spans an item: a bullet line starts one and the nobullet lines
 * under it continue it, so the identity is where that bullet line starts
 * (or where the run of continuation lines starts, if no bullet heads it).
 */
function listItemIdentity(state: EditorState, lineNo: number): number | null {
	const tree = syntaxTree(state);
	let run: number | null = null;
	for (let l = lineNo; l >= 1; l--) {
		const line = state.doc.line(l);
		const node = tree.resolveInner(line.to, -1);
		let kind: "item" | "continuation" | null = null;
		for (let n: typeof node | null = node; n; n = n.parent) {
			if (n.name === "ListItem") return n.from;
			if (LIST_LINE_RE.test(n.name)) {
				kind = NO_BULLET_RE.test(n.name) ? "continuation" : "item";
				break;
			}
		}
		if (kind === "item") return line.from;
		if (kind === null) return run;
		run = line.from;
	}
	return run;
}

/**
 * Whether `lineNo` may join `anchor` as one focus unit: it must continue
 * the paragraph (non-blank, no heading, no fence/quote) and live in the
 * same list item. A caret on a blank line has no unit of its own (identity
 * null) and will not pull a neighbouring list in.
 */
function joinsUnit(
	state: EditorState,
	lineNo: number,
	anchor: number,
): boolean {
	if (!isContinuation(state, lineNo)) return false;
	return listItemIdentity(state, lineNo) === listItemIdentity(state, anchor);
}

/** Image file extensions Obsidian renders as images in wikilink embeds. */
const WIKILINK_IMAGE_RE =
  /!\[\[[^\]]+\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico|heic|tiff?)(?:\|[^\]]*)?\]\]/i;
/** A standalone Markdown image line: inline `![alt](src)`, reference `![alt][id]`, or wikilink image `![[pic.png]]`. */
const IMAGE_RE =
  /^\s*(?:!\[[^\]]*\]\([^)\n]*\)|!\[[^\]]*\]\[[^\]]*\]|!\[\[[^\]]+\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico|heic|tiff?)(?:\|[^\]]*)?\]\])\s*$/i;
/** Code blocks as named by Lezer and by Obsidian's editor. */
const CODE_NODE_RE =
  /^(?:FencedCode|CodeBlock)$|(?:^|_)HyperMD-codeblock(?:_|$)/;
/** Blockquotes and callouts as named by Lezer and by Obsidian's editor. */
const QUOTE_NODE_RE = /^Blockquote$|(?:^|_)HyperMD-quote(?:_|$)/;

/**
 * Last line of the frontmatter block, or 0 when the note has none.
 *
 * Obsidian's tree names the block, but Lezer's parser (used by the tests and
 * by the plain editor) does not parse frontmatter at all, so this reads the
 * delimiters from the text: `---` on line 1 closed by `---` or `...`.
 */
function frontmatterEndLine(state: EditorState): number {
  if (state.doc.lines < 2) return 0;
  if (!/^---\s*$/.test(state.doc.line(1).text)) return 0;
  for (let n = 2; n <= state.doc.lines; n++) {
    if (/^(?:---|\.\.\.)\s*$/.test(state.doc.line(n).text)) return n;
  }
  return 0;
}

/**
 * 1-based line numbers belonging to display-math blocks (`$$...$$`),
 * covering both single-line `$$a = b$$` and multi-line fenced blocks
 * while ignoring `$$` inside fenced code blocks.
 */
function displayMathLines(state: EditorState, maxLine: number): Set<number> {
  const out = new Set<number>();
  let inMath = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (let n = 1; n <= maxLine; n++) {
    const trimmed = state.doc
      .line(n)
      .text.replace(/^\s*(?:>\s*)+/, "")
      .trim();
    if (!inMath) {
      const fm = /^(`{3,}|~{3,})/.exec(trimmed);
      if (fm) {
        if (!fenceChar) {
          fenceChar = fm[1][0];
          fenceLen = fm[1].length;
        } else if (
          fm[1][0] === fenceChar &&
          fm[1].length >= fenceLen &&
          trimmed === fm[1]
        ) {
          fenceChar = "";
          fenceLen = 0;
        }
        continue;
      }
      if (fenceChar) continue;
    }

    if (trimmed.startsWith("$$")) {
      out.add(n);
      const closesOnSameLine = trimmed.length > 2 && trimmed.endsWith("$$");
      if (!closesOnSameLine) inMath = !inMath;
      continue;
    }
    if (inMath) {
      out.add(n);
      if (trimmed.endsWith("$$")) inMath = false;
    }
  }
  return out;
}

/** Lines whose content should never be dimmed, per the enabled exemptions. */
function isExemptLine(
  state: EditorState,
  lineNo: number,
  cfg: EngineConfig,
  frontmatterEnd: number,
  displayMath: ReadonlySet<number>,
): boolean {
  const text = state.doc.line(lineNo).text;

  if (cfg.exemptRich) {
    // Non-image embeds only (`![[note]]`, `![[file.pdf]]`): plain wikilinks
    // `[[note]]` are prose, and wikilink images `![[pic.png]]` obey exemptImages.
    if (/^\s*!\[\[[^\]]+\]\]\s*$/.test(text) && !WIKILINK_IMAGE_RE.test(text)) {
      return true;
    }
    if (displayMath.has(lineNo)) return true; // display math (single & multi-line)
    if (/^\s*\|.*\|\s*$/.test(text)) return true; // table row
    // Inline math ($...$) is intentionally not exempted: in Markdown a whole
    // paragraph is one line, so exempting inline variables lights up entire
    // prose paragraphs and creates a patchy bright/dim rhythm in math notes.
  }

  if (cfg.exemptImages && IMAGE_RE.test(text)) return true;
  if (cfg.exemptProperties && frontmatterEnd > 0 && lineNo <= frontmatterEnd) {
    return true;
  }

  if (cfg.exemptCode || cfg.exemptCallouts) {
    const line = state.doc.line(lineNo);
    const tree = syntaxTree(state);
    if (line.to <= tree.length) {
      // Resolve at the line's start, not its end: the Lezer tree carries the
      // block *past* this line's end (an LF also ends a paragraph here), so
      // resolving at line.to lands in the next block and the blockquote or
      // fence that actually owns this line is never seen.
      const inner = tree.resolveInner(line.from, 1);
      for (let n: typeof inner | null = inner; n; n = n.parent) {
        if (cfg.exemptCode && CODE_NODE_RE.test(n.name)) return true;
        if (cfg.exemptCallouts && QUOTE_NODE_RE.test(n.name)) return true;
      }
    }
  }

  return false;
}

/**
 * Sentence terminators, CJK and Western. A terminator only ends a sentence
 * when followed by whitespace, another terminator, or end of text — this is
 * what keeps "Mr." and "3.14" from splitting.
 */
const SENTENCE_END = /[.!?。！？…]/;

/**
 * How far back to look for the word a period belongs to. The abbreviation
 * and single-initial guards only ever inspect the token immediately before
 * the dot, so this tail is as good as the whole prefix — and it keeps the
 * scan linear. 64 comfortably covers any abbreviation in the list plus
 * surrounding dots ("e.g." = 4).
 */
const ABBREV_SCAN = 64;

/** Abbreviations after which a period does NOT end a sentence. */
const ABBREVIATIONS = new Set([
  "mr",
  "mrs",
  "ms",
  "dr",
  "prof",
  "sr",
  "jr",
  "st",
  "vs",
  "etc",
  "eg",
  "ie",
  "fig",
  "no",
  "vol",
  "pp",
  "ed",
  "eds",
  "al",
  "inc",
  "ltd",
  "co",
  "approx",
  "dept",
  "univ",
  "cf",
  "ca",
  "circa",
]);

/**
 * Offsets (indices into `text`) just past each sentence boundary. Returns
 * the empty array when the text has no terminator, meaning one sentence.
 */
export function sentenceBoundaries(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!SENTENCE_END.test(ch)) continue;

    // A CJK terminator ends the sentence without needing trailing whitespace.
    let cjk = /[。！？…]/.test(ch);

    // An ellipsis is one boundary, not three.
    if (ch === "." && text[i + 1] === "." && text[i + 2] === ".") {
      i += 2;
      // Keep consuming dots in a run like "......".
      while (text[i + 1] === ".") i++;
    } else if (/[!?！？…]/.test(ch)) {
      // Keep runs like "……", "！？", or "?!" together as one boundary.
      while (text[i + 1] !== undefined && /[!?！？…]/.test(text[i + 1])) {
        i++;
        if (/[！？…]/.test(text[i])) cjk = true;
      }
    }

    const next = text[i + 1];
    const nextIsEnd = next === undefined || /\s/.test(next);
    const nextIsCloser = next !== undefined && /["'”’」』）)\]】》]/.test(next);
    if (!cjk && !nextIsEnd && !nextIsCloser) continue;

    // Guard against abbreviations: "Mr." / "e.g." only count when the
    // token before the dot is a known short form.
    if (ch === ".") {
      // Only the token immediately before the dot matters, so reading a
      // fixed-size tail is equivalent to reading the whole prefix — but it
      // keeps this O(n) instead of O(n²). Slicing the entire prefix on
      // every dot made a 5 000-line paragraph with no blank line cost
      // ~100ms per keystroke in sentence granularity.
      const before = text.slice(Math.max(0, i - ABBREV_SCAN), i);
      const m = /([A-Za-zÀ-ÿ.]+)$/.exec(before);
      const word = (m?.[1] ?? "").replace(/\./g, "").toLowerCase();
      if (word && ABBREVIATIONS.has(word)) continue;
      // Single initial such as "J." in "J. Smith".
      if (word.length === 1 && /^[A-Z]$/.test(m?.[1] ?? "")) continue;
      // Version numbers / decimals: digit on both sides.
      if (/\d$/.test(before) && next !== undefined && /\d/.test(next)) continue;
    }

    // Keep trailing closing quotes/brackets attached to the sentence they close.
    let end = i + 1;
    while (end < text.length && /["'”’」』）)\]】》]/.test(text[end])) end++;
    i = end - 1;
    out.push(end);
  }
  return out;
}

/**
 * The lines spanned by the sentence containing `pos`, clamped to the
 * paragraph. Decorations are line-granular, so a sentence in the middle of
 * a line lights that whole line — the granularity we can actually express.
 */
function sentenceLines(state: EditorState, pos: number): Set<number> {
  const total = state.doc.lines;
  const headLine = state.doc.lineAt(pos).number;

  // Clamp to the surrounding focus unit: a sentence never crosses a blank
  // line, a heading, a fence, a blockquote boundary, or into another list
  // item.
  let first = headLine;
  while (first > 1 && joinsUnit(state, first - 1, headLine)) first--;
  let last = headLine;
  while (last < total && joinsUnit(state, last + 1, headLine)) last++;

  const start = state.doc.line(first).from;
  const end = state.doc.line(last).to;
  const text = state.doc.sliceString(start, end);
  const rel = pos - start;

  // Walk the boundaries to find the sentence containing the caret.
  const bounds = sentenceBoundaries(text);
  let from = 0;
  let to = text.length;
  for (const b of bounds) {
    if (b > rel) {
      to = b;
      break;
    }
    from = b;
  }

  const out = new Set<number>();
  // A sentence boundary lands just past its terminator. When the previous
  // sentence ended at a line's trailing edge, that offset is the newline
  // itself, and lineAt() would report the *previous* line — lighting a line
  // the sentence never touches. Skip leading newlines before resolving.
  let startRel = from;
  while (startRel < to && text[startRel] === "\n") startRel++;

  const a = state.doc.lineAt(start + startRel).number;
  const b = state.doc.lineAt(start + Math.max(startRel, to - 1)).number;
  for (let n = a; n <= b; n++) out.add(n);
  // The line the caret sits on is always lit, even if the range maths
  // degenerated on an empty paragraph.
  out.add(headLine);
  return out;
}

/** Expand every selection range into the set of line numbers that stay lit. */
function focusedLines(state: EditorState, cfg: EngineConfig): Set<number> {
  const out = new Set<number>();
  const total = state.doc.lines;

  for (const range of state.selection.ranges) {
    const headLine = state.doc.lineAt(range.head).number;
    out.add(headLine);
    // A non-empty selection lights everything it touches.
    if (!range.empty) {
      const a = state.doc.lineAt(range.from).number;
      const b = state.doc.lineAt(range.to).number;
      for (let n = a; n <= b; n++) out.add(n);
    }

    if (cfg.granularity === "sentence") {
      for (const n of sentenceLines(state, range.head)) out.add(n);
      continue;
    }

    if (cfg.granularity === "paragraph") {
      // Expansion stops at the focus unit's edges: blank lines, headings,
      // fences, quotes, frontmatter — and the borders between list items.
      let n = headLine;
      while (n > 1 && joinsUnit(state, n - 1, headLine)) out.add(--n);
      n = headLine;
      while (n < total && joinsUnit(state, n + 1, headLine)) out.add(++n);
      continue;
    }

    if (cfg.granularity !== "section") continue;

    // Walk up to the heading that owns this line. NB: headingLevelAt
    // returns 0 for ordinary text, so the level must be tested for > 0
    // as well — otherwise every plain line would look like a match.
    let owner = 0;
    for (let n = headLine; n >= 1; n--) {
      const hl = headingLevelAt(state, n);
      if (hl > 0 && hl <= cfg.sectionLevel) {
        owner = n;
        break;
      }
    }
    if (owner === 0) {
      // Above the first heading: the whole preamble is one section.
      let last = 1;
      for (let n = 1; n <= total; n++) {
        if (headingLevelAt(state, n) > 0) break;
        last = n;
      }
      for (let n = 1; n <= last; n++) out.add(n);
      continue;
    }
    if (cfg.keepHeading) out.add(owner);
    for (let n = owner + 1; n <= total; n++) {
      const hl = headingLevelAt(state, n);
      if (hl > 0 && hl <= cfg.sectionLevel) break;
      out.add(n);
    }
  }
  return out;
}

/** Test-only alias so test/engine.test.mjs can drive the real function. */
export const focusedLinesForTest = focusedLines;
/** Test-only: the real build(), so decoration counts can be asserted. */
export const buildForTest = build;

const dimmedLine = Decoration.line({ class: "dl-dim" });

/** The structural shape of EditorView.visibleRanges (a plain {from,to}). */
interface Span {
  from: number;
  to: number;
}

function build(
  state: EditorState,
  cfg: EngineConfig,
  visible: readonly Span[],
): DecorationSet {
  if (!cfg.enabled) return Decoration.none;

  const lit = focusedLines(state, cfg);
  const builder = new RangeSetBuilder<Decoration>();
  const total = state.doc.lines;
  const frontmatterEnd = frontmatterEndLine(state);
  let maxVisible = 0;
  for (const range of visible) {
    const to = state.doc.lineAt(range.to).number;
    if (to > maxVisible) maxVisible = to;
  }
  const displayMath: ReadonlySet<number> = cfg.exemptRich
    ? displayMathLines(state, Math.min(maxVisible, total))
    : new Set();

  // Decoration.line ranges must ascend and never repeat a line. A single
  // long line can straddle two visible ranges, so we dedupe as we go.
  let lastLine = -1;
  for (const range of visible) {
    const from = state.doc.lineAt(range.from).number;
    const to = state.doc.lineAt(range.to).number;
    for (let n = from; n <= to && n <= total; n++) {
      if (n === lastLine) continue;
      lastLine = n;
      if (lit.has(n)) continue;
      if (isExemptLine(state, n, cfg, frontmatterEnd, displayMath)) continue;
      const line = state.doc.line(n);
      if (line.length === 0) continue; // trailing newline: no glyphs
      builder.add(line.from, line.from, dimmedLine);
    }
  }
  return builder.finish();
}

class FocusEngine {
  decorations: DecorationSet;
  readonly view: EditorView;

  constructor(view: EditorView) {
    this.view = view;
    const cfg = cfgOf(view.state);
    this.decorations = build(view.state, cfg, view.visibleRanges);
    this.applyVars(cfg);
  }

  update(update: ViewUpdate) {
    const cfg = cfgOf(update.state);
    if (
      update.docChanged ||
      update.selectionSet ||
      update.viewportChanged ||
      update.startState.facet(configFacet) !== cfg
    ) {
      this.decorations = build(
        update.view.state,
        cfg,
        update.view.visibleRanges,
      );
    }
    this.applyVars(cfg);
  }

  applyVars(cfg: EngineConfig) {
    const dom = this.view.dom;
    dom.style.setProperty("--dl-dim", String(cfg.dimOpacity));
    dom.style.setProperty("--dl-transition", `${cfg.transitionMs}ms`);
  }

  destroy() {
    const dom = this.view.dom;
    dom.style.removeProperty("--dl-dim");
    dom.style.removeProperty("--dl-transition");
  }
}

/**
 * The spec MUST declare `decorations`. CodeMirror only collects a
 * ViewPlugin's decorations when the spec says how to read them — merely
 * assigning `this.decorations` inside the class is not enough, and the
 * plugin then renders nothing at all with no error. See CM6's own
 * activeLineHighlighter, which passes { decorations: v => v.decorations }.
 */
const focusEngineSpecValue = {
  decorations: (v: FocusEngine) => v.decorations,
};

export const focusEngine: Extension = ViewPlugin.fromClass(
  FocusEngine,
  focusEngineSpecValue,
);

/** Test-only: the real spec, so a regression here cannot pass silently. */
export function focusEngineSpec() {
  return focusEngineSpecValue;
}

/** The extension installed into every markdown editor. */
export function focusExtension(): Extension {
  return [focusEngine, configCompartment.of(configFacet.of(DEFAULT_CONFIG))];
}

function sameEngineConfig(a: EngineConfig, b: EngineConfig): boolean {
  return (
    a.enabled === b.enabled &&
    a.granularity === b.granularity &&
    a.dimOpacity === b.dimOpacity &&
    a.sectionLevel === b.sectionLevel &&
    a.keepHeading === b.keepHeading &&
    a.exemptRich === b.exemptRich &&
    a.exemptImages === b.exemptImages &&
    a.exemptCode === b.exemptCode &&
    a.exemptCallouts === b.exemptCallouts &&
    a.exemptProperties === b.exemptProperties &&
    a.transitionMs === b.transitionMs &&
    a.dimTitle === b.dimTitle
  );
}

/** Push a new config into one editor view when anything actually changed. */
export function applyConfigTo(view: EditorView, cfg: EngineConfig) {
  if (sameEngineConfig(cfgOf(view.state), cfg)) return;
  view.dispatch({
    effects: configCompartment.reconfigure(configFacet.of(cfg)),
  });
}

/* ---------------------------- scope rules ---------------------------- */

export interface ScopeRules {
  /** Only these folders/files get dimmed. Empty = everything. */
  onlyPaths: string[];
  /** Never dim these, even if inside an "only" path. */
  exceptPaths: string[];
  /** Frontmatter key that forces focus off/on for a note. */
  frontmatterKey: string;
}

export const DEFAULT_SCOPE: ScopeRules = {
  onlyPaths: [],
  exceptPaths: [],
  frontmatterKey: "focus",
};

function norm(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}

/**
 * Folder-aware glob. A pattern containing no slash is matched against each
 * path segment, so "novels" covers "a/novels/b.md". Otherwise "*" is the
 * only wildcard.
 */
function matchPath(path: string, pattern: string): boolean {
  if (pattern === "") return false;
  if (!pattern.includes("/")) return path.split("/").includes(pattern);
  if (!pattern.includes("*")) {
    return path === pattern || path.startsWith(pattern + "/");
  }
  const rx = pattern
    .split("*")
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${rx}$`).test(path);
}

/**
 * Read a per-note frontmatter override.
 *
 * `false` / "off" turns focus off for the note; a granularity name
 * ("line", "sentence", "paragraph", "section") keeps focus on but pins
 * the granularity for that note only; anything else (including a bare
 * "true") means "no opinion, use the global setting".
 */
export function readFocusOverride(value: unknown): Granularity | false | null {
  if (value === undefined || value === null) return null;
  if (value === false || value === 0) return false;
  if (value === "off" || value === "false" || value === "no") return false;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (v === "off" || v === "false" || v === "no") return false;
    if (
      v === "line" ||
      v === "sentence" ||
      v === "paragraph" ||
      v === "section"
    ) {
      return v;
    }
    // A granularity spelled in Chinese. Several of these read as ordinary
    // Japanese words too (行 / 句 / 段落 / 小節), so this doubles as the
    // CJK path for frontmatter regardless of the UI language.
    if (v === "行") return "line";
    if (v === "句" || v === "センテンス") return "sentence";
    if (v === "段落" || v === "段") return "paragraph";
    if (v === "小节" || v === "小節" || v === "节" || v === "節") {
      return "section";
    }
  }
  if (value === true || value === 1 || value === "on" || value === "true") {
    return null; // on, but no granularity opinion
  }
  return null;
}

/** Whether a note should be dimmed at all, given the user's scope rules. */
export function pathInScope(
  filePath: string,
  rules: ScopeRules,
  frontmatterValue?: unknown,
): boolean {
  const p = norm(filePath);
  const override = readFocusOverride(frontmatterValue);
  if (override === false) return false;

  for (const ex of rules.exceptPaths) {
    if (matchPath(p, norm(ex))) return false;
  }
  if (rules.onlyPaths.length === 0) return true;
  for (const on of rules.onlyPaths) {
    if (matchPath(p, norm(on))) return true;
  }
  return false;
}

/**
 * Scope decision for a leaf that has no path.
 *
 * Obsidian's TextFileView sets allowNoFile = true, so a blank tab keeps its
 * `file === null` instead of being closed, and main.ts hands the engine "".
 * That leaf cannot be named by any rule: with no only-list it is in scope
 * like everything else, but once an only-list exists the list is a
 * whitelist and "" matches none of it — so it must not dim. Calling
 * pathInScope("") would answer the same thing by accident ("" matches no
 * entry), but only because `norm("")` is empty; stating it here keeps the
 * intent, and the reason, next to the decision.
 */
export function pathlessLeafInScope(rules: ScopeRules): boolean {
  return rules.onlyPaths.length === 0;
}

/**
 * Keys that sit in data.json, are read back on every load and written again
 * on every save, and mean nothing. `readingView: true` is the one that
 * costs the user: it reads like the feature is on, and reading view was
 * built, tried and removed.
 *
 * Deliberately NOT here: `onlyFocusedWindow`. It is equally dead, but
 * d605562 removed it and added a smoke guard that fails if that name
 * reappears in the bundle, precisely to keep it from coming back as an
 * unused setting. Cleaning it from the file would mean naming it again, so
 * it stays — the guard's intent outranks one leftover key, which is inert.
 */
export const DEAD_SETTING_KEYS = [
  "readingView",
  "rememberState",
  "debugReading",
] as const;

/**
 * The keys in `saved` that nothing reads any more, or [] when there are
 * none. Returning the list instead of mutating keeps the caller in charge
 * of when to write, and lets a test assert exactly what would be dropped.
 */
export function deadSettingKeys(saved: object): string[] {
  if (saved === null || typeof saved !== "object") return [];
  const record = saved as Record<string, unknown>;
  // hasOwnProperty, not `in`: `in` would also see the prototype chain, and
  // "constructor" or "toString" are always there.
  return DEAD_SETTING_KEYS.filter((key) =>
    Object.prototype.hasOwnProperty.call(record, key),
  );
}
