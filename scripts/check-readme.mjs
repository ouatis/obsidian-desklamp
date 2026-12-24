#!/usr/bin/env node
// Guards the two compatibility promises the READMEs make by hand: the Obsidian
// version badge and the in-app install link. Both are plain text, so they drift
// silently whenever manifest.json changes; this turns that drift into a failing
// build instead of a stale promise.
import { readFileSync } from "node:fs";

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");

const manifest = JSON.parse(read("manifest.json"));
const min = manifest.minAppVersion;
const install = manifest.id
  ? `obsidian://show-plugin?id=${manifest.id}`
  : `obsidian://show-theme?name=${encodeURIComponent(manifest.name)}`;
const gallery = manifest.id
  ? `https://community.obsidian.md/plugins/${manifest.id}`
  : null;
const badge = `badge/Obsidian-${min}%2B-`;

const problems = [];
for (const name of ["README.md", "README.zh-CN.md", "README.ja.md"]) {
  const text = read(name);
  if (!text.includes(badge)) {
    problems.push(`${name}: the version badge should read Obsidian ${min}+ (missing "${badge}")`);
  }
  if (!text.includes(install)) {
    problems.push(`${name}: the install link should be ${install}`);
  }
  if (gallery && !text.includes(gallery)) {
    problems.push(`${name}: the community directory link should be ${gallery}`);
  }
}

if (problems.length > 0) {
  console.error(`readme badges: ${problems.join("; ")}`);
  process.exit(1);
}
console.log(
  `readme badges: Obsidian ${min}+, ${install}${gallery ? `, and ${gallery}` : ""} in all three READMEs`,
);
