// Helper functions shared by the rules: walking tokens, reading headings and links, reporting issues.

import { isHtmlFlowComment } from "./parse.mjs";

export { isHtmlFlowComment };
export const newlineRe = /\r\n?|\n/g;
export const nextLinesRe = /[\r\n][\s\S]*$/;
export const allPunctuation = ".,;:!?。，；：！？";
export const allPunctuationNoQuestion = allPunctuation.replace(/[?？]/gu, "");
export const endOfLineHtmlEntityRe = /&(?:#\d+|#[xX][\da-fA-F]+|[a-zA-Z]{2,31}|blk\d{2}|emsp1[34]|frac\d{2}|sup\d|there4);$/;
export const endOfLineGemojiCodeRe =
  /:(?:[abmovx]|[-+]1|100|1234|(?:1st|2nd|3rd)_place_medal|8ball|clock\d{1,4}|e-mail|non-potable_water|o2|t-rex|u5272|u5408|u55b6|u6307|u6708|u6709|u6e80|u7121|u7533|u7981|u7a7a|[a-z]{2,15}2?|[a-z]{1,14}(?:_[a-z\d]{1,16})+):$/;

// Token types that carry no content of their own.
export const nonContentTokens = new Set([
  "blockQuoteMarker", "blockQuotePrefix", "blockQuotePrefixWhitespace", "gfmFootnoteDefinitionIndent", "lineEnding", "lineEndingBlank",
  "linePrefix", "listItemIndent", "undefinedReference", "undefinedReferenceCollapsed", "undefinedReferenceFull", "undefinedReferenceShortcut"
]);

// Tokens in document order for which `allowed` is true. `childrenOf` may replace the children that are walked.
export function filterByPredicate(tokens, allowed, childrenOf) {
  const result = [];
  const walk = (list) => {
    for (const token of list) {
      if (allowed(token)) {
        result.push(token);
      }
      if (token.children.length > 0) {
        walk(childrenOf ? childrenOf(token) : token.children);
      }
    }
  };
  walk(tokens);
  return result;
}

// Tokens of the given types in document order. Tokens inside raw HTML blocks are left out unless `htmlFlow` is true.
export function filterByTypes(tokens, types, htmlFlow) {
  const allowed = (token) => types.includes(token.type) && (htmlFlow || !token.inHtmlFlow);
  return tokens.everyToken ? tokens.everyToken.filter(allowed) : filterByPredicate(tokens, allowed);
}

// Follow a path of child types down from a token or a list of tokens. A path step may be a list of types.
export function getDescendantsByType(parent, typePath) {
  let tokens = Array.isArray(parent) ? parent : [ parent ];
  for (const step of typePath) {
    const matches = Array.isArray(step) ? (token) => step.includes(token.type) : (token) => token.type === step;
    tokens = tokens.flatMap((token) => token.children.filter(matches));
  }
  return tokens;
}

export function getParentOfType(token, types) {
  let current = token.parent;
  while (current && !types.includes(current.type)) {
    current = current.parent;
  }
  return current;
}

export function addRangeToSet(set, start, end) {
  for (let value = start; value <= end; value++) {
    set.add(value);
  }
}

export function getHeadingLevel(heading) {
  const { text } = heading.children.find((child) => (child.type === "atxHeadingSequence") || (child.type === "setextHeadingLine"));
  if (text[0] === "#") {
    return Math.min(text.length, 6);
  }
  return text[0] === "-" ? 2 : 1;
}

export function getHeadingStyle(heading) {
  if (heading.type === "setextHeading") {
    return "setext";
  }
  return heading.children.filter((child) => child.type === "atxHeadingSequence").length === 1 ? "atx" : "atx_closed";
}

export function getHeadingText(heading) {
  return getDescendantsByType(heading, [ [ "atxHeadingText", "setextHeadingText" ] ])
    .flatMap((text) => text.children.filter((child) => child.type !== "htmlText"))
    .map((child) => child.text)
    .join("")
    .replace(newlineRe, " ")
    .trim();
}

// The tag name of inline HTML and whether it is a closing tag, or null.
export function getHtmlTagInfo(token) {
  if (token.type === "htmlText") {
    const match = (/^<([^!>][^/\s>]*)/).exec(token.text);
    if (match) {
      const close = match[1].startsWith("/");
      return { close, "name": close ? match[1].slice(1) : match[1] };
    }
  }
  return null;
}

// Whether a heading is a tab marker of the DocFX documentation tool, a link to "#tab/...".
export function isDocfxTab(heading) {
  if (heading?.type === "atxHeading") {
    const texts = getDescendantsByType(heading, [ "atxHeadingText" ]);
    if ((texts.length === 1) && (texts[0].children.length === 1) && (texts[0].children[0].type === "link")) {
      const destinations = filterByTypes(texts[0].children[0].children, [ "resourceDestinationString" ]);
      return (destinations.length === 1) && (/^#tab\//).test(destinations[0].text);
    }
  }
  return false;
}

// The block quote markers of a line, as the start of new blank lines to insert next to it.
export function getBlockQuotePrefixText(prefixes, lineNumber, count = 1) {
  return prefixes
    .filter((prefix) => prefix.startLine === lineNumber)
    .map((prefix) => prefix.text)
    .join("")
    .trimEnd()
    .concat("\n")
    .repeat(count);
}

export function htmlAttributeRe(name) {
  return new RegExp(`\\s${name}\\s*=\\s*['"]?([^'"\\s>]*)`, "iu");
}

// Whether a line is blank once HTML comments and block quote markers are taken away.
export function isBlankLine(line) {
  if (!line || !line.trim()) {
    return true;
  }
  let rest = line;
  for (;;) {
    const start = rest.indexOf("<!--");
    const end = rest.indexOf("-->");
    if ((end !== -1) && ((start === -1) || (end < start))) {
      rest = rest.slice(end + 3);
    } else if ((start !== -1) && (end !== -1)) {
      rest = rest.slice(0, start) + rest.slice(end + 3);
    } else if (start !== -1) {
      rest = rest.slice(0, start);
    } else {
      break;
    }
  }
  return !rest.replace(/>/g, "").trim();
}

// Replace the text of HTML comments with dots, so rules do not read commented text as content.
export function clearHtmlCommentText(input) {
  let text = input;
  let from = 0;
  for (;;) {
    const start = text.indexOf("<!--", from);
    if (start === -1) {
      break;
    }
    const end = text.indexOf("-->", start + 2);
    if (end === -1) {
      break;
    }
    if (end > start + 4) {
      const content = text.slice(start + 4, end);
      const before = text.slice(text.lastIndexOf("\n", start) + 1, start);
      const isBlock = before.trim().length === 0;
      const spansTableCells = (/^ *\|/).test(before) && content.includes("\n");
      if (isBlock || !(spansTableCells || content.startsWith(">") || content.startsWith("->") || content.endsWith("-") || content.includes("--"))) {
        const cleared = content
          .replace(/[^ \r\n]/g, ".")
          .replace(/(?<=^|[^ ]) +[\r\n]/g, (spaces) => spaces.replace(/[^\r\n]/g, "."));
        text = text.slice(0, start + 4) + cleared + text.slice(end);
      }
    }
    from = end + 3;
  }
  return text;
}

export function escapeForRegExp(text) {
  return text.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
}

// Shorten text to about 30 characters, keeping the start, the end or both.
export function ellipsify(text, start, end) {
  if (text.length <= 30) {
    return text;
  }
  if (start && end) {
    return `${text.slice(0, 15)}...${text.slice(-15)}`;
  }
  return end ? `...${text.slice(-30)}` : `${text.slice(0, 30)}...`;
}

export function addError(onError, lineNumber, detail, context, range, fixInfo) {
  onError({ lineNumber, detail, context, range, fixInfo });
}

export function addErrorDetailIf(onError, lineNumber, expected, actual, detail, context, range, fixInfo) {
  if (expected !== actual) {
    addError(onError, lineNumber, `Expected: ${expected}; Actual: ${actual}${detail ? `; ${detail}` : ""}`, context, range, fixInfo);
  }
}

export function addErrorContext(onError, lineNumber, context, start, end, range, fixInfo) {
  addError(onError, lineNumber, undefined, ellipsify(context.replace(newlineRe, "\n"), start, end), range, fixInfo);
}

const notAfter = (lineA, columnA, lineB, columnB) => (lineA < lineB) || ((lineA === lineB) && (columnA <= columnB));

// Whether two ranges of { startLine, startColumn, endLine, endColumn } share a position.
export function hasOverlap(rangeA, rangeB) {
  const aFirst = notAfter(rangeA.startLine, rangeA.startColumn, rangeB.startLine, rangeB.startColumn);
  const first = aFirst ? rangeA : rangeB;
  const second = aFirst ? rangeB : rangeA;
  return notAfter(second.startLine, second.startColumn, first.endLine, first.endColumn);
}

export function frontMatterHasTitle(frontMatterLines, pattern) {
  if ((pattern !== undefined) && !pattern) {
    return false;
  }
  const titleRe = new RegExp(String(pattern || "^\\s*\"?title\"?\\s*[:=]"), "i");
  return frontMatterLines.some((line) => titleRe.test(line));
}

export function normalizeLinkLabelText(text) {
  return text.toLowerCase().trim().replace(/\s+/g, " ");
}

// Where reference links, images and footnote calls are used, and where their definitions are.
export function getReferenceLinkImageData(tokens) {
  const textOf = (token) => token?.children.filter((child) => child.type !== "blockQuotePrefix").map((child) => child.text).join("");
  const references = new Map();
  const shortcuts = new Map();
  const definitions = new Map();
  const definitionLineIndices = [];
  const duplicateDefinitions = [];
  const addReference = (token, label, isShortcut) => {
    const key = normalizeLinkLabelText(label);
    const map = isShortcut ? shortcuts : references;
    const places = map.get(key) || [];
    places.push([ token.startLine - 1, token.startColumn - 1, token.text.length ]);
    map.set(key, places);
  };
  const wanted = [
    "definition", "gfmFootnoteDefinition", "definitionLabelString", "gfmFootnoteDefinitionLabelString", "gfmFootnoteCall", "image", "link",
    "undefinedReferenceCollapsed", "undefinedReferenceFull", "undefinedReferenceShortcut"
  ];
  for (const token of filterByTypes(tokens, wanted)) {
    switch (token.type) {
      case "definition":
      case "gfmFootnoteDefinition":
        for (let line = token.startLine; line <= token.endLine; line++) {
          definitionLineIndices.push(line - 1);
        }
        break;
      case "gfmFootnoteDefinitionLabelString":
      case "definitionLabelString": {
        const key = normalizeLinkLabelText(`${token.type === "definitionLabelString" ? "" : "^"}${token.text}`);
        if (definitions.has(key)) {
          duplicateDefinitions.push([ key, token.startLine - 1 ]);
        } else {
          const parent = getParentOfType(token, [ "definition" ]);
          const destination = parent &&
            getDescendantsByType(parent, [ "definitionDestination", "definitionDestinationRaw", "definitionDestinationString" ])[0]?.text;
          definitions.set(key, [ token.startLine - 1, destination || "" ]);
        }
        break;
      }
      case "gfmFootnoteCall":
      case "image":
      case "link": {
        let isShortcut = token.children.length === 1;
        const isFullOrCollapsed = (token.children.length === 2) && !token.children.some((child) => child.type === "resource");
        const [ labelText ] = getDescendantsByType(token, [ "label", "labelText" ]);
        const [ referenceString ] = getDescendantsByType(token, [ "reference", "referenceString" ]);
        let label = textOf(labelText);
        if (!isShortcut && !isFullOrCollapsed) {
          const [ marker, string ] = token.children.filter((child) => (child.type === "gfmFootnoteCallMarker") || (child.type === "gfmFootnoteCallString"));
          if (marker && string) {
            label = `${marker.text}${string.text}`;
            isShortcut = true;
          }
        }
        if (isShortcut || isFullOrCollapsed) {
          addReference(token, textOf(referenceString) || label, isShortcut);
        }
        break;
      }
      default: {
        const inner = getDescendantsByType(token, [ "undefinedReference" ])[0];
        addReference(token, inner.children.map((child) => child.text).join(""), token.type === "undefinedReferenceShortcut");
        break;
      }
    }
  }
  return { references, shortcuts, definitions, duplicateDefinitions, definitionLineIndices };
}

// The line ending a text uses most, or the given default when it has none.
export function getPreferredLineEnding(input, fallback) {
  let cr = 0;
  let lf = 0;
  let crlf = 0;
  for (const ending of input.match(newlineRe) || []) {
    if (ending === "\r") {
      cr++;
    } else if (ending === "\n") {
      lf++;
    } else {
      crlf++;
    }
  }
  if (!cr && !lf && !crlf) {
    return fallback || "\n";
  }
  if ((lf >= crlf) && (lf >= cr)) {
    return "\n";
  }
  return crlf >= cr ? "\r\n" : "\r";
}
