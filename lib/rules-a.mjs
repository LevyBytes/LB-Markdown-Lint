// Rules MD001 to MD023: headings, list indentation, whitespace, line length.
// A rule is { names, description, tags, tokens, run(p, onError) }.
// p has lines, frontMatterLines, tokens, config, types(list, htmlFlow) and references().

import {
  addError, addErrorContext, addErrorDetailIf, addRangeToSet, frontMatterHasTitle, getBlockQuotePrefixText, getDescendantsByType,
  getHeadingLevel, getHeadingStyle, getParentOfType, hasOverlap, isBlankLine
} from "./helpers.mjs";

const headingTypes = [ "atxHeading", "setextHeading" ];
const listTypes = [ "listOrdered", "listUnordered" ];
const codeBlockTypes = [ "codeFenced", "codeIndented" ];
const ignoredBlockTypes = [ "codeFenced", "codeIndented", "htmlFlow", "mathFlow" ];

function linesOf(p, types) {
  const set = new Set();
  for (const token of p.types(types)) {
    addRangeToSet(set, token.startLine, token.endLine);
  }
  return set;
}

const md001 = {
  "names": [ "MD001", "heading-increment" ],
  "description": "Heading levels should only increment by one level at a time",
  "tags": [ "headings" ],
  "tokens": true,
  run(p, onError) {
    let previous = frontMatterHasTitle(p.frontMatterLines, p.config.front_matter_title) ? 1 : Number.MAX_SAFE_INTEGER;
    for (const heading of p.types(headingTypes)) {
      const level = getHeadingLevel(heading);
      if (level > previous) {
        addErrorDetailIf(onError, heading.startLine, `h${previous + 1}`, `h${level}`);
      }
      previous = level;
    }
  }
};

const md003 = {
  "names": [ "MD003", "heading-style" ],
  "description": "Heading style",
  "tags": [ "headings" ],
  "tokens": true,
  run(p, onError) {
    let style = String(p.config.style || "consistent");
    for (const heading of p.types(headingTypes)) {
      const actual = getHeadingStyle(heading);
      if (style === "consistent") {
        style = actual;
      }
      if (actual === style) {
        continue;
      }
      // The two mixed styles want setext for levels 1 and 2 and an atx form below that.
      const mixed = style.startsWith("setext_with_") ? style.slice("setext_with_".length) : null;
      const expected = ((mixed === "atx") || (mixed === "atx_closed")) ? (getHeadingLevel(heading) <= 2 ? "setext" : mixed) : style;
      addErrorDetailIf(onError, heading.startLine, expected, actual);
    }
  }
};

const bulletStyles = { "-": "dash", "+": "plus", "*": "asterisk" };
const bulletMarkers = { "dash": "-", "plus": "+", "asterisk": "*" };
const otherBulletStyle = { "dash": "plus", "plus": "asterisk", "asterisk": "dash" };

const md004 = {
  "names": [ "MD004", "ul-style" ],
  "description": "Unordered list style",
  "tags": [ "bullet", "ul" ],
  "tokens": true,
  run(p, onError) {
    const style = String(p.config.style || "consistent");
    let expected = [ "asterisk", "consistent", "dash", "plus", "sublist" ].includes(style) ? style : "dash";
    const styleAtDepth = [];
    for (const list of p.types([ "listUnordered" ])) {
      let depth = 0;
      if (style === "sublist") {
        for (let parent = getParentOfType(list, listTypes); parent; parent = getParentOfType(parent, listTypes)) {
          depth++;
        }
      }
      for (const marker of getDescendantsByType(list, [ "listItemPrefix", "listItemMarker" ])) {
        const actual = bulletStyles[marker.text] || "asterisk";
        if (style === "sublist") {
          if (!styleAtDepth[depth]) {
            styleAtDepth[depth] = actual === styleAtDepth[depth - 1] ? otherBulletStyle[actual] : actual;
          }
          expected = styleAtDepth[depth];
        } else if (expected === "consistent") {
          expected = actual;
        }
        const column = marker.startColumn;
        const length = marker.endColumn - column;
        addErrorDetailIf(onError, marker.startLine, expected, actual, undefined, undefined, [ column, length ], {
          "editColumn": column,
          "deleteCount": length,
          "insertText": bulletMarkers[expected] || "*"
        });
      }
    }
  }
};

const md005 = {
  "names": [ "MD005", "list-indent" ],
  "description": "Inconsistent indentation for list items at the same level",
  "tags": [ "bullet", "ul", "indentation" ],
  "tokens": true,
  run(p, onError) {
    for (const list of p.types(listTypes)) {
      const expectedIndent = list.startColumn - 1;
      let expectedEnd = 0;
      let endMatching = false;
      for (const prefix of list.children.filter((child) => child.type === "listItemPrefix")) {
        const lineNumber = prefix.startLine;
        const actualIndent = prefix.startColumn - 1;
        const range = [ 1, prefix.endColumn - 1 ];
        if (list.type === "listUnordered") {
          addErrorDetailIf(onError, lineNumber, expectedIndent, actualIndent, undefined, undefined, range);
          continue;
        }
        // Ordered items may line up on the left or on the right end of their numbers.
        const markerLength = prefix.text.trim().length;
        const actualEnd = prefix.startColumn + markerLength - 1;
        expectedEnd = expectedEnd || actualEnd;
        if ((expectedIndent === actualIndent) && !endMatching) {
          continue;
        }
        if (expectedEnd === actualEnd) {
          endMatching = true;
          continue;
        }
        const expected = endMatching ? expectedEnd - markerLength : expectedIndent;
        const actual = endMatching ? actualEnd - markerLength : actualIndent;
        const detail = endMatching ? `Expected: (${expectedEnd}); Actual: (${actualEnd})` : `Expected: ${expectedIndent}; Actual: ${actualIndent}`;
        addError(onError, lineNumber, detail, undefined, range, {
          "editColumn": Math.min(actual, expected) + 1,
          "deleteCount": Math.max(actual - expected, 0),
          "insertText": "".padEnd(Math.max(expected - actual, 0))
        });
      }
    }
  }
};

const md007 = {
  "names": [ "MD007", "ul-indent" ],
  "description": "Unordered list indentation",
  "tags": [ "bullet", "ul", "indentation" ],
  "tokens": true,
  run(p, onError) {
    const indent = Number(p.config.indent ?? 2);
    const startIndent = p.config.start_indented ? Number(p.config.start_indent ?? indent) : 0;
    const depthOfList = new Map();
    let lastQuotePrefix = null;
    for (const token of p.types([ "blockQuotePrefix", "listItemPrefix", "listUnordered" ])) {
      if (token.type === "blockQuotePrefix") {
        lastQuotePrefix = token;
      } else if (token.type === "listUnordered") {
        // Count the unordered lists around this one. A list inside an ordered list is not checked.
        let depth = 0;
        let parent = getParentOfType(token, [ "blockQuote", "listOrdered", "listUnordered" ]);
        while (parent && (parent.type === "listUnordered")) {
          depth++;
          parent = getParentOfType(parent, [ "blockQuote", "listOrdered", "listUnordered" ]);
        }
        if (!parent || (parent.type !== "listOrdered")) {
          depthOfList.set(token, depth);
        }
      } else {
        const depth = depthOfList.get(token.parent);
        if (depth === undefined) {
          continue;
        }
        const base = getParentOfType(token, [ "gfmFootnoteDefinition" ]) ? 4 : 0;
        const expected = base + startIndent + (depth * indent);
        const quoteWidth = lastQuotePrefix?.endLine === token.startLine ? lastQuotePrefix.endColumn - 1 : 0;
        const actual = token.startColumn - 1 - quoteWidth;
        addErrorDetailIf(onError, token.startLine, expected, actual, undefined, undefined, [ 1, token.endColumn - 1 ], {
          "editColumn": token.startColumn - actual,
          "deleteCount": Math.max(actual - expected, 0),
          "insertText": "".padEnd(Math.max(expected - actual, 0))
        });
      }
    }
  }
};

const md009 = {
  "names": [ "MD009", "no-trailing-spaces" ],
  "description": "Trailing spaces",
  "tags": [ "whitespace" ],
  "tokens": true,
  run(p, onError) {
    const brSpaces = Number(p.config.br_spaces ?? 2);
    const includeCode = (p.config.code_blocks !== undefined) && Boolean(p.config.code_blocks);
    const strict = Boolean(p.config.strict);
    const codeLines = new Set();
    if (!includeCode) {
      for (const block of p.types([ "codeFenced" ])) {
        addRangeToSet(codeLines, block.startLine + 1, block.endLine - 1);
      }
      for (const block of p.types([ "codeIndented" ])) {
        addRangeToSet(codeLines, block.startLine, block.endLine);
      }
    }
    const listLines = new Set();
    if (p.config.list_item_empty_lines) {
      for (const list of p.types(listTypes)) {
        addRangeToSet(listLines, list.startLine, list.endLine);
        // Indentation after the last content of an item is not an empty line inside the item.
        let trailing = true;
        for (let index = list.children.length - 1; index >= 0; index--) {
          const child = list.children[index];
          if (child.type === "content") {
            trailing = false;
          } else if (child.type === "listItemPrefix") {
            trailing = true;
          } else if ((child.type === "listItemIndent") && trailing) {
            listLines.delete(child.startLine);
          }
        }
      }
    }
    const paragraphLines = new Set();
    const codeSpanLines = new Set();
    if (strict) {
      for (const paragraph of p.types([ "paragraph" ])) {
        addRangeToSet(paragraphLines, paragraph.startLine, paragraph.endLine - 1);
      }
      for (const codeText of p.types([ "codeText" ])) {
        addRangeToSet(codeSpanLines, codeText.startLine, codeText.endLine - 1);
      }
    }
    const expected = brSpaces < 2 ? 0 : brSpaces;
    for (const [ index, line ] of p.lines.entries()) {
      const lineNumber = index + 1;
      const count = line.length - line.trimEnd().length;
      if (!count || codeLines.has(lineNumber) || listLines.has(lineNumber)) {
        continue;
      }
      if ((expected !== count) || (strict && (!paragraphLines.has(lineNumber) || codeSpanLines.has(lineNumber)))) {
        const column = line.length - count + 1;
        addError(onError, lineNumber, `Expected: ${expected === 0 ? "" : "0 or "}${expected}; Actual: ${count}`, undefined, [ column, count ], {
          "editColumn": column,
          "deleteCount": count
        });
      }
    }
  }
};

const md010 = {
  "names": [ "MD010", "no-hard-tabs" ],
  "description": "Hard tabs",
  "tags": [ "whitespace", "hard_tab" ],
  "tokens": true,
  run(p, onError) {
    const includeCode = (p.config.code_blocks === undefined) || Boolean(p.config.code_blocks);
    const ignoredLanguages = new Set((p.config.ignore_code_languages || []).map((language) => String(language).toLowerCase()));
    const spacesPerTab = p.config.spaces_per_tab === undefined ? 1 : Math.max(0, Number(p.config.spaces_per_tab));
    let excludedTypes = [ "codeFenced", "codeIndented", "codeText" ];
    if (includeCode) {
      excludedTypes = ignoredLanguages.size > 0 ? [ "codeFenced" ] : [];
    }
    const excluded = p.types(excludedTypes)
      .filter((token) => {
        if ((token.type === "codeFenced") && (ignoredLanguages.size > 0)) {
          return getDescendantsByType(token, [ "codeFencedFence", "codeFencedFenceInfo" ]).every((info) => ignoredLanguages.has(info.text.toLowerCase()));
        }
        return true;
      })
      .map((token) => {
        // For a fenced block only the lines between the fences count as code.
        const fenced = token.type === "codeFenced";
        return {
          "startLine": token.startLine + (fenced ? 1 : 0),
          "startColumn": fenced ? 0 : token.startColumn,
          "endLine": token.endLine - (fenced ? 1 : 0),
          "endColumn": fenced ? Number.MAX_SAFE_INTEGER : token.endColumn
        };
      });
    for (const [ index, line ] of p.lines.entries()) {
      const lineNumber = index + 1;
      for (const match of line.matchAll(/\t+/g)) {
        const column = match.index + 1;
        const length = match[0].length;
        const range = { "startLine": lineNumber, "startColumn": column, "endLine": lineNumber, "endColumn": column + length - 1 };
        if (!excluded.some((code) => hasOverlap(code, range))) {
          addError(onError, lineNumber, `Column: ${column}`, undefined, [ column, length ], {
            "editColumn": column,
            "deleteCount": length,
            "insertText": "".padEnd(length * spacesPerTab)
          });
        }
      }
    }
  }
};

const md011 = {
  "names": [ "MD011", "no-reversed-links" ],
  "description": "Reversed link syntax",
  "tags": [ "links" ],
  "tokens": true,
  run(p, onError) {
    const ignoredLines = linesOf(p, ignoredBlockTypes);
    const spans = p.types([ "codeText", "mathText" ]);
    for (const [ index, line ] of p.lines.entries()) {
      const lineNumber = index + 1;
      if (ignoredLines.has(lineNumber)) {
        continue;
      }
      for (const match of line.matchAll(/(^|[^\\])\(([^()]+)\)\[([^\]^][^\]]*)\]/gu)) {
        const [ whole, before, linkText, destination ] = match;
        if ((line[match.index + whole.length] === "(") || linkText.endsWith("\\") || destination.endsWith("\\")) {
          continue;
        }
        const column = match.index + before.length + 1;
        const length = whole.length - before.length;
        const range = { "startLine": lineNumber, "startColumn": column, "endLine": lineNumber, "endColumn": column + length - 1 };
        if (!spans.some((span) => hasOverlap(span, range))) {
          addError(onError, lineNumber, whole.slice(before.length), undefined, [ column, length ], {
            "editColumn": column,
            "deleteCount": length,
            "insertText": `[${linkText}](${destination})`
          });
        }
      }
    }
  }
};

const md012 = {
  "names": [ "MD012", "no-multiple-blanks" ],
  "description": "Multiple consecutive blank lines",
  "tags": [ "whitespace", "blank_lines" ],
  "tokens": true,
  run(p, onError) {
    const maximum = Number(p.config.maximum ?? 1);
    const codeLines = linesOf(p, codeBlockTypes);
    let count = 0;
    for (const [ index, line ] of p.lines.entries()) {
      count = (codeLines.has(index + 1) || (line.trim().length > 0)) ? 0 : count + 1;
      if (maximum < count) {
        addErrorDetailIf(onError, index + 1, maximum, count, undefined, undefined, undefined, { "deleteCount": -1 });
      }
    }
  }
};

const md013 = {
  "names": [ "MD013", "line-length" ],
  "description": "Line length",
  "tags": [ "line_length" ],
  "tokens": true,
  run(p, onError) {
    const config = p.config;
    const lineLength = Number(config.line_length ?? 80);
    const headingLength = Number(config.heading_line_length ?? lineLength);
    const codeLength = Number(config.code_block_line_length ?? lineLength);
    const strict = Boolean(config.strict);
    const stern = Boolean(config.stern);
    const on = (value) => (value === undefined) || Boolean(value);
    const headingLines = linesOf(p, headingTypes);
    const codeLines = linesOf(p, codeBlockTypes);
    const tableLines = linesOf(p, [ "table" ]);
    // A line that holds links but no other paragraph text cannot be wrapped.
    const textLines = new Set();
    for (const paragraph of p.types([ "paragraph" ])) {
      for (const data of getDescendantsByType(paragraph, [ "data" ])) {
        addRangeToSet(textLines, data.startLine, data.endLine);
      }
    }
    const linkOnlyLines = new Set([ ...linesOf(p, [ "autolink", "image", "link", "literalAutolink" ]) ].filter((lineNumber) => !textLines.has(lineNumber)));
    const definitionLines = new Set(p.references().definitionLineIndices);
    for (const [ index, line ] of p.lines.entries()) {
      const lineNumber = index + 1;
      const isHeading = headingLines.has(lineNumber);
      const inCode = codeLines.has(lineNumber);
      const maximum = inCode ? codeLength : (isHeading ? headingLength : lineLength);
      // Unless strict, the last run of characters without a space may run over the limit.
      const measured = (strict || stern) ? line : line.replace(/[^\t\n\f\r ]*$/, "#");
      if ((maximum > 0) &&
        (on(config.code_blocks) || !inCode) &&
        (on(config.tables) || !tableLines.has(lineNumber)) &&
        (on(config.headings) || !isHeading) &&
        !definitionLines.has(index) &&
        (strict || (!(stern && (/^(?:[#>\s]*\s)?\S*$/).test(line)) && !linkOnlyLines.has(lineNumber))) &&
        (measured.length > maximum)) {
        addErrorDetailIf(onError, lineNumber, maximum, line.length, undefined, undefined, [ maximum + 1, line.length - maximum ]);
      }
    }
  }
};

const md014 = {
  "names": [ "MD014", "commands-show-output" ],
  "description": "Dollar signs used before commands without showing output",
  "tags": [ "code" ],
  "tokens": true,
  run(p, onError) {
    for (const block of p.types(codeBlockTypes)) {
      const values = block.children.filter((child) => child.type === "codeFlowValue");
      const matches = values.map((value) => (/^(\s*)(\$\s+)/).exec(value.text));
      // Only a block where every line is a command, with no output shown, is reported.
      if (matches.every(Boolean)) {
        for (const [ index, value ] of values.entries()) {
          const column = value.startColumn + matches[index][1].length;
          const length = matches[index][2].length;
          addErrorContext(onError, value.startLine, value.text, undefined, undefined, [ column, length ], { "editColumn": column, "deleteCount": length });
        }
      }
    }
  }
};

const md018 = {
  "names": [ "MD018", "no-missing-space-atx" ],
  "description": "No space after hash on atx style heading",
  "tags": [ "headings", "atx", "spaces" ],
  "tokens": true,
  run(p, onError) {
    const ignoredLines = linesOf(p, ignoredBlockTypes);
    for (const [ index, line ] of p.lines.entries()) {
      if (!ignoredLines.has(index + 1) && (/^#+[^# \t]/).test(line) && !(/#\s*$/).test(line) && !line.startsWith("#️⃣")) {
        const hashes = (/^#+/).exec(line)[0].length;
        addErrorContext(onError, index + 1, line.trim(), undefined, undefined, [ 1, hashes + 1 ], { "editColumn": hashes + 1, "insertText": " " });
      }
    }
  }
};

// Report more than one space next to the hashes of a heading. `step` is 1 for the opening hashes and -1 for the closing ones.
function checkHeadingSpaces(onError, heading, step) {
  const children = heading.children;
  let index = step > 0 ? 0 : children.length - 1;
  while (children[index] && (children[index].type !== "atxHeadingSequence")) {
    index += step;
  }
  const space = children[index + step];
  if (children[index] && (space?.type === "whitespace") && (space.text.length > 1)) {
    const column = space.startColumn + 1;
    const length = space.endColumn - column;
    addErrorContext(onError, heading.startLine, heading.text.trim(), step > 0, step < 0, [ column, length ], { "editColumn": column, "deleteCount": length });
  }
}

const md019 = {
  "names": [ "MD019", "no-multiple-space-atx" ],
  "description": "Multiple spaces after hash on atx style heading",
  "tags": [ "headings", "atx", "spaces" ],
  "tokens": true,
  run(p, onError) {
    for (const heading of p.types([ "atxHeading" ])) {
      if (getHeadingStyle(heading) === "atx") {
        checkHeadingSpaces(onError, heading, 1);
      }
    }
  }
};

const md020 = {
  "names": [ "MD020", "no-missing-space-closed-atx" ],
  "description": "No space inside hashes on closed atx style heading",
  "tags": [ "headings", "atx_closed", "spaces" ],
  "tokens": true,
  run(p, onError) {
    const ignoredLines = linesOf(p, ignoredBlockTypes);
    for (const [ index, line ] of p.lines.entries()) {
      if (ignoredLines.has(index + 1)) {
        continue;
      }
      const match = (/^(#+)([ \t]*)([^# \t\\]|[^# \t][^#]*?[^# \t\\])([ \t]*)((?:\\#)?)(#+)(\s*)$/).exec(line);
      if (!match) {
        continue;
      }
      const [ , leftHash, leftSpace, content, rightSpace, rightEscape, rightHash, trailSpace ] = match;
      const left = leftSpace.length === 0;
      const right = (rightSpace.length === 0) || Boolean(rightEscape);
      if (left || right) {
        const range = left ? [ 1, leftHash.length + 1 ] : [ line.length - trailSpace.length - rightHash.length, rightHash.length + 1 ];
        addErrorContext(onError, index + 1, line.trim(), left, right, range, {
          "editColumn": 1,
          "deleteCount": line.length,
          "insertText": `${leftHash} ${content} ${rightEscape ? `${rightEscape} ` : ""}${rightHash}`
        });
      }
    }
  }
};

const md021 = {
  "names": [ "MD021", "no-multiple-space-closed-atx" ],
  "description": "Multiple spaces inside hashes on closed atx style heading",
  "tags": [ "headings", "atx_closed", "spaces" ],
  "tokens": true,
  run(p, onError) {
    for (const heading of p.types([ "atxHeading" ])) {
      if (getHeadingStyle(heading) === "atx_closed") {
        checkHeadingSpaces(onError, heading, 1);
        checkHeadingSpaces(onError, heading, -1);
      }
    }
  }
};

// The wanted number of blank lines next to a heading: one number, or one number per heading level.
function blankLinesWanted(setting) {
  if (Array.isArray(setting)) {
    const perLevel = new Array(6).fill(1);
    for (const [ index, value ] of setting.slice(0, 6).entries()) {
      perLevel[index] = value;
    }
    return (heading) => perLevel[getHeadingLevel(heading) - 1];
  }
  const count = Number(setting ?? 1);
  return () => count;
}

const md022 = {
  "names": [ "MD022", "blanks-around-headings" ],
  "description": "Headings should be surrounded by blank lines",
  "tags": [ "headings", "blank_lines" ],
  "tokens": true,
  run(p, onError) {
    const wantedAbove = blankLinesWanted(p.config.lines_above);
    const wantedBelow = blankLinesWanted(p.config.lines_below);
    const includeFrontMatter = Boolean(p.config.include_front_matter);
    const { lines, frontMatterLines } = p;
    // Lines before the first line come from the front matter when that is asked for.
    const lineAt = (index, withFrontMatter) => {
      if ((index >= 0) && (index < lines.length)) {
        return lines[index];
      }
      return (withFrontMatter && (index < 0) && (index >= -frontMatterLines.length)) ? frontMatterLines[frontMatterLines.length + index] : "";
    };
    const prefixes = p.types([ "blockQuotePrefix", "linePrefix" ]);
    for (const heading of p.types(headingTypes)) {
      const { startLine, endLine } = heading;
      const context = lines[startLine - 1].trim();
      const above = wantedAbove(heading);
      if (above >= 0) {
        let actual = 0;
        while ((actual < above) && isBlankLine(lineAt(startLine - 2 - actual, includeFrontMatter))) {
          actual++;
        }
        addErrorDetailIf(onError, startLine, above, actual, "Above", context, undefined, {
          "insertText": getBlockQuotePrefixText(prefixes, startLine - 1, above - actual)
        });
      }
      const below = wantedBelow(heading);
      if (below >= 0) {
        let actual = 0;
        while ((actual < below) && isBlankLine(lineAt(endLine + actual, false))) {
          actual++;
        }
        addErrorDetailIf(onError, startLine, below, actual, "Below", context, undefined, {
          "lineNumber": endLine + 1,
          "insertText": getBlockQuotePrefixText(prefixes, endLine + 1, below - actual)
        });
      }
    }
  }
};

const md023 = {
  "names": [ "MD023", "heading-start-left" ],
  "description": "Headings must start at the beginning of the line",
  "tags": [ "headings", "spaces" ],
  "tokens": true,
  run(p, onError) {
    const tokens = p.types([ "atxHeading", "linePrefix", "setextHeading" ]);
    for (let index = 0; index + 1 < tokens.length; index++) {
      const prefix = tokens[index];
      const next = tokens[index + 1];
      if ((prefix.type === "linePrefix") && (next.type !== "linePrefix") && (prefix.startLine === next.startLine)) {
        const length = prefix.endColumn - prefix.startColumn;
        addErrorContext(onError, prefix.startLine, p.lines[prefix.startLine - 1], true, false, [ prefix.startColumn, length ], {
          "editColumn": prefix.startColumn,
          "deleteCount": length
        });
      }
    }
  }
};

export const rulesA = [ md001, md003, md004, md005, md007, md009, md010, md011, md012, md013, md014, md018, md019, md020, md021, md022, md023 ];
