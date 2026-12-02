// Inline parsing: turns the text of a paragraph, heading, table cell or label into tokens.
// Positions are indexes into the text that is passed in. The caller maps them back to the document.

import { entityNames } from "./entities.mjs";

const punctuationRe = /\p{P}|\p{S}/u;
const whitespaceRe = /\s/;
const asciiPunctuationRe = /[!-/:-@[-`{-~]/;
const autolinkUrlRe = /<[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\u0001- <>\u007F]*>/y;
const autolinkEmailRe = /<[#-'*+\--9=?A-Z^-~]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*>/y;
const replicatedTypes = new Set([
  "attentionSequence", "autolink", "autolinkEmail", "autolinkMarker", "autolinkProtocol", "codeTextData", "codeTextPadding",
  "codeTextSequence", "data", "htmlText", "htmlTextData", "lineEnding", "mathText", "mathTextData", "mathTextPadding", "mathTextSequence"
]);
const opaqueTypes = new Set([ "resource", "reference", "gfmFootnoteCall", "characterEscape", "characterReference", "literalAutolink" ]);

export function token(type, start, end, children) {
  return { type, start, end, "children": children || [] };
}

export const isEol = (c) => (c === "\n") || (c === "\r");
export const isSpaceTab = (c) => (c === " ") || (c === "\t");
const isWsOrEol = (c) => (c === " ") || (c === "\t") || (c === "\n") || (c === "\r");
const isDigit = (c) => (c >= "0") && (c <= "9");
const isAlpha = (c) => ((c >= "a") && (c <= "z")) || ((c >= "A") && (c <= "Z"));
const isAlnum = (c) => (c !== undefined) && (isDigit(c) || isAlpha(c));
const isHex = (c) => isDigit(c) || ((c >= "a") && (c <= "f")) || ((c >= "A") && (c <= "F"));
const isUnicodeWhitespace = (c) => (c !== undefined) && whitespaceRe.test(c);
const isUnicodePunctuation = (c) => (c !== undefined) && punctuationRe.test(c);
const isControl = (c) => {
  const code = c.charCodeAt(0);
  return ((code < 32) && (code !== 0)) || (code === 127);
};
const isGfmAtext = (c) => (c !== undefined) && ((c === "+") || (c === "-") || (c === ".") || (c === "_") || isAlnum(c));
const eolLength = (text, index) => ((text[index] === "\r") && (text[index + 1] === "\n") ? 2 : 1);

// 1 for whitespace or the edge of the text, 2 for punctuation, 0 for anything else.
function classify(c) {
  if ((c === undefined) || isWsOrEol(c) || whitespaceRe.test(c)) {
    return 1;
  }
  return punctuationRe.test(c) ? 2 : 0;
}

// The key under which a label is looked up: its words joined by single spaces, in one letter case.
// Lower case first and upper case after it, because a few letters have more than one upper case form.
export function labelKey(label) {
  const words = label.split(/[\t\n\r ]+/).filter((word) => word.length > 0);
  return words.join(" ").toLowerCase().toUpperCase();
}

function characterEscape(text, index, to) {
  if ((index + 1 < to) && asciiPunctuationRe.test(text[index + 1])) {
    return token("characterEscape", index, index + 2, [
      token("escapeMarker", index, index + 1),
      token("characterEscapeValue", index + 1, index + 2)
    ]);
  }
  return null;
}

function characterReference(text, index, to) {
  let position = index + 1;
  const children = [ token("characterReferenceMarker", index, position) ];
  let max = 31;
  let test = isAlnum;
  if ((position < to) && (text[position] === "#")) {
    children.push(token("characterReferenceMarkerNumeric", position, position + 1));
    position++;
    if ((position < to) && ((text[position] === "x") || (text[position] === "X"))) {
      children.push(token("characterReferenceMarkerHexadecimal", position, position + 1));
      position++;
      max = 6;
      test = isHex;
    } else {
      max = 7;
      test = isDigit;
    }
  }
  const valueStart = position;
  while ((position < to) && (position - valueStart < max) && test(text[position])) {
    position++;
  }
  if ((position === valueStart) || (position >= to) || (text[position] !== ";")) {
    return null;
  }
  if ((test === isAlnum) && !entityNames.has(text.slice(valueStart, position))) {
    return null;
  }
  children.push(token("characterReferenceValue", valueStart, position), token("characterReferenceMarker", position, position + 1));
  return token("characterReference", index, position + 1, children);
}

// Tokens of a string: data, character escapes and character references.
export function parseString(text, from, to) {
  const out = [];
  let dataStart = -1;
  let index = from;
  while (index < to) {
    const c = text[index];
    let made = null;
    if (c === "\\") {
      made = characterEscape(text, index, to);
    } else if (c === "&") {
      made = characterReference(text, index, to);
    }
    if (made) {
      if (dataStart >= 0) {
        out.push(token("data", dataStart, index));
        dataStart = -1;
      }
      out.push(made);
      index = made.end;
    } else {
      if (dataStart < 0) {
        dataStart = index;
      }
      index++;
    }
  }
  if (dataStart >= 0) {
    out.push(token("data", dataStart, to));
  }
  return out;
}

function lineEndingToken(text, index) {
  const made = token("lineEnding", index, index + eolLength(text, index));
  made.eol = true;
  return made;
}

// Whitespace that may span lines: a suffix before the first line ending, a prefix after one.
function whitespace(text, index, to, out) {
  let position = index;
  let seen = false;
  while (position < to) {
    const c = text[position];
    if (isEol(c)) {
      const eol = lineEndingToken(text, position);
      out.push(eol);
      position = eol.end;
      seen = true;
    } else if (isSpaceTab(c)) {
      const start = position;
      while ((position < to) && isSpaceTab(text[position])) {
        position++;
      }
      out.push(token(seen ? "linePrefix" : "lineSuffix", start, position));
    } else {
      break;
    }
  }
  return position;
}

// A bracketed label of a definition or a full reference.
export function parseLabel(text, index, to, type, markerType, stringType) {
  let position = index + 1;
  let size = 0;
  let seen = false;
  const children = [];
  for (;;) {
    const c = position < to ? text[position] : undefined;
    if ((size > 999) || (c === undefined) || (c === "[") || ((c === "]") && !seen)) {
      return null;
    }
    if (c === "]") {
      break;
    }
    if (isEol(c)) {
      const eol = lineEndingToken(text, position);
      children.push(eol);
      position = eol.end;
      continue;
    }
    const chunkStart = position;
    while (position < to) {
      const d = text[position];
      if ((d === "[") || (d === "]") || isEol(d) || (size++ > 999)) {
        break;
      }
      position++;
      if (!seen) {
        seen = !isSpaceTab(d);
      }
      if ((d === "\\") && (position < to) && ((text[position] === "[") || (text[position] === "\\") || (text[position] === "]"))) {
        position++;
        size++;
      }
    }
    children.push(...parseString(text, chunkStart, position));
  }
  return {
    "token": token(type, index, position + 1, [
      token(markerType, index, index + 1),
      token(stringType, index + 1, position, children),
      token(markerType, position, position + 1)
    ]),
    "end": position + 1,
    "identifier": labelKey(text.slice(index + 1, position))
  };
}

// A link destination, in angle brackets or raw.
function parseDestination(text, index, to, prefix, limit) {
  const c = index < to ? text[index] : undefined;
  if (c === "<") {
    let position = index + 1;
    for (;;) {
      const d = position < to ? text[position] : undefined;
      if ((d === undefined) || (d === "<") || isEol(d)) {
        return null;
      }
      if (d === ">") {
        break;
      }
      position++;
      if ((d === "\\") && (position < to) && ((text[position] === "<") || (text[position] === ">") || (text[position] === "\\"))) {
        position++;
      }
    }
    const children = [ token(`${prefix}DestinationLiteralMarker`, index, index + 1) ];
    if (position > index + 1) {
      children.push(token(`${prefix}DestinationString`, index + 1, position, parseString(text, index + 1, position)));
    }
    children.push(token(`${prefix}DestinationLiteralMarker`, position, position + 1));
    return {
      "token": token(`${prefix}Destination`, index, position + 1, [ token(`${prefix}DestinationLiteral`, index, position + 1, children) ]),
      "end": position + 1
    };
  }
  if ((c === undefined) || (c === " ") || (c === ")") || isControl(c)) {
    return null;
  }
  let position = index;
  let balance = 0;
  for (;;) {
    const d = position < to ? text[position] : undefined;
    if ((balance === 0) && ((d === undefined) || (d === ")") || isWsOrEol(d))) {
      break;
    }
    if ((balance < limit) && (d === "(")) {
      position++;
      balance++;
      continue;
    }
    if (d === ")") {
      position++;
      balance--;
      continue;
    }
    if ((d === undefined) || (d === " ") || (d === "(") || isControl(d)) {
      return null;
    }
    position++;
    if ((d === "\\") && (position < to) && ((text[position] === "(") || (text[position] === ")") || (text[position] === "\\"))) {
      position++;
    }
  }
  return {
    "token": token(`${prefix}Destination`, index, position, [
      token(`${prefix}DestinationRaw`, index, position, [
        token(`${prefix}DestinationString`, index, position, parseString(text, index, position))
      ])
    ]),
    "end": position
  };
}

// A link title in double quotes, single quotes or parentheses.
function parseTitle(text, index, to, prefix) {
  const open = text[index];
  const close = open === "(" ? ")" : open;
  const children = [ token(`${prefix}TitleMarker`, index, index + 1) ];
  let position = index + 1;
  if ((position < to) && (text[position] === close)) {
    children.push(token(`${prefix}TitleMarker`, position, position + 1));
    return { "token": token(`${prefix}Title`, index, position + 1, children), "end": position + 1 };
  }
  const inner = [];
  for (;;) {
    const c = position < to ? text[position] : undefined;
    if (c === undefined) {
      return null;
    }
    if (c === close) {
      break;
    }
    if (isEol(c)) {
      const eol = lineEndingToken(text, position);
      inner.push(eol);
      position = eol.end;
      const start = position;
      while ((position < to) && isSpaceTab(text[position])) {
        position++;
      }
      if (position > start) {
        inner.push(token("linePrefix", start, position));
      }
      continue;
    }
    const chunkStart = position;
    while (position < to) {
      const d = text[position];
      if ((d === close) || isEol(d)) {
        break;
      }
      position++;
      if ((d === "\\") && (position < to) && ((text[position] === close) || (text[position] === "\\"))) {
        position++;
      }
    }
    inner.push(...parseString(text, chunkStart, position));
  }
  children.push(token(`${prefix}TitleString`, index + 1, position, inner), token(`${prefix}TitleMarker`, position, position + 1));
  return { "token": token(`${prefix}Title`, index, position + 1, children), "end": position + 1 };
}

// One link reference definition at the given index, or null.
function parseDefinition(text, index, to) {
  if (text[index] !== "[") {
    return null;
  }
  const label = parseLabel(text, index, to, "definitionLabel", "definitionLabelMarker", "definitionLabelString");
  if (!label || (label.end >= to) || (text[label.end] !== ":")) {
    return null;
  }
  const children = [ label.token, token("definitionMarker", label.end, label.end + 1) ];
  let position = whitespace(text, label.end + 1, to, children);
  const destination = parseDestination(text, position, to, "definition", Number.POSITIVE_INFINITY);
  if (!destination) {
    return null;
  }
  children.push(destination.token);
  position = destination.end;
  let end = -1;
  if ((position < to) && isWsOrEol(text[position])) {
    const extra = [];
    let after = whitespace(text, position, to, extra);
    const title = (after < to) && ((text[after] === "\"") || (text[after] === "'") || (text[after] === "(")) ?
      parseTitle(text, after, to, "definition") :
      null;
    if (title) {
      extra.push(title.token);
      after = title.end;
      const start = after;
      while ((after < to) && isSpaceTab(text[after])) {
        after++;
      }
      if (after > start) {
        extra.push(token("whitespace", start, after));
      }
      if ((after >= to) || isEol(text[after])) {
        children.push(...extra);
        end = after;
      }
    }
  }
  if (end < 0) {
    let after = position;
    while ((after < to) && isSpaceTab(text[after])) {
      after++;
    }
    if ((after < to) && !isEol(text[after])) {
      return null;
    }
    if (after > position) {
      children.push(token("whitespace", position, after));
    }
    end = after;
  }
  return { "token": token("definition", index, end, children), end, "identifier": label.identifier };
}

// The definitions at the start of a content block. `rest` is where the paragraph starts, or -1.
export function parseDefinitions(text, onDefine) {
  const to = text.length;
  const tokens = [];
  let position = 0;
  for (;;) {
    const definition = parseDefinition(text, position, to);
    if (!definition) {
      return { tokens, "rest": position };
    }
    tokens.push(definition.token);
    onDefine(definition.identifier);
    position = definition.end;
    if (position >= to) {
      return { tokens, "rest": -1 };
    }
    const eol = lineEndingToken(text, position);
    tokens.push(eol);
    position = eol.end;
    const start = position;
    while ((position < to) && isSpaceTab(text[position])) {
      position++;
    }
    if (position > start) {
      tokens.push(token("linePrefix", start, position));
    }
  }
}

// A code span or a math span: the same shape with a different marker.
// partTab: the starts of the line endings after which the rest of a partly used tab begins the next line,
// each with the count of columns left of that tab.
function span(text, index, to, marker, base, failed, partTab) {
  let position = index;
  while ((position < to) && (text[position] === marker)) {
    position++;
  }
  const size = position - index;
  const key = marker + size;
  if (failed.has(key)) {
    return null;
  }
  const pieces = [];
  let closeStart = -1;
  let scan = position;
  while (scan < to) {
    const c = text[scan];
    if (c === marker) {
      let run = scan;
      while ((run < to) && (text[run] === marker)) {
        run++;
      }
      if (run - scan === size) {
        closeStart = scan;
        break;
      }
      pieces.push({ "kind": "data", "start": scan, "end": run });
      scan = run;
    } else if (c === " ") {
      pieces.push({ "kind": "space", "start": scan, "end": scan + 1 });
      scan++;
    } else if (isEol(c)) {
      const length = eolLength(text, scan);
      pieces.push({ "kind": "eol", "start": scan, "end": scan + length });
      scan += length;
      if (partTab?.has(scan - length)) {
        // The rest of the tab is data without characters, so this line ending is never padding at the end.
        pieces.push({ "kind": "data", "start": scan, "end": scan });
      }
    } else {
      let run = scan;
      while ((run < to) && (text[run] !== " ") && (text[run] !== marker) && !isEol(text[run])) {
        run++;
      }
      pieces.push({ "kind": "data", "start": scan, "end": run });
      scan = run;
    }
  }
  if (closeStart < 0) {
    failed.add(key);
    return null;
  }
  const children = [ token(`${base}Sequence`, index, position) ];
  let head = 0;
  let tail = pieces.length - 1;
  let trailing = null;
  if ((tail > 0) && (pieces[0].kind !== "data") && (pieces[tail].kind !== "data") && pieces.slice(1, tail).some((piece) => piece.kind === "data")) {
    const first = token(`${base}Padding`, pieces[0].start, pieces[0].end);
    first.eol = pieces[0].kind === "eol";
    children.push(first);
    trailing = token(`${base}Padding`, pieces[tail].start, pieces[tail].end);
    trailing.eol = pieces[tail].kind === "eol";
    head = 1;
    tail--;
  }
  let runStart = -1;
  for (let k = head; k <= tail + 1; k++) {
    const piece = k <= tail ? pieces[k] : null;
    if (piece && (piece.kind !== "eol")) {
      if (runStart < 0) {
        runStart = piece.start;
      }
    } else {
      if (runStart >= 0) {
        children.push(token(`${base}Data`, runStart, pieces[k - 1].end));
        runStart = -1;
      }
      if (piece) {
        children.push(lineEndingToken(text, piece.start));
      }
    }
  }
  if (trailing) {
    children.push(trailing);
  }
  children.push(token(`${base}Sequence`, closeStart, closeStart + size));
  return token(base, index, closeStart + size, children);
}

// How far the last scan that failed had read: the index of the character it stopped at.
let scanReach = 0;

// The end index of raw inline HTML that starts at the given index, or -1.
function scanHtml(text, index, to) {
  let position = index + 1;
  const at = () => (position < to ? text[position] : undefined);
  const no = (reach = position) => {
    scanReach = Math.min(reach, to);
    return -1;
  };
  const skipTo = (needle) => {
    const found = text.indexOf(needle, position);
    return (found < 0) || (found + needle.length > to) ? no(to) : found + needle.length;
  };
  let c = at();
  if (c === "!") {
    position++;
    c = at();
    if (c === "-") {
      if (text[position + 1] !== "-" || position + 1 >= to) {
        return no();
      }
      position += 2;
      if (at() === ">") {
        return position + 1;
      }
      if ((at() === "-") && (position + 1 < to) && (text[position + 1] === ">")) {
        return position + 2;
      }
      return skipTo("-->");
    }
    if (c === "[") {
      if (!text.startsWith("[CDATA[", position) || (position + 7 > to)) {
        return no();
      }
      position += 7;
      return skipTo("]]>");
    }
    if ((c !== undefined) && isAlpha(c)) {
      return skipTo(">");
    }
    return no();
  }
  if (c === "?") {
    position++;
    return skipTo("?>");
  }
  if (c === "/") {
    position++;
    c = at();
    if ((c === undefined) || !isAlpha(c)) {
      return no();
    }
    while ((at() !== undefined) && ((at() === "-") || isAlnum(at()))) {
      position++;
    }
    while ((at() !== undefined) && isWsOrEol(at())) {
      position++;
    }
    return at() === ">" ? position + 1 : no();
  }
  if ((c === undefined) || !isAlpha(c)) {
    return no();
  }
  while ((at() !== undefined) && ((at() === "-") || isAlnum(at()))) {
    position++;
  }
  c = at();
  if ((c !== "/") && (c !== ">") && ((c === undefined) || !isWsOrEol(c))) {
    return no();
  }
  for (;;) {
    // Between attributes.
    while ((at() !== undefined) && isWsOrEol(at())) {
      position++;
    }
    c = at();
    if (c === "/") {
      position++;
      return at() === ">" ? position + 1 : no();
    }
    if ((c === undefined) || !((c === ":") || (c === "_") || isAlpha(c))) {
      return c === ">" ? position + 1 : no();
    }
    position++;
    while ((at() !== undefined) && ((at() === "-") || (at() === ".") || (at() === ":") || (at() === "_") || isAlnum(at()))) {
      position++;
    }
    const afterName = position;
    while ((at() !== undefined) && isWsOrEol(at())) {
      position++;
    }
    if (at() !== "=") {
      position = afterName;
      continue;
    }
    position++;
    while ((at() !== undefined) && isWsOrEol(at())) {
      position++;
    }
    c = at();
    if ((c === undefined) || (c === "<") || (c === "=") || (c === ">") || (c === "`")) {
      return no();
    }
    if ((c === "\"") || (c === "'")) {
      const close = text.indexOf(c, position + 1);
      if ((close < 0) || (close >= to)) {
        return no(to);
      }
      position = close + 1;
      c = at();
      if ((c !== "/") && (c !== ">") && ((c === undefined) || !isWsOrEol(c))) {
        return no();
      }
    } else {
      position++;
      for (;;) {
        c = at();
        if ((c === undefined) || (c === "\"") || (c === "'") || (c === "<") || (c === "=") || (c === "`")) {
          return no();
        }
        if ((c === "/") || (c === ">") || isWsOrEol(c)) {
          break;
        }
        position++;
      }
    }
  }
}

function htmlText(text, index, to, env) {
  const end = scanHtml(text, index, to);
  if (end < 0) {
    return null;
  }
  const children = [];
  let start = index;
  let position = index;
  while (position < end) {
    if (isEol(text[position])) {
      if (position > start) {
        children.push(token("htmlTextData", start, position));
      }
      const eol = lineEndingToken(text, position);
      children.push(eol);
      position = eol.end;
      const prefixStart = position;
      // The limit of three counts columns: the rest of a tab that a container used in part comes first,
      // and a tab counts with the columns it fills, although the tab as a whole stays in the prefix.
      let budget = env.unlimitedIndent ? Number.POSITIVE_INFINITY : 3 - (env.partTab?.get(eol.start) || 0);
      while ((position < end) && isSpaceTab(text[position]) && (budget > 0)) {
        budget -= (text[position] === "\t") ? env.tabWidth(position) : 1;
        position++;
      }
      if (position > prefixStart) {
        children.push(token("linePrefix", prefixStart, position));
      }
      start = position;
    } else {
      position++;
    }
  }
  if (end > start) {
    children.push(token("htmlTextData", start, end));
  }
  return token("htmlText", index, end, children);
}

// Whether the text from the index on is only trailing punctuation up to an end of an autolink literal.
function isTrail(text, index, to) {
  let position = index;
  for (;;) {
    const c = position < to ? text[position] : undefined;
    if ((c === undefined) || (c === "<") || isWsOrEol(c) || whitespaceRe.test(c)) {
      return true;
    }
    if ("!\"')*,.:;?_~".includes(c)) {
      position++;
    } else if (c === "&") {
      position++;
      if ((position >= to) || !isAlpha(text[position])) {
        return false;
      }
      while ((position < to) && isAlpha(text[position])) {
        position++;
      }
      if ((position >= to) || (text[position] !== ";")) {
        return false;
      }
      position++;
    } else if (c === "]") {
      position++;
      const d = position < to ? text[position] : undefined;
      if ((d === undefined) || (d === "(") || (d === "[") || isWsOrEol(d) || whitespaceRe.test(d)) {
        return true;
      }
    } else {
      return false;
    }
  }
}

function scanDomain(text, index, to) {
  let position = index;
  let seen = false;
  let underscoreLast = false;
  let underscoreBeforeLast = false;
  for (;;) {
    const c = position < to ? text[position] : undefined;
    if ((c === ".") || (c === "_")) {
      if (isTrail(text, position, to)) {
        break;
      }
      if (c === "_") {
        underscoreLast = true;
      } else {
        underscoreBeforeLast = underscoreLast;
        underscoreLast = false;
      }
      position++;
    } else if ((c === undefined) || isWsOrEol(c) || whitespaceRe.test(c) || ((c !== "-") && punctuationRe.test(c))) {
      break;
    } else {
      seen = true;
      position++;
    }
  }
  return (underscoreBeforeLast || underscoreLast || !seen) ? -1 : position;
}

function scanPath(text, index, to) {
  let position = index;
  let open = 0;
  let close = 0;
  for (;;) {
    const c = position < to ? text[position] : undefined;
    if (c === "(") {
      open++;
      position++;
    } else if ((c === ")") && (close < open)) {
      close++;
      position++;
    } else if ((c !== undefined) && "!\"&')*,.:;<?]_~".includes(c)) {
      if (isTrail(text, position, to)) {
        return position;
      }
      if (c === ")") {
        close++;
      }
      position++;
    } else if ((c === undefined) || isWsOrEol(c) || whitespaceRe.test(c)) {
      return position;
    } else {
      position++;
    }
  }
}

function literal(kind, start, end) {
  return token("literalAutolink", start, end, [ token(kind, start, end) ]);
}

function wwwAutolink(text, index, to) {
  if ((index + 4 > to) || (text.slice(index, index + 4).toLowerCase() !== "www.") || (index + 4 >= to)) {
    return null;
  }
  const domainEnd = scanDomain(text, index, to);
  return domainEnd < 0 ? null : literal("literalAutolinkWww", index, scanPath(text, domainEnd, to));
}

function protocolAutolink(text, index, to) {
  let position = index;
  while ((position < to) && (position - index < 5) && isAlpha(text[position])) {
    position++;
  }
  const protocol = text.slice(index, position).toLowerCase();
  if (((protocol !== "http") && (protocol !== "https")) || (text.slice(position, position + 3) !== "://") || (position + 3 > to)) {
    return null;
  }
  position += 3;
  const c = position < to ? text[position] : undefined;
  if ((c === undefined) || isControl(c) || isWsOrEol(c) || whitespaceRe.test(c) || punctuationRe.test(c)) {
    return null;
  }
  const domainEnd = scanDomain(text, position, to);
  return domainEnd < 0 ? null : literal("literalAutolinkHttp", index, scanPath(text, domainEnd, to));
}

function emailAutolink(text, index, to) {
  let position = index;
  while ((position < to) && isGfmAtext(text[position])) {
    position++;
  }
  if ((position >= to) || (text[position] !== "@")) {
    return null;
  }
  position++;
  let dot = false;
  let data = false;
  for (;;) {
    const c = position < to ? text[position] : undefined;
    if (c === ".") {
      if (!((position + 1 < to) && isAlnum(text[position + 1]))) {
        break;
      }
      dot = true;
      position++;
    } else if ((c !== undefined) && ((c === "-") || (c === "_") || isAlnum(c))) {
      data = true;
      position++;
    } else {
      break;
    }
  }
  return (data && dot && isAlpha(text[position - 1])) ? literal("literalAutolinkEmail", index, position) : null;
}

// Join neighbouring data tokens, at every depth.
function mergeData(list) {
  const out = [];
  for (const node of list) {
    const previous = out.length > 0 ? out[out.length - 1] : null;
    if ((node.type === "data") && previous && (previous.type === "data")) {
      previous.end = node.end;
    } else {
      if (node.children.length > 1) {
        node.children = mergeData(node.children);
      }
      out.push(node);
    }
  }
  return out;
}

function leftoverToData(list) {
  for (const node of list) {
    if (node.type === "attentionSequence") {
      node.type = "data";
    }
  }
  return list;
}

function resolveInside(list) {
  return mergeData(leftoverToData(resolveAttention(list)));
}

// Pair emphasis markers. Markers left over stay in the list as attention sequences.
function resolveAttention(list) {
  let index = 0;
  while (index < list.length) {
    const closer = list[index];
    if ((closer.type === "attentionSequence") && closer.close) {
      let matched = false;
      for (let back = index - 1; back >= 0; back--) {
        const opener = list[back];
        if ((opener.type !== "attentionSequence") || !opener.open || (opener.marker !== closer.marker)) {
          continue;
        }
        const openSize = opener.end - opener.start;
        const closeSize = closer.end - closer.start;
        if ((opener.close || closer.open) && (closeSize % 3 !== 0) && ((openSize + closeSize) % 3 === 0)) {
          continue;
        }
        const use = (openSize > 1) && (closeSize > 1) ? 2 : 1;
        const strong = use > 1;
        const sequenceType = strong ? "strongSequence" : "emphasisSequence";
        const inner = resolveInside(list.slice(back + 1, index));
        const group = token(strong ? "strong" : "emphasis", opener.end - use, closer.start + use, [
          token(sequenceType, opener.end - use, opener.end),
          token(strong ? "strongText" : "emphasisText", opener.end, closer.start, inner),
          token(sequenceType, closer.start, closer.start + use)
        ]);
        opener.end -= use;
        closer.start += use;
        const replacement = [];
        if (opener.end > opener.start) {
          replacement.push(opener);
        }
        replacement.push(group);
        const closerLeft = closer.end > closer.start;
        if (closerLeft) {
          replacement.push(closer);
        }
        list.splice(back, index - back + 1, ...replacement);
        index = back + replacement.length - (closerLeft ? 1 : 0);
        matched = true;
        break;
      }
      if (matched) {
        continue;
      }
    }
    index++;
  }
  return list;
}

function convertLabels(list) {
  for (const node of list) {
    if ((node.type === "labelLink") || (node.type === "labelImage")) {
      node.type = "data";
      node.children = [];
    } else if (node.children.length > 0) {
      convertLabels(node.children);
    }
  }
}

const suffixParents = new Set([ "link", "image", "label", "labelText", "emphasis", "emphasisText", "strong", "strongText" ]);

// Trailing whitespace of data before a line ending becomes a hard break or a line suffix.
function resolveSuffixes(text, list, top, finalSuffix) {
  for (let k = 0; k < list.length; k++) {
    const node = list[k];
    if (node.type === "data") {
      const last = k === list.length - 1;
      const atEnd = top && last;
      if (!atEnd && !(!last && (list[k + 1].type === "lineEnding"))) {
        continue;
      }
      let cut = node.end;
      let tabs = false;
      while ((cut > node.start) && isSpaceTab(text[cut - 1])) {
        cut--;
        tabs = tabs || (text[cut] === "\t");
      }
      const size = node.end - cut;
      if ((size === 0) || (atEnd && !finalSuffix)) {
        continue;
      }
      const type = (atEnd || tabs || (size < 2)) ? "lineSuffix" : "hardBreakTrailing";
      if (cut === node.start) {
        node.type = type;
      } else {
        list.splice(k + 1, 0, token(type, cut, node.end));
        node.end = cut;
        k++;
      }
    } else if (suffixParents.has(node.type)) {
      resolveSuffixes(text, node.children, false, finalSuffix);
    }
  }
}

function replicate(list, out, texts) {
  for (const node of list) {
    if (replicatedTypes.has(node.type)) {
      const copy = token(node.type, node.start, node.end);
      texts.push(node);
      replicate(node.children, copy.children, texts);
      out.push(copy);
    } else if (!opaqueTypes.has(node.type)) {
      replicate(node.children, out, texts);
    }
  }
  return out;
}

// Tokens of inline text.
// env: linkDefined(identifier), footnoteDefined(identifier), undefinedList (shared array), unlimitedIndent,
// partTab (see `span`), gap(end) (the document text between a line ending that ends at `end` and the next line's own text),
// tabWidth(at) (the columns the tab at `at` fills in its line of the document).
export function parseText(env, text, finalSuffix) {
  const to = text.length;
  const nodes = [];
  const order = [];
  const failedSpans = new Set();
  // Stretches of text that were read twice: from the start of a construct that failed up to where it failed.
  const replays = [];
  const replayed = (start, end) => {
    for (let k = 0; k < replays.length; k += 2) {
      if ((replays[k] <= start) && (end <= replays[k + 1])) {
        return true;
      }
    }
    return false;
  };
  let attemptReach = 0;
  let dataStart = -1;
  let lastEscapeEnd = -1;

  const use = (name) => {
    if (!order.includes(name)) {
      order.push(name);
    }
  };

  // Count of opening brackets that no closing bracket has met yet.
  let unbalanced = 0;
  const balance = (node) => {
    if (!node.balanced) {
      node.balanced = true;
      unbalanced--;
    }
  };

  const recordUndefined = (startIndex, at, consumed) => {
    if (startIndex < 0) {
      return;
    }
    const start = nodes[startIndex].start;
    const end = consumed ? at + 1 : nodes[nodes.length - 1].end;
    const texts = [];
    const copies = replicate(nodes.slice(startIndex + 1), [], texts);
    const list = env.undefinedList;
    const previous = list.length > 0 ? list[list.length - 1] : null;
    let type = "undefinedReferenceShortcut";
    let outerStart = start;
    if (previous && (previous.env === env) && (previous.outer.end === start)) {
      if (copies.length === 0) {
        previous.outer.type = "undefinedReferenceCollapsed";
        previous.outer.end = end;
      } else {
        type = "undefinedReferenceFull";
        outerStart = previous.outer.start;
        list.pop();
      }
    }
    // The label text is taken from the document, so a line ending that was read a second time brings the
    // prefix of the next line with it, and a block quote marker there makes a label of blanks worth reporting.
    const joined = texts.map((node) => {
      const own = text.slice(node.start, node.end);
      return ((node.type === "lineEnding") && replayed(node.start, node.end)) ? own + env.gap(node.end) : own;
    }).join("").trim();
    if ((joined.length > 0) && !joined.includes("]")) {
      list.push({ env, "outer": token(type, outerStart, end, [ token("undefinedReference", start, end, copies) ]) });
    }
  };

  const resource = (index) => {
    const children = [ token("resourceMarker", index, index + 1) ];
    let position = whitespace(text, index + 1, to, children);
    if (text[position] !== ")") {
      const destination = parseDestination(text, position, to, "resource", 32);
      if (!destination) {
        attemptReach = position;
        return null;
      }
      children.push(destination.token);
      position = destination.end;
      if ((position < to) && isWsOrEol(text[position])) {
        position = whitespace(text, position, to, children);
        const c = position < to ? text[position] : undefined;
        if ((c === "\"") || (c === "'") || (c === "(")) {
          const title = parseTitle(text, position, to, "resource");
          if (!title) {
            attemptReach = to;
            return null;
          }
          children.push(title.token);
          position = title.end;
          if ((position < to) && isWsOrEol(text[position])) {
            position = whitespace(text, position, to, children);
          }
        }
      }
    }
    if ((position >= to) || (text[position] !== ")")) {
      attemptReach = Math.min(position, to);
      return null;
    }
    children.push(token("resourceMarker", position, position + 1));
    return token("resource", index, position + 1, children);
  };

  // Where reading a label in brackets stops when it fails: at a bracket, or at the end.
  const labelReach = (from) => {
    let position = from + 1;
    while (position < to) {
      const c = text[position];
      if ((c === "[") || (c === "]")) {
        return position;
      }
      position += ((c === "\\") && (position + 1 < to) && "[\\]".includes(text[position + 1])) ? 2 : 1;
    }
    return to;
  };

  const labelEnd = (index) => {
    let labelIndex = -1;
    let startIndex = -1;
    for (let k = nodes.length - 1; k >= 0; k--) {
      const node = nodes[k];
      if ((node.type === "labelLink") || (node.type === "labelImage")) {
        if (startIndex < 0) {
          startIndex = k;
        }
        if (!node.balanced) {
          labelIndex = k;
          break;
        }
      }
    }
    if (labelIndex < 0) {
      recordUndefined(startIndex, index, false);
      return -1;
    }
    const start = nodes[labelIndex];
    if (start.inactive) {
      balance(start);
      recordUndefined(startIndex, index, false);
      return -1;
    }
    const defined = env.linkDefined(labelKey(text.slice(start.end, index)));
    const after = index + 1;
    const c = after < to ? text[after] : undefined;
    let tail = null;
    let ok = false;
    if (c === "(") {
      tail = resource(after);
      ok = Boolean(tail) || defined;
      if (!tail) {
        replays.push(after, attemptReach);
      }
    } else if (c === "[") {
      const full = parseLabel(text, after, to, "reference", "referenceMarker", "referenceString");
      if (!full || !env.linkDefined(full.identifier)) {
        replays.push(after, full ? full.token.end : labelReach(after));
      }
      if (full && env.linkDefined(full.identifier)) {
        tail = full.token;
        ok = true;
      } else if (defined && (after + 1 < to) && (text[after + 1] === "]")) {
        tail = token("reference", after, after + 2, [ token("referenceMarker", after, after + 1), token("referenceMarker", after + 1, after + 2) ]);
        ok = true;
      }
    } else {
      ok = defined;
    }
    if (!ok) {
      balance(start);
      recordUndefined(startIndex, index, true);
      return -1;
    }
    const inner = resolveInside(nodes.splice(labelIndex + 1));
    nodes.pop();
    unbalanced--;
    const end = tail ? tail.end : after;
    const label = token("label", start.start, after, [
      ...start.children,
      token("labelText", start.end, index, inner),
      token("labelMarker", index, after)
    ]);
    const isLink = start.type === "labelLink";
    if (isLink) {
      for (let k = nodes.length - 1; k >= 0; k--) {
        const node = nodes[k];
        if ((node.type === "link") || ((node.type === "labelLink") && node.inactive)) {
          break;
        }
        if (node.type === "labelLink") {
          node.inactive = true;
        }
      }
    }
    nodes.push(token(isLink ? "link" : "image", start.start, end, tail ? [ label, tail ] : [ label ]));
    use("label");
    return end;
  };

  const footnoteCall = (index) => {
    if ((index + 1 >= to) || (text[index + 1] !== "^")) {
      return null;
    }
    let position = index + 2;
    let size = 0;
    for (;;) {
      const c = position < to ? text[position] : undefined;
      if ((size > 999) || (c === undefined) || (c === "[") || isWsOrEol(c) || ((c === "]") && (size === 0))) {
        return null;
      }
      if (c === "]") {
        break;
      }
      size++;
      position++;
      if ((c === "\\") && (position < to) && ((text[position] === "[") || (text[position] === "\\") || (text[position] === "]"))) {
        position++;
        size++;
      }
    }
    if (!env.footnoteDefined(labelKey(text.slice(index + 2, position)))) {
      return null;
    }
    return token("gfmFootnoteCall", index, position + 1, [
      token("gfmFootnoteCallLabelMarker", index, index + 1),
      token("gfmFootnoteCallMarker", index + 1, index + 2),
      token("gfmFootnoteCallString", index + 2, position, parseString(text, index + 2, position)),
      token("gfmFootnoteCallLabelMarker", position, position + 1)
    ]);
  };

  // "![^name]" where the footnote is defined and no link or image was made: the "!" is text and the rest calls the footnote.
  const imageFootnoteCall = (index) => {
    let k = nodes.length - 1;
    while ((k >= 0) && (nodes[k].type !== "labelImage")) {
      const type = nodes[k].type;
      if ((type === "gfmFootnoteCall") || (type === "labelLink") || (type === "link") || (type === "image")) {
        return -1;
      }
      k--;
    }
    if ((k < 0) || !nodes[k].balanced) {
      return -1;
    }
    const start = nodes[k];
    const identifier = labelKey(text.slice(start.end, index));
    if ((identifier[0] !== "^") || !env.footnoteDefined(identifier.slice(1))) {
      return -1;
    }
    const open = start.start + 1;
    nodes.splice(k);
    nodes.push(token("data", start.start, open), token("gfmFootnoteCall", open, index + 1, [
      token("gfmFootnoteCallLabelMarker", open, open + 1),
      token("gfmFootnoteCallMarker", open + 1, open + 2),
      token("gfmFootnoteCallString", open + 2, index, parseString(text, open + 2, index)),
      token("gfmFootnoteCallLabelMarker", index, index + 1)
    ]));
    return index + 1;
  };

  const attention = (index) => {
    const marker = text[index];
    let position = index;
    while ((position < to) && (text[position] === marker)) {
      position++;
    }
    const previous = index > 0 ? text[index - 1] : undefined;
    const next = position < to ? text[position] : undefined;
    const before = classify(previous);
    const after = classify(next);
    const open = (after === 0) || ((after === 2) && (before !== 0));
    const close = (before === 0) || ((before === 2) && (after !== 0));
    const node = token("attentionSequence", index, position);
    node.marker = marker;
    node.open = marker === "*" ? open : open && ((before !== 0) || !close);
    node.close = marker === "*" ? close : close && ((after !== 0) || !open);
    nodes.push(node);
    use("attention");
    return position;
  };

  const emailPrevious = (previous) => !((previous === "/") || isGfmAtext(previous));
  const wwwPrevious = (previous) => (previous === undefined) || isWsOrEol(previous) || "(*_[]~".includes(previous);
  const protocolPrevious = (previous) => (previous === undefined) || !isAlpha(previous);

  const isBreak = (c, previous, index) => {
    switch (c) {
      case "\n": case "\r": case "!": case "&": case "*": case "<": case "[": case "\\": case "]": case "_":
        return true;
      case "`": case "$":
        return (previous !== c) || (lastEscapeEnd === index);
      default:
        if (isGfmAtext(c)) {
          return emailPrevious(previous) ||
            (((c === "h") || (c === "H")) && protocolPrevious(previous)) ||
            (((c === "w") || (c === "W")) && wwwPrevious(previous));
        }
        return false;
    }
  };

  const push = (made) => {
    if (made) {
      nodes.push(made);
      return made.end;
    }
    return -1;
  };

  let index = 0;
  while (index < to) {
    const c = text[index];
    const previous = index > 0 ? text[index - 1] : undefined;
    if (!isBreak(c, previous, index)) {
      if (dataStart < 0) {
        dataStart = index;
      }
      index++;
      continue;
    }
    if (dataStart >= 0) {
      nodes.push(token("data", dataStart, index));
      dataStart = -1;
    }
    let end = -1;
    switch (c) {
      case "\n": case "\r": {
        const eol = lineEndingToken(text, index);
        nodes.push(eol);
        end = eol.end;
        const start = end;
        while ((end < to) && isSpaceTab(text[end])) {
          end++;
        }
        if (end > start) {
          nodes.push(token("linePrefix", start, end));
        }
        break;
      }
      case "\\":
        if ((index + 1 < to) && isEol(text[index + 1])) {
          nodes.push(token("hardBreakEscape", index, index + 1));
          end = index + 1;
        } else {
          end = push(characterEscape(text, index, to));
          if (end >= 0) {
            lastEscapeEnd = end;
          }
        }
        break;
      case "&":
        end = push(characterReference(text, index, to));
        break;
      case "`": case "$":
        // A span that is not closed was read to the end of the text before it failed.
        end = push(span(text, index, to, c, c === "`" ? "codeText" : "mathText", failedSpans, env.partTab));
        if (end < 0) {
          replays.push(index, to);
        }
        break;
      case "*":
        end = attention(index);
        break;
      case "<": {
        autolinkUrlRe.lastIndex = index;
        autolinkEmailRe.lastIndex = index;
        let match = autolinkUrlRe.exec(text);
        let kind = "autolinkProtocol";
        if (!match) {
          match = autolinkEmailRe.exec(text);
          kind = "autolinkEmail";
        }
        if (match) {
          const close = index + match[0].length;
          end = push(token("autolink", index, close, [
            token("autolinkMarker", index, index + 1),
            token(kind, index + 1, close - 1),
            token("autolinkMarker", close - 1, close)
          ]));
        } else {
          end = push(htmlText(text, index, to, env));
          if (end < 0) {
            replays.push(index, scanReach);
          }
        }
        break;
      }
      case "!":
        if ((index + 1 < to) && (text[index + 1] === "[")) {
          const node = token("labelImage", index, index + 2, [ token("labelImageMarker", index, index + 1), token("labelMarker", index + 1, index + 2) ]);
          node.balanced = false;
          node.inactive = false;
          nodes.push(node);
          unbalanced++;
          use("label");
          end = index + 2;
        }
        break;
      case "[": {
        end = push(footnoteCall(index));
        if (end < 0) {
          const node = token("labelLink", index, index + 1, [ token("labelMarker", index, index + 1) ]);
          node.balanced = false;
          node.inactive = false;
          nodes.push(node);
          unbalanced++;
          use("label");
          end = index + 1;
        }
        break;
      }
      case "]":
        end = labelEnd(index);
        if (end < 0) {
          end = imageFootnoteCall(index);
        }
        break;
      default: {
        const open = unbalanced > 0;
        if (!open && emailPrevious(previous)) {
          end = push(emailAutolink(text, index, to));
        }
        if ((end < 0) && (c === "_")) {
          end = attention(index);
        } else if ((end < 0) && !open) {
          if (((c === "h") || (c === "H")) && protocolPrevious(previous)) {
            end = push(protocolAutolink(text, index, to));
          } else if (((c === "w") || (c === "W")) && wwwPrevious(previous)) {
            end = push(wwwAutolink(text, index, to));
          }
        }
        break;
      }
    }
    if (end < 0) {
      dataStart = index;
      index++;
    } else {
      index = end;
    }
  }
  if (dataStart >= 0) {
    nodes.push(token("data", dataStart, to));
  }

  let list = mergeData(nodes);
  resolveSuffixes(text, list, true, finalSuffix);
  for (const name of order) {
    if (name === "attention") {
      list = leftoverToData(resolveAttention(list));
    } else {
      convertLabels(list);
    }
  }
  if (replays.length > 0) {
    // A line ending that was read a second time ends after the prefixes of the next line. See `finalize`.
    const mark = (tokens) => {
      for (const node of tokens) {
        if ((node.eol || (node.type === "lineEnding")) && replayed(node.start, node.end)) {
          node.late = true;
        }
        if (node.children.length > 0) {
          mark(node.children);
        }
      }
    };
    mark(list);
    for (const entry of env.undefinedList) {
      if (entry.env === env) {
        mark([ entry.outer ]);
      }
    }
  }
  return list;
}
