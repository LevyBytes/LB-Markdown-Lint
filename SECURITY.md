# Security policy

LevyBytes Markdown Lint checks Markdown files on your computer and, with `--fix`, rewrites them. It has no network code: it sends nothing anywhere, and it has no analytics, telemetry or tracking.

## Supported versions

The latest version is supported.

## Reporting a vulnerability

Report a vulnerability privately through this repository's [Security tab](https://github.com/LevyBytes/LB-Markdown-Lint/security/advisories/new) ("Report a vulnerability"). This keeps the report private until a fix is ready.

Include what you observed and why it is a security problem, the command and the Markdown or configuration file that reproduce it, the tool's version (`node lb_markdown_lint.mjs --version`), your Node.js version (`node --version`) and your operating system.

Keep working exploits, and files made to trigger a problem, out of public issues; send them only in the private report. A bug with no security risk is welcome as a normal [issue](https://github.com/LevyBytes/LB-Markdown-Lint/issues/new).

## Software design

- **Your files.** The tool reads the files you name, the Markdown files in the folders you name, and the rule configuration files it uses. Without `--fix` it writes nothing. With `--fix` it rewrites only a linted file that its fixes change, keeping the file's line endings and byte order mark, and it never rewrites a file that is not valid UTF-8.
- **Folders.** It does not follow symbolic links or junctions, and it skips folders named `.git`, `node_modules`, `build`, `target`, `__pycache__`, `.venv` and `venv`.
- **Files are data.** Markdown files are read as text and configuration files as JSON or JSONC; neither is ever run. JavaScript and YAML configurations are refused. A file made to crash the tool, keep it running without end, or make it write to any file other than the Markdown files it lints is in scope for a report.
- **No remote code.** The tool runs only its own code and Node.js's built-in modules: no package from a registry, no plugins or custom rules, no network requests, and it starts no other program. [NOTICE](NOTICE) lists the work its code is based on.
