# LevyBytes Markdown Lint

![LevyBytes Markdown Lint, a Node.js command line tool: 53 markdownlint rules, automatic fixes, zero dependencies. Left, the change --fix made to a Markdown file. Right, the two runs in a terminal: six issues found, then the two that no rule can fix.](.github/readme-banner.png)

LevyBytes Markdown Lint checks Markdown files from the command line with the 53 rules of [markdownlint](https://github.com/DavidAnson/markdownlint) 0.42.2, and fixes what those rules can fix. It needs Node.js 22 or later and nothing from npm. The Markdown parser and the configuration reader are written for this tool; the rules and the lint engine are based on markdownlint's code, as [NOTICE](NOTICE) sets out.

## Download

1. Install [Node.js](https://nodejs.org/) 22 or later, if you don't have it.
2. From the [latest release](https://github.com/LevyBytes/LB-Markdown-Lint/releases/latest), download `lb_markdown_lint-<version>.zip` and unzip it anywhere.
3. Run the commands below with `lb_markdown_lint.mjs` from the unzipped folder, by its full path when you are in another folder, such as `node C:\Tools\lb_markdown_lint-0.1.0\lb_markdown_lint.mjs README.md`.

To check the download, compare its SHA-256 with the release's `SHA256SUMS.txt`, or run `gh attestation verify lb_markdown_lint-<version>.zip --repo LevyBytes/LB-Markdown-Lint`, which shows it was built by this repository's release workflow.

## Use

Give it files and folders:

| Command | What it does |
| --- | --- |
| `node lb_markdown_lint.mjs README.md docs` | Lints README.md and every `.md` and `.markdown` file under docs |
| `node lb_markdown_lint.mjs --fix docs` | Applies the fixes the rules offer, then reports what is left |
| `node lb_markdown_lint.mjs --ignore docs/archive docs` | Leaves out a file or folder; you can give it more than once |
| `node lb_markdown_lint.mjs --config strict.jsonc docs` | Uses one JSON or JSONC rule configuration for every file |

Each issue is one line: the file, the line and, when the rule gives one, the column, then the rule, its description and details. A summary line ends the run:

````text
docs/notes.md:3 MD001/heading-increment Heading levels should only increment by one level at a time [Expected: h2; Actual: h3]
docs/notes.md:10 MD012/no-multiple-blanks Multiple consecutive blank lines [Expected: 1; Actual: 2]
docs/notes.md:11:33 MD009/no-trailing-spaces Trailing spaces [Expected: 0 or 2; Actual: 1]
docs/notes.md:13 MD040/fenced-code-language Fenced code blocks should have a language specified [Context: "```"]
docs/notes.md:17 MD022/blanks-around-headings Headings should be surrounded by blank lines [Expected: 1; Actual: 0; Below] [Context: "## Test"]
docs/notes.md:19:8 MD034/no-bare-urls Bare URL used [Context: "https://github.com/DavidAnson/..."]
lb_markdown_lint: 2 files, 6 issues
````

After `--fix` on the same folder, only the MD001 and MD040 issues are left, because those two rules offer no fix.

The exit status is 0 when there are no issues and 1 when issues are found or left after `--fix`. It is 2 for a usage error, a path that does not exist, an unreadable file, or a configuration that cannot be read or is not supported.

A folder is walked for file names ending in `.md` or `.markdown`, in any letter case. Folders named `.git`, `node_modules`, `build`, `target`, `__pycache__`, `.venv` and `venv` are skipped, and symbolic links and junctions are not followed. A file you name is linted whatever its name. The tool expands no wildcards, so on Windows give it a folder rather than `*.md`.

### Rule configuration

For each file, the first of these that exists sets the rules:

1. the file named by `--config`;
2. the nearest `.markdownlint.jsonc`, then `.markdownlint.json`, in the file's folder or a parent folder;
3. the default: every rule on except MD013 (line length).

One default differs from markdownlint 0.42.2 on purpose: MD033 (inline HTML) allows `<details>` and `<summary>`, because GitHub's documentation makes [collapsed sections](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/organizing-information-with-collapsed-sections) with them. A configuration that sets `allowed_elements` replaces that default, as in markdownlint.

A configuration file can name others with `extends`, and comments such as `<!-- markdownlint-disable MD033 -->` work inside a document. YAML and JavaScript configurations (`.markdownlint.yaml`, `.markdownlint.yml`, `.markdownlint.cjs` and the `.markdownlint-cli2` files) are not read. Finding one where the nearest file is looked for stops the run with exit status 2.

## What's inside

| Part | What it holds |
| --- | --- |
| [lb_markdown_lint.mjs](lb_markdown_lint.mjs) | The command: its options, the folder walk, the configuration lookup, the output and the exit status |
| [lib/](lib/) | 15 modules: the Markdown parser, the 53 rules in four files with their helpers, the lint engine and its fixes, the configuration and JSONC readers, and the character widths the table rule lines cells up by |
| [tests/](tests/) | 24 tests and their fixtures |
| [build.mjs](build.mjs) | Copies the files the command runs into `build/` |

## How it was checked

The rules and the lint engine were compared with markdownlint 0.42.2 itself. [rule-cases.json](tests/fixtures/rule-cases.json) holds 124 documents with the 277 issues and the fixed text markdownlint gave for them, covering all 53 rules. [parser-cases.json](tests/fixtures/parser-cases.json) holds 73 documents with the token trees markdownlint's parser gave. The tests check that this tool gives the same for every case. They also check the output, the configuration order, the folder walk, the exit statuses and the fixes, and that no package is installed or named. From the tool's folder, `node build.mjs` and then `node --test tests/` run them.

## Contributing

Pull requests are accepted from approved contributors only. To propose a fix or a feature, first open an issue that describes the change your pull request would make, such as a document where this tool's issues or fixed text differ from markdownlint 0.42.2's. The maintainer reviews the issue and your GitHub account, then approves or declines. New maintainers are approved the same way. See [CONTRIBUTING](.github/CONTRIBUTING.md).

## Sources and license

LevyBytes Markdown Lint's rules are interpreted from markdownlint 0.42.2 for use in open source projects. Check against [markdownlint's rule documentation](https://github.com/DavidAnson/markdownlint/blob/v0.42.2/doc/Rules.md) when dealing with defects or issues that may come up from interpreting those rules.

Licensed under **Apache-2.0**; see [LICENSE](LICENSE) and [NOTICE](NOTICE).
