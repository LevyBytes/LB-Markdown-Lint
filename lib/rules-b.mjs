// Rules MD024 to MD040: headings, block quotes, lists, fences, inline HTML, bare links, emphasis, code spans.

import {
  addError, addErrorContext, addErrorDetailIf, allPunctuation, allPunctuationNoQuestion, endOfLineGemojiCodeRe, endOfLineHtmlEntityRe,
  escapeForRegExp, filterByPredicate, frontMatterHasTitle, getBlockQuotePrefixText, getDescendantsByType, getHeadingLevel, getHeadingText,
  getHtmlTagInfo, getParentOfType, isBlankLine, isDocfxTab, isHtmlFlowComment, nextLinesRe, nonContentTokens
} from "./helpers.mjs";

const headingTypes = [ "atxHeading", "setextHeading" ];
const listTypes = [ "listOrdered", "listUnordered" ];
const isList = (token) => (token.type === "listOrdered") || (token.type === "listUnordered");
const isOn = (value) => (value === undefined) || Boolean(value);

// The tokens next to a token: its parent's children, or the top level of the document.
const siblingsOf = (p, token) => token.parent?.children || p.tokens;

const md024 = {
  "names": [ "MD024", "no-duplicate-heading" ],
  "description": "Multiple headings with the same content",
  "tags": [ "headings" ],
  "tokens": true,
  run(p, onError) {
    const siblingsOnly = Boolean(p.config.siblings_only);
    const seenAtLevel = [ null, [] ];
    let level = 1;
    let seen = seenAtLevel[level];
    for (const heading of p.types(headingTypes)) {
      const text = getHeadingText(heading);
      if (siblingsOnly) {
        // Going down a level starts a fresh list; coming back up forgets the deeper ones.
        const next = getHeadingLevel(heading);
        while (level < next) {
          seenAtLevel[++level] = [];
        }
        while (level > next) {
          seenAtLevel[level--] = [];
        }
        seen = seenAtLevel[next];
      }
      if (seen.includes(text)) {
        addErrorContext(onError, heading.startLine, text.trim());
      } else {
        seen.push(text);
      }
    }
  }
};

const md025 = {
  "names": [ "MD025", "single-title", "single-h1" ],
  "description": "Multiple top-level headings in the same document",
  "tags": [ "headings" ],
  "tokens": true,
  run(p, onError) {
    const level = Number(p.config.level ?? 1);
    const titles = p.types(headingTypes).filter((heading) => (getHeadingLevel(heading) === level) && !isDocfxTab(heading));
    if (titles.length === 0) {
      return;
    }
    const titleInFrontMatter = frontMatterHasTitle(p.frontMatterLines, p.config.front_matter_title);
    // Without a front matter title, the first title counts only when nothing but comments comes before it.
    const startsWithTitle = titleInFrontMatter ||
      p.tokens.slice(0, p.tokens.indexOf(titles[0])).every((token) => nonContentTokens.has(token.type) || isHtmlFlowComment(token));
    if (startsWithTitle) {
      for (const heading of titles.slice(titleInFrontMatter ? 0 : 1)) {
        addErrorContext(onError, heading.startLine, getHeadingText(heading));
      }
    }
  }
};

const md026 = {
  "names": [ "MD026", "no-trailing-punctuation" ],
  "description": "Trailing punctuation in heading",
  "tags": [ "headings" ],
  "tokens": true,
  run(p, onError) {
    const punctuation = String(p.config.punctuation === undefined ? allPunctuationNoQuestion : p.config.punctuation);
    const trailingRe = new RegExp(`\\s*[${escapeForRegExp(punctuation)}]+$`);
    for (const heading of p.types([ "atxHeadingText", "setextHeadingText" ])) {
      const match = trailingRe.exec(heading.text);
      if (match && !endOfLineHtmlEntityRe.test(heading.text) && !endOfLineGemojiCodeRe.test(heading.text)) {
        const length = match[0].length;
        const column = heading.endColumn - length;
        addError(onError, heading.endLine, `Punctuation: '${match[0]}'`, undefined, [ column, length ], { "editColumn": column, "deleteCount": length });
      }
    }
  }
};

const md027 = {
  "names": [ "MD027", "no-multiple-space-blockquote" ],
  "description": "Multiple spaces after blockquote symbol",
  "tags": [ "blockquote", "whitespace", "indentation" ],
  "tokens": true,
  run(p, onError) {
    const includeListItems = isOn(p.config.list_items);
    for (const prefix of p.types([ "linePrefix" ])) {
      if (prefix.parent?.type === "codeIndented") {
        continue;
      }
      const siblings = siblingsOf(p, prefix);
      const index = siblings.indexOf(prefix);
      if ((siblings[index - 1]?.type === "blockQuotePrefix") &&
        (includeListItems || (!listTypes.includes(siblings[index + 1]?.type) && !getParentOfType(prefix, listTypes)))) {
        const length = prefix.text.length;
        addErrorContext(onError, prefix.startLine, p.lines[prefix.startLine - 1], undefined, undefined, [ prefix.startColumn, length ], {
          "editColumn": prefix.startColumn,
          "deleteCount": length
        });
      }
    }
  }
};

const md028 = {
  "names": [ "MD028", "no-blanks-blockquote" ],
  "description": "Blank line inside blockquote",
  "tags": [ "blockquote", "whitespace" ],
  "tokens": true,
  run(p, onError) {
    const passedOver = new Set([ "lineEnding", "listItemIndent", "linePrefix" ]);
    for (const quote of p.types([ "blockQuote" ])) {
      // Blank lines between this block quote and the next one.
      const blankLines = [];
      const siblings = siblingsOf(p, quote);
      for (let index = siblings.indexOf(quote) + 1; index < siblings.length; index++) {
        const { startLine, type } = siblings[index];
        if (type === "lineEndingBlank") {
          blankLines.push(startLine);
        } else if (!passedOver.has(type)) {
          if (type === "blockQuote") {
            for (const lineNumber of blankLines) {
              addError(onError, lineNumber);
            }
          }
          break;
        }
      }
    }
  }
};

const orderedStyleExamples = { "one": "1/1/1", "ordered": "1/2/3", "zero": "0/0/0" };

function orderedValue(prefix) {
  const { startColumn, endColumn, text } = getDescendantsByType(prefix, [ "listItemValue" ])[0];
  return { startColumn, endColumn, text, "number": Number(text) };
}

const md029 = {
  "names": [ "MD029", "ol-prefix" ],
  "description": "Ordered list item prefix",
  "tags": [ "ol" ],
  "tokens": true,
  run(p, onError) {
    const style = String(p.config.style);
    for (const list of p.types([ "listOrdered" ])) {
      const prefixes = getDescendantsByType(list, [ "listItemPrefix" ]);
      let expected = 1;
      let counting = false;
      let rightAligned = false;
      let zeroPadded = false;
      if (prefixes.length > 0) {
        rightAligned = prefixes.every((prefix) => prefix.endColumn === prefixes[0].endColumn);
        if (prefixes.length > 1) {
          // The first two numbers tell whether the list counts up, and whether it starts at 0.
          const first = orderedValue(prefixes[0]);
          const second = orderedValue(prefixes[1]);
          if ((second.number !== 1) || (first.number === 0)) {
            counting = true;
            if (first.number === 0) {
              expected = 0;
            }
          }
          zeroPadded = first.text.startsWith("0");
        }
      }
      const listStyle = Object.hasOwn(orderedStyleExamples, style) ? style : (counting ? "ordered" : "one");
      if (listStyle === "zero") {
        expected = 0;
      } else if (listStyle === "one") {
        expected = 1;
      }
      for (const prefix of prefixes) {
        const value = orderedValue(prefix);
        const length = value.endColumn - value.startColumn;
        const text = expected.toString();
        addErrorDetailIf(onError, prefix.startLine, expected, value.number, `Style: ${orderedStyleExamples[listStyle]}`, undefined,
          [ prefix.startColumn, prefix.endColumn - prefix.startColumn ], {
            "editColumn": value.startColumn,
            "deleteCount": length,
            "insertText": rightAligned ? text.padStart(length, zeroPadded ? "0" : " ") : text
          });
        if (listStyle === "ordered") {
          expected++;
        }
      }
    }
  }
};

const md030 = {
  "names": [ "MD030", "list-marker-space" ],
  "description": "Spaces after list markers",
  "tags": [ "ol", "ul", "whitespace" ],
  "tokens": true,
  run(p, onError) {
    const wanted = {
      "listUnordered": [ Number(p.config.ul_single ?? 1), Number(p.config.ul_multi ?? 1) ],
      "listOrdered": [ Number(p.config.ol_single ?? 1), Number(p.config.ol_multi ?? 1) ]
    };
    for (const list of p.types(listTypes)) {
      const prefixes = list.children.filter((child) => child.type === "listItemPrefix");
      // A list where every item is one line long uses the "single" setting.
      const allSingleLine = (list.endLine - list.startLine + 1) === prefixes.length;
      const expected = wanted[list.type][allSingleLine ? 0 : 1];
      for (const prefix of prefixes) {
        const range = [ prefix.startColumn, prefix.endColumn - prefix.startColumn ];
        for (const space of prefix.children.filter((child) => child.type === "listItemPrefixWhitespace")) {
          const actual = space.endColumn - space.startColumn;
          addErrorDetailIf(onError, space.startLine, expected, actual, undefined, undefined, range, {
            "editColumn": space.startColumn,
            "deleteCount": actual,
            "insertText": "".padEnd(expected)
          });
        }
      }
    }
  }
};

// Report a fence line that has no blank line above (`above` true) or below it.
function fenceNeedsBlank(onError, lines, lineNumber, above) {
  const line = lines[lineNumber - 1];
  const beforeFence = (/^(.*?)[`~]/).exec(line)?.[1];
  // The new blank line keeps the block quote markers that stand before the fence.
  const fixInfo = beforeFence === undefined ? undefined : {
    "lineNumber": lineNumber + (above ? 0 : 1),
    "insertText": `${beforeFence.replace(/[^>]/g, " ").trim()}\n`
  };
  addErrorContext(onError, lineNumber, line.trim(), undefined, undefined, undefined, fixInfo);
}

const md031 = {
  "names": [ "MD031", "blanks-around-fences" ],
  "description": "Fenced code blocks should be surrounded by blank lines",
  "tags": [ "code", "blank_lines" ],
  "tokens": true,
  run(p, onError) {
    const includeListItems = isOn(p.config.list_items);
    const { lines } = p;
    for (const block of p.types([ "codeFenced" ])) {
      if (includeListItems || !getParentOfType(block, listTypes)) {
        if (!isBlankLine(lines[block.startLine - 2])) {
          fenceNeedsBlank(onError, lines, block.startLine, true);
        }
        if (!isBlankLine(lines[block.endLine]) && !isBlankLine(lines[block.endLine - 1])) {
          fenceNeedsBlank(onError, lines, block.endLine, false);
        }
      }
    }
  }
};

const md032 = {
  "names": [ "MD032", "blanks-around-lists" ],
  "description": "Lists should be surrounded by blank lines",
  "tags": [ "bullet", "ul", "ol", "blank_lines" ],
  "tokens": true,
  run(p, onError) {
    const { lines } = p;
    const prefixes = p.types([ "blockQuotePrefix", "linePrefix" ]);
    // Lists that are not inside another list or inside raw HTML.
    const outerLists = filterByPredicate(p.tokens, isList, (token) => ((isList(token) || (token.type === "htmlFlow")) ? [] : token.children));
    for (const list of outerLists) {
      const firstLine = list.startLine;
      if (!isBlankLine(lines[firstLine - 2])) {
        addErrorContext(onError, firstLine, lines[firstLine - 1].trim(), undefined, undefined, undefined, {
          "insertText": getBlockQuotePrefixText(prefixes, firstLine)
        });
      }
      // The list ends at its last token that has content, not at trailing line endings or prefixes.
      const withContent = filterByPredicate(
        list.children,
        (token) => !nonContentTokens.has(token.type),
        (token) => (nonContentTokens.has(token.type) ? [] : token.children)
      );
      const lastLine = (withContent.length > 0 ? withContent.at(-1) : list).endLine;
      if (!isBlankLine(lines[lastLine])) {
        addErrorContext(onError, lastLine, lines[lastLine - 1].trim(), undefined, undefined, undefined, {
          "lineNumber": lastLine + 1,
          "insertText": getBlockQuotePrefixText(prefixes, lastLine)
        });
      }
    }
  }
};

const lowerCaseList = (value) => (Array.isArray(value) ? value.map((item) => String(item).toLowerCase()) : []);

// The elements MD033 allows when the configuration sets no allowed_elements: GitHub's collapsed sections.
// markdownlint 0.42.2 allows none; an allowed_elements list in a configuration replaces this one, as it does there.
const defaultAllowedElements = [ "details", "summary" ];

const md033 = {
  "names": [ "MD033", "no-inline-html" ],
  "description": "Inline HTML",
  "tags": [ "html" ],
  "tokens": true,
  run(p, onError) {
    const allowedElements = (p.config.allowed_elements === undefined) ? defaultAllowedElements : p.config.allowed_elements;
    const allowed = lowerCaseList(allowedElements);
    const allowedInTables = lowerCaseList(p.config.table_allowed_elements || allowedElements);
    for (const html of p.types([ "htmlText" ], true)) {
      const tag = getHtmlTagInfo(html);
      if (!tag || tag.close) {
        continue;
      }
      const name = tag.name.toLowerCase();
      const isAllowed = getParentOfType(html, [ "table" ]) ? allowedInTables.includes(name) : allowed.includes(name);
      if (!isAllowed) {
        addError(onError, html.startLine, `Element: ${tag.name}`, undefined, [ html.startColumn, html.text.replace(nextLinesRe, "").length ]);
      }
    }
  }
};

// The children of a token without HTML elements: an opening tag, its matching closing tag and all between are left out.
function withoutHtmlElements(token) {
  const { children } = token;
  const kept = [];
  for (let index = 0; index < children.length; index++) {
    const opening = getHtmlTagInfo(children[index]);
    if (!opening || opening.close) {
      kept.push(children[index]);
      continue;
    }
    let depth = 1;
    for (let after = index + 1; after < children.length; after++) {
      const other = getHtmlTagInfo(children[after]);
      if (other && (other.name === opening.name)) {
        depth += other.close ? -1 : 1;
        if (depth === 0) {
          index = after;
          break;
        }
      }
    }
  }
  return kept;
}

const md034 = {
  "names": [ "MD034", "no-bare-urls" ],
  "description": "Bare URL used",
  "tags": [ "links", "url" ],
  "tokens": true,
  run(p, onError) {
    const isBare = (token) => {
      if ((token.type !== "literalAutolink") || token.inHtmlFlow) {
        return false;
      }
      // A link that stands between "<" and ">" text is taken as bracketed already.
      const siblings = token.parent?.children;
      const index = siblings?.indexOf(token);
      const before = siblings?.at(index - 1);
      const after = siblings?.at(index + 1);
      return !(before && after && (before.type === "data") && (after.type === "data") && before.text.endsWith("<") && after.text.startsWith(">"));
    };
    for (const link of filterByPredicate(p.tokens, isBare, withoutHtmlElements)) {
      const range = [ link.startColumn, link.endColumn - link.startColumn ];
      addErrorContext(onError, link.startLine, link.text, undefined, undefined, range, {
        "editColumn": range[0],
        "deleteCount": range[1],
        "insertText": `<${link.text}>`
      });
    }
  }
};

const md035 = {
  "names": [ "MD035", "hr-style" ],
  "description": "Horizontal rule style",
  "tags": [ "hr" ],
  "tokens": true,
  run(p, onError) {
    let style = String(p.config.style || "consistent").trim();
    for (const rule of p.types([ "thematicBreak" ])) {
      if (style === "consistent") {
        style = rule.text;
      }
      addErrorDetailIf(onError, rule.startLine, style, rule.text);
    }
  }
};

const md036 = {
  "names": [ "MD036", "no-emphasis-as-heading" ],
  "description": "Emphasis used instead of a heading",
  "tags": [ "headings", "emphasis" ],
  "tokens": true,
  run(p, onError) {
    const punctuation = String(p.config.punctuation === undefined ? allPunctuation : p.config.punctuation);
    const endsWithPunctuationRe = new RegExp(`[${punctuation}]$`);
    const counts = (child) => !((child.type === "htmlText") || ((child.type === "data") && (child.text.trim().length === 0)));
    // Paragraphs at the top level, or directly inside top level raw HTML, that hold one thing only.
    const paragraphs = p.types([ "paragraph" ], true).filter((paragraph) => {
      const outer = paragraph.parent?.parent;
      return (paragraph.parent?.type === "content") && (!outer || ((outer.type === "htmlFlow") && !outer.parent)) &&
        (paragraph.children.filter(counts).length === 1);
    });
    for (const path of [ [ "emphasis", "emphasisText" ], [ "strong", "strongText" ] ]) {
      for (const text of getDescendantsByType(paragraphs, path)) {
        if ((text.children.length === 1) && (text.children[0].type === "data") && !endsWithPunctuationRe.test(text.text)) {
          addErrorContext(onError, text.startLine, text.text);
        }
      }
    }
  }
};

const md037 = {
  "names": [ "MD037", "no-space-in-emphasis" ],
  "description": "Spaces inside emphasis markers",
  "tags": [ "whitespace", "emphasis" ],
  "tokens": true,
  run(p, onError) {
    const { lines } = p;
    const markers = [ "_", "__", "___", "*", "**", "***" ];
    // Emphasis markers that did not become emphasis are left as plain text; pairs of them point at stray spaces.
    for (const parent of filterByPredicate(p.tokens, (token) => token.children.some((child) => child.type === "data"))) {
      const leftover = new Map(markers.map((marker) => [ marker, [] ]));
      for (const child of parent.children) {
        if ((child.type === "data") && leftover.has(child.text) && !child.inHtmlFlow) {
          leftover.get(child.text).push(child);
        }
      }
      for (const [ marker, found ] of leftover) {
        for (let index = 0; index + 1 < found.length; index += 2) {
          const opening = found[index];
          const afterOpening = (/^\s+\S/).exec(lines[opening.startLine - 1].slice(opening.endColumn - 1));
          if (afterOpening) {
            const count = afterOpening[0].length - 1;
            addError(onError, opening.startLine, undefined, `${marker}${afterOpening[0]}`, [ opening.endColumn, count ], {
              "editColumn": opening.endColumn,
              "deleteCount": count
            });
          }
          const closing = found[index + 1];
          const beforeClosing = (/\S\s+$/).exec(lines[closing.startLine - 1].slice(0, closing.startColumn - 1));
          if (beforeClosing) {
            const count = beforeClosing[0].length - 1;
            const column = closing.startColumn - count;
            addError(onError, closing.startLine, undefined, `${beforeClosing[0]}${marker}`, [ column, count ], {
              "editColumn": column,
              "deleteCount": count
            });
          }
        }
      }
    }
  }
};

const md038 = {
  "names": [ "MD038", "no-space-in-code" ],
  "description": "Spaces inside code span elements",
  "tags": [ "whitespace", "code" ],
  "tokens": true,
  run(p, onError) {
    for (const codeText of p.types([ "codeText" ])) {
      const datas = getDescendantsByType(codeText, [ "codeTextData" ]);
      if (datas.length === 0) {
        continue;
      }
      const paddings = getDescendantsByType(codeText, [ "codeTextPadding" ]);
      const firstPadding = paddings[0];
      const lastPadding = paddings.at(-1);
      const firstData = datas[0];
      const lastData = datas.at(-1);
      // One space next to a backtick inside the span is needed, so it is not counted.
      const leading = (/^(\s+)(\S)/).exec(firstData.text) || [ null, "", "" ];
      const leadingBacktick = leading[2] === "`";
      const leadingCount = leading[1].length - ((leadingBacktick && !firstPadding) ? 1 : 0);
      const trailing = (/(\S)(\s+)$/).exec(lastData.text) || [ null, "", "" ];
      const trailingBacktick = trailing[1] === "`";
      const trailingCount = trailing[2].length - ((trailingBacktick && !lastPadding) ? 1 : 0);
      const dropPadding = (leadingCount > 0) && (trailingCount > 0) && firstPadding && lastPadding && !leadingBacktick && !trailingBacktick;
      if (leadingCount > 0) {
        const column = (dropPadding ? firstPadding : firstData).startColumn;
        const length = leadingCount + (dropPadding ? firstPadding.text.length : 0);
        addErrorContext(onError, firstData.startLine, codeText.text, true, false, [ column, length ], { "editColumn": column, "deleteCount": length });
      }
      if (trailingCount > 0) {
        const length = trailingCount + (dropPadding ? lastPadding.text.length : 0);
        const column = (dropPadding ? lastPadding : lastData).endColumn - length;
        addErrorContext(onError, lastData.endLine, codeText.text, false, true, [ column, length ], { "editColumn": column, "deleteCount": length });
      }
    }
  }
};

// Report blank space at the start or the end of a link's text.
function labelSpace(onError, label, labelText, atStart) {
  const match = (atStart ? /^[\t\f ]+/ : /[\t\f ]+$/).exec(labelText.text);
  // Without spaces or tabs on that line, the blank space is a line break and the issue is on the line after or before it.
  const range = match ? [ atStart ? labelText.startColumn : labelText.endColumn - match[0].length, match[0].length ] : undefined;
  const lineNumber = atStart ? labelText.startLine + (match ? 0 : 1) : labelText.endLine - (match ? 0 : 1);
  addErrorContext(onError, lineNumber, label.text.replace(/\s+/g, " "), atStart, !atStart, range,
    range ? { "editColumn": range[0], "deleteCount": range[1] } : undefined);
}

const md039 = {
  "names": [ "MD039", "no-space-in-links" ],
  "description": "Spaces inside link text",
  "tags": [ "whitespace", "links" ],
  "tokens": true,
  run(p, onError) {
    for (const label of p.types([ "label" ])) {
      if (label.parent?.type !== "link") {
        continue;
      }
      for (const labelText of label.children.filter((child) => child.type === "labelText")) {
        if (labelText.text.trimStart().length !== labelText.text.length) {
          labelSpace(onError, label, labelText, true);
        }
        if (labelText.text.trimEnd().length !== labelText.text.length) {
          labelSpace(onError, label, labelText, false);
        }
      }
    }
  }
};

const md040 = {
  "names": [ "MD040", "fenced-code-language" ],
  "description": "Fenced code blocks should have a language specified",
  "tags": [ "code", "language" ],
  "tokens": true,
  run(p, onError) {
    const allowed = Array.isArray(p.config.allowed_languages) ? p.config.allowed_languages : [];
    const languageOnly = Boolean(p.config.language_only);
    for (const block of p.types([ "codeFenced" ])) {
      const fence = getDescendantsByType(block, [ "codeFencedFence" ])[0];
      const language = getDescendantsByType(fence, [ "codeFencedFenceInfo" ])[0]?.text;
      if (!language) {
        addErrorContext(onError, fence.startLine, fence.text);
      } else if ((allowed.length > 0) && !allowed.includes(language)) {
        addError(onError, fence.startLine, `"${language}" is not allowed`);
      }
      if (languageOnly && (getDescendantsByType(fence, [ "codeFencedFenceMeta" ]).length > 0)) {
        addError(onError, fence.startLine, `Info string contains more than language: "${fence.text}"`);
      }
    }
  }
};

export const rulesB = [ md024, md025, md026, md027, md028, md029, md030, md031, md032, md033, md034, md035, md036, md037, md038, md039, md040 ];
