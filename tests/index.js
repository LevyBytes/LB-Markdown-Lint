// "node --test tests\" names this folder, and Node 22 runs a folder by loading its index.js.
// The tests are in the file imported here, which "node --test" without a path finds by its name.
import "./lb_markdown_lint.test.mjs";
