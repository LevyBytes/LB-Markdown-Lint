// A reader for JSON that may hold comments and trailing commas, as .markdownlint.jsonc files do.
// Anything else that is not JSON is refused with the offset where reading stopped.

const numberRe = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const escapes = { "\"": "\"", "\\": "\\", "/": "/", "b": "\b", "f": "\f", "n": "\n", "r": "\r", "t": "\t" };
const isLineBreak = (c) => (c === "\n") || (c === "\r") || (c === " ") || (c === " ");

export function parseJsonc(text) {
  let at = 0;
  const fail = (what) => {
    throw new SyntaxError(`${what} at offset ${at}`);
  };

  // Pass over blank space and comments.
  const skip = () => {
    for (;;) {
      const c = text[at];
      if ((c !== undefined) && (/\s/).test(c)) {
        at++;
      } else if ((c === "/") && (text[at + 1] === "/")) {
        at += 2;
        while ((at < text.length) && !isLineBreak(text[at])) {
          at++;
        }
      } else if ((c === "/") && (text[at + 1] === "*")) {
        const end = text.indexOf("*/", at + 2);
        if (end === -1) {
          fail("a comment that is not closed starts");
        }
        at = end + 2;
      } else {
        return;
      }
    }
  };

  const readString = () => {
    at++;
    let value = "";
    for (;;) {
      const c = text[at];
      if (c === undefined) {
        fail("the text ends inside a string");
      } else if (c === "\"") {
        at++;
        return value;
      } else if (c === "\\") {
        const next = text[at + 1];
        if (next === "u") {
          const digits = text.slice(at + 2, at + 6);
          if (!(/^[\dA-Fa-f]{4}$/).test(digits)) {
            fail("a \\u escape without four hexadecimal digits is");
          }
          value += String.fromCharCode(Number.parseInt(digits, 16));
          at += 6;
        } else if (Object.hasOwn(escapes, next ?? "")) {
          value += escapes[next];
          at += 2;
        } else {
          fail("an escape that JSON does not have is");
        }
      } else if (c < " ") {
        fail("a control character inside a string is");
      } else {
        value += c;
        at++;
      }
    }
  };

  const readWord = (word, value) => {
    if (!text.startsWith(word, at)) {
      fail("a value was expected");
    }
    at += word.length;
    return value;
  };

  const readValue = () => {
    skip();
    const c = text[at];
    if (c === "{") {
      at++;
      const result = {};
      for (let first = true; ; first = false) {
        skip();
        if (text[at] === "}") {
          at++;
          return result;
        }
        if (!first) {
          if (text[at] !== ",") {
            fail("a comma or a closing brace was expected");
          }
          at++;
          skip();
          // A comma may be followed by the closing brace.
          if (text[at] === "}") {
            at++;
            return result;
          }
        }
        if (text[at] !== "\"") {
          fail("a property name in double quotes was expected");
        }
        const name = readString();
        skip();
        if (text[at] !== ":") {
          fail("a colon was expected");
        }
        at++;
        // Defined, not assigned, so a property named "__proto__" is an ordinary property.
        Object.defineProperty(result, name, { "value": readValue(), "writable": true, "enumerable": true, "configurable": true });
      }
    }
    if (c === "[") {
      at++;
      const result = [];
      for (let first = true; ; first = false) {
        skip();
        if (text[at] === "]") {
          at++;
          return result;
        }
        if (!first) {
          if (text[at] !== ",") {
            fail("a comma or a closing bracket was expected");
          }
          at++;
          skip();
          if (text[at] === "]") {
            at++;
            return result;
          }
        }
        result.push(readValue());
      }
    }
    if (c === "\"") {
      return readString();
    }
    if ((c === "-") || ((c >= "0") && (c <= "9"))) {
      numberRe.lastIndex = at;
      const match = numberRe.exec(text);
      if (!match) {
        fail("a number was expected");
      }
      at += match[0].length;
      return Number(match[0]);
    }
    if (c === "t") {
      return readWord("true", true);
    }
    if (c === "f") {
      return readWord("false", false);
    }
    if (c === "n") {
      return readWord("null", null);
    }
    return fail(c === undefined ? "a value was expected, the text ends" : "a value was expected");
  };

  const value = readValue();
  skip();
  if (at < text.length) {
    fail("text after the end of the value starts");
  }
  return value;
}
