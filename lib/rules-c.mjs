// Rules MD041 to MD050: first heading, empty links, required headings, proper names, alt text, code and emphasis styles.

import {
  addError, addErrorContext, addErrorDetailIf, escapeForRegExp, filterByPredicate, filterByTypes, frontMatterHasTitle, getDescendantsByType,
  getHeadingLevel, getHeadingText, getHtmlTagInfo, hasOverlap, htmlAttributeRe, isBlankLine, isHtmlFlowComment, nextLinesRe, nonContentTokens,
  normalizeLinkLabelText
} from "./helpers.mjs";
import { parse } from "./parse.mjs";

const headingTypes = [ "atxHeading", "setextHeading" ];
const isOn = (value) => (value === undefined) || Boolean(value);

// The lower case name of the first tag in a raw HTML block, or null.
function firstTagName(token) {
  if (token.type === "htmlFlow") {
    const [ first ] = filterByTypes(token.children, [ "htmlText" ], true);
    const tag = first && getHtmlTagInfo(first);
    if (tag) {
      return tag.name.toLowerCase();
    }
  }
  return null;
}

const md041 = {
  "names": [ "MD041", "first-line-heading", "first-line-h1" ],
  "description": "First line in a file should be a top-level heading",
  "tags": [ "headings" ],
  "tokens": true,
  run(p, onError) {
    const allowPreamble = Boolean(p.config.allow_preamble);
    const level = Number(p.config.level ?? 1);
    if (frontMatterHasTitle(p.frontMatterLines, p.config.front_matter_title)) {
      return;
    }
    let issueLine = 0;
    for (const token of p.tokens) {
      if (nonContentTokens.has(token.type) || isHtmlFlowComment(token)) {
        continue;
      }
      const isHeading = headingTypes.includes(token.type);
      const tagName = isHeading ? null : firstTagName(token);
      if (isHeading) {
        issueLine = getHeadingLevel(token) === level ? 0 : token.startLine;
        break;
      }
      if (tagName && (/^h[1-6]$/).test(tagName)) {
        issueLine = tagName === `h${level}` ? 0 : token.startLine;
        break;
      }
      if (!allowPreamble) {
        issueLine = token.startLine;
        break;
      }
    }
    if (issueLine > 0) {
      addErrorContext(onError, issueLine, p.lines[issueLine - 1]);
    }
  }
};

const md042 = {
  "names": [ "MD042", "no-empty-links" ],
  "description": "No empty links",
  "tags": [ "links" ],
  "tokens": true,
  run(p, onError) {
    const { definitions } = p.references();
    const definedAsHash = (token) => definitions.get(normalizeLinkLabelText(token.text))?.[1] === "#";
    for (const link of p.types([ "link" ])) {
      const [ labelText ] = getDescendantsByType(link, [ "label", "labelText" ]);
      const references = getDescendantsByType(link, [ "reference" ]);
      const [ referenceString ] = getDescendantsByType(references, [ "referenceString" ]);
      const resources = getDescendantsByType(link, [ "resource" ]);
      const [ destination ] = getDescendantsByType(resources, [ "resourceDestination", [ "resourceDestinationLiteral", "resourceDestinationRaw" ], "resourceDestinationString" ]);
      const hasReference = references.length > 0;
      let empty = false;
      if (labelText && ((!hasReference && (resources.length === 0)) || (hasReference && !referenceString))) {
        // A shortcut or collapsed reference: the link text names the definition.
        empty = definedAsHash(labelText);
      } else if (referenceString && !destination) {
        empty = definedAsHash(referenceString);
      } else if (!referenceString && destination) {
        empty = destination.text.trim() === "#";
      } else if (!referenceString && !destination) {
        empty = true;
      }
      if (empty) {
        addErrorContext(onError, link.startLine, link.text, undefined, undefined, [ link.startColumn, link.endColumn - link.startColumn ]);
      }
    }
  }
};

const requiredItemRe = /^(?:[*+?]|\^+|[#%]{1,6}\s+\S.*)$/u;
const levelAndTextRe = /^([#%]{1,6})\s+(\S.*)$/u;
const loopItemRe = /^\^+$/u;
const mayMatchNothingRe = /^(?:\*|\^+)$/u;
const loopLimit = 1000;

// Whether a heading, written as hashes and text, is the required one. A required item that starts with "%" holds a pattern.
function isRequiredHeading(actual, expected, matchCase) {
  if (expected.startsWith("%")) {
    const [ , actualLevel, actualText ] = levelAndTextRe.exec(actual) || [];
    const [ , expectedLevel, expectedPattern ] = levelAndTextRe.exec(expected) || [];
    return (actualLevel.length === expectedLevel.length) && new RegExp(expectedPattern, `${matchCase ? "" : "i"}u`).test(actualText);
  }
  return matchCase ? actual === expected : actual.toLowerCase() === expected.toLowerCase();
}

const md043 = {
  "names": [ "MD043", "required-headings" ],
  "description": "Required heading structure",
  "tags": [ "headings" ],
  "tokens": true,
  run(p, onError) {
    if (!p.config.headings) {
      return;
    }
    const required = p.config.headings.map((item) => (requiredItemRe.test(item) ? item : "[Invalid syntax]"));
    const matchCase = Boolean(p.config.match_case);
    let position = 0;
    let loopsLeft = loopLimit;
    let anyHeadingAllowed = false;
    let reported = false;
    const nextItem = (skipLoopItems) => {
      let item = null;
      do {
        item = required[position++] || "[No heading]";
      } while (skipLoopItems && loopItemRe.test(item));
      return item;
    };
    for (const heading of p.types(headingTypes)) {
      const actual = `${"".padEnd(getHeadingLevel(heading), "#")} ${getHeadingText(heading)}`;
      let expected = nextItem(false);
      if (expected.startsWith("^")) {
        // A loop item: go on with what follows it when that matches, otherwise go back to the same item earlier in the list.
        const after = position;
        const following = nextItem(true);
        if (isRequiredHeading(actual, following, matchCase)) {
          expected = following;
        } else {
          loopsLeft--;
          let back = after - 2;
          while ((back >= 0) && (required[back] !== expected)) {
            back--;
          }
          if (back >= 0) {
            position = back + 1;
            expected = nextItem(false);
          } else {
            expected = following;
          }
        }
      }
      if (loopsLeft < 0) {
        addError(onError, heading.startLine, "Too many loops", `Limit: ${loopLimit}`);
        reported = true;
        break;
      } else if (expected === "*") {
        if (!isRequiredHeading(actual, nextItem(true), matchCase)) {
          anyHeadingAllowed = true;
          position--;
        }
      } else if (expected === "+") {
        anyHeadingAllowed = true;
      } else if (expected === "?") {
        // Any one heading.
      } else if (isRequiredHeading(actual, expected, matchCase)) {
        anyHeadingAllowed = false;
      } else if (anyHeadingAllowed) {
        position--;
      } else {
        addErrorDetailIf(onError, heading.startLine, expected, actual);
        reported = true;
        break;
      }
    }
    const missing = required.slice(position).filter((item) => !mayMatchNothingRe.test(item));
    if (!reported && (missing.length > 0)) {
      addErrorDetailIf(onError, p.lines.length, missing[0], "[End of file]");
    }
  }
};

const md044 = {
  "names": [ "MD044", "proper-names" ],
  "description": "Proper names should have the correct capitalization",
  "tags": [ "spelling" ],
  "tokens": true,
  run(p, onError) {
    const names = Array.isArray(p.config.names) ? p.config.names : [];
    // Longest names first, so a short name does not claim part of a longer one.
    names.sort((a, b) => (b.length - a.length) || a.localeCompare(b));
    if (names.length === 0) {
      return;
    }
    const scanned = new Set([ "data" ]);
    if (isOn(p.config.code_blocks)) {
      scanned.add("codeFlowValue").add("codeTextData");
    }
    if (isOn(p.config.html_elements)) {
      scanned.add("htmlFlowData").add("htmlTextData");
    }
    const passedOver = new Set([ "codeFencedFence", "definition", "reference", "resource" ]);
    const textTokens = filterByPredicate(
      p.tokens,
      (token) => scanned.has(token.type),
      (token) => token.children.filter((child) => !passedOver.has(child.type))
    );
    const claimed = [];
    const linksFound = new Set();
    for (const name of names) {
      const before = (/^\W/).test(name) ? "" : "\\b_*";
      const after = (/\W$/).test(name) ? "" : "_*\\b";
      const nameRe = new RegExp(`(${before})(${escapeForRegExp(name)})${after}`, "gi");
      for (const token of textTokens) {
        let match = null;
        while ((match = nameRe.exec(token.text)) !== null) {
          const found = match[2];
          const column = token.startColumn + match.index + match[1].length;
          const range = { "startLine": token.startLine, "startColumn": column, "endLine": token.startLine, "endColumn": column + found.length - 1 };
          if (!names.includes(found) && !claimed.some((other) => hasOverlap(other, range))) {
            // A name inside a web address is left alone. The addresses of a token are looked up once.
            let links = [];
            if (!linksFound.has(token)) {
              links = filterByTypes(parse(token.text), [ "literalAutolink" ]).map((link) => ({
                "startLine": token.startLine,
                "startColumn": token.startColumn + link.startColumn - 1,
                "endLine": token.startLine,
                "endColumn": token.endColumn + link.endColumn - 1
              }));
              claimed.push(...links);
              linksFound.add(token);
            }
            if (!links.some((link) => hasOverlap(link, range))) {
              addErrorDetailIf(onError, token.startLine, name, found, undefined, undefined, [ column, found.length ], {
                "editColumn": column,
                "deleteCount": found.length,
                "insertText": name
              });
            }
          }
          claimed.push(range);
        }
      }
    }
  }
};

const altRe = htmlAttributeRe("alt");
const ariaHiddenRe = htmlAttributeRe("aria-hidden");

const md045 = {
  "names": [ "MD045", "no-alt-text" ],
  "description": "Images should have alternate text (alt text)",
  "tags": [ "accessibility", "images" ],
  "tokens": true,
  run(p, onError) {
    for (const image of p.types([ "image" ])) {
      if (getDescendantsByType(image, [ "label", "labelText" ]).some((labelText) => labelText.text.length === 0)) {
        const range = image.startLine === image.endLine ? [ image.startColumn, image.endColumn - image.startColumn ] : undefined;
        addError(onError, image.startLine, undefined, undefined, range);
      }
    }
    for (const html of p.types([ "htmlText" ], true)) {
      const tag = getHtmlTagInfo(html);
      if (tag && !tag.close && (tag.name.toLowerCase() === "img") && !altRe.test(html.text) &&
        (ariaHiddenRe.exec(html.text)?.[1].toLowerCase() !== "true")) {
        addError(onError, html.startLine, undefined, undefined, [ html.startColumn, html.text.replace(nextLinesRe, "").length ]);
      }
    }
  }
};

const md046 = {
  "names": [ "MD046", "code-block-style" ],
  "description": "Code block style",
  "tags": [ "code" ],
  "tokens": true,
  run(p, onError) {
    let expected = String(p.config.style || "consistent");
    for (const block of p.types([ "codeFenced", "codeIndented" ])) {
      const actual = block.type === "codeFenced" ? "fenced" : "indented";
      if (expected === "consistent") {
        expected = actual;
      }
      addErrorDetailIf(onError, block.startLine, expected, actual);
    }
  }
};

const md047 = {
  "names": [ "MD047", "single-trailing-newline" ],
  "description": "Files should end with a single newline character",
  "tags": [ "blank_lines" ],
  "tokens": false,
  run(p, onError) {
    const lineNumber = p.lines.length;
    const lastLine = p.lines[lineNumber - 1];
    if (!isBlankLine(lastLine)) {
      addError(onError, lineNumber, undefined, undefined, [ lastLine.length, 1 ], { "insertText": "\n", "editColumn": lastLine.length + 1 });
    }
  }
};

const md048 = {
  "names": [ "MD048", "code-fence-style" ],
  "description": "Code fence style",
  "tags": [ "code" ],
  "tokens": true,
  run(p, onError) {
    let expected = String(p.config.style || "consistent");
    for (const block of p.types([ "codeFenced" ])) {
      const sequence = getDescendantsByType(block, [ "codeFencedFence", "codeFencedFenceSequence" ])[0];
      const actual = sequence.text[0] === "~" ? "tilde" : "backtick";
      if (expected === "consistent") {
        expected = actual;
      }
      addErrorDetailIf(onError, sequence.startLine, expected, actual);
    }
  }
};

const wordCharacterRe = /^\w$/;

// Shared by the emphasis and strong style rules. `markers` are the asterisk and underscore forms to write.
function checkEmphasisStyle(p, onError, type, sequenceType, markers) {
  let style = p.config.style || "consistent";
  const found = filterByPredicate(p.tokens, (token) => token.type === type, (token) => (token.type === "htmlFlow" ? [] : token.children));
  for (const token of found) {
    const sequences = getDescendantsByType(token, [ sequenceType ]);
    const opening = sequences[0];
    const closing = sequences.at(-1);
    if (!opening || !closing) {
      continue;
    }
    const actual = opening.text[0] === "*" ? "asterisk" : "underscore";
    if (style === "consistent") {
      style = actual;
    }
    if (style === actual) {
      continue;
    }
    // Underscores do not work inside a word, so asterisks next to a word character stay.
    const insideWord = (style === "underscore") && (
      wordCharacterRe.test(p.lines[opening.startLine - 1][opening.startColumn - 2]) ||
      wordCharacterRe.test(p.lines[closing.endLine - 1][closing.endColumn - 1]));
    if (!insideWord) {
      for (const sequence of [ opening, closing ]) {
        addError(onError, sequence.startLine, `Expected: ${style}; Actual: ${actual}`, undefined, [ sequence.startColumn, sequence.text.length ], {
          "editColumn": sequence.startColumn,
          "deleteCount": sequence.text.length,
          "insertText": style === "asterisk" ? markers[0] : markers[1]
        });
      }
    }
  }
}

const md049 = {
  "names": [ "MD049", "emphasis-style" ],
  "description": "Emphasis style",
  "tags": [ "emphasis" ],
  "tokens": true,
  run(p, onError) {
    checkEmphasisStyle(p, onError, "emphasis", "emphasisSequence", [ "*", "_" ]);
  }
};

const md050 = {
  "names": [ "MD050", "strong-style" ],
  "description": "Strong style",
  "tags": [ "emphasis" ],
  "tokens": true,
  run(p, onError) {
    checkEmphasisStyle(p, onError, "strong", "strongSequence", [ "**", "__" ]);
  }
};

export const rulesC = [ md041, md042, md043, md044, md045, md046, md047, md048, md049, md050 ];
