# Security policy

Agent Rollcall shows excerpts of your private Claude Code, Codex and GitHub Copilot conversations, so we take its
safety promises seriously: it only reads the files of those tools and of VS Code, writes nothing but its own stored
state, never opens a credentials file, makes no network request and starts no process. A way to break any of these
is a security issue. What it reads is listed under [docs/privacy.md](docs/privacy.md).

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
- the versions of Agent Rollcall, VS Code and the tool in question, and your operating system.

This is a volunteer project. Reports are answered on a best-effort basis; we will keep you informed while a fix is
prepared and credit you in the release notes unless you prefer otherwise.

## What counts

Examples of what we want to hear about:

- transcript text (a session title, a message, a tool argument) that runs as HTML or script in the panel, or as a
  command or link in the status bar hover;
- any write under a tool's folder or to VS Code's own records, or any read of a credentials or `.key` file;
- any network request, or any process started by the extension;
- a way to make **Go to session** start a second process on a live session;
- anything stored by the extension that contains conversation text or file paths;
- the address of a git remote, with or without a password, shown or stored anywhere.

Out of scope: the content the tools themselves write, and problems in the tools or their extensions. Report those
to their makers.
