# Contributing to LevyBytes Markdown Lint

Pull requests are accepted from approved contributors only.

1. Open an issue that describes the fix or feature your pull request would make: what the tool reports or fixes wrongly, or lacks, a Markdown or configuration file that shows it, and the result it should give. For a rule, that result is the one markdownlint 0.42.2 gives for the same file.
2. The maintainer reviews the issue and your GitHub account, then replies in the issue to approve or decline.
3. Once approved, open a pull request that links the issue, with `node build.mjs` run and `node --test tests/` passing. The tool takes no package dependency, and the tests check that.

New maintainers are approved the same way: open an issue, and the maintainer reviews it and your GitHub account.

Report a security problem privately, as [SECURITY.md](../SECURITY.md) describes, not in an issue.
