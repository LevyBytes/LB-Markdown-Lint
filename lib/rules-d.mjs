// Rules MD051 to MD060: link fragments, reference definitions, link styles, tables, link text.

import {
  addError, addErrorContext, addErrorDetailIf, ellipsify, filterByPredicate, filterByTypes, getDescendantsByType, getHtmlTagInfo,
  getParentOfType, htmlAttributeRe, isBlankLine, isDocfxTab, getBlockQuotePrefixText, nextLinesRe, normalizeLinkLabelText
} from "./helpers.mjs";
import { stringWidth } from "./width.mjs";

const isOn = (value) => (value === undefined) || Boolean(value);
const rangeFromTo = (start, end) => [ start, end - start + 1 ];
const destinationPath = [ "resource", "resourceDestination", [ "resourceDestinationLiteral", "resourceDestinationRaw" ], "resourceDestinationString" ];

const idRe = htmlAttributeRe("id");
const nameRe = htmlAttributeRe("name");
const fragmentTextTypes = new Set([ "characterEscapeValue", "codeTextData", "data", "mathTextData" ]);
const fragmentSkippedTypes = new Set([ "image", "reference", "resource" ]);

// The fragment a heading gets on the web: its text in lower case, punctuation dropped, spaces as hyphens.
function headingFragment(headingText) {
  const text = filterByPredicate(
    headingText.children,
    (token) => fragmentTextTypes.has(token.type),
    (token) => (fragmentSkippedTypes.has(token.type) ? [] : token.children)
  ).map((token) => token.text).join("");
  const slug = text.toLowerCase().replace(/[^\p{Letter}\p{Mark}\p{Number}\p{Connector_Punctuation}\- ]/gu, "").replace(/ /gu, "-");
  return `#${encodeURIComponent(slug.toWellFormed())}`;
}

const md051 = {
  "names": [ "MD051", "link-fragments" ],
  "description": "Link fragments should be valid",
  "tags": [ "links" ],
  "tokens": true,
  run(p, onError) {
    const ignoreCase = p.config.ignore_case || false;
    const ignoredRe = new RegExp(p.config.ignored_pattern || "^$");
    // Every fragment the document offers: headings, with a number added for repeats, anchors in braces, and id or name attributes.
    const fragments = new Map([ [ "#top", 0 ] ]);
    for (const headingText of p.types([ "atxHeadingText", "setextHeadingText" ])) {
      const fragment = headingFragment(headingText);
      if (fragment === "#") {
        continue;
      }
      const count = fragments.get(fragment) || 0;
      if (count) {
        fragments.set(`${fragment}-${count}`, 0);
      }
      fragments.set(fragment, count + 1);
      for (const match of headingText.text.matchAll(/\{(#[a-z\d]+(?:[-_]+[a-z\d]+)*)\}/gu)) {
        if (!fragments.has(match[1])) {
          fragments.set(match[1], 1);
        }
      }
    }
    for (const html of p.types([ "htmlText" ], true)) {
      const tag = getHtmlTagInfo(html);
      if (tag && !tag.close) {
        const anchor = idRe.exec(html.text) || ((tag.name.toLowerCase() === "a") && nameRe.exec(html.text));
        if (anchor && (anchor.length > 0)) {
          fragments.set(`#${anchor[1]}`, 0);
        }
      }
    }
    for (const [ parentType, destinationType ] of [ [ "link", "resourceDestinationString" ], [ "definition", "definitionDestinationString" ] ]) {
      for (const link of p.types([ parentType ])) {
        if ((link.parent?.type === "atxHeadingText") && isDocfxTab(link.parent.parent)) {
          continue;
        }
        for (const destination of filterByTypes(link.children, [ destinationType ])) {
          const text = filterByTypes(destination.children, [ "characterEscapeValue", "data" ]).map((child) => child.text).join("");
          const afterHash = text.slice(1);
          const encoded = `#${encodeURIComponent(afterHash.toWellFormed())}`;
          if ((text.length <= 1) || !text.startsWith("#") || fragments.has(encoded) ||
            (/^#(?:L\d+(?:C\d+)?-L\d+(?:C\d+)?|L\d+)$/).test(encoded) || ignoredRe.test(afterHash)) {
            continue;
          }
          const singleLine = link.startLine === link.endLine;
          const context = singleLine ? link.text : undefined;
          const range = singleLine ? [ link.startColumn, link.endColumn - link.startColumn ] : undefined;
          // A fragment that differs only in letter case can be fixed.
          const lower = text.toLowerCase();
          const sameButCase = [ ...fragments.keys() ].find((key) => lower === key.toLowerCase());
          if (!sameButCase) {
            addError(onError, link.startLine, undefined, context, range);
          } else if (!ignoreCase && (sameButCase !== text)) {
            const fixInfo = singleLine ?
              { "editColumn": destination.startColumn, "deleteCount": destination.endColumn - destination.startColumn, "insertText": sameButCase } :
              undefined;
            addError(onError, link.startLine, `Expected: ${sameButCase}; Actual: ${text}`, context, range, fixInfo);
          }
        }
      }
    }
  }
};

const md052 = {
  "names": [ "MD052", "reference-links-images" ],
  "description": "Reference links and images should use a label that is defined",
  "tags": [ "images", "links" ],
  "tokens": false,
  run(p, onError) {
    const ignored = new Set(p.config.ignored_labels || [ "x" ]);
    const { definitions, references, shortcuts } = p.references();
    const uses = p.config.shortcut_syntax ? [ ...references.entries(), ...shortcuts.entries() ] : references.entries();
    for (const [ label, places ] of uses) {
      if (definitions.has(label) || ignored.has(label)) {
        continue;
      }
      for (const [ lineIndex, index, length ] of places) {
        const context = p.lines[lineIndex].slice(index, index + length);
        addError(onError, lineIndex + 1, `Missing link or image reference definition: "${label}"`, context, [ index + 1, context.length ]);
      }
    }
  }
};

const md053 = {
  "names": [ "MD053", "link-image-reference-definitions" ],
  "description": "Link and image reference definitions should be needed",
  "tags": [ "images", "links" ],
  "tokens": false,
  run(p, onError) {
    const ignored = new Set(p.config.ignored_definitions || [ "//" ]);
    const { references, shortcuts, definitions, duplicateDefinitions } = p.references();
    // A definition that is whole on its line can be fixed by deleting the line.
    const report = (kind, label, lineIndex) => {
      const line = p.lines[lineIndex];
      const wholeOnLine = line.replace(/^ {0,3}\[([^\]]*[^\\])\]:/, "").trim().length > 0;
      addError(onError, lineIndex + 1, `${kind} link or image reference definition: "${label}"`, ellipsify(line), [ 1, line.length ],
        wholeOnLine ? { "deleteCount": -1 } : undefined);
    };
    for (const [ label, [ lineIndex ] ] of definitions.entries()) {
      if (!ignored.has(label) && !references.has(label) && !shortcuts.has(label)) {
        report("Unused", label, lineIndex);
      }
    }
    for (const [ label, lineIndex ] of duplicateDefinitions) {
      if (!ignored.has(label)) {
        report("Duplicate", label, lineIndex);
      }
    }
  }
};

// Whether a destination can be written as <destination>.
function canBeAutolink(destination) {
  try {
    // eslint-disable-next-line no-new
    new URL(destination);
  } catch {
    return false;
  }
  return !(/[ <>]/).test(destination);
}

const md054 = {
  "names": [ "MD054", "link-image-style" ],
  "description": "Link and image style",
  "tags": [ "images", "links" ],
  "tokens": true,
  run(p, onError) {
    const allow = {
      "autolink": isOn(p.config.autolink),
      "inline": isOn(p.config.inline),
      "full": isOn(p.config.full),
      "collapsed": isOn(p.config.collapsed),
      "shortcut": isOn(p.config.shortcut),
      "urlInline": isOn(p.config.url_inline)
    };
    if (Object.values(allow).every(Boolean)) {
      return;
    }
    const { definitions } = p.references();
    for (const link of p.types([ "autolink", "image", "link" ])) {
      const isImage = link.type === "image";
      let label = null;
      let destination = null;
      let refused = false;
      if (link.type === "autolink") {
        destination = getDescendantsByType(link, [ [ "autolinkEmail", "autolinkProtocol" ] ])[0]?.text;
        label = destination;
        refused = !allow.autolink && Boolean(destination);
      } else {
        label = getDescendantsByType(link, [ "label", "labelText" ])[0].text;
        destination = getDescendantsByType(link, destinationPath)[0]?.text;
        if (destination) {
          // An inline link. One whose text is its own address could be an autolink.
          const title = getDescendantsByType(link, [ "resource", "resourceTitle", "resourceTitleString" ])[0]?.text;
          refused = !allow.inline || (!allow.urlInline && allow.autolink && !isImage && !title && (label === destination) && canBeAutolink(destination));
        } else {
          const isShortcut = getDescendantsByType(link, [ "reference" ]).length === 0;
          const referenceString = getDescendantsByType(link, [ "reference", "referenceString" ])[0]?.text;
          destination = definitions.get(normalizeLinkLabelText(referenceString || label))?.[1] || "";
          const styleAllowed = isShortcut ? allow.shortcut : ((referenceString === undefined) ? allow.collapsed : allow.full);
          refused = Boolean(destination && !styleAllowed);
        }
      }
      if (!refused) {
        continue;
      }
      let range = undefined;
      let fixInfo = undefined;
      if (link.startLine === link.endLine) {
        range = [ link.startColumn, link.endColumn - link.startColumn ];
        let insertText = null;
        const inlinePossible = allow.inline && label;
        const autolinkPossible = allow.autolink && !isImage && canBeAutolink(destination);
        if (inlinePossible && (allow.urlInline || !autolinkPossible)) {
          insertText = `${isImage ? "!" : ""}[${label.replace(/[[\]]/g, "\\$&")}](${destination.replace(/[()]/g, "\\$&")})`;
        } else if (autolinkPossible) {
          insertText = `<${destination.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, "$1")}>`;
        }
        if (insertText) {
          fixInfo = { "editColumn": range[0], insertText, "deleteCount": range[1] };
        }
      }
      addErrorContext(onError, link.startLine, link.text.replace(nextLinesRe, ""), undefined, undefined, range, fixInfo);
    }
  }
};

const spaceTypes = new Set([ "linePrefix", "whitespace" ]);
const withoutSpace = (tokens) => tokens.filter((token) => !spaceTypes.has(token.type));

const md055 = {
  "names": [ "MD055", "table-pipe-style" ],
  "description": "Table pipe style",
  "tags": [ "table" ],
  "tokens": true,
  run(p, onError) {
    const style = String(p.config.style || "consistent");
    let expected = style;
    let wantLeading = (expected !== "no_leading_or_trailing") && (expected !== "trailing_only");
    let wantTrailing = (expected !== "no_leading_or_trailing") && (expected !== "leading_only");
    let currentTable = null;
    for (const row of p.types([ "tableDelimiterRow", "tableRow" ])) {
      if (style === "per_table") {
        // Each table sets its own style with its first row.
        const table = getParentOfType(row, [ "table" ]);
        if (table !== currentTable) {
          expected = "consistent";
          currentTable = table;
        }
      }
      const firstCell = row.children[0];
      const lastCell = row.children.at(-1);
      const hasLeading = withoutSpace(firstCell.children)[0].type === "tableCellDivider";
      const hasTrailing = withoutSpace(lastCell.children).at(-1).type === "tableCellDivider";
      const actual = hasLeading ? (hasTrailing ? "leading_and_trailing" : "leading_only") : (hasTrailing ? "trailing_only" : "no_leading_or_trailing");
      if (expected === "consistent") {
        expected = actual;
        wantLeading = hasLeading;
        wantTrailing = hasTrailing;
      }
      if (hasLeading !== wantLeading) {
        addErrorDetailIf(onError, firstCell.startLine, expected, actual, `${wantLeading ? "Missing" : "Unexpected"} leading pipe`, undefined,
          rangeFromTo(row.startColumn, firstCell.startColumn));
      }
      if (hasTrailing !== wantTrailing) {
        addErrorDetailIf(onError, lastCell.endLine, expected, actual, `${wantTrailing ? "Missing" : "Unexpected"} trailing pipe`, undefined,
          rangeFromTo(lastCell.endColumn - 1, row.endColumn - 1));
      }
    }
  }
};

const md056 = {
  "names": [ "MD056", "table-column-count" ],
  "description": "Table column count",
  "tags": [ "table" ],
  "tokens": true,
  run(p, onError) {
    const cellTypes = [ "tableData", "tableDelimiter", "tableHeader" ];
    let expected = 0;
    let currentTable = null;
    for (const row of p.types([ "tableDelimiterRow", "tableRow" ])) {
      const table = getParentOfType(row, [ "table" ]);
      if (table !== currentTable) {
        expected = 0;
        currentTable = table;
      }
      const cells = row.children.filter((child) => cellTypes.includes(child.type));
      const actual = cells.length;
      expected ||= actual;
      let detail = undefined;
      let range = undefined;
      if (actual < expected) {
        detail = "Too few cells, row will be missing data";
        range = [ row.endColumn - 1, 1 ];
      } else if (expected < actual) {
        detail = "Too many cells, extra data will be missing";
        range = rangeFromTo(cells[expected].startColumn, row.endColumn - 1);
      }
      addErrorDetailIf(onError, row.endLine, expected, actual, detail, undefined, range);
    }
  }
};

const md058 = {
  "names": [ "MD058", "blanks-around-tables" ],
  "description": "Tables should be surrounded by blank lines",
  "tags": [ "table" ],
  "tokens": true,
  run(p, onError) {
    const { lines } = p;
    const prefixes = p.types([ "blockQuotePrefix", "linePrefix" ]);
    for (const table of p.types([ "table" ])) {
      const firstLine = table.startLine;
      if (!isBlankLine(lines[firstLine - 2])) {
        addErrorContext(onError, firstLine, lines[firstLine - 1].trim(), undefined, undefined, undefined, {
          "insertText": getBlockQuotePrefixText(prefixes, firstLine)
        });
      }
      const lastLine = table.endLine;
      if (!isBlankLine(lines[lastLine])) {
        addErrorContext(onError, lastLine, lines[lastLine - 1].trim(), undefined, undefined, undefined, {
          "lineNumber": lastLine + 1,
          "insertText": getBlockQuotePrefixText(prefixes, lastLine)
        });
      }
    }
  }
};

// Link text reduced to its words in lower case.
const wordsOnly = (text) => text.replace(/[\W_]+/g, " ").replace(/\s+/g, " ").toLowerCase().trim();

const md059 = {
  "names": [ "MD059", "descriptive-link-text" ],
  "description": "Link text should be descriptive",
  "tags": [ "accessibility", "links" ],
  "tokens": true,
  run(p, onError) {
    const prohibited = new Set((p.config.prohibited_texts || [ "click here", "here", "link", "more" ]).map(wordsOnly));
    if (prohibited.size === 0) {
      return;
    }
    for (const link of p.types([ "link" ])) {
      for (const labelText of getDescendantsByType(link, [ "label", "labelText" ])) {
        // Text that holds code or HTML says more than its words.
        const holdsCodeOrHtml = labelText.children.some((child) => (child.type === "codeText") || (child.type === "htmlText"));
        if (!holdsCodeOrHtml && prohibited.has(wordsOnly(labelText.text))) {
          const range = labelText.startLine === labelText.endLine ? [ labelText.startColumn, labelText.endColumn - labelText.startColumn ] : undefined;
          addErrorContext(onError, labelText.startLine, labelText.parent.text, undefined, undefined, range);
        }
      }
    }
  }
};

// Collect a table pipe issue. A fix that would put a space right after a list bullet is left out, as it would start a list item.
function pipeIssue(issues, lines, lineNumber, column, detail, fixInfo) {
  const unsafe = fixInfo && (fixInfo.insertText === " ") && fixInfo.editColumn &&
    (/^[>\s]*[-+*]$/).test(lines[lineNumber - 1].slice(0, fixInfo.editColumn - 1));
  issues.push({ lineNumber, detail, "range": [ column, 1 ], "fixInfo": unsafe ? undefined : fixInfo });
}

// The pipes of a row: the column in the line, and the column on screen where wide characters take two cells.
function pipeColumns(lines, row) {
  return filterByTypes(row.children, [ "tableCellDivider" ]).map((pipe) => ({
    "actual": pipe.startColumn,
    "onScreen": stringWidth(lines[row.startLine - 1].slice(0, pipe.startColumn - 1))
  }));
}

// Issues for pipes that do not line up with a pipe of the first row.
function misalignedPipes(lines, rows, detail) {
  const issues = [];
  const headerColumns = pipeColumns(lines, rows[0]).map((column) => column.onScreen);
  for (const row of rows.slice(1)) {
    const open = new Set(headerColumns);
    for (const column of pipeColumns(lines, row)) {
      if ((open.size > 0) && !open.delete(column.onScreen)) {
        pipeIssue(issues, lines, row.startLine, column.actual, detail);
      }
    }
  }
  return issues;
}

const md060 = {
  "names": [ "MD060", "table-column-style" ],
  "description": "Table column style",
  "tags": [ "table" ],
  "tokens": true,
  run(p, onError) {
    const style = String(p.config.style || "any");
    const alignedAllowed = (style === "any") || (style === "aligned");
    const compactAllowed = (style === "any") || (style === "compact");
    const tightAllowed = (style === "any") || (style === "tight");
    const alignedDelimiter = Boolean(p.config.aligned_delimiter);
    const { lines } = p;
    for (const table of p.types([ "table" ])) {
      const rows = filterByTypes(table.children, [ "tableDelimiterRow", "tableRow" ]);
      const ifAligned = alignedAllowed ? misalignedPipes(lines, rows, "Table pipe does not align with header for style \"aligned\"") : [];
      const ifCompact = [];
      const ifTight = [];
      if ((compactAllowed || tightAllowed) && !(alignedAllowed && (ifAligned.length === 0))) {
        if (alignedDelimiter) {
          const issues = misalignedPipes(lines, rows.slice(0, 2), "Table pipe does not align with header for option \"aligned_delimiter\"");
          ifCompact.push(...issues);
          ifTight.push(...issues);
        }
        for (const row of rows) {
          const parts = filterByTypes(row.children, [ "tableCellDivider", "tableContent", "whitespace" ]);
          for (const [ index, part ] of parts.entries()) {
            if (part.type !== "tableCellDivider") {
              continue;
            }
            const { startColumn, startLine } = part;
            const before = parts[index - 1];
            if (before?.type === "whitespace") {
              if (before.text.length !== 1) {
                pipeIssue(ifCompact, lines, startLine, startColumn, "Table pipe has extra space to the left for style \"compact\"",
                  { "editColumn": before.startColumn, "deleteCount": before.text.length - 1 });
              }
              pipeIssue(ifTight, lines, startLine, startColumn, "Table pipe has space to the left for style \"tight\"",
                { "editColumn": before.startColumn, "deleteCount": before.text.length });
            } else if (before) {
              pipeIssue(ifCompact, lines, startLine, startColumn, "Table pipe is missing space to the left for style \"compact\"",
                { "editColumn": before.endColumn, "insertText": " " });
            }
            const after = parts[index + 1];
            if (after?.type === "whitespace") {
              // Space between the last pipe and the end of the row is not checked.
              if (after.endColumn !== row.endColumn) {
                if (after.text.length !== 1) {
                  pipeIssue(ifCompact, lines, startLine, startColumn, "Table pipe has extra space to the right for style \"compact\"",
                    { "editColumn": after.startColumn, "deleteCount": after.text.length - 1 });
                }
                pipeIssue(ifTight, lines, startLine, startColumn, "Table pipe has space to the right for style \"tight\"",
                  { "editColumn": after.startColumn, "deleteCount": after.text.length });
              }
            } else if (after) {
              pipeIssue(ifCompact, lines, startLine, startColumn, "Table pipe is missing space to the right for style \"compact\"",
                { "editColumn": after.startColumn, "insertText": " " });
            }
          }
        }
      }
      // Of the allowed styles, report against the one the table is closest to.
      let issues = ifAligned;
      if (compactAllowed && (!alignedAllowed || (ifCompact.length < issues.length))) {
        issues = ifCompact;
      }
      if (tightAllowed && ((ifTight.length < issues.length) || (!alignedAllowed && !compactAllowed))) {
        issues = ifTight;
      }
      for (const issue of issues) {
        onError(issue);
      }
    }
  }
};

export const rulesD = [ md051, md052, md053, md054, md055, md056, md058, md059, md060 ];
