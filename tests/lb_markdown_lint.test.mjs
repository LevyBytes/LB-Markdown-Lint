// Tests for lb_markdown_lint, for Node's own test runner: node --test tests\
//
// Fixtures are synthetic markdown, kept in tests\fixtures\ as tidy LF text under names that end in
// .md.txt, so that no markdown tool takes a fixture for a document of the project that holds this folder.
// Each test places the fixtures it needs, under .md names, in a scratch folder beside this file, and
// what an editor would tidy away is put in at that moment: trailing spaces, a missing last line ending,
// CRLF line endings, a byte order mark. The scratch folder is removed when the run ends.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseJsonc } from "../lib/jsonc.mjs";
import { applyFixes, lint, ruleSetVersion } from "../lib/lint.mjs";
import { parse } from "../lib/parse.mjs";
import { rules } from "../lib/rules.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const toolFolder = path.dirname(here);
const buildFolder = path.join(toolFolder, "build");
const tool = path.join(toolFolder, "lb_markdown_lint.mjs");
const fixtures = path.join(here, "fixtures");
const scratch = path.join(here, `scratch-${process.pid}`);

const CONFIG_NAMES = [
  ".markdownlint.jsonc",
  ".markdownlint.json",
  ".markdownlint.yaml",
  ".markdownlint.yml",
  ".markdownlint.cjs",
  ".markdownlint-cli2.jsonc",
  ".markdownlint-cli2.yaml",
  ".markdownlint-cli2.cjs"
];
const BYTE_ORDER_MARK = "﻿";
const NO_ISSUES = (files) => [ `lb_markdown_lint: ${files} files, 0 issues` ];

const fixture = (name) => {
  const text = fs.readFileSync(path.join(fixtures, name), "utf8");
  assert.ok(!text.includes("\r"), `fixture ${name} is LF text`);
  assert.ok(text.endsWith("\n"), `fixture ${name} ends with a line ending`);
  return text;
};

// Copies a fixture into the scratch folder and returns the new file's path.
function place(name, destination, changes = {}) {
  let text = fixture(name);
  for (const [ line, count ] of Object.entries(changes.trailingSpaces || {})) {
    const lines = text.split("\n");
    assert.equal(lines.filter((candidate) => candidate === line).length, 1, `fixture ${name} has the line "${line}" once`);
    text = lines.map((candidate) => ((candidate === line) ? line + " ".repeat(count) : candidate)).join("\n");
  }
  if (changes.noLastLineEnding) {
    text = text.slice(0, -1);
  }
  if (changes.crlf) {
    text = text.replaceAll("\n", "\r\n");
  }
  if (changes.byteOrderMark) {
    text = BYTE_ORDER_MARK + text;
  }
  const target = path.join(scratch, destination);
  fs.mkdirSync(path.dirname(target), { "recursive": true });
  fs.writeFileSync(target, text, "utf8");
  return target;
}

// Runs the tool hidden and returns its exit status, both output streams and the lines of standard output.
function run(argumentList, folder = scratch) {
  const done = spawnSync(process.execPath, [ tool, ...argumentList ], { "cwd": folder, "encoding": "utf8", "windowsHide": true });
  assert.equal(done.error, undefined);
  return { "status": done.status, "out": done.stdout, "err": done.stderr, "lines": done.stdout.split("\n").slice(0, -1) };
}

// The "<path> <RULE>" of every issue line, without the summary line.
const pathsAndRules = (result) => result.lines.slice(0, -1).map((line) => {
  const [ place_, names ] = line.split(" ");
  return `${place_.replace(/(:\d+){1,2}$/, "")} ${names.split("/")[0]}`;
});

const stopped = (result, named) => {
  assert.equal(result.status, 2);
  assert.equal(result.out, "");
  assert.match(result.err, /^lb_markdown_lint: .+\n$/);
  if (named) {
    assert.ok(result.err.includes(named), `standard error names ${named}: ${result.err}`);
  }
};

before(() => {
  // A configuration in a folder above this one would apply to every scratch file, so the tests of the default would test that file.
  for (let folder = here; ; folder = path.dirname(folder)) {
    for (const name of CONFIG_NAMES) {
      const candidate = path.join(folder, name);
      assert.ok(!fs.existsSync(candidate), `${candidate} applies to the test folder; the tests need a folder with no markdownlint configuration above it`);
    }
    if (path.dirname(folder) === folder) {
      break;
    }
  }
  fs.mkdirSync(scratch, { "recursive": true });
});

after(() => {
  fs.rmSync(scratch, { "recursive": true, "force": true });
});

test("1. output form and order: the exact lines for MD001, MD009, MD012, MD022, MD024, MD034 and MD047", () => {
  place("issues.md.txt", "t01/issues.md", { "trailingSpaces": { "This text sits right under the heading and ends in one space.": 1 }, "noLastLineEnding": true });
  const result = run([ "issues.md" ], path.join(scratch, "t01"));
  assert.deepEqual(result.lines, [
    "issues.md:3 MD001/heading-increment Heading levels should only increment by one level at a time [Expected: h2; Actual: h3]",
    "issues.md:3 MD022/blanks-around-headings Headings should be surrounded by blank lines [Expected: 1; Actual: 0; Below] [Context: \"### Level skipped\"]",
    "issues.md:4:62 MD009/no-trailing-spaces Trailing spaces [Expected: 0 or 2; Actual: 1]",
    "issues.md:6 MD012/no-multiple-blanks Multiple consecutive blank lines [Expected: 1; Actual: 2]",
    "issues.md:9:17 MD034/no-bare-urls Bare URL used [Context: \"https://example.com/page\"]",
    "issues.md:11 MD024/no-duplicate-heading Multiple headings with the same content [Context: \"Repeated heading\"]",
    "issues.md:13:33 MD047/single-trailing-newline Files should end with a single newline character",
    "lb_markdown_lint: 1 files, 7 issues"
  ]);
  assert.equal(result.status, 1);
  assert.equal(result.err, "");
  assert.ok(result.out.endsWith("\n") && !result.out.includes("\r"), "standard output is LF lines");
});

test("1. order: on one line the column comes before the rule", () => {
  place("same-line.md.txt", "t01c/same.md", { "trailingSpaces": { "An address https://example.com/same and one space at the end.": 1 } });
  const result = run([ "same.md" ], path.join(scratch, "t01c"));
  assert.deepEqual(result.lines, [
    "same.md:3:12 MD034/no-bare-urls Bare URL used [Context: \"https://example.com/same\"]",
    "same.md:3:62 MD009/no-trailing-spaces Trailing spaces [Expected: 0 or 2; Actual: 1]",
    "lb_markdown_lint: 1 files, 2 issues"
  ]);
});

test("1. paths: relative with forward slashes under the current folder, absolute outside it, ordered without regard to letter case", () => {
  for (const name of [ "B.md", "a.md", "aB.md", "a_x.md", "sub/c.md" ]) {
    place("one-issue.md.txt", `t01p/${name}`);
  }
  const folder = path.join(scratch, "t01p");
  const inside = run([ "." ], folder);
  // Ordinal on the upper case form: "." sorts before "B", and "B" before "_".
  assert.deepEqual(pathsAndRules(inside), [ "a.md MD034", "aB.md MD034", "a_x.md MD034", "B.md MD034", "sub/c.md MD034" ]);
  assert.equal(inside.lines.at(-1), "lb_markdown_lint: 5 files, 5 issues");

  // The fixtures folder is beside the scratch folder, so from there the file is not under the current folder.
  const outside = run([ path.join(folder, "sub") ], fixtures);
  const absolute = path.join(folder, "sub", "c.md").split(path.sep).join("/");
  assert.deepEqual(outside.lines, [
    `${absolute}:3:17 MD034/no-bare-urls Bare URL used [Context: "https://example.com/one"]`,
    "lb_markdown_lint: 1 files, 1 issues"
  ]);
});

test("2. MD013 is off by default: a 300 character line gives no issue, and one with --config turning MD013 on", () => {
  const file = place("long-line.md.txt", "t02/long.md");
  assert.equal(Math.max(...fs.readFileSync(file, "utf8").split("\n").map((line) => line.length)), 300);
  const folder = path.join(scratch, "t02");
  const byDefault = run([ "long.md" ], folder);
  assert.deepEqual(byDefault.lines, NO_ISSUES(1));
  assert.equal(byDefault.status, 0);

  const turnedOn = run([ "--config", path.join(fixtures, "configs", "md013-on.json"), "long.md" ], folder);
  assert.deepEqual(turnedOn.lines, [
    "long.md:3:81 MD013/line-length Line length [Expected: 80; Actual: 300]",
    "lb_markdown_lint: 1 files, 1 issues"
  ]);
  assert.equal(turnedOn.status, 1);
});

test("3. configuration order: --config over the nearest file over the default", () => {
  const copyConfig = (name, destination) => {
    const target = path.join(scratch, destination);
    fs.mkdirSync(path.dirname(target), { "recursive": true });
    fs.copyFileSync(path.join(fixtures, "configs", name), target);
  };
  const folder = path.join(scratch, "t03");

  // The default: MD012 and MD034 reported, MD013 off.
  place("order.md.txt", "t03/default/order.md");
  assert.deepEqual(pathsAndRules(run([ "default" ], folder)), [ "default/order.md MD034", "default/order.md MD012" ]);

  // The nearest file takes the place of the default: it turns MD012 off and says nothing of MD013, so MD013 is on.
  copyConfig("md012-off.json", "t03/nearest/.markdownlint.json");
  place("order.md.txt", "t03/nearest/order.md");
  assert.deepEqual(pathsAndRules(run([ "nearest/order.md" ], folder)), [ "nearest/order.md MD034", "nearest/order.md MD013" ]);

  // A file in a parent folder is found from folders below it.
  place("order.md.txt", "t03/nearest/deeper/deepest/order.md");
  assert.deepEqual(pathsAndRules(run([ "nearest/deeper" ], folder)), [ "nearest/deeper/deepest/order.md MD034", "nearest/deeper/deepest/order.md MD013" ]);

  // The nearer of two files wins, and a .jsonc file may hold a comment and a trailing comma.
  copyConfig("md034-off.jsonc", "t03/nearest/child/.markdownlint.jsonc");
  place("order.md.txt", "t03/nearest/child/order.md");
  assert.deepEqual(pathsAndRules(run([ "nearest/child" ], folder)), [ "nearest/child/order.md MD012", "nearest/child/order.md MD013" ]);

  // In one folder .markdownlint.jsonc comes before .markdownlint.json.
  copyConfig("md034-off.jsonc", "t03/both/.markdownlint.jsonc");
  copyConfig("md012-off.json", "t03/both/.markdownlint.json");
  place("order.md.txt", "t03/both/order.md");
  assert.deepEqual(pathsAndRules(run([ "both" ], folder)), [ "both/order.md MD012", "both/order.md MD013" ]);

  // --config comes before the nearest file, for every file.
  const only = path.join(fixtures, "configs", "only-md034.json");
  assert.deepEqual(pathsAndRules(run([ "--config", only, "nearest/order.md", "nearest/child", "default" ], folder)), [ "default/order.md MD034", "nearest/child/order.md MD034", "nearest/order.md MD034" ]);
});

test("3. configuration: extends is followed relative to the file that names it", () => {
  const folder = path.join(scratch, "t03e");
  fs.mkdirSync(path.join(folder, "project"), { "recursive": true });
  fs.mkdirSync(path.join(folder, "shared"), { "recursive": true });
  fs.copyFileSync(path.join(fixtures, "configs", "extends-shared.json"), path.join(folder, "project", ".markdownlint.json"));
  fs.copyFileSync(path.join(fixtures, "configs", "shared-base.json"), path.join(folder, "shared", "base.json"));
  place("order.md.txt", "t03e/project/order.md");
  // The base turns MD012 and MD013 off and the file that extends it turns MD034 off. The current folder is not the file's folder.
  const result = run([ path.join("t03e", "project") ], scratch);
  assert.deepEqual(result.lines, NO_ISSUES(1));
  assert.equal(result.status, 0);

  // An extends that leads nowhere is a configuration that cannot be read.
  fs.rmSync(path.join(folder, "shared", "base.json"));
  stopped(run([ path.join("t03e", "project") ], scratch), "base.json");
});

test("3. configuration: an unsupported file where the nearest file is looked for stops the run and is named", () => {
  const folder = path.join(scratch, "t03u");
  place("order.md.txt", "t03u/order.md");
  place("order.md.txt", "t03u/sub/order.md");
  fs.copyFileSync(path.join(fixtures, "configs", "unsupported.yaml"), path.join(folder, ".markdownlint.yaml"));
  stopped(run([ "order.md" ], folder), ".markdownlint.yaml");
  // The same from a folder below it, and when a supported file sits beside it.
  stopped(run([ "sub" ], folder), ".markdownlint.yaml");
  fs.copyFileSync(path.join(fixtures, "configs", "md012-off.json"), path.join(folder, ".markdownlint.json"));
  stopped(run([ "order.md" ], folder), ".markdownlint.yaml");
  // With --config no folder is looked in, so the file is not met.
  const named = run([ "--config", path.join(fixtures, "configs", "only-md034.json"), "order.md" ], folder);
  assert.deepEqual(pathsAndRules(named), [ "order.md MD034" ]);
  assert.equal(named.status, 1);

  for (const name of CONFIG_NAMES.slice(3)) {
    const other = path.join(scratch, "t03u-each", name.replaceAll(".", "_"));
    place("clean.md.txt", path.join(path.relative(scratch, other), "clean.md"));
    fs.writeFileSync(path.join(other, name), "", "utf8");
    stopped(run([ "clean.md" ], other), name);
  }
});

test("3. configuration: one that cannot be read gives exit status 2", () => {
  const folder = path.join(scratch, "t03r");
  place("order.md.txt", "t03r/order.md");
  const configs = path.join(fixtures, "configs");
  stopped(run([ "--config", path.join(configs, "no-such-file.json"), "order.md" ], folder), "no-such-file.json");
  stopped(run([ "--config", path.join(configs, "damaged.json.txt"), "order.md" ], folder), "damaged.json.txt");
  stopped(run([ "--config", path.join(configs, "not-an-object.json"), "order.md" ], folder), "not-an-object.json");
  stopped(run([ "--config", path.join(configs, "unsupported.yaml"), "order.md" ], folder), "unsupported.yaml");
  // A damaged nearest file is not passed over for the default.
  fs.copyFileSync(path.join(configs, "damaged.json.txt"), path.join(folder, ".markdownlint.json"));
  stopped(run([ "order.md" ], folder), ".markdownlint.json");
});

test("4. the walk: skipped folder names, --ignore of a folder and of a file, a junction not followed", () => {
  const folder = path.join(scratch, "t04");
  const taken = [ "a.md", "B.MARKDOWN", "ignored-folder/d.md", "sub/c.md", "sub/ignored-file.md" ];
  for (const name of taken) {
    place("one-issue.md.txt", `t04/walk/${name}`);
  }
  for (const name of [ ".git", "node_modules", "build", "target", "__pycache__", ".venv", "venv", "sub/node_modules", "sub/Build" ]) {
    place("one-issue.md.txt", `t04/walk/${name}/x.md`);
  }
  place("one-issue.md.txt", "t04/walk/notes.txt");
  place("one-issue.md.txt", "t04/walk/readme.mdx");
  place("one-issue.md.txt", "t04/outside/e.md");
  fs.symlinkSync(path.join(folder, "outside"), path.join(folder, "walk", "linked"), "junction");
  assert.ok(fs.existsSync(path.join(folder, "walk", "linked", "e.md")), "the junction leads to a markdown file");

  const all = run([ "walk" ], folder);
  assert.deepEqual(pathsAndRules(all), [ "walk/a.md MD034", "walk/B.MARKDOWN MD034", "walk/ignored-folder/d.md MD034", "walk/sub/c.md MD034", "walk/sub/ignored-file.md MD034" ]);
  assert.equal(all.lines.at(-1), "lb_markdown_lint: 5 files, 5 issues");

  // --ignore: a folder and a file, in any letter case, relative to the current folder.
  const ignored = run([ "--ignore", "WALK/Ignored-Folder", "walk", "--ignore", path.join(folder, "walk", "sub", "ignored-file.md") ], folder);
  assert.deepEqual(pathsAndRules(ignored), [ "walk/a.md MD034", "walk/B.MARKDOWN MD034", "walk/sub/c.md MD034" ]);
  assert.equal(ignored.lines.at(-1), "lb_markdown_lint: 3 files, 3 issues");

  // --ignore compares whole path segments: the start of a name ignores nothing.
  const partNames = run([ "--ignore", "walk/ignored", "--ignore", "walk/sub/ignored-file", "--ignore", "wal", "walk" ], folder);
  assert.equal(partNames.lines.at(-1), "lb_markdown_lint: 5 files, 5 issues");

  // --ignore also leaves out a file or a folder given as an argument.
  assert.deepEqual(run([ "--ignore", "walk", "walk", "walk/a.md" ], folder).lines, NO_ISSUES(0));

  // A file or a folder named as an argument is linted whatever its name; the names skipped are those met during a walk.
  assert.deepEqual(pathsAndRules(run([ "walk/notes.txt", "walk/build" ], folder)), [ "walk/build/x.md MD034", "walk/notes.txt MD034" ]);

  // A file reached by two arguments is one file.
  const twice = [ "walk", "walk/a.md", path.join(folder, "walk", "sub") ];
  if (process.platform === "win32") {
    twice.push("WALK/A.MD");
  }
  assert.equal(run(twice, folder).lines.at(-1), "lb_markdown_lint: 5 files, 5 issues");
});

test("5. exit statuses 0, 1 and 2", () => {
  const folder = path.join(scratch, "t05");
  place("clean.md.txt", "t05/clean.md");
  place("one-issue.md.txt", "t05/issue.md");
  assert.equal(run([ "clean.md" ], folder).status, 0);
  assert.equal(run([ "issue.md" ], folder).status, 1);
  assert.equal(run([ "clean.md", "issue.md" ], folder).status, 1);
  stopped(run([], folder));
  stopped(run([ "--fix" ], folder));
  stopped(run([ "--no-such-option", "clean.md" ], folder), "--no-such-option");
  stopped(run([ "missing.md" ], folder), "missing.md");
  stopped(run([ "clean.md", "missing-folder" ], folder), "missing-folder");
  stopped(run([ "clean.md", "--ignore" ], folder), "--ignore");
  stopped(run([ "clean.md", "--config" ], folder), "--config");
  stopped(run([ "--config", "one.json", "--config", "two.json", "clean.md" ], folder), "--config");
});

test("5. --version and --help", () => {
  const own = JSON.parse(fs.readFileSync(path.join(toolFolder, "package.json"), "utf8"));
  const version = run([ "--version" ]);
  assert.equal(version.out, `lb_markdown_lint ${own.version} (rule set of markdownlint ${ruleSetVersion})\n`);
  assert.equal(version.status, 0);
  assert.match(ruleSetVersion, /^\d+\.\d+\.\d+$/);

  const help = run([ "--help" ]);
  assert.equal(help.status, 0);
  for (const word of [ "--ignore <path>", "--config <file>", "--fix", "--version", "--help", "Exit status" ]) {
    assert.ok(help.out.includes(word), `the usage names ${word}`);
  }
});

test("6. --fix: MD009 and MD047 fixed, an LF file stays LF and a CRLF file stays CRLF", () => {
  const folder = path.join(scratch, "t06");
  const changes = { "trailingSpaces": { "This line ends in three spaces.": 3 }, "noLastLineEnding": true };
  const tidy = fixture("fixable.md.txt");

  const lf = place("fixable.md.txt", "t06/lf.md", changes);
  const before_ = fs.readFileSync(lf);
  const report = run([ "lf.md" ], folder);
  assert.deepEqual(report.lines, [
    "lf.md:3:32 MD009/no-trailing-spaces Trailing spaces [Expected: 0 or 2; Actual: 3]",
    "lf.md:5:33 MD047/single-trailing-newline Files should end with a single newline character",
    "lb_markdown_lint: 1 files, 2 issues"
  ]);
  assert.ok(fs.readFileSync(lf).equals(before_), "without --fix the file is not changed");
  const fixedLf = run([ "--fix", "lf.md" ], folder);
  assert.deepEqual(fixedLf.lines, NO_ISSUES(1));
  assert.equal(fixedLf.status, 0);
  assert.equal(fs.readFileSync(lf, "utf8"), tidy);

  const crlf = place("fixable.md.txt", "t06/crlf.md", { ...changes, "crlf": true });
  assert.equal(run([ "--fix", "crlf.md" ], folder).status, 0);
  const fixedCrlf = fs.readFileSync(crlf, "utf8");
  assert.equal(fixedCrlf, tidy.replaceAll("\n", "\r\n"));
  assert.equal(fixedCrlf.split("\r\n").length, fixedCrlf.split("\n").length, "every line ending is CRLF");
});

test("6. --fix: the byte order mark is kept, and what cannot be fixed is reported with exit status 1", () => {
  const folder = path.join(scratch, "t06b");
  const marked = place("fixable.md.txt", "t06b/marked.md", { "trailingSpaces": { "# Fixable fixture": 1 }, "byteOrderMark": true });
  const report = run([ "marked.md" ], folder);
  assert.deepEqual(report.lines, [
    "marked.md:1:18 MD009/no-trailing-spaces Trailing spaces [Expected: 0 or 2; Actual: 1]",
    "lb_markdown_lint: 1 files, 1 issues"
  ]);
  assert.equal(run([ "--fix", "marked.md" ], folder).status, 0);
  assert.deepEqual([ ...fs.readFileSync(marked).subarray(0, 3) ], [ 0xEF, 0xBB, 0xBF ]);
  assert.equal(fs.readFileSync(marked, "utf8"), BYTE_ORDER_MARK + fixture("fixable.md.txt"));

  const partly = place("fixable-partly.md.txt", "t06b/partly.md", { "trailingSpaces": { "This line ends in three spaces.": 3 } });
  const left = run([ "--fix", "partly.md" ], folder);
  assert.deepEqual(left.lines, [
    "partly.md:3 MD001/heading-increment Heading levels should only increment by one level at a time [Expected: h2; Actual: h3]",
    "lb_markdown_lint: 1 files, 1 issues"
  ]);
  assert.equal(left.status, 1);
  assert.equal(fs.readFileSync(partly, "utf8"), fixture("fixable-partly.md.txt"));
});

test("6. --fix: a file without any line ending gets LF, and a file with nothing to fix is not written", () => {
  const folder = path.join(scratch, "t06c");
  const single = place("heading-only.md.txt", "t06c/single.md", { "noLastLineEnding": true });
  assert.equal(run([ "--fix", "single.md" ], folder).status, 0);
  assert.equal(fs.readFileSync(single, "utf8"), fixture("heading-only.md.txt"));

  const clean = place("clean.md.txt", "t06c/clean.md");
  const old = new Date("2020-01-01T00:00:00Z");
  fs.utimesSync(clean, old, old);
  assert.equal(run([ "--fix", "clean.md" ], folder).status, 0);
  assert.equal(fs.statSync(clean).mtimeMs, old.getTime());
});

test("6. --fix: a file that is not valid UTF-8 is not rewritten, and a file that cannot be written gives exit status 2", () => {
  const folder = path.join(scratch, "t06d");
  fs.mkdirSync(folder, { "recursive": true });
  // "# Heading", one byte that is not UTF-8, a trailing space that MD009 would fix, LF.
  const bytes = Buffer.concat([ Buffer.from("# Heading ", "utf8"), Buffer.from([ 0xFF, 0x20, 0x0A ]) ]);
  const invalid = path.join(folder, "invalid.md");
  fs.writeFileSync(invalid, bytes);
  const kept = run([ "--fix", "invalid.md" ], folder);
  assert.equal(kept.status, 1);
  assert.ok(kept.err.includes("not valid UTF-8") && kept.err.includes("invalid.md"), kept.err);
  assert.deepEqual(pathsAndRules(kept), [ "invalid.md MD009" ]);
  assert.ok(fs.readFileSync(invalid).equals(bytes), "the bytes are as they were");

  const locked = place("fixable.md.txt", "t06d/locked.md", { "trailingSpaces": { "This line ends in three spaces.": 3 } });
  const lockedBytes = fs.readFileSync(locked);
  fs.chmodSync(locked, 0o444);
  try {
    stopped(run([ "--fix", "locked.md" ], folder), "locked.md");
    assert.ok(fs.readFileSync(locked).equals(lockedBytes), "the bytes are as they were");
  } finally {
    fs.chmodSync(locked, 0o666);
  }
});

test("7. an inline markdownlint-disable comment is honoured", () => {
  place("inline-disable.md.txt", "t07/inline.md");
  const result = run([ "inline.md" ], path.join(scratch, "t07"));
  assert.deepEqual(result.lines, [
    "inline.md:7:13 MD034/no-bare-urls Bare URL used [Context: \"https://example.com/on\"]",
    "lb_markdown_lint: 1 files, 1 issues"
  ]);
});

test("8. a math block is linted without error", () => {
  const file = place("math.md.txt", "t08/math.md");
  assert.ok(fs.readFileSync(file, "utf8").includes("$$\nx^2\n$$\n"));
  const result = run([ "math.md" ], path.join(scratch, "t08"));
  assert.deepEqual(result.lines, NO_ISSUES(1));
  assert.equal(result.status, 0);
  assert.equal(result.err, "");
});

test("9. dependency guard: no package is installed or named, and the tool's code loads only its own files and Node's file modules", () => {
  // Nothing from a package registry: no installed packages, no lock file, no dependency of any kind in the manifest.
  for (const folder of [ toolFolder, buildFolder ]) {
    for (const name of [ "node_modules", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "stubs" ]) {
      assert.ok(!fs.existsSync(path.join(folder, name)), `${name} is in ${folder}`);
    }
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(toolFolder, "package.json"), "utf8"));
  for (const field of [ "dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "bundleDependencies", "bundledDependencies", "overrides", "scripts", "workspaces" ]) {
    assert.equal(manifest[field], undefined, `package.json has "${field}"`);
  }

  // Every code file of the tool and the build script, the tests left aside: what it imports, and that it runs no other program and opens no connection.
  const allowedBuiltIns = new Set([ "node:buffer", "node:fs", "node:fs/promises", "node:module", "node:os", "node:path", "node:process" ]);
  const codeFiles = [ path.join(toolFolder, "lb_markdown_lint.mjs"), path.join(toolFolder, "build.mjs") ];
  for (const entry of fs.readdirSync(path.join(toolFolder, "lib"), { "withFileTypes": true })) {
    assert.ok(entry.isFile() && entry.name.endsWith(".mjs"), `lib holds ${entry.name}, which is not a code file of the tool`);
    codeFiles.push(path.join(toolFolder, "lib", entry.name));
  }
  assert.ok(codeFiles.length >= 10);
  let imports = 0;
  for (const file of codeFiles) {
    const code = fs.readFileSync(file, "utf8");
    const specifiers = [
      ...code.matchAll(/^\s*import\s[^"']*?["']([^"']+)["']/gm),
      ...code.matchAll(/^\s*export\s[^"']*?\sfrom\s+["']([^"']+)["']/gm),
      ...code.matchAll(/\bimport\s*\(\s*["']([^"']+)["']/g)
    ].map((match) => match[1]);
    for (const specifier of specifiers) {
      imports++;
      if (specifier.startsWith("node:")) {
        assert.ok(allowedBuiltIns.has(specifier), `${file} imports ${specifier}`);
      } else {
        assert.match(specifier, /^\.\/(?:lib\/)?[\w-]+\.mjs$/, `${file} imports ${specifier}`);
        assert.ok(fs.existsSync(path.resolve(path.dirname(file), specifier)), `${file} imports ${specifier}, which does not exist`);
      }
    }
    // Loading code by a name that is worked out while running would pass the check above.
    assert.equal([ ...code.matchAll(/\bimport\s*\(/g) ].length, 0, `${file} imports while running`);
    assert.ok(!(/\brequire\s*\(/).test(code), `${file} calls require`);
    assert.ok(!(/\beval\s*\(|\bnew\s+Function\b/).test(code), `${file} builds code from text`);
  }
  assert.ok(imports >= 20, "the import lines were found");
});

test("10. negative cases: a clean file gives the summary line alone, and a file of front matter gives no issue", () => {
  const folder = path.join(scratch, "t10");
  place("clean.md.txt", "t10/clean.md");
  const clean = run([ "clean.md" ], folder);
  assert.equal(clean.out, "lb_markdown_lint: 1 files, 0 issues\n");
  assert.equal(clean.err, "");
  assert.equal(clean.status, 0);

  place("front-matter-only.md.txt", "t10/front.md");
  const front = run([ "front.md" ], folder);
  assert.deepEqual(front.lines, NO_ISSUES(1));
  assert.equal(front.status, 0);

  // A folder without markdown is no error.
  fs.mkdirSync(path.join(folder, "empty"));
  const empty = run([ "empty" ], folder);
  assert.deepEqual(empty.lines, NO_ISSUES(0));
  assert.equal(empty.status, 0);
});

test("11. the rules: every frozen case gives its issues and its fixed text, and every rule is covered", () => {
  const cases = JSON.parse(fs.readFileSync(path.join(fixtures, "rule-cases.json"), "utf8"));
  assert.ok(cases.length >= 120);
  const reported = new Set();
  for (const { name, config, text, issues, fixed } of cases) {
    const found = lint(text, { config });
    assert.deepEqual(found, issues, name);
    assert.equal(applyFixes(text.replace(/^\uFEFF/, ""), found), fixed, `${name}: text after fixes`);
    for (const issue of issues) {
      reported.add(issue.ruleNames[0]);
    }
  }
  assert.equal(rules.length, 53);
  assert.deepEqual(rules.map((rule) => rule.names[0]).filter((ruleName) => !reported.has(ruleName)), [], "rules without a case that reports them");
  // Linting twice gives the same result: nothing is kept between runs.
  const [ first ] = cases;
  assert.deepEqual(lint(first.text, { "config": first.config }), lint(first.text, { "config": first.config }));
});

test("12. the configuration reader: comments and trailing commas are read, anything else that is not JSON is refused", () => {
  assert.deepEqual(parseJsonc("// line\n{ /* block */ \"a\": [ 1, -2.5e1, true, false, null, ], \"b\": { \"c\": \"d\\n\\u0041\", }, }\n"),
    { "a": [ 1, -25, true, false, null ], "b": { "c": "d\nA" } });
  assert.deepEqual(parseJsonc("{}"), {});
  assert.deepEqual(parseJsonc("{ \"a\": 1, \"a\": 2 }"), { "a": 2 });
  const inherited = parseJsonc("{ \"__proto__\": { \"x\": 1 } }");
  assert.equal(Object.getPrototypeOf(inherited), Object.prototype);
  assert.equal(inherited.x, undefined);
  for (const damaged of [ "", "{", "{ \"a\" 1 }", "{ \"a\": }", "{ a: 1 }", "{ 'a': 1 }", "{ \"a\": 1 ,, }", "{ , }", "[ 1 2 ]", "{ \"a\": 01 }", "{ \"a\": \"\\x\" }",
    "{ \"a\": \"line\nbreak\" }", "{ \"a\": 1 } extra", "{ \"a\": 1 /* open", "{ \"a\": tru }", "{ \"a\": \"open" ]) {
    assert.throws(() => parseJsonc(damaged), /at offset \d+$/, `refused: ${JSON.stringify(damaged)}`);
  }
});

test("13. the parser: every frozen case gives its token tree", () => {
  const cases = JSON.parse(fs.readFileSync(path.join(fixtures, "parser-cases.json"), "utf8"));
  assert.ok(cases.length >= 70);
  // One line per token: indent, type, start and end. The end of a line ending token is not compared.
  const render = (tokens, depth, lines) => {
    for (const token of tokens) {
      const loose = (token.type === "lineEnding") || (token.type === "lineEndingBlank") || (token.type.endsWith("Padding") && (/[\r\n]/).test(token.text));
      const end = loose ? "" : `-${token.endLine}:${token.endColumn}`;
      lines.push(`${" ".repeat(depth)}${token.type} ${token.startLine}:${token.startColumn}${end}`);
      render(token.children, depth + 1, lines);
    }
    return lines;
  };
  for (const { name, text, tokens } of cases) {
    assert.equal(render(parse(text), 0, []).join("\n"), tokens, name);
  }
});

test("14. the build: build\\ holds the files the tool runs and nothing else, each the same as its source, and it runs", () => {
  assert.ok(fs.existsSync(buildFolder), "there is no build; run build.mjs");
  const expected = [ "lb_markdown_lint.mjs", "package.json", "LICENSE", "NOTICE", ...fs.readdirSync(path.join(toolFolder, "lib")).map((name) => `lib/${name}`) ].sort();
  const found = [];
  const walk = (folder, prefix) => {
    for (const entry of fs.readdirSync(folder, { "withFileTypes": true })) {
      if (entry.isDirectory()) {
        walk(path.join(folder, entry.name), `${prefix}${entry.name}/`);
      } else {
        found.push(`${prefix}${entry.name}`);
      }
    }
  };
  walk(buildFolder, "");
  assert.deepEqual(found.sort(), expected, "the files of the build; run build.mjs");
  for (const name of expected) {
    assert.ok(fs.readFileSync(path.join(buildFolder, name)).equals(fs.readFileSync(path.join(toolFolder, name))), `build/${name} is not the same as its source; run build.mjs`);
  }
  const own = JSON.parse(fs.readFileSync(path.join(toolFolder, "package.json"), "utf8"));
  const done = spawnSync(process.execPath, [ path.join(buildFolder, "lb_markdown_lint.mjs"), "--version" ], { "cwd": scratch, "encoding": "utf8", "windowsHide": true });
  assert.equal(done.error, undefined);
  assert.equal(done.status, 0);
  assert.equal(done.stdout, `lb_markdown_lint ${own.version} (rule set of markdownlint ${ruleSetVersion})\n`);
});


test("15. MD033 allows <details> and <summary> by default, flags other elements, and an allowed_elements list replaces that default", () => {
  place("collapsed.md.txt", "t15/collapsed.md");
  const folder = path.join(scratch, "t15");
  const byDefault = run([ "collapsed.md" ], folder);
  assert.deepEqual(byDefault.lines, [
    "collapsed.md:10:7 MD033/no-inline-html Inline HTML [Element: kbd]",
    "lb_markdown_lint: 1 files, 1 issues"
  ]);
  assert.equal(byDefault.status, 1);

  const withList = run([ "--config", path.join(fixtures, "configs", "md033-allow-kbd.json"), "collapsed.md" ], folder);
  assert.deepEqual(withList.lines, [
    "collapsed.md:3:1 MD033/no-inline-html Inline HTML [Element: details]",
    "collapsed.md:4:1 MD033/no-inline-html Inline HTML [Element: summary]",
    "lb_markdown_lint: 1 files, 2 issues"
  ]);
  assert.equal(withList.status, 1);
});
