// The markdown parser: text in, a tree of tokens out.
// A token is { type, startLine, startColumn, endLine, endColumn, text, children, parent }.
// Lines and columns start at 1, the end is exclusive, and `text` is the source between start and end.

import { Doc, finalize } from "./blocks.mjs";
import { parseText } from "./inline.mjs";

const newlineRe = /\r\n?|\n/g;

// Whether a raw HTML block token is exactly one HTML comment.
export function isHtmlFlowComment(token) {
  const { text, type } = token;
  if ((type === "htmlFlow") && text.startsWith("<!--") && text.endsWith("-->")) {
    const comment = text.slice(4, -3);
    return !comment.startsWith(">") && !comment.startsWith("->") && !comment.endsWith("-");
  }
  return false;
}

function isDefined(map, identifier, depth, seq) {
  const list = map.get(identifier);
  return Boolean(list) && list.some((item) => (item.depth <= depth) || ((item.depth === depth + 1) && (item.seq < seq)));
}

function parseInternal(markdown, reparse, lineDelta, ancestor) {
  const lines = [];
  const lineStarts = [ 0 ];
  const re = new RegExp(newlineRe.source, "g");
  let off = 0;
  let match = null;
  while ((match = re.exec(markdown)) !== null) {
    lines.push({ "index": lines.length, off, "col": 0, "rem": 0, "end": match.index, "next": re.lastIndex, "pre": null });
    off = re.lastIndex;
    lineStarts.push(off);
  }
  if (off < markdown.length) {
    lines.push({ "index": lines.length, off, "col": 0, "rem": 0, "end": markdown.length, "next": markdown.length, "pre": null });
  }

  const jobs = [];
  const ctx = {
    "text": markdown,
    "noIndented": reparse,
    "noHtml": reparse,
    "lazy": [],
    "definitions": new Map(),
    "footnotes": new Map(),
    "seq": 0,
    define(map, identifier, depth) {
      let list = map.get(identifier);
      if (!list) {
        list = [];
        map.set(identifier, list);
      }
      list.push({ depth, "seq": ctx.seq++ });
    },
    job(token, chunk, suffix, depth) {
      jobs.push({ token, chunk, suffix, depth, "seq": ctx.seq++ });
    },
    single(start, end) {
      return { "text": markdown.slice(start, end), "map": null, "base": start, "pre": null };
    }
  };
  const root = new Doc(ctx, lines, 0).parse();

  // The columns a tab at a document offset fills: up to the next tab stop of its line.
  const tabWidth = (offset) => {
    let start = offset;
    while ((start > 0) && (markdown[start - 1] !== "\n") && (markdown[start - 1] !== "\r")) {
      start--;
    }
    let column = 0;
    for (let k = start; k < offset; k++) {
      column += (markdown[k] === "\t") ? 4 - (column % 4) : 1;
    }
    return 4 - (column % 4);
  };

  // Inline text, outer documents first, each in document order.
  const undefinedList = [];
  jobs.sort((a, b) => a.depth - b.depth);
  for (const job of jobs) {
    const env = {
      "linkDefined": (identifier) => isDefined(ctx.definitions, identifier, job.depth, job.seq),
      "footnoteDefined": (identifier) => isDefined(ctx.footnotes, identifier, job.depth, job.seq),
      undefinedList,
      "unlimitedIndent": reparse,
      "partTab": job.chunk.partTab || null,
      "gap": (end) => (job.chunk.map ? markdown.slice(job.chunk.map[end - 1] + 1, job.chunk.map[end]) : ""),
      "tabWidth": (at) => tabWidth(job.chunk.map ? job.chunk.map[at] : job.chunk.base + at)
    };
    job.token.children = finalize(job.chunk, parseText(env, job.chunk.text, job.suffix));
    const plain = { "text": job.chunk.text, "map": job.chunk.map, "base": job.chunk.base, "pre": null };
    for (let k = undefinedList.length - 1; (k >= 0) && (undefinedList[k].env === env); k--) {
      finalize(plain, [ undefinedList[k].outer ]);
      undefinedList[k].env = null;
    }
  }
  for (const entry of undefinedList) {
    root.push(entry.outer);
  }

  // Final tokens with lines, columns, text and parents.
  const flat = [];
  let sourceLines = null;
  const locate = (offset) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (lineStarts[middle] <= offset) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }
    return low;
  };
  const build = (list, parent) => {
    const out = [];
    for (const item of list) {
      const startIndex = locate(item.start);
      const endIndex = locate(item.end);
      const made = {
        "type": item.type,
        "startLine": startIndex + 1 + lineDelta,
        "startColumn": item.start - lineStarts[startIndex] + 1,
        "endLine": endIndex + 1 + lineDelta,
        "endColumn": item.end - lineStarts[endIndex] + 1,
        "text": markdown.slice(item.start, item.end),
        "children": [],
        "parent": parent || ancestor || null
      };
      if (ancestor) {
        made.inHtmlFlow = true;
      }
      out.push(made);
      flat.push(made);
      if ((made.type === "htmlFlow") && !isHtmlFlowComment(made)) {
        sourceLines = sourceLines || markdown.split(newlineRe);
        const inner = parseInternal(sourceLines.slice(startIndex, endIndex + 1).join("\n"), true, startIndex + lineDelta, made);
        made.children = inner.tokens;
        for (const token of inner.flat) {
          flat.push(token);
        }
      } else if (item.children.length > 0) {
        made.children = build(item.children, made);
      }
    }
    return out;
  };
  return { "tokens": build(root, null), flat };
}

// Parse a document. The result is the list of top level tokens. Its `everyToken` property lists every token in document order.
export function parse(markdown) {
  const result = parseInternal(markdown, false, 0, null);
  Object.defineProperty(result.tokens, "everyToken", { "value": result.flat });
  return result.tokens;
}
