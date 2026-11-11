# Security policy

Agent Rollcall shows excerpts of your private Claude Code conversations, so we take its safety promises seriously:
it only reads Claude Code's files, never writes there, never opens the credentials file, makes no network request
and starts no process. A way to break any of these is a security issue.

## Supported versions

Only the latest release receives fixes. Before the first release, that is the `main` branch.

## Reporting a vulnerability

Please do **not** open a public issue for a security problem.

Report it privately through GitHub: on the repository's **Security** tab, choose **Report a vulnerability**
([direct link](https://github.com/mimemin/agent-rollcall/security/advisories/new)). Only the maintainers can see the
report. Please include:

- what an attacker could do, and under what conditions;
- the steps to reproduce it, with invented data only (the `webshop` examples in
  [CONTRIBUTING.md](CONTRIBUTING.md) show the style); never attach a real transcript;
- the versions of Agent Rollcall, VS Code and Claude Code, and your operating system.

This is a volunteer project. Reports are answered on a best-effort basis; we will keep you informed while a fix is
prepared and credit you in the release notes unless you prefer otherwise.

## What counts

Examples of what we want to hear about:

- transcript text (a session title, a message, a tool argument) that runs as HTML or script in the panel, or as a
  command or link in the status bar hover;
- any write under the Claude Code folder, or any read of `.credentials.json` or the registry's `.key` files;
- any network request, or any process started by the extension;
- a way to make **Go to session** start a second Claude Code process on a live session;
- anything stored by the extension that contains conversation text or file paths.

Out of scope: the content Claude Code itself writes, and problems in Claude Code or its official extension. Report
those to their makers.
