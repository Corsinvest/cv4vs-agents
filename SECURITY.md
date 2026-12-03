# Security Policy

## Supported versions

Only the latest release, the one the Visual Studio Marketplace serves, receives security fixes.
Update to it before reporting.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem.

Report it privately through GitHub instead:
[Report a vulnerability](https://github.com/Corsinvest/cv4vs-agents/security/advisories/new).
Include the extension version, the Visual Studio version and build, the Claude Code CLI version, and
the steps to reproduce.

You will get an answer within a few working days. Once a fix is released, the advisory is published
and the reporter credited, unless they prefer otherwise.

## Scope

In scope: the extension itself. That includes the MCP server it exposes to the CLI (the tools that
reach the editor, the solution, the build and the debugger), the IDE connection used by the CLI pane,
the chat WebView, and the files it writes under `%LOCALAPPDATA%\Corsinvest\`.

Out of scope: the Claude Code CLI (`claude.exe`). The extension drives it but does not ship it.
Report problems in the CLI to Anthropic, through the
[Claude Code repository's security page](https://github.com/anthropics/claude-code/security).
