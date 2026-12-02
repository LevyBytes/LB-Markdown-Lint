// Block parsing: containers and leaf blocks, one line at a time.
// Tokens made here carry document offsets. Inline text is queued as jobs and parsed afterwards.

import { isSpaceTab, labelKey, parseDefinitions, parseString, token } from "./inline.mjs";

const atxRe = /^#{1,6}(?=[ \t]|$)/;
const thematicRe = /^([*\-_])(?:[ \t]*\1){2,}[ \t]*$/;
const setextRe = /^(?:=+|-+)[ \t]*$/;
const fenceRe = /^(?:`{3,}|~{3,})/;
const mathRe = /^\${2,}/;
const attributeNameRe = /[-.:_A-Za-z0-9]/;
const punctuationRe = /\p{P}|\p{S}/u;
const whitespaceRe = /\s/;
const rawNames = new Set([ "pre", "script", "style", "textarea" ]);
const blockNames = new Set(("address article aside base basefont blockquote body caption center col colgroup dd details dialog dir div dl dt " +
  "fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hr html iframe legend li link main menu menuitem nav " +
  "noframes ol optgroup option p param search section summary table tbody td tfoot th thead title tr track ul").split(" "));

const isAlpha = (c) => (c !== undefined) && (((c >= "a") && (c <= "z")) || ((c >= "A") && (c <= "Z")));
const isDigit = (c) => (c !== undefined) && (c >= "0") && (c <= "9");
const isAlnum = (c) => isAlpha(c) || isDigit(c);
const eolOf = (line) => (line.next > line.end ? { "start": line.end, "end": line.next } : null);
const lineEnding = (eol) => token("lineEnding", eol.start, eol.end);

// A position in a line. A tab counts as one character and as the columns up to the next tab stop.
class Cursor {
  constructor(text, off, col, rem, end) {
    this.text = text;
    this.off = off;
    this.col = col;
    this.rem = rem;
    this.end = end;
  }

  clone() {
    return new Cursor(this.text, this.off, this.col, this.rem, this.end);
  }

  set(other) {
    this.off = other.off;
    this.col = other.col;
    this.rem = other.rem;
  }

  space() {
    if (this.rem > 0) {
      return true;
    }
    return (this.off < this.end) && isSpaceTab(this.text[this.off]);
  }

  one() {
    if (this.rem > 0) {
      this.rem--;
    } else if (this.text[this.off++] === "\t") {
      this.rem = 3 - (this.col % 4);
    }
    this.col++;
  }

  take(max) {
    let count = 0;
    while ((count < max) && this.space()) {
      this.one();
      count++;
    }
    return count;
  }

  count() {
    return this.clone().take(Number.POSITIVE_INFINITY);
  }

  blank() {
    let off = this.off;
    while ((off < this.end) && isSpaceTab(this.text[off])) {
      off++;
    }
    return off >= this.end;
  }

  ch() {
    return (this.rem > 0) || (this.off >= this.end) ? undefined : this.text[this.off];
  }

  skip(count) {
    this.off += count;
    this.col += count;
  }
}

function takeSpace(cur, max, type) {
  const start = cur.off;
  const size = cur.take(max);
  if (size === 0) {
    return null;
  }
  const made = token(type, start, cur.off);
  made.size = size;
  return made;
}

// The text of several line segments joined, with a map back to document offsets.
export function makeChunk(source, segments) {
  const last = segments.length - 1;
  if (last === 0) {
    return { "text": source.slice(segments[0].start, segments[0].end), "map": null, "base": segments[0].start, "pre": null };
  }
  let length = 0;
  for (let k = 0; k <= last; k++) {
    length += (k === last ? segments[k].end : segments[k].next) - segments[k].start;
  }
  const map = new Int32Array(length + 1);
  const parts = [];
  let pre = null;
  let partTab = null;
  let at = 0;
  for (let k = 0; k <= last; k++) {
    const segment = segments[k];
    const end = k === last ? segment.end : segment.next;
    parts.push(source.slice(segment.start, end));
    for (let off = segment.start; off < end; off++) {
      map[at++] = off;
    }
    if (k < last) {
      const eolAt = at - (segment.next - segment.end);
      if (segments[k + 1].pre && (segments[k + 1].pre.length > 0)) {
        pre = pre || new Map();
        pre.set(eolAt, segments[k + 1].pre);
      }
      if (segments[k + 1].partTab) {
        partTab = partTab || new Map();
        partTab.set(eolAt, segments[k + 1].partTab);
      }
    }
  }
  map[length] = length > 0 ? map[length - 1] + 1 : segments[0].start;
  return { "text": parts.join(""), map, "base": 0, pre, partTab };
}

export function subChunk(chunk, from) {
  if (from === 0) {
    return chunk;
  }
  let pre = null;
  if (chunk.pre) {
    pre = new Map();
    for (const [ key, value ] of chunk.pre) {
      if (key >= from) {
        pre.set(key - from, value);
      }
    }
  }
  let partTab = null;
  if (chunk.partTab) {
    partTab = new Map();
    for (const [ key, value ] of chunk.partTab) {
      if (key >= from) {
        partTab.set(key - from, value);
      }
    }
  }
  return { "text": chunk.text.slice(from), "map": chunk.map ? chunk.map.subarray(from) : null, "base": chunk.base + from, pre, partTab };
}

const chunkStart = (chunk, at) => (chunk.map ? chunk.map[at] : chunk.base + at);
const chunkEnd = (chunk, from, to) => (to === from ? chunkStart(chunk, from) : chunkStart(chunk, to - 1) + 1);

// Where leading whitespace of a line is part of the surrounding token, so no line prefix token is made for it.
const noLinePrefix = new Set([ "definitionLabelString", "referenceString", "gfmFootnoteCallString" ]);

// Give tokens document offsets, and put the prefix tokens of each later line after its line ending.
// A token that ends right after a line ending ends where the next line's own text starts, after that line's prefixes.
export function finalize(chunk, tokens, parentType) {
  const out = [];
  for (const [ index, made ] of tokens.entries()) {
    const from = made.start;
    const to = made.end;
    made.start = chunkStart(chunk, from);
    const endsLine = (made.eol || (made.type === "lineEnding")) && !made.late;
    made.end = (endsLine || (to === from)) ? chunkEnd(chunk, from, to) : chunkStart(chunk, to);
    if (made.children.length > 0) {
      made.children = finalize(chunk, made.children, made.type);
    }
    out.push(made);
    if (made.eol) {
      const pre = chunk.pre?.get(from);
      if (pre) {
        out.push(...pre);
      }
      // The rest of a tab that a container used in part is a line prefix without characters,
      // and inside a code or math span it is data without characters unless data follows it.
      if (chunk.partTab?.has(from)) {
        const next = tokens[index + 1];
        const at = chunkStart(chunk, to);
        if ((parentType === "codeText") || (parentType === "mathText")) {
          if (!next || (next.type !== `${parentType}Data`) || (next.start !== to)) {
            out.push(token(`${parentType}Data`, at, at));
          }
        } else if (!noLinePrefix.has(parentType) && (!next || (next.type !== "linePrefix") || (next.start !== to))) {
          out.push(token("linePrefix", at, at));
        }
      }
    }
  }
  return out;
}

function matchFence(rest) {
  const match = fenceRe.exec(rest);
  if (!match || ((rest[0] === "`") && rest.includes("`", match[0].length))) {
    return null;
  }
  return { "marker": rest[0], "size": match[0].length };
}

function matchMath(rest) {
  const match = mathRe.exec(rest);
  return (!match || rest.includes("$", match[0].length)) ? null : { "size": match[0].length };
}

// Whether the rest of a line after a tag name is one complete tag and nothing else.
function completeTag(rest, index, closing) {
  const length = rest.length;
  let p = index;
  const skipSpace = () => {
    while ((p < length) && isSpaceTab(rest[p])) {
      p++;
    }
  };
  if (closing) {
    skipSpace();
  } else {
    for (;;) {
      skipSpace();
      const c = rest[p];
      if (c === "/") {
        p++;
        break;
      }
      if (!((c === ":") || (c === "_") || isAlpha(c))) {
        break;
      }
      p++;
      while ((p < length) && attributeNameRe.test(rest[p])) {
        p++;
      }
      let quoted = false;
      while (!quoted) {
        skipSpace();
        if (rest[p] !== "=") {
          break;
        }
        p++;
        skipSpace();
        const v = rest[p];
        if ((v === undefined) || (v === "<") || (v === "=") || (v === ">") || (v === "`")) {
          return false;
        }
        if ((v === "\"") || (v === "'")) {
          const close = rest.indexOf(v, p + 1);
          if (close < 0) {
            return false;
          }
          p = close + 1;
          const after = rest[p];
          if (!((after === "/") || (after === ">") || isSpaceTab(after))) {
            return false;
          }
          quoted = true;
        } else {
          while ((p < length) && !"\"'/<=>` \t".includes(rest[p])) {
            p++;
          }
        }
      }
    }
  }
  if (rest[p] !== ">") {
    return false;
  }
  p++;
  skipSpace();
  return p >= length;
}

// The kind of raw HTML block that starts the text, 1 to 7, with where its end condition is looked for.
function htmlStart(rest, interrupt, lazy) {
  if (rest[0] !== "<") {
    return null;
  }
  const c = rest[1];
  if (c === "!") {
    if (rest.startsWith("<!--")) {
      return { "kind": 2, "at": 4, "state": "decl" };
    }
    if (rest.startsWith("<![CDATA[")) {
      return { "kind": 5, "at": 9, "state": "cont" };
    }
    return isAlpha(rest[2]) ? { "kind": 4, "at": 3, "state": "decl" } : null;
  }
  if (c === "?") {
    return { "kind": 3, "at": 2, "state": "decl" };
  }
  const closing = c === "/";
  let p = closing ? 2 : 1;
  if (!isAlpha(rest[p])) {
    return null;
  }
  const nameStart = p;
  while ((p < rest.length) && ((rest[p] === "-") || isAlnum(rest[p]))) {
    p++;
  }
  const d = rest[p];
  if (!((d === undefined) || (d === "/") || (d === ">") || isSpaceTab(d))) {
    return null;
  }
  const name = rest.slice(nameStart, p).toLowerCase();
  const slash = d === "/";
  if (!slash && !closing && rawNames.has(name)) {
    return { "kind": 1, "at": p, "state": "cont" };
  }
  if (blockNames.has(name)) {
    return (slash && (rest[p + 1] !== ">")) ? null : { "kind": 6, "at": 0, "state": "cont" };
  }
  if (interrupt && !lazy) {
    return null;
  }
  return completeTag(rest, p, closing) ? { "kind": 7, "at": 0, "state": "cont" } : null;
}

// Whether a raw HTML block of kind 1 to 5 meets its end condition on this line.
function htmlCloses(kind, line, at, initial) {
  let state = initial;
  let buffer = "";
  for (let p = at; p < line.length; p++) {
    const c = line[p];
    for (;;) {
      if (state === "cont") {
        if ((c === "-") && (kind === 2)) {
          state = "comment";
        } else if ((c === "<") && (kind === 1)) {
          state = "rawOpen";
        } else if ((c === ">") && (kind === 4)) {
          return true;
        } else if ((c === "?") && (kind === 3)) {
          state = "decl";
        } else if ((c === "]") && (kind === 5)) {
          state = "cdata";
        }
        break;
      }
      if (state === "comment") {
        if (c === "-") {
          state = "decl";
          break;
        }
      } else if (state === "rawOpen") {
        if (c === "/") {
          buffer = "";
          state = "rawEnd";
          break;
        }
      } else if (state === "rawEnd") {
        if (c === ">") {
          if (rawNames.has(buffer.toLowerCase())) {
            return true;
          }
        } else if (isAlpha(c) && (buffer.length < 8)) {
          buffer += c;
          break;
        }
      } else if (state === "cdata") {
        if (c === "]") {
          state = "decl";
          break;
        }
      } else {
        if (c === ">") {
          return true;
        }
        if ((c === "-") && (kind === 2)) {
          break;
        }
      }
      state = "cont";
    }
  }
  return false;
}

function tableRowPieces(text, from, to) {
  const pieces = [];
  let p = from;
  while (p < to) {
    const c = text[p];
    const start = p;
    if (c === "|") {
      p++;
      pieces.push(token("tableCellDivider", start, p));
    } else if (isSpaceTab(c)) {
      while ((p < to) && isSpaceTab(text[p])) {
        p++;
      }
      pieces.push(token("whitespace", start, p));
    } else {
      while ((p < to) && (text[p] !== "|") && !isSpaceTab(text[p])) {
        const d = text[p];
        p++;
        if ((d === "\\") && (p < to) && ((text[p] === "\\") || (text[p] === "|"))) {
          p++;
        }
      }
      pieces.push(token("data", start, p));
    }
  }
  return pieces;
}

// The pieces of a table delimiter row at the cursor, or null. The cursor is not kept.
function delimiterRow(text, start, to, unlimitedIndent) {
  const cur = start.clone();
  const pieces = [];
  const prefix = takeSpace(cur, unlimitedIndent ? Number.POSITIVE_INFINITY : 3, "linePrefix");
  if (prefix) {
    pieces.push(prefix);
  }
  if (cur.rem > 0) {
    return null;
  }
  let p = cur.off;
  let count = 0;
  let seen = false;
  const space = () => {
    const from = p;
    while ((p < to) && isSpaceTab(text[p])) {
      p++;
    }
    if (p > from) {
      pieces.push(token("whitespace", from, p));
    }
  };
  let state = "before";
  for (;;) {
    const c = p < to ? text[p] : undefined;
    if (state === "before") {
      if (c === "|") {
        seen = true;
        pieces.push(token("tableCellDivider", p, p + 1));
        p++;
        space();
      } else if ((c !== "-") && (c !== ":")) {
        return null;
      }
      state = "value";
    } else if (state === "value") {
      if (c === undefined) {
        state = "after";
        continue;
      }
      if (c === ":") {
        seen = true;
        pieces.push(token("tableDelimiterMarker", p, p + 1));
        p++;
      } else if (c !== "-") {
        return null;
      }
      count++;
      if (text[p] !== "-" || p >= to) {
        return null;
      }
      const from = p;
      while ((p < to) && (text[p] === "-")) {
        p++;
      }
      pieces.push(token("tableDelimiterFiller", from, p));
      if ((p < to) && (text[p] === ":")) {
        seen = true;
        pieces.push(token("tableDelimiterMarker", p, p + 1));
        p++;
      }
      space();
      state = "after";
    } else {
      if (c === "|") {
        state = "before";
      } else if (c === undefined) {
        return { pieces, count, seen };
      } else {
        return null;
      }
    }
  }
}

const cellDataTypes = new Set([ "data", "tableDelimiterMarker", "tableDelimiterFiller" ]);

// Group the pieces of a table row into cells.
function tableCells(pieces, cellType, makeContent) {
  const cells = [];
  let current = { "from": 0, "first": -1, "last": -1 };
  let pending = null;
  let awaiting = true;
  const flush = (cell, to) => {
    const children = [];
    for (let k = cell.from; k < to; k++) {
      if (k === cell.first) {
        children.push(makeContent(pieces.slice(cell.first, cell.last + 1)));
        k = cell.last;
      } else {
        children.push(pieces[k]);
      }
    }
    if (to > cell.from) {
      cells.push(token(cellType, pieces[cell.from].start, pieces[to - 1].end, children));
    }
  };
  for (let k = 0; k < pieces.length; k++) {
    const type = pieces[k].type;
    if (cellDataTypes.has(type)) {
      awaiting = false;
      if (current.first < 0) {
        if (pending) {
          flush(pending, current.from);
          pending = null;
        }
        current.first = k;
      }
      current.last = k;
    } else if (type === "tableCellDivider") {
      if (awaiting) {
        awaiting = false;
      } else {
        if (pending) {
          flush(pending, current.from);
        }
        pending = current;
        current = { "from": k, "first": -1, "last": -1 };
      }
    }
  }
  flush(pending || current, pieces.length);
  return cells;
}

// Whether a character ends a directive name or an attribute name. A tab does not: it is taken as part of the name.
const nameEnd = (c, allowed) => (c === undefined) || ((c !== "\t") && whitespaceRe.test(c)) || (punctuationRe.test(c) && !allowed.includes(c));

// The attributes of a directive in curly braces, on one line.
function directiveAttributes(text, from, to, base) {
  const out = [ token(`${base}AttributesMarker`, from, from + 1) ];
  let p = from + 1;
  const space = (list) => {
    const start = p;
    while ((p < to) && isSpaceTab(text[p])) {
      p++;
    }
    if (p > start) {
      list.push(token("whitespace", start, p));
    }
  };
  for (;;) {
    const c = p < to ? text[p] : undefined;
    if ((c === "#") || (c === ".")) {
      const type = `${base}Attribute${c === "#" ? "Id" : "Class"}`;
      const d = p + 1 < to ? text[p + 1] : undefined;
      if ((d === undefined) || "\"#'.<=>`} \t".includes(d)) {
        return null;
      }
      let q = p + 2;
      for (;;) {
        const e = q < to ? text[q] : undefined;
        if ((e === undefined) || "\"'<=>`".includes(e)) {
          return null;
        }
        if ("#.} \t".includes(e)) {
          break;
        }
        q++;
      }
      out.push(token(`${base}Attribute`, p, q, [ token(type, p, q, [ token(`${type}Marker`, p, p + 1), token(`${type}Value`, p + 1, q) ]) ]));
      p = q;
    } else if (isSpaceTab(c)) {
      space(out);
    } else if (nameEnd(c, "-_")) {
      break;
    } else {
      const start = p;
      p++;
      while (!nameEnd(p < to ? text[p] : undefined, "-.:_")) {
        p++;
      }
      const children = [ token(`${base}AttributeName`, start, p) ];
      space(children);
      if ((p < to) && (text[p] === "=")) {
        children.push(token(`${base}AttributeInitializerMarker`, p, p + 1));
        p++;
        space(children);
        const v = p < to ? text[p] : undefined;
        if ((v === undefined) || "<=>`}".includes(v)) {
          return null;
        }
        if ((v === "\"") || (v === "'")) {
          const close = text.indexOf(v, p + 1);
          if ((close < 0) || (close >= to)) {
            return null;
          }
          const literal = [ token(`${base}AttributeValueMarker`, p, p + 1) ];
          if (close > p + 1) {
            literal.push(token(`${base}AttributeValue`, p + 1, close, [ token(`${base}AttributeValueData`, p + 1, close) ]));
          }
          literal.push(token(`${base}AttributeValueMarker`, close, close + 1));
          children.push(token(`${base}AttributeValueLiteral`, p, close + 1, literal));
          p = close + 1;
          const after = p < to ? text[p] : undefined;
          if (!((after === "}") || isSpaceTab(after))) {
            return null;
          }
        } else {
          let q = p + 1;
          for (;;) {
            const e = q < to ? text[q] : undefined;
            if ((e === undefined) || "\"'<=>`".includes(e)) {
              return null;
            }
            if ((e === "}") || isSpaceTab(e)) {
              break;
            }
            q++;
          }
          children.push(token(`${base}AttributeValue`, p, q, [ token(`${base}AttributeValueData`, p, q) ]));
          p = q;
        }
      }
      out.push(token(`${base}Attribute`, start, p, children));
    }
  }
  if ((p >= to) || (text[p] !== "}")) {
    return null;
  }
  out.push(token(`${base}AttributesMarker`, p, p + 1));
  return token(`${base}Attributes`, from, p + 1, out);
}

export class Doc {
  constructor(ctx, lines, depth) {
    this.ctx = ctx;
    this.lines = lines;
    this.depth = depth;
    this.root = [];
    this.stack = [];
    this.leaf = null;
    this.eol = null;
    this.li = 0;
    this.keepContainers = false;
  }

  get sink() {
    return this.stack.length > 0 ? this.stack[this.stack.length - 1].token.children : this.root;
  }

  parse() {
    const lines = this.lines;
    for (this.li = 0; this.li < lines.length; this.li++) {
      this.line(lines[this.li]);
    }
    if (lines.length > 0) {
      const last = lines[lines.length - 1];
      // A line ending at the very end is followed by an empty line, and no block quote continues on that.
      // The open block then ends before the line ending, as it does before a lazy line.
      const lazyEnd = Boolean(this.eol) && this.stack.some((entry) => entry.kind === "bq");
      this.closeLeaf(!lazyEnd);
      this.flushEol();
      this.exitContainers(0, last.next);
    }
    return this.root;
  }

  flushEol() {
    if (this.eol) {
      this.sink.push(lineEnding(this.eol));
      this.eol = null;
    }
  }

  // Close containers down to a depth. Trailing line endings move out of each closed container.
  exitContainers(depth, end) {
    while (this.stack.length > depth) {
      const made = this.stack.pop().token;
      const children = made.children;
      let cut = -1;
      for (let k = children.length - 1; k >= 0; k--) {
        const type = children[k].type;
        if ((type === "lineEnding") || (type === "lineEndingBlank")) {
          cut = k;
        } else if ((type !== "linePrefix") && (type !== "listItemIndent")) {
          break;
        }
      }
      if (cut < 0) {
        made.end = end;
      } else {
        const moved = children.splice(cut);
        made.end = moved[0].start;
        let first = true;
        for (const item of moved) {
          if ((item.type === "lineEnding") || (item.type === "lineEndingBlank")) {
            item.type = first ? "lineEnding" : "lineEndingBlank";
            first = false;
          }
        }
        this.sink.push(...moved);
      }
    }
  }

  quotePrefix(cur) {
    const start = cur.off;
    const children = [ token("blockQuoteMarker", start, start + 1) ];
    cur.skip(1);
    if (cur.space()) {
      const from = cur.off;
      cur.one();
      children.push(token("blockQuotePrefixWhitespace", from, cur.off));
    }
    return token("blockQuotePrefix", start, cur.off, children);
  }

  // A list item prefix at the cursor. `list` is the open list for a sibling item, or null for a new list.
  listItem(cur, list, interrupt, initialSize) {
    const text = this.ctx.text;
    const start = cur.off;
    const startCol = cur.col;
    const c = cur.ch();
    const children = [];
    let ordered = false;
    let marker = c;
    if (list ? !list.ordered : ((c === "*") || (c === "+") || (c === "-"))) {
      if (!((c === "*") || (c === "+") || (c === "-")) || (list && (c !== list.marker))) {
        return null;
      }
      if ((c !== "+") && thematicRe.test(text.slice(cur.off, cur.end))) {
        return null;
      }
    } else {
      if (!isDigit(c) || (interrupt && (c !== "1"))) {
        return null;
      }
      let p = cur.off;
      while ((p < cur.end) && isDigit(text[p]) && (p - cur.off < 9)) {
        p++;
      }
      const digits = p - cur.off;
      marker = p < cur.end ? text[p] : undefined;
      if ((interrupt && (digits > 1)) || (list ? marker !== list.marker : ((marker !== ".") && (marker !== ")")))) {
        return null;
      }
      children.push(token("listItemValue", cur.off, p));
      cur.skip(digits);
      ordered = true;
    }
    children.push(token("listItemMarker", cur.off, cur.off + 1));
    cur.skip(1);
    let blank = false;
    if (cur.blank()) {
      if (interrupt) {
        return null;
      }
      blank = true;
    } else {
      const count = cur.count();
      if (count === 0) {
        return null;
      }
      const from = cur.off;
      cur.take(this.ctx.noIndented ? Number.POSITIVE_INFINITY : (count <= 4 ? count : 1));
      children.push(token("listItemPrefixWhitespace", from, cur.off));
    }
    return {
      "prefix": token("listItemPrefix", start, cur.off, children),
      "size": initialSize + (blank ? 1 : 0) + (cur.col - startCol),
      blank,
      ordered,
      marker
    };
  }

  // A footnote definition start at the cursor: the label, the colon and the whitespace after it.
  footnoteStart(cur) {
    const text = this.ctx.text;
    const start = cur.off;
    const end = cur.end;
    if ((cur.ch() !== "[") || (start + 1 >= end) || (text[start + 1] !== "^")) {
      return null;
    }
    let p = start + 2;
    let size = 0;
    for (;;) {
      const c = p < end ? text[p] : undefined;
      if ((size > 999) || (c === undefined) || (c === "[") || isSpaceTab(c) || ((c === "]") && (size === 0))) {
        return null;
      }
      if (c === "]") {
        break;
      }
      size++;
      p++;
      if ((c === "\\") && (p < end) && ((text[p] === "[") || (text[p] === "\\") || (text[p] === "]"))) {
        p++;
        size++;
      }
    }
    if ((p + 1 >= end) || (text[p + 1] !== ":")) {
      return null;
    }
    const children = [
      token("gfmFootnoteDefinitionLabel", start, p + 1, [
        token("gfmFootnoteDefinitionLabelMarker", start, start + 1),
        token("gfmFootnoteDefinitionMarker", start + 1, start + 2),
        token("gfmFootnoteDefinitionLabelString", start + 2, p, parseString(text, start + 2, p)),
        token("gfmFootnoteDefinitionLabelMarker", p, p + 1)
      ]),
      token("definitionMarker", p + 1, p + 2)
    ];
    const identifier = labelKey(text.slice(start + 2, p));
    cur.skip(p + 2 - start);
    const space = takeSpace(cur, Number.POSITIVE_INFINITY, "gfmFootnoteDefinitionWhitespace");
    if (space) {
      children.push(space);
    }
    return { children, identifier, start };
  }

  // Whether a new container starts at the cursor. The cursor is not moved.
  peekContainer(start, interrupt) {
    const cur = start.clone();
    const prefix = cur.take(this.ctx.noIndented ? Number.POSITIVE_INFINITY : 3);
    const c = cur.ch();
    if (c === ">") {
      return true;
    }
    if (c === "[") {
      return this.footnoteStart(cur) !== null;
    }
    return this.listItem(cur, null, interrupt, prefix) !== null;
  }

  openContainers(cur, interrupt) {
    const ctx = this.ctx;
    for (;;) {
      const save = cur.clone();
      const prefix = takeSpace(cur, ctx.noIndented ? Number.POSITIVE_INFINITY : 3, "linePrefix");
      const c = cur.ch();
      let entry = null;
      if (c === ">") {
        const start = cur.off;
        entry = { "kind": "bq", "token": token("blockQuote", start, start, [ this.quotePrefix(cur) ]) };
      } else if (c === "[") {
        const footnote = this.footnoteStart(cur);
        if (footnote) {
          ctx.define(ctx.footnotes, footnote.identifier, this.depth);
          entry = { "kind": "fn", "token": token("gfmFootnoteDefinition", footnote.start, footnote.start, footnote.children) };
        }
      } else {
        const item = this.listItem(cur, null, interrupt, prefix ? prefix.size : 0);
        if (item) {
          entry = {
            "kind": "list",
            "token": token(item.ordered ? "listOrdered" : "listUnordered", item.prefix.start, item.prefix.start, [ item.prefix ]),
            "ordered": item.ordered,
            "marker": item.marker,
            "size": item.size,
            "initialBlank": item.blank,
            "furtherBlank": false
          };
        }
      }
      if (!entry) {
        cur.set(save);
        return;
      }
      const sink = this.sink;
      if (prefix) {
        sink.push(prefix);
      }
      sink.push(entry.token);
      this.stack.push(entry);
    }
  }

  // Continue one open container on a line. Returns 0 when it ends, 1 when it continues, 2 for a sibling list item.
  continueContainer(entry, cur, pre) {
    const maxPrefix = this.ctx.noIndented ? Number.POSITIVE_INFINITY : 3;
    const save = cur.clone();
    if (entry.kind === "bq") {
      const prefix = takeSpace(cur, maxPrefix, "linePrefix");
      if (cur.ch() !== ">") {
        cur.set(save);
        return 0;
      }
      if (prefix) {
        pre.push(prefix);
      }
      pre.push(this.quotePrefix(cur));
      return 1;
    }
    if (entry.kind === "fn") {
      if (cur.blank()) {
        return 1;
      }
      const indent = takeSpace(cur, 4, "gfmFootnoteDefinitionIndent");
      if (indent && (indent.size === 4)) {
        pre.push(indent);
        return 1;
      }
      cur.set(save);
      // Without any whitespace here the check looks at the token before it, so a definition directly inside
      // another one continues on the indent of the outer one.
      const tail = pre.length > this.preBase ? pre[pre.length - 1] : null;
      return (!indent && tail && (tail.type === "gfmFootnoteDefinitionIndent")) ? 1 : 0;
    }
    if (cur.blank()) {
      entry.furtherBlank = entry.furtherBlank || entry.initialBlank;
      const indent = takeSpace(cur, entry.size, "listItemIndent");
      if (indent) {
        pre.push(indent);
      }
      return 1;
    }
    const further = entry.furtherBlank;
    entry.furtherBlank = false;
    entry.initialBlank = false;
    if (!further && cur.space()) {
      const indent = takeSpace(cur, entry.size, "listItemIndent");
      if (indent.size === entry.size) {
        pre.push(indent);
        return 1;
      }
      cur.set(save);
    }
    const prefix = takeSpace(cur, maxPrefix, "linePrefix");
    const item = this.listItem(cur, entry, false, prefix ? prefix.size : 0);
    if (!item) {
      cur.set(save);
      return 0;
    }
    if (prefix) {
      pre.push(prefix);
    }
    pre.push(item.prefix);
    entry.size = item.size;
    entry.initialBlank = item.blank;
    return 2;
  }

  // The cursor after every open container continued on a line, or null. Nothing is changed.
  peekContinue(line) {
    const cur = new Cursor(this.ctx.text, line.off, line.col, line.rem, line.end);
    const maxPrefix = this.ctx.noIndented ? Number.POSITIVE_INFINITY : 3;
    if (cur.blank()) {
      return null;
    }
    // Whether the last prefix was the indent of a footnote definition. See `continueContainer`.
    let afterIndent = false;
    for (const entry of this.stack) {
      if (entry.kind === "bq") {
        cur.take(maxPrefix);
        if (cur.ch() !== ">") {
          return null;
        }
        cur.skip(1);
        if (cur.space()) {
          cur.one();
        }
        afterIndent = false;
      } else if (entry.kind === "fn") {
        if (cur.space()) {
          if (cur.take(4) !== 4) {
            return null;
          }
          afterIndent = true;
        } else if (!afterIndent) {
          return null;
        }
      } else if (entry.furtherBlank || !cur.space() || (cur.take(entry.size) !== entry.size)) {
        return null;
      } else {
        afterIndent = false;
      }
    }
    return cur;
  }

  line(line) {
    const ctx = this.ctx;
    const cur = new Cursor(ctx.text, line.off, line.col, line.rem, line.end);
    const pre = line.pre ? line.pre.slice() : [];
    this.preBase = pre.length;
    const previousEnd = this.li > 0 ? this.lines[this.li - 1].next : line.off;
    let continued = 0;
    let sibling = false;
    for (const entry of this.stack) {
      const result = this.continueContainer(entry, cur, pre);
      if (result === 0) {
        break;
      }
      continued++;
      if (result === 2) {
        sibling = true;
        break;
      }
    }
    if (sibling) {
      this.closeLeaf(true);
      this.flushEol();
      this.exitContainers(continued, previousEnd);
      this.sink.push(...pre);
      this.openContainers(cur, false);
      this.flowStart(line, cur);
      return;
    }
    const all = continued === this.stack.length;
    if ((line.next === line.end) && (cur.off === line.end) && (cur.rem === 0) && (cur.off > line.off)) {
      // Nothing is left of the last line once the containers took their part. The input ends here: the open
      // block ends before this line's prefixes, and the prefixes stay in the innermost container that was open.
      this.closeLeaf(all);
      this.flushEol();
      this.sink.push(...pre);
      return;
    }
    if (all && this.leaf && this.leaf.concrete) {
      this.flowLine(line, cur, pre, false, continued, previousEnd);
      return;
    }
    const interrupt = all && Boolean(this.leaf && this.leaf.spans);
    if (this.peekContainer(cur, interrupt)) {
      this.closeLeaf(true);
      this.flushEol();
      this.sink.push(...pre);
      this.exitContainers(continued, cur.off);
      this.openContainers(cur, interrupt);
      this.flowStart(line, cur);
      return;
    }
    const lazy = !all;
    ctx.lazy[line.index] = lazy;
    this.flowLine(line, cur, pre, lazy, continued, previousEnd);
  }

  flowLine(line, cur, pre, lazy, continued, previousEnd) {
    if (this.leaf && this.leafContinue(this.leaf, line, cur, pre, lazy)) {
      return;
    }
    this.flushEol();
    if (lazy && !this.keepContainers) {
      this.exitContainers(continued, previousEnd);
    }
    this.keepContainers = false;
    this.sink.push(...pre);
    this.flowStart(line, cur);
  }

  // Which block construct, other than a paragraph, starts at the cursor.
  constructAt(line, cur, interrupt, lazy, withTable) {
    const ctx = this.ctx;
    const text = ctx.text;
    if (cur.rem > 0) {
      return null;
    }
    const rest = text.slice(cur.off, line.end);
    switch (rest[0]) {
      case "#":
        if (atxRe.test(rest)) {
          return "atx";
        }
        break;
      case "*": case "-": case "_":
        if (thematicRe.test(rest)) {
          return "thematic";
        }
        break;
      case "<": {
        const html = ctx.noHtml ? null : htmlStart(rest, interrupt, lazy);
        if (html) {
          return html.kind === 7 ? "htmlComplete" : "html";
        }
        break;
      }
      case "`": case "~":
        if (matchFence(rest)) {
          return "fence";
        }
        break;
      case "$":
        if (matchMath(rest)) {
          return "math";
        }
        break;
      case ":":
        if (this.directiveHead(cur.off, line.end, "directiveContainer", true) || this.directiveHead(cur.off, line.end, "directiveLeaf", true)) {
          return "directive";
        }
        break;
      default:
        break;
    }
    return (withTable && this.tableHead(line, cur)) ? "table" : null;
  }

  // A table header row at the cursor, when the next line is its delimiter row.
  tableHead(line, cur) {
    const text = this.ctx.text;
    if ((cur.rem > 0) || (line.next === line.end)) {
      return null;
    }
    const next = this.lines[this.li + 1];
    if (!next) {
      return null;
    }
    const pieces = tableRowPieces(text, cur.off, line.end);
    let seen = text[cur.off] !== "|";
    let sizeB = seen ? 1 : 0;
    let size = 0;
    for (const piece of pieces) {
      if (piece.type !== "whitespace") {
        sizeB++;
        if (seen) {
          seen = false;
          size++;
        }
        if (piece.type === "tableCellDivider") {
          seen = true;
        }
      }
    }
    if (sizeB <= 1) {
      return null;
    }
    const after = this.peekContinue(next);
    if (!after || this.peekContainer(after, true)) {
      return null;
    }
    const row = delimiterRow(text, after, next.end, this.ctx.noIndented);
    return (row && row.seen && (row.count === size)) ? { pieces } : null;
  }

  tableRow(pieces, rowType, cellType, start, end) {
    const ctx = this.ctx;
    const makeContent = (data) => {
      const content = token("tableContent", data[0].start, data[data.length - 1].end);
      if (cellType === "tableDelimiter") {
        content.children = data;
      } else {
        ctx.job(content, ctx.single(content.start, content.end), true, this.depth);
      }
      return content;
    };
    return token(rowType, start, end, tableCells(pieces, cellType, makeContent));
  }

  // The tokens of a directive's opening line: sequence, name, label, attributes and whitespace.
  directiveHead(from, to, base, testOnly) {
    const ctx = this.ctx;
    const text = ctx.text;
    let p = from;
    while ((p < to) && (text[p] === ":")) {
      p++;
    }
    const colons = p - from;
    if (base === "directiveContainer" ? colons < 3 : colons !== 2) {
      return null;
    }
    const children = [ token(`${base}Sequence`, from, p) ];
    const nameStart = p;
    if (nameEnd(p < to ? text[p] : undefined, "")) {
      return null;
    }
    p++;
    while (!nameEnd(p < to ? text[p] : undefined, "-_")) {
      p++;
    }
    if ((text[p - 1] === "-") || (text[p - 1] === "_")) {
      return null;
    }
    children.push(token(`${base}Name`, nameStart, p));
    let labelJob = null;
    if ((p < to) && (text[p] === "[")) {
      const open = p;
      let balance = 0;
      p++;
      for (;;) {
        const c = p < to ? text[p] : undefined;
        if (c === undefined) {
          return null;
        }
        if (c === "[") {
          if (++balance > 32) {
            return null;
          }
        } else if (c === "]") {
          if (balance === 0) {
            break;
          }
          balance--;
        } else if ((c === "\\") && (p + 1 < to) && "[\\]".includes(text[p + 1])) {
          p++;
        }
        p++;
      }
      const labelChildren = [ token(`${base}LabelMarker`, open, open + 1) ];
      if (p > open + 1) {
        labelJob = token(`${base}LabelString`, open + 1, p);
        labelChildren.push(labelJob);
      }
      labelChildren.push(token(`${base}LabelMarker`, p, p + 1));
      children.push(token(`${base}Label`, open, p + 1, labelChildren));
      p++;
    }
    if ((p < to) && (text[p] === "{")) {
      const attributes = directiveAttributes(text, p, to, base);
      if (!attributes) {
        return null;
      }
      children.push(attributes);
      p = attributes.end;
    }
    const spaceStart = p;
    while ((p < to) && isSpaceTab(text[p])) {
      p++;
    }
    if (p < to) {
      return null;
    }
    if (p > spaceStart) {
      children.push(token("whitespace", spaceStart, p));
    }
    if (!testOnly && labelJob) {
      ctx.job(labelJob, ctx.single(labelJob.start, labelJob.end), false, this.depth);
    }
    return { children, colons };
  }

  // Start a block at the cursor when no leaf block is open.
  flowStart(line, cur) {
    const ctx = this.ctx;
    const text = ctx.text;
    const sink = this.sink;
    if (cur.blank()) {
      const prefix = takeSpace(cur, Number.POSITIVE_INFINITY, "linePrefix");
      if (prefix) {
        sink.push(prefix);
      }
      if (line.next > line.end) {
        sink.push(token("lineEndingBlank", line.end, line.next));
      }
      this.eol = null;
      return;
    }
    this.eol = eolOf(line);
    const indent = cur.count();
    if (!ctx.noIndented && (indent >= 4)) {
      const start = cur.off;
      cur.take(4);
      const children = [ token("linePrefix", start, cur.off) ];
      if (line.end > cur.off) {
        children.push(token("codeFlowValue", cur.off, line.end));
      }
      const made = token("codeIndented", start, line.end, children);
      sink.push(made);
      // Indented code that starts on a lazy line ends with that line, so the next line does not interrupt anything.
      const lazyStart = Boolean(ctx.lazy[line.index]);
      this.leaf = { "kind": "codeIndented", "spans": !lazyStart, "token": made, "pending": [], lazyStart };
      return;
    }
    const prefix = takeSpace(cur, Number.POSITIVE_INFINITY, "linePrefix");
    const start = cur.off;
    const end = line.end;
    const kind = this.constructAt(line, cur, false, Boolean(ctx.lazy[line.index]), true);
    const html = (kind === "html") || (kind === "htmlComplete");
    if (prefix && !html) {
      sink.push(prefix);
    }
    const rest = text.slice(start, end);
    switch (html ? "html" : kind) {
      case "atx":
        sink.push(this.atx(start, end));
        return;
      case "thematic": {
        const children = [];
        let p = start;
        while (p < end) {
          const from = p;
          const space = isSpaceTab(text[p]);
          while ((p < end) && (isSpaceTab(text[p]) === space)) {
            p++;
          }
          children.push(token(space ? "whitespace" : "thematicBreakSequence", from, p));
        }
        sink.push(token("thematicBreak", start, end, children));
        return;
      }
      case "html": {
        const info = htmlStart(rest, false, Boolean(ctx.lazy[line.index]));
        const from = prefix ? prefix.start : start;
        const made = token("htmlFlow", from, end, [ token("htmlFlowData", from, end) ]);
        sink.push(made);
        if ((info.kind >= 6) || !htmlCloses(info.kind, rest, info.at, info.state)) {
          this.leaf = { "kind": "htmlFlow", "concrete": true, "spans": true, "token": made, "hkind": info.kind };
        }
        return;
      }
      case "fence": case "math": {
        const fenced = kind === "fence";
        const info = fenced ? matchFence(rest) : matchMath(rest);
        const base = fenced ? "codeFencedFence" : "mathFlowFence";
        let p = start + info.size;
        const children = [ token(`${base}Sequence`, start, p) ];
        const space = () => {
          const from = p;
          while ((p < end) && isSpaceTab(text[p])) {
            p++;
          }
          if (p > from) {
            children.push(token("whitespace", from, p));
          }
        };
        space();
        if (fenced && (p < end)) {
          const from = p;
          while ((p < end) && !isSpaceTab(text[p])) {
            p++;
          }
          children.push(token(`${base}Info`, from, p, parseString(text, from, p)));
          space();
        }
        if (p < end) {
          children.push(token(`${base}Meta`, p, end, parseString(text, p, end)));
        }
        const made = token(fenced ? "codeFenced" : "mathFlow", start, end, [ token(base, start, end, children) ]);
        sink.push(made);
        this.leaf = {
          "kind": fenced ? "codeFenced" : "mathFlow", "concrete": true, "spans": true, "token": made,
          "marker": fenced ? info.marker : "$", "size": info.size, indent
        };
        return;
      }
      case "directive": {
        const container = this.directiveHead(start, end, "directiveContainer", false);
        if (container) {
          const made = token("directiveContainer", start, end, [ token("directiveContainerFence", start, end, container.children) ]);
          sink.push(made);
          this.leaf = { "kind": "directive", "concrete": true, "spans": true, "token": made, "size": container.colons, indent, "content": null, "lines": [] };
        } else {
          sink.push(token("directiveLeaf", start, end, this.directiveHead(start, end, "directiveLeaf", false).children));
        }
        return;
      }
      case "table": {
        const head = this.tableHead(line, cur);
        const row = this.tableRow(head.pieces, "tableRow", "tableHeader", start, end);
        const headToken = token("tableHead", start, end, [ row ]);
        const made = token("table", start, end, [ headToken ]);
        sink.push(made);
        this.leaf = { "kind": "table", "spans": true, "token": made, "head": headToken, "body": null, "awaiting": true };
        return;
      }
      default:
        this.leaf = { "kind": "content", "spans": true, "segments": [ { start, end, "next": line.next, "pre": null } ] };
    }
  }

  atx(start, end) {
    const ctx = this.ctx;
    const text = ctx.text;
    let p = start;
    while (text[p] === "#") {
      p++;
    }
    const children = [ token("atxHeadingSequence", start, p) ];
    const pieces = [];
    while (p < end) {
      const from = p;
      const c = text[p];
      if (isSpaceTab(c)) {
        while ((p < end) && isSpaceTab(text[p])) {
          p++;
        }
        pieces.push(token("whitespace", from, p));
      } else if (c === "#") {
        while ((p < end) && (text[p] === "#")) {
          p++;
        }
        pieces.push(token("atxHeadingSequence", from, p));
      } else {
        while ((p < end) && (text[p] !== "#") && !isSpaceTab(text[p])) {
          p++;
        }
        pieces.push(token("atxHeadingText", from, p));
      }
    }
    const first = (pieces.length > 0) && (pieces[0].type === "whitespace") ? 1 : 0;
    let last = pieces.length - 1;
    if ((last > first) && (pieces[last].type === "whitespace")) {
      last--;
    }
    if ((last >= 0) && (pieces[last].type === "atxHeadingSequence") &&
      ((first === last) || ((last >= first + 2) && (pieces[last - 1].type === "whitespace")))) {
      last -= first === last ? 1 : 2;
    }
    if (last >= first) {
      const content = token("atxHeadingText", pieces[first].start, pieces[last].end);
      ctx.job(content, ctx.single(content.start, content.end), true, this.depth);
      children.push(...pieces.slice(0, first), content, ...pieces.slice(last + 1));
    } else {
      children.push(...pieces);
    }
    return token("atxHeading", start, end, children);
  }

  // Offer a line to the open leaf block. Returns true when the leaf took the line.
  leafContinue(leaf, line, cur, pre, lazy) {
    const ctx = this.ctx;
    const text = ctx.text;
    const eol = this.eol;
    switch (leaf.kind) {
      case "content": {
        if (cur.blank()) {
          break;
        }
        const probe = cur.clone();
        const indent = probe.take(Number.POSITIVE_INFINITY);
        if (ctx.noIndented || (indent < 4)) {
          if (!lazy && (probe.rem === 0) && setextRe.test(text.slice(probe.off, line.end))) {
            this.leaf = null;
            return this.closeContent(leaf, { line, probe, pre, "prefix": indent > 0 ? token("linePrefix", cur.off, probe.off) : null });
          }
          const kind = this.constructAt(line, probe, true, lazy, true);
          if (kind) {
            // A table header and a complete HTML tag need the next line before they end the paragraph,
            // so on a lazy line the containers stay open.
            this.keepContainers = lazy && ((kind === "table") || ((kind === "htmlComplete") && (line.next > line.end)));
            break;
          }
        }
        leaf.segments.push({ "start": cur.off, "end": line.end, "next": line.next, pre, "partTab": cur.rem });
        this.eol = eolOf(line);
        return true;
      }
      case "codeIndented": {
        if (leaf.lazyStart || lazy) {
          break;
        }
        const children = leaf.token.children;
        const indent = cur.count();
        if (indent >= 4) {
          for (const item of leaf.pending) {
            children.push(lineEnding(item.eol), ...item.pre);
            if (item.prefix) {
              children.push(item.prefix);
            }
          }
          leaf.pending = [];
          children.push(lineEnding(eol), ...pre, takeSpace(cur, 4, "linePrefix"));
          if ((line.end > cur.off) || (cur.rem > 0)) {
            children.push(token("codeFlowValue", cur.off, line.end));
          }
          leaf.token.end = line.end;
          this.eol = eolOf(line);
          return true;
        }
        if (cur.blank()) {
          leaf.pending.push({ eol, pre, "prefix": takeSpace(cur, Number.POSITIVE_INFINITY, "linePrefix") });
          this.eol = eolOf(line);
          return true;
        }
        break;
      }
      case "codeFenced": case "mathFlow": {
        if (lazy) {
          break;
        }
        const fenced = leaf.kind === "codeFenced";
        const children = leaf.token.children;
        const probe = cur.clone();
        const prefix = takeSpace(probe, (fenced && ctx.noIndented) || (!fenced && ctx.noIndented) ? Number.POSITIVE_INFINITY : 3, "linePrefix");
        let p = probe.off;
        while ((p < line.end) && (text[p] === leaf.marker)) {
          p++;
        }
        let q = p;
        while ((q < line.end) && isSpaceTab(text[q])) {
          q++;
        }
        children.push(lineEnding(eol), ...pre);
        this.eol = eolOf(line);
        leaf.token.end = line.end;
        if ((probe.rem === 0) && (p - probe.off >= leaf.size) && (q === line.end)) {
          const base = fenced ? "codeFencedFence" : "mathFlowFence";
          const fence = [ token(`${base}Sequence`, probe.off, p) ];
          if (q > p) {
            fence.push(token("whitespace", p, q));
          }
          if (prefix && fenced) {
            fence.unshift(prefix);
          } else if (prefix) {
            children.push(prefix);
          }
          children.push(token(base, prefix && fenced ? prefix.start : probe.off, line.end, fence));
          this.leaf = null;
          return true;
        }
        if ((leaf.indent > 0) && cur.space()) {
          children.push(takeSpace(cur, leaf.indent, "linePrefix"));
        }
        // The rest of a tab that the prefixes used in part counts as content, so it gives a value without characters.
        if ((line.end > cur.off) || (cur.rem > 0)) {
          children.push(token(fenced ? "codeFlowValue" : "mathFlowValue", cur.off, line.end));
        }
        return true;
      }
      case "htmlFlow": {
        if (lazy || ((leaf.hkind >= 6) && cur.blank())) {
          break;
        }
        const children = leaf.token.children;
        children.push(lineEnding(eol), ...pre);
        if (line.end > cur.off) {
          children.push(token("htmlFlowData", cur.off, line.end));
        }
        leaf.token.end = line.end;
        this.eol = eolOf(line);
        if ((leaf.hkind < 6) && htmlCloses(leaf.hkind, text.slice(cur.off, line.end), 0, "cont")) {
          this.leaf = null;
        }
        return true;
      }
      case "table": {
        if (leaf.awaiting) {
          const row = delimiterRow(text, cur, line.end, ctx.noIndented);
          if (!row) {
            break;
          }
          leaf.head.children.push(lineEnding(eol), ...pre, this.tableRow(row.pieces, "tableDelimiterRow", "tableDelimiter", cur.off, line.end));
          leaf.head.end = line.end;
          leaf.token.end = line.end;
          leaf.awaiting = false;
          leaf.spans = false;
          this.eol = eolOf(line);
          return true;
        }
        if (lazy || cur.blank()) {
          break;
        }
        const probe = cur.clone();
        const prefix = takeSpace(probe, Number.POSITIVE_INFINITY, "linePrefix");
        if ((!ctx.noIndented && prefix && (prefix.size >= 4)) || this.constructAt(line, probe, false, false, false)) {
          break;
        }
        const target = leaf.body ? leaf.body.children : leaf.token.children;
        target.push(lineEnding(eol), ...pre);
        if (prefix) {
          target.push(prefix);
        }
        if (!leaf.body) {
          leaf.body = token("tableBody", probe.off, line.end);
          leaf.token.children.push(leaf.body);
        }
        leaf.body.children.push(this.tableRow(tableRowPieces(text, probe.off, line.end), "tableRow", "tableData", probe.off, line.end));
        leaf.body.end = line.end;
        leaf.token.end = line.end;
        this.eol = eolOf(line);
        return true;
      }
      case "directive": {
        if (lazy) {
          break;
        }
        const made = leaf.token;
        let linePre = pre;
        if (!leaf.content) {
          made.children.push(lineEnding(eol), ...pre);
          linePre = [];
          leaf.content = token("directiveContainerContent", cur.off, cur.off);
          made.children.push(leaf.content);
        }
        const probe = cur.clone();
        const prefix = takeSpace(probe, 3, "linePrefix");
        let p = probe.off;
        while ((p < line.end) && (text[p] === ":")) {
          p++;
        }
        let q = p;
        while ((q < line.end) && isSpaceTab(text[q])) {
          q++;
        }
        this.eol = eolOf(line);
        if ((probe.rem === 0) && (p - probe.off >= leaf.size) && (q === line.end)) {
          this.leaf = null;
          const children = this.nested(leaf);
          children.push(...linePre);
          if (prefix) {
            children.push(prefix);
          }
          const fence = [ token("directiveContainerSequence", probe.off, p) ];
          if (q > p) {
            fence.push(token("whitespace", p, q));
          }
          children.push(token("directiveContainerFence", probe.off, line.end, fence));
          leaf.content.children = children;
          leaf.content.end = line.end;
          made.end = line.end;
          return true;
        }
        if ((leaf.indent > 0) && cur.space()) {
          linePre.push(takeSpace(cur, leaf.indent, "linePrefix"));
        }
        leaf.lines.push({ "index": line.index, "off": cur.off, "col": cur.col, "rem": cur.rem, "end": line.end, "next": line.next, "pre": linePre });
        return true;
      }
      default:
        break;
    }
    this.closeLeaf(false);
    return false;
  }

  nested(leaf) {
    return leaf.lines.length > 0 ? new Doc(this.ctx, leaf.lines, this.depth + 1).parse() : [];
  }

  // Close the open leaf block. `flowClosed` is true when a container or the end of input closes it.
  closeLeaf(flowClosed) {
    const leaf = this.leaf;
    if (!leaf) {
      return;
    }
    this.leaf = null;
    const eol = this.eol;
    switch (leaf.kind) {
      case "content":
        this.closeContent(leaf, null);
        break;
      case "codeIndented":
        if (leaf.pending.length > 0) {
          const sink = this.sink;
          let first = true;
          for (const item of leaf.pending) {
            sink.push(token(first ? "lineEnding" : "lineEndingBlank", item.eol.start, item.eol.end), ...item.pre);
            if (item.prefix) {
              sink.push(item.prefix);
            }
            first = false;
          }
          if (eol) {
            sink.push(token("lineEndingBlank", eol.start, eol.end));
          }
          this.eol = null;
        }
        break;
      case "codeFenced": case "mathFlow": case "htmlFlow":
        if (flowClosed && eol && !((leaf.kind === "htmlFlow") && (leaf.hkind >= 6))) {
          leaf.token.children.push(lineEnding(eol));
          leaf.token.end = eol.end;
          this.eol = null;
        }
        break;
      case "directive":
        if (!leaf.content) {
          if (flowClosed && eol) {
            leaf.token.children.push(lineEnding(eol));
            leaf.token.end = eol.end;
            this.eol = null;
          }
        } else if (leaf.lines.length > 0) {
          const last = leaf.lines[leaf.lines.length - 1];
          if (flowClosed) {
            this.eol = null;
          } else {
            last.next = last.end;
          }
          leaf.content.children = this.nested(leaf);
          leaf.content.end = last.next;
          leaf.token.end = last.next;
          if (!flowClosed && (leaf.lines.length === 1) && (last.off === last.end) && (leaf.content.children.length === 0)) {
            // An empty first line before a lazy line: the container has no content.
            leaf.token.children.pop();
          }
        }
        break;
      default:
        break;
    }
  }

  // Close a content block. With `setext`, the current line is an underline that may turn the paragraph into a heading.
  closeContent(leaf, setext) {
    const ctx = this.ctx;
    const sink = this.sink;
    const chunk = makeChunk(ctx.text, leaf.segments);
    const length = chunk.text.length;
    const parsed = parseDefinitions(chunk.text, (identifier) => ctx.define(ctx.definitions, identifier, this.depth));
    const start = chunkStart(chunk, 0);
    const end = chunkEnd(chunk, 0, length);
    const children = finalize(chunk, parsed.tokens);
    if (parsed.rest < 0) {
      sink.push(token("content", start, end, children));
      return false;
    }
    const paragraph = token("paragraph", chunkStart(chunk, parsed.rest), end);
    ctx.job(paragraph, subChunk(chunk, parsed.rest), true, this.depth);
    if (!setext) {
      children.push(paragraph);
      sink.push(token("content", start, end, children));
      return false;
    }
    let lastDefinition = -1;
    for (let k = children.length - 1; k >= 0; k--) {
      if (children[k].type === "definition") {
        lastDefinition = k;
        break;
      }
    }
    if (lastDefinition >= 0) {
      sink.push(token("content", start, children[lastDefinition].end, children.slice(0, lastDefinition + 1)), ...children.slice(lastDefinition + 1));
    }
    const { line, probe, pre, prefix } = setext;
    const text = ctx.text;
    let p = probe.off;
    while ((p < line.end) && !isSpaceTab(text[p])) {
      p++;
    }
    const underline = [ token("setextHeadingLineSequence", probe.off, p) ];
    if (line.end > p) {
      underline.push(token("lineSuffix", p, line.end));
    }
    paragraph.type = "setextHeadingText";
    const heading = [ paragraph, lineEnding(this.eol), ...pre ];
    if (prefix) {
      heading.push(prefix);
    }
    heading.push(token("setextHeadingLine", probe.off, line.end, underline));
    sink.push(token("setextHeading", start, line.end, heading));
    this.eol = eolOf(line);
    return true;
  }
}
