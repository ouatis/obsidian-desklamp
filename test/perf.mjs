/*
 * Performance probe: how long do focusedLines() and build() take on long notes?
 * Run with:  node --experimental-strip-types test/perf.mjs
 */
import { EditorSelection, EditorState } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import {
	buildForTest as build,
	DEFAULT_CONFIG,
	focusedLinesForTest as focusedLines,
} from "../src/engine.ts";

function makeDoc(sections, linesPerSection) {
	const out = [];
	for (let s = 1; s <= sections; s++) {
		out.push(`## Section ${s}`);
		for (let i = 0; i < linesPerSection; i++) {
			out.push(`Line ${i + 1} of section ${s}, with some prose to parse.`);
		}
		out.push("");
	}
	return out.join("\n");
}

function makeContinuousParagraph(lines) {
	const out = [];
	for (let i = 0; i < lines; i++) {
		out.push(`Sentence ${i + 1} of a very long single paragraph without blanks.`);
	}
	return out.join("\n");
}

function stateAt(doc, line) {
	const s0 = EditorState.create({ doc, extensions: [markdown()] });
	const caret = s0.doc.line(line).from;
	return EditorState.create({
		doc,
		extensions: [markdown()],
		selection: EditorSelection.create([EditorSelection.cursor(caret)]),
	});
}

function visibleWindow(state, centerLine, halfHeight = 25) {
	const fromLine = Math.max(1, centerLine - halfHeight);
	const toLine = Math.min(state.doc.lines, centerLine + halfHeight);
	return [
		{
			from: state.doc.line(fromLine).from,
			to: state.doc.line(toLine).to,
		},
	];
}

function timeSteady(fn, runs = 50) {
	for (let i = 0; i < 3; i++) fn();
	const t0 = process.hrtime.bigint();
	for (let i = 0; i < runs; i++) fn();
	return Number(process.hrtime.bigint() - t0) / 1e6 / runs;
}

function bench(doc, line, granularity, label) {
	const sTarget = stateAt(doc, line);
	const total = sTarget.doc.lines;
	const mid = Math.floor(total / 2);
	const sMid = stateAt(doc, mid);
	const cfg = { ...DEFAULT_CONFIG, granularity, sectionLevel: 2, keepHeading: true };
	const visTarget = visibleWindow(sTarget, line);
	const visMid = visibleWindow(sMid, mid);

	// Measure steady-state focusedLines() + build() (cursor move / keystroke cost)
	// without including EditorState.create() parser construction inside the loop.
	const perFocus = timeSteady(() => focusedLines(sTarget, cfg));
	const perBuildMid = timeSteady(() => build(sMid, cfg, visMid));
	// Also measure cold build() on fresh immutable doc edits at the bottom of
	// the note (pre-creating the edited states so we time Desk Lamp's build(),
	// not Lezer's parser update inside EditorState.update()).
	const bottom = Math.max(1, total - 10);
	const sBottom = stateAt(doc, bottom);
	const visBottom = visibleWindow(sBottom, bottom);
	const coldRuns = 20;
	const editedStates = Array.from({ length: coldRuns }, () =>
		sBottom.update({
			changes: { from: sBottom.doc.line(bottom).to, insert: "x" },
		}).state,
	);
	const tCold0 = process.hrtime.bigint();
	for (const edited of editedStates) build(edited, cfg, visBottom);
	const perColdEdit = Number(process.hrtime.bigint() - tCold0) / 1e6 / coldRuns;

	console.log(
		`  ${label.padEnd(36)} lines=${String(total).padStart(5)}  ` +
			`focus: ${perFocus.toFixed(2)}ms  build(cached): ${perBuildMid.toFixed(2)}ms  ` +
			`build(edit@end): ${perColdEdit.toFixed(2)}ms`,
	);
	return Math.max(perFocus, perBuildMid, perColdEdit);
}

console.log("Desk Lamp — focusedLines() & build() cost per keystroke\n");
console.log("  (budget: <= 4ms for 5000-line notes, <= 6ms for 10400-line extreme notes)\n");

const doc = makeDoc(200, 24); // 200 sections x ~25 lines = ~5200 lines
let worst5k = 0;
for (const g of ["line", "sentence", "paragraph", "section"]) {
	worst5k = Math.max(worst5k, bench(doc, 2500, g, `5200-line note, ${g}`));
}

const longPara = makeContinuousParagraph(5000);
for (const g of ["sentence", "paragraph"]) {
	worst5k = Math.max(worst5k, bench(longPara, 2500, g, `5000-line single para, ${g}`));
}

console.log("\n  -- scaling (section granularity) --");
let worst10k = 0;
for (const n of [50, 100, 200, 400]) {
	const d = makeDoc(n, 24);
	const lineCount = d.split("\n").length;
	const cost = bench(d, Math.floor(lineCount / 2), "section", `${lineCount} lines`);
	if (lineCount <= 5500) worst5k = Math.max(worst5k, cost);
	else worst10k = Math.max(worst10k, cost);
}

console.log(`\n  worst 5k-line case:  ${worst5k.toFixed(2)}ms`);
console.log(`  worst 10k-line case: ${worst10k.toFixed(2)}ms`);

const BUDGET = 4;
const BUDGET_EXTREME = 6;

if (worst5k > BUDGET) {
	console.log(`  VERDICT: 5k-line case over budget (> ${BUDGET}ms) — typing would stutter`);
	process.exitCode = 1;
} else if (worst10k > BUDGET_EXTREME) {
	console.log(`  VERDICT: 10k-line extreme case over budget (> ${BUDGET_EXTREME}ms)`);
	process.exitCode = 1;
} else {
	console.log(`  VERDICT: within budget (5k <= ${BUDGET}ms, 10k <= ${BUDGET_EXTREME}ms)`);
}
