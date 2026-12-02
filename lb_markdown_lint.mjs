// LevyBytes Markdown Lint, lb_markdown_lint: a command line markdown linter.
// The rule set is that of the markdownlint library (David Anson, MIT), with the default
// of the markdownlint editor extension: every rule on except MD013 (line-length).
// The parser, the rules and the readers are this tool's own code in lib\. Nothing is installed from a package registry.
// Folders are walked here with fs.readdir. Nothing in this tool expands wildcards or braces.

import { isUtf8 } from "node:buffer";
import { readFileSync } from "node:fs";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { readConfig } from "./lib/config.mjs";
import { parseJsonc } from "./lib/jsonc.mjs";
import { applyFixes, lint, ruleSetVersion } from "./lib/lint.mjs";

const TOOL_NAME = "lb_markdown_lint";
const TOOL_VERSION = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;

const EXIT_CLEAN = 0;
const EXIT_ISSUES = 1;
const EXIT_STOPPED = 2;

const DEFAULT_CONFIG = Object.freeze({ "default": true, "MD013": false });
const MARKDOWN_ENDINGS = [ ".MD", ".MARKDOWN" ];
const SKIPPED_FOLDERS = new Set([ ".GIT", "NODE_MODULES", "BUILD", "TARGET", "__PYCACHE__", ".VENV", "VENV" ]);
const READ_CONFIG_NAMES = [ ".markdownlint.jsonc", ".markdownlint.json" ];
const UNSUPPORTED_CONFIG_NAMES = [
  ".markdownlint.yaml",
  ".markdownlint.yml",
  ".markdownlint.cjs",
  ".markdownlint-cli2.jsonc",
  ".markdownlint-cli2.yaml",
  ".markdownlint-cli2.cjs"
];
const BYTE_ORDER_MARK = "﻿";

const USAGE = `Usage: node ${TOOL_NAME}.mjs [options] <file or folder> [<file or folder> ...]

Lints markdown files with the rule set of markdownlint ${ruleSetVersion}.

Arguments:
  <file or folder>  A file is linted whatever its name. A folder is walked for files
                    whose names end in .md or .markdown, letter case ignored. Folders
                    named .git, node_modules, build, target, __pycache__, .venv and
                    venv are skipped. Symbolic links and junctions are not followed.

Options:
  --ignore <path>   Leave out this file or folder. May be given more than once.
  --config <file>   Use this JSON or JSONC rule configuration for every file.
  --fix             Apply the fixes the rules offer, then report what is left.
  --version         Print the version.
  --help            Print this text.

Rule configuration, the first of these that exists for each file:
  1. the file named by --config;
  2. the nearest .markdownlint.jsonc, then .markdownlint.json, in the file's folder
     or a parent folder, up to the drive root;
  3. the default: every rule on except MD013 (line-length).

Exit status:
  0  no issues
  1  issues found, or left after --fix
  2  usage error, a path that does not exist, an unreadable file, or a
     configuration that cannot be read or is not supported
`;

// An error that ends the run with exit status 2 and one line on standard error.
class StopError extends Error {}

// Upper case fold, the way an ordinal comparison that ignores letter case folds.
const fold = (text) => text.toUpperCase();

const segmentsOf = (absolutePath) => fold(path.resolve(absolutePath)).split(path.sep).filter(Boolean);

const startsWithSegments = (segments, prefix) =>
  (prefix.length <= segments.length) && prefix.every((segment, index) => segment === segments[index]);

// A path for output: relative to the current folder when under it, absolute otherwise, with forward slashes.
function shownPath(absolutePath) {
  const relative = path.relative(process.cwd(), absolutePath);
  const outside = (relative === "") || (relative === "..") || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  return (outside ? absolutePath : relative).split(path.sep).join("/");
}

function parseArguments(argv) {
  const options = { "paths": [], "ignore": [], "config": null, "fix": false, "version": false, "help": false };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === "--fix") {
      options.fix = true;
    } else if (argument === "--version") {
      options.version = true;
    } else if (argument === "--help") {
      options.help = true;
    } else if ((argument === "--ignore") || (argument === "--config")) {
      const value = argv[++index];
      if ((value === undefined) || (value === "")) {
        throw new StopError(`${argument} needs a path after it; see --help`);
      }
      if (argument === "--ignore") {
        options.ignore.push(segmentsOf(value));
      } else if (options.config === null) {
        options.config = path.resolve(value);
      } else {
        throw new StopError("--config may be given once; see --help");
      }
    } else if (argument.startsWith("-")) {
      throw new StopError(`unknown option ${argument}; see --help`);
    } else if (argument === "") {
      throw new StopError("an empty path was given; see --help");
    } else {
      options.paths.push(argument);
    }
  }
  return options;
}

// Every file to lint, as absolute paths, each once.
async function collectFiles(options) {
  const files = new Map();
  const isIgnored = (absolutePath) => {
    const segments = segmentsOf(absolutePath);
    return options.ignore.some((prefix) => startsWithSegments(segments, prefix));
  };
  // Windows names one file in any letter case, so there a file given twice in different case is one file.
  const take = (absolutePath) => files.set((process.platform === "win32") ? fold(absolutePath) : absolutePath, absolutePath);
  for (const argument of options.paths) {
    const absolutePath = path.resolve(argument);
    let found = null;
    try {
      found = await stat(absolutePath);
    } catch (error) {
      throw new StopError((error.code === "ENOENT") ? `path does not exist: ${argument}` : `path cannot be read: ${argument} (${error.code})`);
    }
    if (found.isDirectory()) {
      if (!isIgnored(absolutePath)) {
        await walk(absolutePath, isIgnored, take);
      }
    } else if (found.isFile()) {
      if (!isIgnored(absolutePath)) {
        take(absolutePath);
      }
    } else {
      throw new StopError(`not a file or a folder: ${argument}`);
    }
  }
  return [ ...files.values() ];
}

// The recursive walk. Links are reported by readdir as links, never as folders or files, so they are passed over.
async function walk(root, isIgnored, take) {
  const pending = [ root ];
  while (pending.length > 0) {
    const folder = pending.pop();
    let entries = [];
    try {
      entries = await readdir(folder, { "withFileTypes": true });
    } catch (error) {
      throw new StopError(`folder cannot be read: ${shownPath(folder)} (${error.code})`);
    }
    for (const entry of entries) {
      const entryPath = path.join(folder, entry.name);
      if (entry.isSymbolicLink()) {
        // Not followed.
      } else if (entry.isDirectory()) {
        if (!SKIPPED_FOLDERS.has(fold(entry.name)) && !isIgnored(entryPath)) {
          pending.push(entryPath);
        }
      } else if (entry.isFile()) {
        const name = fold(entry.name);
        if (MARKDOWN_ENDINGS.some((ending) => name.endsWith(ending)) && !isIgnored(entryPath)) {
          take(entryPath);
        }
      }
    }
  }
}

async function isExistingFile(candidate) {
  try {
    return (await stat(candidate)).isFile();
  } catch (error) {
    if ((error.code === "ENOENT") || (error.code === "ENOTDIR")) {
      return false;
    }
    throw new StopError(`configuration cannot be read: ${shownPath(candidate)} (${error.code})`);
  }
}

// Parses JSON or JSONC and refuses anything that is not one object, so a damaged file is never read as "no rules set".
function parseConfigText(text) {
  const value = parseJsonc(text.startsWith(BYTE_ORDER_MARK) ? text.slice(1) : text);
  if ((value === null) || (typeof value !== "object") || Array.isArray(value)) {
    throw new Error("the content is not a JSON object");
  }
  return value;
}

// Finds and reads rule configurations; every folder and every file is looked at once.
function createConfigSource(options) {
  const nearestByFolder = new Map();
  const configByFile = new Map();

  const lookInFolder = async (folder) => {
    for (const name of UNSUPPORTED_CONFIG_NAMES) {
      const candidate = path.join(folder, name);
      if (await isExistingFile(candidate)) {
        throw new StopError(`configuration file not supported: ${shownPath(candidate)} (only ${READ_CONFIG_NAMES.join(" and ")} are read, or a file named by --config)`);
      }
    }
    for (const name of READ_CONFIG_NAMES) {
      const candidate = path.join(folder, name);
      if (await isExistingFile(candidate)) {
        return candidate;
      }
    }
    return null;
  };

  const nearest = (folder) => {
    if (!nearestByFolder.has(folder)) {
      nearestByFolder.set(folder, (async () => {
        const here = await lookInFolder(folder);
        const parent = path.dirname(folder);
        return (here || (parent === folder)) ? here : nearest(parent);
      })());
    }
    return nearestByFolder.get(folder);
  };

  const load = (configFile) => {
    if (!configByFile.has(configFile)) {
      try {
        configByFile.set(configFile, readConfig(configFile, parseConfigText));
      } catch (error) {
        // The message names the file that failed, which is another file when "extends" leads to it.
        throw new StopError(`configuration cannot be read: ${shownPath(configFile)}: ${error.message}`);
      }
    }
    return configByFile.get(configFile);
  };

  return async (file) => {
    if (options.config !== null) {
      return load(options.config);
    }
    const configFile = await nearest(path.dirname(file));
    return configFile ? load(configFile) : DEFAULT_CONFIG;
  };
}

async function readBytes(file) {
  try {
    return await readFile(file);
  } catch (error) {
    throw new StopError(`file cannot be read: ${shownPath(file)} (${error.code})`);
  }
}

function lintText(file, text, config) {
  try {
    return lint(text, { config, "name": file });
  } catch (error) {
    throw new StopError(`file cannot be linted: ${shownPath(file)}: ${error.message}`);
  }
}

// Applies the fixes to one file and returns what is left. The byte order mark and the line endings stay as they were.
async function fixFile(file, text, issues, config) {
  const marked = text.startsWith(BYTE_ORDER_MARK);
  const body = marked ? text.slice(1) : text;
  let fixed = applyFixes(body, issues);
  if (!(/[\r\n]/).test(body)) {
    // A file without any line ending has none to keep: line endings that a fix adds are LF.
    fixed = fixed.replace(/\r\n?/g, "\n");
  }
  if (fixed === body) {
    return issues;
  }
  try {
    await writeFile(file, (marked ? BYTE_ORDER_MARK : "") + fixed, "utf8");
  } catch (error) {
    throw new StopError(`file cannot be written: ${shownPath(file)} (${error.code})`);
  }
  const written = await readBytes(file);
  return lintText(file, written.toString("utf8"), config);
}

function issueLine(shown, issue) {
  const column = issue.errorRange ? `:${issue.errorRange[0]}` : "";
  const detail = issue.errorDetail ? ` [${issue.errorDetail}]` : "";
  const context = issue.errorContext ? ` [Context: "${issue.errorContext}"]` : "";
  return `${shown}:${issue.lineNumber}${column} ${issue.ruleNames.join("/")} ${issue.ruleDescription}${detail}${context}`;
}

const ordinal = (left, right) => ((left < right) ? -1 : ((left > right) ? 1 : 0));

function compareRows(left, right) {
  return ordinal(left.folded, right.folded) ||
    ordinal(left.shown, right.shown) ||
    (left.issue.lineNumber - right.issue.lineNumber) ||
    (left.column - right.column) ||
    ordinal(left.issue.ruleNames[0], right.issue.ruleNames[0]);
}

async function run(argv) {
  const options = parseArguments(argv);
  if (options.help) {
    process.stdout.write(USAGE);
    return EXIT_CLEAN;
  }
  if (options.version) {
    process.stdout.write(`${TOOL_NAME} ${TOOL_VERSION} (rule set of markdownlint ${ruleSetVersion})\n`);
    return EXIT_CLEAN;
  }
  if (options.paths.length === 0) {
    throw new StopError("no file or folder was given; see --help");
  }

  // Every file is found, its configuration read and its content linted before anything is written or printed.
  const files = await collectFiles(options);
  const configFor = createConfigSource(options);
  const linted = [];
  for (const file of files) {
    const config = await configFor(file);
    const bytes = await readBytes(file);
    const text = bytes.toString("utf8");
    const issues = lintText(file, text, config);
    const fixable = options.fix && issues.some((issue) => issue.fixInfo);
    linted.push({ file, config, issues, "text": fixable ? text : null, "validUtf8": !fixable || isUtf8(bytes) });
  }

  if (options.fix) {
    for (const entry of linted) {
      if (entry.text === null) {
        // Nothing to fix.
      } else if (entry.validUtf8) {
        entry.issues = await fixFile(entry.file, entry.text, entry.issues, entry.config);
      } else {
        process.stderr.write(`${TOOL_NAME}: not fixed, the file is not valid UTF-8: ${shownPath(entry.file)}\n`);
      }
      entry.text = null;
    }
  }

  const rows = [];
  for (const entry of linted) {
    const shown = shownPath(entry.file);
    const folded = fold(shown);
    for (const issue of entry.issues) {
      rows.push({ shown, folded, issue, "column": issue.errorRange ? issue.errorRange[0] : 0 });
    }
  }
  rows.sort(compareRows);
  const lines = rows.map((row) => issueLine(row.shown, row.issue));
  lines.push(`${TOOL_NAME}: ${linted.length} files, ${rows.length} issues`);
  process.stdout.write(`${lines.join("\n")}\n`);
  return (rows.length > 0) ? EXIT_ISSUES : EXIT_CLEAN;
}

try {
  process.exitCode = await run(process.argv.slice(2));
} catch (error) {
  // Any failure that is not a list of issues ends with status 2, so it is never taken for a lint result.
  const message = (error instanceof StopError) ? error.message : `unexpected error: ${error?.stack || error}`;
  process.stderr.write(`${TOOL_NAME}: ${message}\n`);
  process.exitCode = EXIT_STOPPED;
}
