import { syntaxTree } from "@codemirror/language";
import {
  Compartment,
  EditorState,
  Facet,
  RangeSetBuilder,
  type Extension,
  type Text,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import type { SyntaxNode, Tree } from "@lezer/common";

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
  /** Dim the file name / inline title as well. */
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
 *   ListItem, FencedCode, CodeBlock, Blockquote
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
 * A Setext heading spans two (or more) lines, so headingSpanAt() returns
 * both its level and the full [firstLine, lastLine] range.
 */
const LEZER_HEADING_RE = /^(ATX|Setext)Heading([1-6])$/;
const HYPERMD_HEADING_RE = /(?:^|_)HyperMD-header(-line)?-([1-6])(?:_|$)/;
const HEADING_RE =
  /^(?:ATX|Setext)Heading([1-6])$|(?:^|_)HyperMD-header(?:-line)?-([1-6])(?:_|$)/;
const ATX_RE = /^ {0,3}(#{1,6})(?:[ \t]+.*|[ \t]*)$/;
const SETEXT_UNDERLINE_RE = /^ {0,3}(=+|-+)[ \t]*$/;
/** Blocks whose lines keep their own rhythm and never continue a paragraph. */
const OWN_RHYTHM_RE =
  /^(?:FencedCode|CodeBlock|Blockquote)$|(?:^|_)HyperMD-(?:codeblock|quote|frontmatter)(?:_|$)/;
/** An Obsidian list line; the lines that continue an item also say nobullet. */
const LIST_LINE_RE = /(?:^|_)HyperMD-list-line(?:_|$)/;
const NO_BULLET_RE = /(?:^|_)HyperMD-list-line-nobullet(?:_|$)/;
const HYPERMD_FM_RE = /(?:^|_)HyperMD-frontmatter(?:_|$)/;

interface HeadingSpan {
  level: number;
  firstLine: number;
  lastLine: number;
}

function hyperMdHeadingInfo(
  doc: Text,
  tree: Tree,
  lineNo: number,
): { level: number; isUnderline: boolean } | null {
  const line = doc.line(lineNo);
  if (line.to > tree.length) return null;
  const node = tree.resolveInner(line.to, -1);
  for (let n: SyntaxNode | null = node; n; n = n.parent) {
    const m = HYPERMD_HEADING_RE.exec(n.name);
    if (m) return { level: Number(m[2]), isUnderline: Boolean(m[1]) };
  }
  return null;
}

function headingSpanAt(state: EditorState, lineNo: number): HeadingSpan | null {
  const doc = state.doc;
  const line = doc.line(lineNo);
  const tree = syntaxTree(state);
  if (line.to <= tree.length) {
    const node = tree.resolveInner(line.to, -1);
    for (let n: SyntaxNode | null = node; n; n = n.parent) {
      const lm = LEZER_HEADING_RE.exec(n.name);
      if (lm) {
        const level = Number(lm[2]);
        if (lm[1] === "Setext") {
          const firstLine = doc.lineAt(n.from).number;
          const lastLine = doc.lineAt(Math.max(n.from, n.to - 1)).number;
          return { level, firstLine, lastLine };
        }
        return { level, firstLine: lineNo, lastLine: lineNo };
      }
      const hm = HYPERMD_HEADING_RE.exec(n.name);
      if (hm) {
        const level = Number(hm[2]);
        const isUnderline = Boolean(hm[1]);
        if (isUnderline) {
          let firstLine = lineNo;
          while (firstLine > 1) {
            const prev = hyperMdHeadingInfo(doc, tree, firstLine - 1);
            if (!prev || prev.level !== level || prev.isUnderline) break;
            if (ATX_RE.test(doc.line(firstLine - 1).text)) break;
            firstLine--;
          }
          return { level, firstLine, lastLine: lineNo };
        }
        if (ATX_RE.test(line.text)) {
          return { level, firstLine: lineNo, lastLine: lineNo };
        }
        let lastLine = lineNo;
        let foundUnderline = false;
        for (let l = lineNo + 1; l <= doc.lines; l++) {
          const info = hyperMdHeadingInfo(doc, tree, l);
          if (!info || info.level !== level) break;
          if (info.isUnderline) {
            lastLine = l;
            foundUnderline = true;
            break;
          }
          if (ATX_RE.test(doc.line(l).text)) break;
        }
        let firstLine = lineNo;
        if (foundUnderline) {
          while (firstLine > 1) {
            const prev = hyperMdHeadingInfo(doc, tree, firstLine - 1);
            if (!prev || prev.level !== level || prev.isUnderline) break;
            if (ATX_RE.test(doc.line(firstLine - 1).text)) break;
            firstLine--;
          }
        }
        return { level, firstLine, lastLine };
      }
    }
    return null;
  }
  const atx = ATX_RE.exec(line.text);
  if (atx) return { level: atx[1].length, firstLine: lineNo, lastLine: lineNo };
  // Setext fallback beyond the incremental parse frontier.
  const u = SETEXT_UNDERLINE_RE.exec(line.text);
  if (u && lineNo > 1 && doc.line(lineNo - 1).text.trim() !== "") {
    return {
      level: u[1][0] === "=" ? 1 : 2,
      firstLine: lineNo - 1,
      lastLine: lineNo,
    };
  }
  if (line.text.trim() !== "" && lineNo < doc.lines) {
    const nextU = SETEXT_UNDERLINE_RE.exec(doc.line(lineNo + 1).text);
    if (nextU) {
      return {
        level: nextU[1][0] === "=" ? 1 : 2,
        firstLine: lineNo,
        lastLine: lineNo + 1,
      };
    }
  }
  return null;
}

interface LineStructure {
  continuation: boolean;
  listKind: "lezer" | "item" | "continuation" | null;
  listFrom: number | null;
}

/**
 * Single-pass inspection of a line's syntax-tree ancestors: avoids calling
 * tree.resolveInner() three separate times per line in paragraph/sentence scans.
 */
function inspectLine(
  doc: Text,
  tree: Tree,
  lineNo: number,
): LineStructure {
  const line = doc.line(lineNo);
  if (line.text.trim() === "") {
    return { continuation: false, listKind: null, listFrom: null };
  }
  if (line.to <= tree.length) {
    const node = tree.resolveInner(line.to, -1);
    let isHeading = false;
    let isOwnRhythm = false;
    let listKind: LineStructure["listKind"] = null;
    let listFrom: number | null = null;
    for (let n: SyntaxNode | null = node; n; n = n.parent) {
      const name = n.name;
      if (!isHeading && HEADING_RE.test(name)) isHeading = true;
      if (!isOwnRhythm && OWN_RHYTHM_RE.test(name)) isOwnRhythm = true;
      if (listKind === null) {
        if (name === "ListItem") {
          listKind = "lezer";
          listFrom = n.from;
        } else if (LIST_LINE_RE.test(name)) {
          listKind = NO_BULLET_RE.test(name) ? "continuation" : "item";
          listFrom = line.from;
        }
      }
    }
    return {
      continuation: !isHeading && !isOwnRhythm,
      listKind,
      listFrom,
    };
  }
  const isHeading = ATX_RE.test(line.text);
  return { continuation: !isHeading, listKind: null, listFrom: null };
}

/**
 * Identity of the list item a line belongs to, or null when the line is
 * outside any list. Two lines light together only when this identity
 * matches, so one bullet is one focus unit — in a long checklist, the item
 * being written stays lit and every other item dims.
 */
function listItemIdentityFrom(
  doc: Text,
  tree: Tree,
  lineNo: number,
  info?: LineStructure,
): number | null {
  const cur = info ?? inspectLine(doc, tree, lineNo);
  if (cur.listKind === "lezer" || cur.listKind === "item") return cur.listFrom;
  if (cur.listKind === null) return null;
  let run = cur.listFrom;
  for (let l = lineNo - 1; l >= 1; l--) {
    const prev = inspectLine(doc, tree, l);
    if (prev.listKind === "lezer" || prev.listKind === "item") {
      return prev.listFrom;
    }
    if (prev.listKind === null) return run;
    run = prev.listFrom;
  }
  return run;
}

/**
 * Whether `lineNo` may join an anchor that is already known to be a
 * continuation line with list identity `anchorId`.
 */
function joinsAnchor(
  doc: Text,
  tree: Tree,
  lineNo: number,
  anchorId: number | null,
): boolean {
  const info = inspectLine(doc, tree, lineNo);
  if (!info.continuation) return false;
  return listItemIdentityFrom(doc, tree, lineNo, info) === anchorId;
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

function isEscapedAt(text: string, index: number): boolean {
  let bs = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) bs++;
  return bs % 2 === 1;
}

function findUnescapedDoubleDollar(text: string, startIndex = 0): number {
  for (let i = startIndex; i < text.length - 1; i++) {
    if (text[i] === "$" && text[i + 1] === "$" && !isEscapedAt(text, i)) {
      return i;
    }
  }
  return -1;
}

function countQuoteDepth(text: string): { depth: number; rest: string } {
  let i = 0;
  let depth = 0;
  while (i < text.length) {
    let j = i;
    while (j < text.length && (text[j] === " " || text[j] === "\t")) j++;
    if (text[j] === ">") {
      depth++;
      i = j + 1;
      continue;
    }
    break;
  }
  return { depth, rest: text.slice(i) };
}

/**
 * Last line of the frontmatter block, or 0 when the note has none.
 *
 * Uses Obsidian's HyperMD-frontmatter nodes when present; otherwise reads
 * `---` on line 1 closed by `---` or `...` while rejecting plain prose
 * between two horizontal rules so a leading `---` never exempts the whole
 * document.
 */
function computeFrontmatterEnd(doc: Text, tree: Tree): number {
  if (doc.lines < 2) return 0;
  const line1 = doc.line(1);
  if (!/^\uFEFF?---[ \t]*$/.test(line1.text)) return 0;

  // Prefer Obsidian's own frontmatter parse when available.
  if (line1.to <= tree.length) {
    const node = tree.resolveInner(line1.to, -1);
    let isHyperMdFm = false;
    for (let n: SyntaxNode | null = node; n; n = n.parent) {
      if (HYPERMD_FM_RE.test(n.name)) {
        isHyperMdFm = true;
        break;
      }
    }
    if (isHyperMdFm) {
      for (let n = 2; n <= doc.lines; n++) {
        if (/^(?:---|\.\.\.)[ \t]*$/.test(doc.line(n).text)) return n;
      }
      return 0;
    }
  }

  let hasMappingKey = false;
  for (let n = 2; n <= doc.lines; n++) {
    const text = doc.line(n).text;
    if (/^(?:---|\.\.\.)[ \t]*$/.test(text)) {
      return n === 2 || hasMappingKey ? n : 0;
    }
    const trimmed = text.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    // Indented lines (block scalars, nested keys, list items) and top-level
    // YAML list items are valid inside a frontmatter mapping.
    if (/^[ \t]/.test(text) || /^-[ \t]/.test(text) || text === "-") continue;
    if (/^[^:\s][^:]*:(?:[ \t]|$)/.test(text)) {
      hasMappingKey = true;
      continue;
    }
    // Unindented line with no YAML key: this is prose after a horizontal rule.
    return 0;
  }
  return 0;
}

interface DocScanCache {
  frontmatterEnd: number;
  scannedTo: number;
  inMath: boolean;
  mathQuoteDepth: number;
  fenceChar: string;
  fenceLen: number;
  fenceQuoteDepth: number;
  mathLines: Set<number>;
  codeFenceLines: Set<number>;
}

const docScanCache = new WeakMap<Text, DocScanCache>();

/**
 * Incrementally scan (and cache per immutable CM6 Text) display-math blocks
 * (`$$...$$`) and fenced code blocks up to `maxLine`.
 *
 * Keying on `state.doc` makes cursor movement and scrolling O(1), while
 * tracking fence quote depth and inline backtick runs prevents inline
 * ```` ```code``` ```` or `$$x^2$$ ^eq1` from locking state open.
 */
function scanDocUpTo(state: EditorState, maxLine: number): DocScanCache {
  const doc = state.doc;
  const target = Math.min(maxLine, doc.lines);
  let cache = docScanCache.get(doc);
  if (!cache) {
    cache = {
      frontmatterEnd: computeFrontmatterEnd(doc, syntaxTree(state)),
      scannedTo: 0,
      inMath: false,
      mathQuoteDepth: 0,
      fenceChar: "",
      fenceLen: 0,
      fenceQuoteDepth: 0,
      mathLines: new Set<number>(),
      codeFenceLines: new Set<number>(),
    };
    docScanCache.set(doc, cache);
  }
  if (cache.scannedTo >= target) return cache;

  const startLine = cache.scannedTo + 1;
  const iter = doc.iterLines(startLine, target + 1);
  let n = startLine;
  while (!iter.next().done) {
    const raw = iter.value;

    // Fast path: when outside both fence and display math, a line containing
    // none of `$`, `` ` ``, or `~` cannot open either block.
    if (
      !cache.inMath &&
      !cache.fenceChar &&
      !raw.includes("$") &&
      !raw.includes("`") &&
      !raw.includes("~")
    ) {
      n++;
      continue;
    }

    const { depth: quoteDepth, rest } = countQuoteDepth(raw);
    const trimmed = rest.trim();

    if (cache.fenceChar && cache.fenceQuoteDepth > 0 && quoteDepth < cache.fenceQuoteDepth) {
      cache.fenceChar = "";
      cache.fenceLen = 0;
      cache.fenceQuoteDepth = 0;
    }
    if (cache.inMath && cache.mathQuoteDepth > 0 && quoteDepth < cache.mathQuoteDepth) {
      cache.inMath = false;
      cache.mathQuoteDepth = 0;
    }

    if (!cache.inMath) {
      const fm = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
      if (fm) {
        const ch = fm[1][0];
        const len = fm[1].length;
        const tail = fm[2];
        if (!cache.fenceChar) {
          // A backtick info string cannot contain backticks (CommonMark):
          // ```` ```inline``` ```` on one line is inline code, not a fence.
          if (!(ch === "`" && tail.includes("`"))) {
            cache.fenceChar = ch;
            cache.fenceLen = len;
            cache.fenceQuoteDepth = quoteDepth;
            cache.codeFenceLines.add(n);
            n++;
            continue;
          }
        } else if (
          quoteDepth === cache.fenceQuoteDepth &&
          ch === cache.fenceChar &&
          len >= cache.fenceLen &&
          tail.trim() === ""
        ) {
          cache.codeFenceLines.add(n);
          cache.fenceChar = "";
          cache.fenceLen = 0;
          cache.fenceQuoteDepth = 0;
          n++;
          continue;
        }
      }
      if (cache.fenceChar) {
        cache.codeFenceLines.add(n);
        n++;
        continue;
      }
    }

    if (!cache.inMath && trimmed.startsWith("$$")) {
      cache.mathLines.add(n);
      // Allow trailing Obsidian block IDs (`$$x^2$$ ^eq1`) or spaces on a
      // single-line display-math block without leaving inMath open.
      const closesOnSameLine = findUnescapedDoubleDollar(trimmed, 2) !== -1;
      if (!closesOnSameLine) {
        cache.inMath = true;
        cache.mathQuoteDepth = quoteDepth;
      }
      n++;
      continue;
    }

    if (cache.inMath) {
      cache.mathLines.add(n);
      if (
        quoteDepth === cache.mathQuoteDepth &&
        findUnescapedDoubleDollar(trimmed, 0) !== -1
      ) {
        cache.inMath = false;
        cache.mathQuoteDepth = 0;
      }
    }
    n++;
  }

  cache.scannedTo = target;
  return cache;
}

/** Lines whose content should never be dimmed, per the enabled exemptions. */
function isExemptLine(
  state: EditorState,
  lineNo: number,
  cfg: EngineConfig,
  scan: DocScanCache,
): boolean {
  const line = state.doc.line(lineNo);
  const text = line.text;

  if (cfg.exemptRich) {
    // Non-image embeds only (`![[note]]`, `![[file.pdf]]`): plain wikilinks
    // `[[note]]` are prose, and wikilink images `![[pic.png]]` obey exemptImages.
    if (/^\s*!\[\[[^\]]+\]\]\s*$/.test(text) && !WIKILINK_IMAGE_RE.test(text)) {
      return true;
    }
    if (scan.mathLines.has(lineNo)) return true; // display math (single & multi-line)
    if (/^\s*\|.*\|\s*$/.test(text)) return true; // table row
    // Inline math ($...$) is intentionally not exempted: in Markdown a whole
    // paragraph is one line, so exempting inline variables lights up entire
    // prose paragraphs and creates a patchy bright/dim rhythm in math notes.
  }

  if (cfg.exemptImages && IMAGE_RE.test(text)) return true;
  if (
    cfg.exemptProperties &&
    scan.frontmatterEnd > 0 &&
    lineNo <= scan.frontmatterEnd
  ) {
    return true;
  }

  if (cfg.exemptCode || cfg.exemptCallouts) {
    const tree = syntaxTree(state);
    if (line.to <= tree.length) {
      // Probe at the first non-whitespace character so indented code blocks
      // and list-nested fences/blockquotes resolve inside the block node
      // rather than on leading indentation belonging to Document/ListItem.
      const lead = text.length - text.trimStart().length;
      const probe = line.from + lead;
      const bias = probe < line.to ? 1 : -1;
      const inner = tree.resolveInner(probe, bias);
      for (let n: SyntaxNode | null = inner; n; n = n.parent) {
        if (cfg.exemptCode && CODE_NODE_RE.test(n.name)) return true;
        if (cfg.exemptCallouts && QUOTE_NODE_RE.test(n.name)) return true;
      }
      // Also check line.from for blank lines inside fences/blockquotes.
      if (lead > 0) {
        const atStart = tree.resolveInner(line.from, 1);
        for (let n: SyntaxNode | null = atStart; n; n = n.parent) {
          if (cfg.exemptCode && CODE_NODE_RE.test(n.name)) return true;
          if (cfg.exemptCallouts && QUOTE_NODE_RE.test(n.name)) return true;
        }
      }
    } else {
      // Fallback beyond the incremental parse frontier.
      if (cfg.exemptCode && scan.codeFenceLines.has(lineNo)) return true;
      if (cfg.exemptCallouts && /^\s*>/.test(text)) return true;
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
const CLOSING_PUNCT = /["'”’」』）)\]】》]/;
const MARKDOWN_INLINE_CLOSER = /[*_`~]/;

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
    let isEllipsis = false;

    // An ellipsis is one boundary, not three.
    if (ch === "." && text[i + 1] === "." && text[i + 2] === ".") {
      isEllipsis = true;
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
    const nextIsCloser = next !== undefined && CLOSING_PUNCT.test(next);

    // Check Markdown inline emphasis/code closers (`**important.** Next.`).
    let markdownCloserEnd = -1;
    if (
      !cjk &&
      !nextIsEnd &&
      !nextIsCloser &&
      next !== undefined &&
      MARKDOWN_INLINE_CLOSER.test(next)
    ) {
      let k = i + 1;
      while (
        k < text.length &&
        (MARKDOWN_INLINE_CLOSER.test(text[k]) || CLOSING_PUNCT.test(text[k]))
      ) {
        k++;
      }
      if (k === text.length || /\s/.test(text[k])) {
        markdownCloserEnd = k;
      }
    }

    if (!cjk && !nextIsEnd && !nextIsCloser && markdownCloserEnd === -1) {
      continue;
    }

    // Do not split inside Markdown link text `[foo.](#bar)` or `[foo.][ref]`.
    if (next === "]" && (text[i + 2] === "(" || text[i + 2] === "[")) {
      continue;
    }

    // Guard against abbreviations and ordered-list markers on single periods.
    if (ch === "." && !isEllipsis) {
      const before = text.slice(Math.max(0, i - ABBREV_SCAN), i);
      // Ordered list marker at start of text/line (`1. Item`).
      if (/(?:^|\n)[ \t]*(?:>[ \t]*)*\d{1,9}$/.test(before)) continue;
      const m = /([A-Za-zÀ-ÿ.]+)$/.exec(before);
      const word = (m?.[1] ?? "").replace(/\./g, "").toLowerCase();
      if (word && ABBREVIATIONS.has(word)) {
        // "No." is only an abbreviation ("Number") before a digit ("No. 5"),
        // not when answering a question ("No. I disagree.").
        if (
          word !== "no" ||
          /^[ \t]+\d/.test(text.slice(i + 1, i + 12))
        ) {
          continue;
        }
      }
      // Single initial such as "J." in "J. Smith".
      if (word.length === 1 && /^[A-Z]$/.test(m?.[1] ?? "")) continue;
      // Version numbers / decimals: digit on both sides.
      if (/\d$/.test(before) && next !== undefined && /\d/.test(next)) continue;
    }

    // Keep trailing closing quotes/brackets (and inline emphasis closers)
    // attached to the sentence they close.
    let end = markdownCloserEnd !== -1 ? markdownCloserEnd : i + 1;
    while (end < text.length && CLOSING_PUNCT.test(text[end])) {
      if (text[end] === "]" && (text[end + 1] === "(" || text[end + 1] === "[")) {
        break;
      }
      end++;
    }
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
  const doc = state.doc;
  const tree = syntaxTree(state);
  const total = doc.lines;
  const headLine = doc.lineAt(pos).number;
  const out = new Set<number>([headLine]);

  const headInfo = inspectLine(doc, tree, headLine);
  if (!headInfo.continuation) return out;
  const anchorId = listItemIdentityFrom(doc, tree, headLine, headInfo);

  // Expand outward in doubling windows so a 5,000-line paragraph without
  // blank lines still resolves a local sentence in O(sentence length) while
  // staying 100% identical to a full-paragraph scan.
  let first = headLine;
  let last = headLine;
  let reachedFirst = false;
  let reachedLast = false;

  const expandUnit = (limit: number) => {
    let steps = 0;
    while (first > 1 && steps < limit) {
      if (!joinsAnchor(doc, tree, first - 1, anchorId)) {
        reachedFirst = true;
        break;
      }
      first--;
      steps++;
    }
    if (first === 1) reachedFirst = true;

    steps = 0;
    while (last < total && steps < limit) {
      if (!joinsAnchor(doc, tree, last + 1, anchorId)) {
        reachedLast = true;
        break;
      }
      last++;
      steps++;
    }
    if (last === total) reachedLast = true;
  };

  let windowStep = 16;
  let start = 0;
  let text = "";
  let from = 0;
  let to = 0;

  while (true) {
    expandUnit(windowStep);
    start = doc.line(first).from;
    const end = doc.line(last).to;
    text = doc.sliceString(start, end);
    const rel = pos - start;

    const bounds = sentenceBoundaries(text);
    from = 0;
    to = text.length;
    let foundBefore = false;
    let foundAfter = false;
    for (const b of bounds) {
      // Use `b >= rel` so a caret sitting immediately after a sentence
      // terminator stays on the sentence just finished rather than dimming
      // it and lighting the next sentence.
      if (b >= rel) {
        to = b;
        foundAfter = true;
        break;
      }
      from = b;
      foundBefore = true;
    }

    const leftDone = reachedFirst || (foundBefore && from >= ABBREV_SCAN);
    const rightDone = reachedLast || (foundAfter && to <= text.length - 4);
    if (leftDone && rightDone) break;
    windowStep *= 4;
  }

  // Skip leading whitespace (including trailing spaces / two-space hard line
  // breaks left after the previous sentence's terminator) before resolving
  // the starting line, so the previous line never leaks into the next sentence.
  let startRel = from;
  while (startRel < to && /\s/.test(text[startRel])) startRel++;

  const a = doc.lineAt(start + Math.min(startRel, Math.max(0, to - 1))).number;
  const b = doc.lineAt(start + Math.max(startRel, Math.max(0, to - 1))).number;
  for (let n = a; n <= b; n++) out.add(n);
  out.add(headLine);
  return out;
}

interface LineBounds {
  minLine: number;
  maxLine: number;
}

/** Expand every selection range into the set of line numbers that stay lit. */
function focusedLines(
  state: EditorState,
  cfg: EngineConfig,
  bounds?: LineBounds,
): Set<number> {
  const out = new Set<number>();
  const doc = state.doc;
  const total = doc.lines;
  const tree = syntaxTree(state);
  const minLine = bounds ? Math.max(1, bounds.minLine) : 1;
  const maxLine = bounds ? Math.min(total, bounds.maxLine) : total;

  for (const range of state.selection.ranges) {
    const headLine = doc.lineAt(range.head).number;
    out.add(headLine);
    // A non-empty selection lights everything it touches.
    if (!range.empty) {
      const a = Math.max(minLine, doc.lineAt(range.from).number);
      const b = Math.min(maxLine, doc.lineAt(range.to).number);
      for (let n = a; n <= b; n++) out.add(n);
    }

    if (cfg.granularity === "sentence") {
      for (const n of sentenceLines(state, range.head)) out.add(n);
      continue;
    }

    if (cfg.granularity === "paragraph") {
      // Expansion stops at the focus unit's edges: blank lines, headings,
      // fences, quotes, frontmatter — and the borders between list items.
      // When the caret itself sits on a non-continuation line (blank line,
      // heading, fence, quote, frontmatter), do not pull neighbouring
      // paragraphs into focus.
      const headInfo = inspectLine(doc, tree, headLine);
      if (!headInfo.continuation) continue;
      const anchorId = listItemIdentityFrom(doc, tree, headLine, headInfo);
      const minStop = headLine > minLine ? minLine : headLine;
      const maxStop = headLine < maxLine ? maxLine : headLine;
      let n = headLine;
      while (n > minStop && joinsAnchor(doc, tree, n - 1, anchorId)) out.add(--n);
      n = headLine;
      while (n < maxStop && joinsAnchor(doc, tree, n + 1, anchorId)) out.add(++n);
      continue;
    }

    if (cfg.granularity !== "section") continue;

    // Walk up to the heading span that owns this line.
    let owner: HeadingSpan | null = null;
    for (let n = headLine; n >= 1; n--) {
      const hs = headingSpanAt(state, n);
      if (hs && hs.level <= cfg.sectionLevel) {
        owner = hs;
        break;
      }
    }
    if (!owner) {
      // Above the first section-level heading: the whole preamble is one
      // section, including any deeper sub-headings before the first section
      // heading.
      let last = 0;
      for (let n = 1; n <= maxLine; n++) {
        const hs = headingSpanAt(state, n);
        if (hs && hs.level <= cfg.sectionLevel) break;
        last = n;
      }
      for (let n = minLine; n <= last; n++) out.add(n);
      continue;
    }
    if (cfg.keepHeading) {
      for (let n = owner.firstLine; n <= owner.lastLine; n++) out.add(n);
    }
    for (let n = owner.lastLine + 1; n <= maxLine; n++) {
      const hs = headingSpanAt(state, n);
      if (hs && hs.level <= cfg.sectionLevel) break;
      out.add(n);
    }
  }
  return out;
}

/** Test-only alias so test/engine.test.mjs can drive the real function. */
export const focusedLinesForTest = (state: EditorState, cfg: EngineConfig) =>
  focusedLines(state, cfg);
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
  if (!cfg.enabled || visible.length === 0) return Decoration.none;

  const total = state.doc.lines;
  let minVisible = total;
  let maxVisible = 0;
  for (const range of visible) {
    const from = state.doc.lineAt(range.from).number;
    const to = state.doc.lineAt(range.to).number;
    if (from < minVisible) minVisible = from;
    if (to > maxVisible) maxVisible = to;
  }
  const lit = focusedLines(state, cfg, {
    minLine: minVisible,
    maxLine: Math.min(maxVisible, total),
  });
  const builder = new RangeSetBuilder<Decoration>();
  const scan = scanDocUpTo(state, Math.min(maxVisible, total));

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
      if (isExemptLine(state, n, cfg, scan)) continue;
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
  private lastDim: number | null = null;
  private lastTransition: number | null = null;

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
      update.startState.facet(configFacet) !== cfg ||
      syntaxTree(update.state) !== syntaxTree(update.startState)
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
    if (this.lastDim !== cfg.dimOpacity) {
      dom.style.setProperty("--dl-dim", String(cfg.dimOpacity));
      this.lastDim = cfg.dimOpacity;
    }
    if (this.lastTransition !== cfg.transitionMs) {
      dom.style.setProperty("--dl-transition", `${cfg.transitionMs}ms`);
      this.lastTransition = cfg.transitionMs;
    }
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
export function focusExtension(initialConfig: EngineConfig = DEFAULT_CONFIG): Extension {
  return [focusEngine, configCompartment.of(configFacet.of(initialConfig))];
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
  return p
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

function globToRegExp(pattern: string): RegExp {
  const rx = pattern
    .split("*")
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${rx}$`);
}

/**
 * Folder-aware glob. A pattern containing no slash is matched against each
 * path segment (with `*` wildcard support, so "novels/", "novels", "draft-*",
 * and "*.md" all work). Patterns with slashes match from the vault root.
 */
function matchPath(path: string, pattern: string): boolean {
  if (pattern === "") return false;
  if (!pattern.includes("/")) {
    if (!pattern.includes("*")) {
      return path.split("/").includes(pattern);
    }
    const re = globToRegExp(pattern);
    return re.test(path) || path.split("/").some((seg) => re.test(seg));
  }
  if (!pattern.includes("*")) {
    return path === pattern || path.startsWith(pattern + "/");
  }
  return globToRegExp(pattern).test(path);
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
 * it was removed alongside a smoke guard that fails if that name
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
