// Reading a rule configuration file, following its "extends" to the files it builds on.

import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

// A path that starts with "~" is under the user's home folder.
function expandTilde(file) {
  const home = os.homedir();
  return home ? file.replace(/^~($|\/|\\)/, (whole, rest) => `${home}${rest}`) : file;
}

// The file an "extends" names: a path relative to the file that names it, or else a file of an installed package.
function resolveExtends(configFile, named) {
  const folder = path.dirname(configFile);
  const candidate = path.resolve(folder, named);
  try {
    fs.accessSync(candidate);
    return candidate;
  } catch {
    // Not a file path.
  }
  try {
    const require = createRequire(import.meta.url);
    return require.resolve(named, { "paths": [ folder, ...(require.resolve.paths("") || []) ] });
  } catch {
    // Not a package file either: the path is returned, and reading it reports the file that is missing.
  }
  return candidate;
}

// Read a configuration file with the given text parser. A value of the file that names "extends" wins over the file it extends.
export function readConfig(file, parseText) {
  const configFile = expandTilde(file);
  const content = fs.readFileSync(configFile, "utf8");
  let config = null;
  try {
    const parsed = parseText(content);
    config = (parsed && (typeof parsed === "object") && !Array.isArray(parsed)) ? parsed : {};
  } catch (error) {
    throw new Error(`Unable to parse '${configFile}'; Parser 0: ${error?.message}`);
  }
  const base = config.extends;
  if (!base) {
    return config;
  }
  delete config.extends;
  return { ...readConfig(resolveExtends(configFile, expandTilde(base)), parseText), ...config };
}
