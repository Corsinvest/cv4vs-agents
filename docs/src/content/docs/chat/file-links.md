---
title: "Clickable file references"
description: "File names with a line or a range in Claude's answers become links that open the file in Visual Studio."
---

When Claude mentions a source location in its answer (`ClientEvents.cs:208`,
`Core/Stats/StatsService.cs:45`, a whole list like `McpServerHost.cs:192,214,230`), the extension
turns it into a **link**. Click it and the file opens in Visual Studio at that line, in your own
editor, with your own extensions and theme.

No copy-pasting a path into Go-To-File, no hunting for the line. The reference the model already
wrote *is* the navigation.

Your own messages work the same way for what you mentioned: once sent, each `@path` or
`@path#L12-18` in them is a link that opens the file, with those lines selected.

## What gets linked

The **extension is the anchor**: it is the only part of a reference that says "this is a file" (a
`:` is also a host:port and a clock, a `,` is also punctuation). The parser scans for `.ext`, then
grows outwards (backwards for the path, forwards for the line) and recognises every shape Claude
actually writes:

| You see | Opens |
|---|---|
| `ClientEvents.cs:208` | that file at line 208 |
| `Core/Stats/StatsService.cs:45` | relative path, at line 45 |
| `StatsService.cs:35–48` | a range: **selects lines 35 to 48** |
| `AgentsPackage.cs:124,185,202` | **each line is its own link** |
| `StatsService.cs:100-120,130` | a list whose elements may be ranges: each keeps its own span |
| `(NdjsonTransport.cs:91)` · `foo.cs(339)` · `bar.ts[45:12]` | parentheses/brackets, in prose |
| `ClaudeInstall.cs#L103` · `bar.ts#45` · `x.ts#L35-L48` | the GitHub form |
| `markdown.ts:57,file-links.ts:130` | two files in one run: **two separate links** |
| `[McpServerHost.cs:192](src/…/McpServerHost.cs:192)` | a markdown link: uses the full path |
| `file:///C:/…/report.html` · `file://C:\…\report.html` | absolute path (the `file://` is dropped from the label) |

The label always keeps what the model wrote, so a range stays readable as `100-120` instead of being
trimmed to its first line. A column (`x.ts:47:12`) is parsed and dropped: it never becomes the end
of a selection.

In prose, only real code/text extensions are linked: about **270** of them, covering .NET, C/C++,
the JS/TS ecosystem, JVM, scripting, systems and functional languages, shells (POSIX and PowerShell),
shaders, data/config formats and build files. That list is what keeps a clock (`10:30`), a host:port
(`localhost.net:4040`), a version (`2.1.220:5`) or a price (`19.99:2`) from becoming a dead link:
`.net` and `.com` are lexically identical to `.cs`, so only a list can tell them apart. If a language
you use is missing, add it under **Options → Chat → Extra linkable extensions** (one per line,
without the dot): no need to wait for a release.

A **markdown link is different**: there the model already declared "this is a link", so any
extension works: `[label](src/utils/helper.rb#L12)` links even though `.rb` is not the point. What
still does not link is a target with no plausible file shape at all (`[x](19.99#L2)`): rather than
render a blue link that does nothing when clicked, it degrades to plain text.

A **fenced code block is left untouched**: a path in an example command stays literal text. An
inline code span is linked only when the whole span is one reference (`` `ClientEvents.cs:208` ``),
which is how the model usually writes a location. There, and in a markdown link, a path that starts
with a drive may hold spaces (`` `C:/my docs/report.html` ``). A span holding anything more, such as
`` `cat Foo.cs:12` ``, is a command and stays as it is.

Four limits in prose: a path with spaces is not recognised whole; a bare file name with no folder and no line ("see README.md") is not
linked, it needs a path separator or a line; names with no extension (`Makefile`, `Dockerfile`) are
never linked; and a markdown link whose target is a range opens at its first line without selecting
the range, which only references written in prose or as an inline code span do.

## Where it opens

A click routes by what the reference is:

- an **`.html` report** (e.g. the page `/insights` produces) opens in your
  **default browser**: you want it rendered, not its source in the editor;
- **everything else** (code and text), also when written as a `file://` URL, opens in **Visual Studio** at the line.

A reference that names a range (`StatsService.cs:35-48`, `x.ts#L35-L48`) opens the file and
**selects those lines**, so the block Claude is talking about is highlighted rather than just
scrolled to. A single line places the caret there. Selection follows *Options → Chat → Select lines
when opening file*; with it off, the file simply opens at the first line.

## How the file is found

The click carries the raw reference to Visual Studio, which resolves it the same way whether it then
opens in the editor or in the browser. An environment variable in it (`%LOCALAPPDATA%\Temp\report.html`,
`%USERPROFILE%\.claude\CLAUDE.md`) is expanded first, then:

1. an **absolute path** that exists → opened directly. A path on a network server
   (`\\server\share\…`) is refused unless the working directory is on that same server: Windows signs
   in to a server as soon as a file on it is looked at, and the text of a link is not always Claude's
   own;
2. a **path relative to the working directory** → resolved and opened;
3. a **bare file name** (`ClientEvents.cs`, no folders) → searched under the working directory
   (skipping `bin` / `obj` / `.git` / `node_modules`), first match wins.

Because Claude usually writes just the file name, step 3 is what makes the common case work: the
model means "the `ClientEvents.cs` in this project", and that is exactly what opens.

## Adding an extension

**Options → Chat → Extra linkable extensions** (`…` to edit, one per line, no leading dot).

Use it when Claude names a file in prose and it stays plain text: the language just isn't in the
built-in list yet. Entries are added on top of the built-ins, never replace them, so a later release
that widens the list still reaches you. The change applies to the open chat immediately; no restart.

```
zig
gleam
wgsl
```

This only affects **prose**. A markdown link written by the model is linked whatever its extension,
so there is nothing to configure for that case.

## Not in the other tools

**References in prose.** The Claude Code VS Code extension only turns *markdown links* into file
links: a bare `ClaudeInstall.cs:103` written in a sentence stays plain text there. Here it is a
link, which is the case the model produces most often.

**Multi-line lists.** `AgentsPackage.cs:124,185,202` renders as three separate, individually
clickable links to the same file. The other tools link the first location, if any, and leave the
rest as text.

**No dead links.** Elsewhere every markdown link is rendered blue whether or not the target is a
file, and the check happens on click; so `[x](19.99#L2)` looks like a link and then does nothing.
Here the check happens while rendering: if it cannot be a file, it stays text.
