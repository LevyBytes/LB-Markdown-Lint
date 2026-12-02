// The lint engine: rule configuration, configuration comments inside a document, front matter,
// running the rules, checking and sorting what they report, and applying fixes.

import os from "node:os";
import { clearHtmlCommentText, filterByTypes, getPreferredLineEnding, getReferenceLinkImageData, newlineRe } from "./helpers.mjs";
import { parse } from "./parse.mjs";
import { rules } from "./rules.mjs";

// The markdownlint release whose rule set and behaviour this engine follows.
export const ruleSetVersion = "0.42.2";
const ruleSetHomepage = "https://github.com/DavidAnson/markdownlint";

const ruleId = (rule) => rule.names[0].toUpperCase();
const information = new Map(rules.map((rule) => [ rule, `${ruleSetHomepage}/blob/v${ruleSetVersion}/doc/${rule.names[0].toLowerCase()}.md` ]));

// Every rule name, alias and tag in upper case, with the rules it stands for.
const rulesByKey = new Map();
for (const rule of rules) {
  for (const name of rule.names) {
    rulesByKey.set(name.toUpperCase(), [ ruleId(rule) ]);
  }
  for (const tag of rule.tags) {
    const key = tag.toUpperCase();
    rulesByKey.set(key, [ ...(rulesByKey.get(key) || []), ruleId(rule) ]);
  }
}

// The length of a front matter block at the very start of a document, or 0. A block opens with a line of
// "---", "+++" or "{" and closes with a line starting "---", "+++" or "...", or "}", followed only by blank space.
// The blank lines after the closing line belong to the block.
const frontMatterFences = [ [ "---", [ "---" ] ], [ "+++", [ "+++", "..." ] ], [ "{", [ "}" ] ] ];
const isBlank = (c) => (c === " ") || (c === "\t") || (c === "\f");
const isBlankOrEol = (c) => isBlank(c) || (c === "\n") || (c === "\r");

export function frontMatterLength(content) {
  for (const [ open, closers ] of frontMatterFences) {
    if (!content.startsWith(open)) {
      continue;
    }
    let at = open.length;
    while (isBlank(content[at])) {
      at++;
    }
    if (content[at] !== "\n") {
      continue;
    }
    for (let lineStart = at + 1; lineStart > 0; lineStart = content.indexOf("\n", lineStart) + 1) {
      for (const close of closers) {
        if (content.startsWith(close, lineStart)) {
          const closeEnd = lineStart + close.length;
          let run = closeEnd;
          while ((run < content.length) && isBlankOrEol(content[run])) {
            run++;
          }
          if (run === content.length) {
            return run;
          }
          const lastEol = content.lastIndexOf("\n", run - 1);
          if (lastEol >= closeEnd) {
            return lastEol + 1;
          }
        }
      }
    }
  }
  return 0;
}

function removeFrontMatter(content) {
  const length = frontMatterLength(content);
  if (length === 0) {
    return { content, "frontMatterLines": [] };
  }
  const frontMatterLines = content.slice(0, length).split(newlineRe);
  if (frontMatterLines.at(-1) === "") {
    frontMatterLines.pop();
  }
  return { "content": content.slice(length), frontMatterLines };
}

// Which rules are on, their options and their severity, from a configuration object.
function effectiveConfiguration(config) {
  let defaultEnabled = true;
  let defaultSeverity = "error";
  for (const [ key, value ] of Object.entries(config)) {
    if (key.toUpperCase() === "DEFAULT") {
      defaultEnabled = Boolean(value);
      if (value === "warning") {
        defaultSeverity = "warning";
      }
      break;
    }
  }
  const noOptions = Object.freeze({});
  const options = new Map();
  const enabled = new Map();
  const severity = new Map();
  for (const rule of rules) {
    options.set(ruleId(rule), noOptions);
    enabled.set(ruleId(rule), defaultEnabled);
    severity.set(ruleId(rule), defaultSeverity);
  }
  for (const [ key, value ] of Object.entries(config)) {
    let on = false;
    let level = "error";
    let ruleOptions = {};
    if (value) {
      if ((value instanceof Object) || (Object.getPrototypeOf(value) === null)) {
        on = (value.enabled === undefined) || Boolean(value.enabled);
        level = value.severity === "warning" ? "warning" : "error";
        ruleOptions = Object.fromEntries(Object.entries(value).filter(([ name ]) => (name !== "enabled") && (name !== "severity")));
      } else {
        on = true;
        level = value === "warning" ? "warning" : "error";
      }
    }
    Object.freeze(ruleOptions);
    for (const id of rulesByKey.get(key.toUpperCase()) || []) {
      options.set(id, ruleOptions);
      enabled.set(id, on);
      severity.set(id, level);
    }
  }
  return { options, enabled, severity };
}

// The start of a configuration comment: "<!-- markdownlint-" and an action word.
const commentStartRe = /(<!--\s*markdownlint-((?:dis|en)able(?:-file)?|disable-(?:next-)?line|capture|restore|configure-file))(?:\s|-->)/gi;

// The rules that are on for each line, after the configuration comments in the document.
// `lines` are all lines of the document, front matter included. Index 0 of the result is unused.
function enabledRulesPerLine(lines, baseConfig, inlineConfig) {
  let config = baseConfig;
  commentStartRe.lastIndex = 0;
  const eachComment = (input, onComment, onLine) => {
    for (const [ index, line ] of input.entries()) {
      if (inlineConfig) {
        let match = null;
        while ((match = commentStartRe.exec(line))) {
          const start = match.index + match[1].length;
          const end = line.indexOf("-->", start);
          if (end === -1) {
            break;
          }
          onComment(match[2].toUpperCase(), line.slice(start, end), index + 1);
        }
      }
      onLine?.();
    }
  };

  // First the comments that change the configuration of the whole file.
  eachComment([ lines.join("\n") ], (action, parameter) => {
    if (action === "CONFIGURE-FILE") {
      try {
        const parsed = JSON.parse(parameter);
        config = { ...config, ...((parsed && (typeof parsed === "object") && !Array.isArray(parsed)) ? parsed : {}) };
      } catch {
        // A comment that is not JSON changes nothing.
      }
    }
  });
  const effective = effectiveConfiguration(config);
  const allIds = [ ...effective.enabled.keys() ];
  const change = (action, parameter, state) => {
    const next = new Map(state);
    const on = action.startsWith("ENABLE");
    const trimmed = parameter && parameter.trim();
    for (const key of (trimmed ? trimmed.toUpperCase().split(/\s+/) : allIds)) {
      for (const id of rulesByKey.get(key) || []) {
        next.set(id, on);
      }
    }
    return next;
  };

  // Then the comments for the whole file, the ones that hold from their line on, and the ones for single lines.
  let current = new Map(effective.enabled);
  let captured = current;
  const perLine = new Array(1);
  eachComment(lines, (action, parameter) => {
    if ((action === "ENABLE-FILE") || (action === "DISABLE-FILE")) {
      current = change(action, parameter, current);
    }
  });
  eachComment(lines, (action, parameter) => {
    if (action === "CAPTURE") {
      captured = current;
    } else if (action === "RESTORE") {
      current = captured;
    } else if ((action === "ENABLE") || (action === "DISABLE")) {
      current = change(action, parameter, current);
    }
  }, () => perLine.push(current));
  eachComment(lines, (action, parameter, lineNumber) => {
    if ((action === "DISABLE-LINE") || (action === "DISABLE-NEXT-LINE")) {
      const target = lineNumber + (action === "DISABLE-NEXT-LINE" ? 1 : 0);
      perLine[target] = change(action, parameter, perLine[target]);
    }
  });
  const enabledRules = rules.filter((rule) => perLine.some((state) => state.get(ruleId(rule))));
  return { effective, perLine, enabledRules };
}

const isNumber = (value) => typeof value === "number";
const isString = (value) => typeof value === "string";

// Lint one document. Returns the issues, sorted by rule and line.
// Options: `config` (rule configuration object), `name` (used in error messages), `inlineConfig` (false to ignore comments).
export function lint(text, options = {}) {
  const name = options.name ?? "text";
  const allLines = String(text).replace(/^﻿/, "").split(newlineRe);
  const { content, frontMatterLines } = removeFrontMatter(allLines.join("\n"));
  const { effective, perLine, enabledRules } =
    enabledRulesPerLine(allLines, options.config || { "default": true }, options.inlineConfig !== false);
  const tokens = enabledRules.some((rule) => rule.tokens) ? parse(content) : [];
  const lines = clearHtmlCommentText(content).split(newlineRe);
  const typeCache = new Map();
  let referenceData = null;
  const types = (list, htmlFlow) => {
    const key = `${list.join(" ")}${htmlFlow ? " +html" : ""}`;
    if (!typeCache.has(key)) {
      typeCache.set(key, filterByTypes(tokens, list, htmlFlow));
    }
    return typeCache.get(key);
  };
  const references = () => (referenceData ||= getReferenceLinkImageData(tokens));
  const results = [];
  for (const rule of enabledRules) {
    const id = ruleId(rule);
    const refuse = (property) => {
      throw new Error(`Value of '${property}' passed to onError by '${id}' is incorrect for '${name}'.`);
    };
    const onError = (issue) => {
      if (!issue) {
        refuse("onErrorInfo");
      }
      if (!isNumber(issue.lineNumber) || (issue.lineNumber < 1) || (issue.lineNumber > lines.length)) {
        refuse("lineNumber");
      }
      const lineNumber = issue.lineNumber + frontMatterLines.length;
      if (!perLine[lineNumber].get(id)) {
        return;
      }
      if ((issue.detail !== undefined) && !isString(issue.detail)) {
        refuse("detail");
      }
      if ((issue.context !== undefined) && !isString(issue.context)) {
        refuse("context");
      }
      const range = issue.range;
      if ((range !== undefined) && (!Array.isArray(range) || (range.length !== 2) || !isNumber(range[0]) || (range[0] < 1) ||
        !isNumber(range[1]) || (range[1] < 1) || ((range[0] + range[1] - 1) > lines[issue.lineNumber - 1].length))) {
        refuse("range");
      }
      const fix = issue.fixInfo;
      const fixInfo = {};
      if (fix) {
        if ((typeof fix !== "object") || Array.isArray(fix)) {
          refuse("fixInfo");
        }
        if (fix.lineNumber !== undefined) {
          if (!isNumber(fix.lineNumber) || (fix.lineNumber < 1) || (fix.lineNumber > lines.length)) {
            refuse("fixInfo.lineNumber");
          }
          fixInfo.lineNumber = fix.lineNumber + frontMatterLines.length;
        }
        const fixLine = lines[(fix.lineNumber || issue.lineNumber) - 1];
        if (fix.editColumn !== undefined) {
          if (!isNumber(fix.editColumn) || (fix.editColumn < 1) || (fix.editColumn > fixLine.length + 1)) {
            refuse("fixInfo.editColumn");
          }
          fixInfo.editColumn = fix.editColumn;
        }
        if (fix.deleteCount !== undefined) {
          if (!isNumber(fix.deleteCount) || (fix.deleteCount < -1) || (((fix.editColumn ?? 1) + fix.deleteCount - 1) > fixLine.length)) {
            refuse("fixInfo.deleteCount");
          }
          fixInfo.deleteCount = fix.deleteCount;
        }
        if (fix.insertText !== undefined) {
          if (!isString(fix.insertText)) {
            refuse("fixInfo.insertText");
          }
          fixInfo.insertText = fix.insertText;
        }
      }
      results.push({
        lineNumber,
        "ruleNames": rule.names,
        "ruleDescription": rule.description,
        "ruleInformation": information.get(rule),
        "errorDetail": issue.detail?.replace(newlineRe, " ") || null,
        "errorContext": issue.context?.replace(newlineRe, " ") || null,
        "errorRange": range ? [ ...range ] : null,
        "fixInfo": fix ? fixInfo : null,
        "severity": effective.severity.get(id)
      });
    };
    rule.run({ lines, frontMatterLines, tokens, "config": effective.options.get(id), types, references }, onError);
  }
  const byName = (a, b) => ((a < b) ? -1 : ((a > b) ? 1 : 0));
  return results.sort((a, b) => byName(a.ruleNames[0], b.ruleNames[0]) || (a.lineNumber - b.lineNumber));
}

const normalizeFix = (fixInfo, lineNumber) => ({
  "lineNumber": fixInfo.lineNumber || lineNumber,
  "editColumn": fixInfo.editColumn || 1,
  "deleteCount": fixInfo.deleteCount || 0,
  "insertText": fixInfo.insertText || ""
});

// Apply the fixes of a list of issues to the text they were reported for.
export function applyFixes(input, issues) {
  const lineEnding = getPreferredLineEnding(input, os.EOL);
  const lines = input.split(newlineRe);
  // From the last line up and from right to left, so earlier edits do not move later ones. A line delete goes last on its line.
  let fixes = issues
    .filter((issue) => issue.fixInfo)
    .map((issue) => normalizeFix(issue.fixInfo, issue.lineNumber))
    .sort((a, b) => (b.lineNumber - a.lineNumber) ||
      ((a.deleteCount === -1) ? 1 : ((b.deleteCount === -1) ? -1 : 0)) ||
      (b.editColumn - a.editColumn) ||
      (b.insertText.length - a.insertText.length));
  // Drop repeats.
  let last = {};
  fixes = fixes.filter((fix) => {
    const unique = (fix.lineNumber !== last.lineNumber) || (fix.editColumn !== last.editColumn) ||
      (fix.deleteCount !== last.deleteCount) || (fix.insertText !== last.insertText);
    last = fix;
    return unique;
  });
  // An insert and a delete at the same place become one replacement.
  last = { "lineNumber": -1 };
  for (const fix of fixes) {
    if ((fix.lineNumber === last.lineNumber) && (fix.editColumn === last.editColumn) && !fix.insertText && (fix.deleteCount > 0) &&
      last.insertText && !last.deleteCount) {
      fix.insertText = last.insertText;
      last.lineNumber = 0;
    }
    last = fix;
  }
  fixes = fixes.filter((fix) => fix.lineNumber);
  // Apply, passing over a fix that overlaps the one applied before it on the same line.
  let lastLineIndex = -1;
  let lastEditIndex = -1;
  for (const fix of fixes) {
    const lineIndex = fix.lineNumber - 1;
    const editIndex = fix.editColumn - 1;
    if ((lineIndex !== lastLineIndex) || (fix.deleteCount === -1) || ((editIndex + fix.deleteCount) <= (lastEditIndex - ((fix.deleteCount > 0) ? 0 : 1)))) {
      lines[lineIndex] = (fix.deleteCount === -1) ?
        null :
        lines[lineIndex].slice(0, editIndex) + fix.insertText.replace(/\n/g, lineEnding) + lines[lineIndex].slice(editIndex + fix.deleteCount);
    }
    lastLineIndex = lineIndex;
    lastEditIndex = editIndex;
  }
  return lines.filter((line) => line !== null).join(lineEnding);
}
