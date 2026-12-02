// Make the build: the files the tool runs, copied from this folder into build\.
//
// Usage: node build.mjs
//
// build\ is made new on every run and holds lb_markdown_lint.mjs, package.json, LICENSE, NOTICE and lib\*.mjs.
// There is no compile step, so each file of the build is the same as its source.

import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const source = import.meta.dirname;
const target = path.join(source, "build");
const files = [
  "lb_markdown_lint.mjs",
  "package.json",
  "LICENSE",
  "NOTICE",
  ...fs.readdirSync(path.join(source, "lib")).filter((name) => name.endsWith(".mjs")).sort().map((name) => path.join("lib", name))
];

fs.rmSync(target, { "recursive": true, "force": true });
for (const file of files) {
  fs.mkdirSync(path.dirname(path.join(target, file)), { "recursive": true });
  fs.copyFileSync(path.join(source, file), path.join(target, file));
}
const { version } = JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8"));
process.stdout.write(`lb_markdown_lint ${version}: ${files.length} files in ${target}\n`);
