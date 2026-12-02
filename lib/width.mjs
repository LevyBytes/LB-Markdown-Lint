// How many columns a text takes on screen. The table rule MD060 lines up cells by it.
//
// The text is taken one user perceived character at a time. Each one counts 0, 1 or 2 columns:
// 0 when nothing of it shows, 2 for an emoji, a wide or fullwidth character or a Hangul syllable
// spelled out in letters, and 1 otherwise. Terminal control sequences count nothing.

import { wideRanges } from "./wide.mjs";

const graphemes = new Intl.Segmenter(undefined, { "granularity": "grapheme" });

// A character that shows nothing by itself: controls, formats, marks that sit on another character,
// halves of a surrogate pair, and what Unicode says may be ignored.
const hiddenRe = /^[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Mn}\p{Me}\p{Cs}]$/u;
const shows = (character) => !hiddenRe.test(character);

const spacingMarkRe = /^\p{Mc}$/u;
const wholeEmojiRe = /^\p{RGI_Emoji}$/v;
const pictureRe = /\p{Extended_Pictographic}/gu;
const beyondAsciiRe = /[^ -~]/;

const ZERO_WIDTH_JOINER = "‍";
const KEYCAP = "⃣";
const KEYCAP_BASES = "0123456789#*";

// Columns of one code point by its East Asian width: 2 when it lies in a range of the table.
function columns(codePoint) {
  let from = 0;
  let to = wideRanges.length / 2;
  while (from < to) {
    const pair = (from + to) >>> 1;
    if (wideRanges[(2 * pair) + 1] < codePoint) {
      from = pair + 1;
    } else {
      to = pair;
    }
  }
  return ((2 * from < wideRanges.length) && (wideRanges[2 * from] <= codePoint)) ? 2 : 1;
}

// Hangul letters: 1 opens a syllable, 2 is its vowel, 3 closes it, 0 is anything else.
const JAMO = [
  [ 0x1100, 0x115F, 1 ], [ 0x1160, 0x11A7, 2 ], [ 0x11A8, 0x11FF, 3 ],
  [ 0xA960, 0xA97C, 1 ], [ 0xD7B0, 0xD7C6, 2 ], [ 0xD7CB, 0xD7FB, 3 ]
];
function jamo(codePoint) {
  for (const [ first, last, kind ] of JAMO) {
    if ((codePoint >= first) && (codePoint <= last)) {
      return kind;
    }
  }
  return 0;
}

// Columns of a run of code points that begins with Hangul letters, or 0 when it does not begin with one.
// An opening letter with its vowel, and a closing letter if one follows, is one syllable of 2 columns.
function hangulColumns(codePoints) {
  let total = 0;
  let at = 0;
  while ((at < codePoints.length) && (jamo(codePoints[at]) > 0)) {
    if ((jamo(codePoints[at]) === 1) && (jamo(codePoints[at + 1]) === 2)) {
      total += 2;
      at += (jamo(codePoints[at + 2]) === 3) ? 3 : 2;
    } else {
      total += columns(codePoints[at]);
      at++;
    }
  }
  if (total > 0) {
    for (; at < codePoints.length; at++) {
      total += columns(codePoints[at]);
    }
  }
  return total;
}

// An emoji that takes 2 columns: one of the recommended ones, a keycap written without its
// variation selector, or pictures joined by a zero width joiner.
function isEmoji(cluster) {
  if (wholeEmojiRe.test(cluster)) {
    return true;
  }
  if (cluster.length > 50) {
    return false;
  }
  if ((cluster.length === 2) && (cluster[1] === KEYCAP) && KEYCAP_BASES.includes(cluster[0])) {
    return true;
  }
  return cluster.includes(ZERO_WIDTH_JOINER) && ((cluster.match(pictureRe) || []).length >= 2);
}

function clusterColumns(cluster) {
  const characters = Array.from(cluster);
  const start = characters.findIndex(shows);
  if (start < 0) {
    return 0;
  }
  if (isEmoji(cluster)) {
    return 2;
  }
  const rest = characters.slice(start);
  const hangul = hangulColumns(rest.filter(shows).map((character) => character.codePointAt(0)));
  if (hangul > 0) {
    return hangul;
  }
  // The first character that shows sets the width. After it, only a mark that takes room of its own
  // and the halfwidth and fullwidth forms add to it.
  let total = 0;
  for (const [ place, character ] of rest.entries()) {
    const codePoint = character.codePointAt(0);
    if ((place === 0) || spacingMarkRe.test(character) || ((codePoint >= 0xFF00) && (codePoint <= 0xFFEF))) {
      total += columns(codePoint);
    }
  }
  return total;
}

// Where the terminal control sequence that starts at an index ends, or that index when none starts there.
// The kinds are tried in this order: a palette command, an operating system command, another control
// string, a control sequence, a two character escape.
function controlSequenceEnd(text, at) {
  const unit = (index) => (index < text.length ? text.charCodeAt(index) : -1);
  const between = (value, low, high) => (value >= low) && (value <= high);
  const stringEnd = (index) => {
    if (unit(index) === 0x9C) {
      return index + 1;
    }
    return ((unit(index) === 0x1B) && (unit(index + 1) === 0x5C)) ? index + 2 : -1;
  };
  const breaksString = (value) => (value < 0) || (value === 0x18) || (value === 0x1A) || (value === 0x1B) || between(value, 0x80, 0x9F);
  const lead = unit(at);
  const escaped = lead === 0x1B ? unit(at + 1) : -1;
  const body = at + (lead === 0x1B ? 2 : 1);

  if (escaped === 0x5D) {
    let after = -1;
    if (unit(body) === 0x52) {
      after = body + 1;
    } else if (unit(body) === 0x50) {
      let digits = 0;
      while ((digits < 7) && (/[\dA-Fa-f]/).test(text[body + 1 + digits] || "")) {
        digits++;
      }
      after = digits === 7 ? body + 8 : -1;
    }
    if (after >= 0) {
      if (unit(after) === 0x07) {
        return after + 1;
      }
      return stringEnd(after) < 0 ? after : stringEnd(after);
    }
  }
  if ((escaped === 0x5D) || (lead === 0x9D)) {
    let index = body;
    while (!breaksString(unit(index)) && (unit(index) !== 0x07)) {
      index++;
    }
    if (unit(index) === 0x07) {
      return index + 1;
    }
    if (stringEnd(index) >= 0) {
      return stringEnd(index);
    }
  }
  if ([ 0x50, 0x58, 0x5E, 0x5F, 0x6B ].includes(escaped) || [ 0x90, 0x98, 0x9E, 0x9F ].includes(lead)) {
    let index = body;
    while (!breaksString(unit(index))) {
      index++;
    }
    if (stringEnd(index) >= 0) {
      return stringEnd(index);
    }
  }
  if ((escaped === 0x5B) || (lead === 0x9B)) {
    let index = body;
    while (between(unit(index), 0x30, 0x3F)) {
      index++;
    }
    while (between(unit(index), 0x20, 0x2F)) {
      index++;
    }
    if (between(unit(index), 0x40, 0x7E)) {
      return index + 1;
    }
  }
  if (lead === 0x1B) {
    if (between(escaped, 0x20, 0x2F)) {
      let index = at + 1;
      while (between(unit(index), 0x20, 0x2F)) {
        index++;
      }
      return between(unit(index), 0x30, 0x7E) ? index + 1 : at;
    }
    if (escaped >= 0 && "0123456789ABCDEFGHIJKLMNOPRSTZcfghijklmnoqrstuy=><~|}".includes(text[at + 1])) {
      return at + 2;
    }
  }
  return at;
}

function withoutControlSequences(text) {
  if (!text.includes("\u001B") && !text.includes("\u009B")) {
    return text;
  }
  let kept = "";
  let at = 0;
  while (at < text.length) {
    const end = controlSequenceEnd(text, at);
    if (end > at) {
      at = end;
    } else {
      kept += text[at];
      at++;
    }
  }
  return kept;
}

export function stringWidth(input) {
  const text = withoutControlSequences(input);
  if (!beyondAsciiRe.test(text)) {
    return text.length;
  }
  let total = 0;
  for (const { segment } of graphemes.segment(text)) {
    total += clusterColumns(segment);
  }
  return total;
}
