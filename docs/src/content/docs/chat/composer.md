---
title: The composer
description: Writing and sending, the slash palette and every action in it, file mentions and attachments, the model controls, the keyboard and voice input.
---

The composer is the input area at the bottom of a Chat pane: the prompt, and under it a toolbar with
everything that shapes the next turn. From left to right the toolbar holds **Add** (+), the
microphone, the [Agents pill](/cv4vs-agents/chat/sub-agents/) and the Remote Control chip while
they have something to show, the editor-context chip, then the model button, the permission button
and the context gauge.

## Writing and sending

- **Multi-line prompt** with Send/Stop, Enter-to-send (or Ctrl+Enter, configurable),
  Shift+Enter for a newline. The placeholder names the keys in force, and so does the send button's
  tooltip.
- **Suggested next prompt**: after a turn, Claude may guess what you will ask next. The guess
  shows in the empty prompt, in italics, in place of the usual placeholder; Tab puts it in the
  prompt to edit or send, and typing anything else ignores it. Not every turn has one: there is
  none after the first turn of a conversation, in plan mode, after an error, or while the chat is
  hidden, and Claude Code drops guesses it is not confident about. To turn it off, set
  `promptSuggestionEnabled` to `false` in Claude Code's `settings.json`.
- **Write while it is still working**: the message is sent at once and Claude reads it when the
  step in progress ends, in the same turn. Until then the message waits at the bottom of the
  conversation, paler than the others, with a cross that takes it back into the composer; see
  [Messages sent while Claude works](/cv4vs-agents/chat/queued-messages/).
- **Notices** appear above the prompt: rate limits, a refused attachment, a turn that ended without
  an answer. See [The conversation](/cv4vs-agents/chat/conversation/#notices).

### Prompt history

↑ and ↓ recall previous prompts, shell-style. ↑ recalls only when the caret is on the first line of
the prompt and ↓ only from the last, so the arrows still move inside a multi-line draft. The draft
you were writing comes back when you go past the newest entry. History is per session, seeded from
the session you opened, and a prompt sent twice in a row is stored once.

## The slash palette

Typing `/` opens the palette and filters it as you type: at the start of any word, not only at the
start of the prompt. With the mouse: the **Add** (+) button at the left of the toolbar, then **Slash
command**, which opens the same list with a search box.

The filter is fuzzy, over each entry's name, its aliases and its description; a row's tooltip lists
its aliases, which is why typing `/rewind` or `/rc` finds entries that are not called that. ↑/↓ and
PageUp/PageDown move, Enter or Tab picks, Esc closes. Switches and sliders act in place and keep the
menu open.

![The slash palette: the Context section and the start of Model](../../../../images/chat/slash-menu.png)

| Section | Entries |
|---|---|
| **Context** | Attach file…, Mention file from this project…, Clear conversation, New conversation (a new pane), Resume conversation… (the session list), Rewind files… (hidden when checkpoints are off), Remote Control (a switch) |
| **Model** | Switch model…, Effort, Ultracode, Switch permission mode…, Thinking, Fast mode, Switch models when a message is flagged, Account & usage…, Context usage…, Statistics… |
| **Customize** | Manage plugins, Open Claude in Terminal |
| **Slash Commands** | the CLI's own commands and skills, each with its argument hint |
| **Settings** | View mode (a slider: Full, Focus, Hide tools), `/vm:full`, `/vm:focus` and `/vm:hide` (one mode each, see [View mode](/cv4vs-agents/chat/conversation/#view-mode)), Enable Remote Control for all sessions, Settings… |
| **Support** | View help docs, Report a problem |

Three rules worth knowing:

- **Picking a CLI command from the list sends it at once, with no arguments.** To pass arguments,
  type the whole line (`/review 123`) and press Enter: the list closes at the first space.
- A message starting with `/` never carries the editor context.
- `/clear` and `/compact` picked while a turn runs act at once; any other command waits for the
  turn to end.

## Mentions and attachments

![The Add menu: Attach a file, Reference a workspace file, Slash command](../../../../images/chat/add-menu.png)

- **`@` mentions**: the `@` menu has two tabs, **Files** and **Symbols**. It always opens on
  Files; switch with a click or **Ctrl+←/→**, and the text you typed stays. In a sent message each
  file mention is a link: click it (or focus it and press Enter) to open the file in Visual Studio,
  with its lines selected when the mention has a range.
- **Files**: inline file picker over the **whole** project tree: no depth limit, and the filter
  matches the *path*, not just the file name, so `ui/comp` narrows before you type a name. It lists
  folders too: picking one inserts `@folder/`. A path with a space is written `@"…"`. Honours
  `.gitignore`, your own ignore patterns, and git's `core.excludesFile`.

  ![The @ menu on Files: folders and files of the whole tree, each file with its folder](../../../../images/chat/at-menu-files.png)

- **Symbols**: from the second character it searches the solution the way **Navigate To** does:
  classes, methods, properties, enums and the rest, each with its Visual Studio icon, its container
  and its file; the exact name first, then names that start with what you typed, then the file you
  are editing. Picking one writes `@path#Lstart-end (Container.Name)`: the token covers the
  member's whole declaration, so Claude receives those lines and nothing else, and the name in
  parentheses is plain text that says which member they are. It finds what Navigate To finds in the
  solution: C#, VB, F#, TypeScript and JavaScript (their type libraries too, such as
  `lib.dom.d.ts`), not C++. Where the whole declaration cannot be read (a TypeScript file not open
  in an editor), the token points at the declaration line alone. The lines are taken when you
  pick: if the file has unsaved changes, or you edit it before sending, they can differ from the
  file on disk that Claude reads.

  ![The @ menu on Symbols: methods matching the typed name, with their container and file](../../../../images/chat/at-menu-symbols.png)

- **Attachments**: **Add** (+) → **Attach a file…**, drop files on the composer (from Explorer too;
  a dropped folder is skipped), or paste, files as well as image data. They become removable chips;
  clicking a chip before sending previews it. Images are sent as images, PDFs as documents, the rest
  as text.
- A file whose extension is not allowed is refused with *Unsupported file types: …* and an **Open
  settings** button; the list is **Allowed upload file extensions** in
  [Options → Chat](/cv4vs-agents/options/#chat).

The file open in the editor is attached by itself, as a chip: see
[Editor context](/cv4vs-agents/ide-integration/).

## Model, effort and thinking

The model button names the model and its effort level, and shows a small icon for each switch that
is on: a rocket for **Ultracode**, a light bulb for **Thinking**, a rabbit for **Fast mode**. Its
tooltip names them. Click it for the list (**Select a model**); models your account cannot use are
listed greyed out, with a lock. Older models wait behind **More models** at the foot of the list,
when Claude Code marks them as such; the model in use always stays in view. **Default** follows
Claude Code's own recommendation. Under the list:

- the **Effort** slider, with the levels the current model offers (Low, Medium, High, Extra high,
  Max);
- **Ultracode**, where the model supports it: dynamic workflows on every task, for this session
  only;
- **Thinking**: extended reasoning before answering, where the model supports it;
- **Fast mode**: faster responses, where the model supports it. On a model that does not, the
  switch is missing altogether.

A switch the current model does not offer is not shown, and a model with no effort levels shows no
slider.

![The model list, with Effort, Ultracode, Thinking and Fast mode under it](../../../../images/chat/model-list.png)

Picking another model mid-conversation posts a *Switched to …* line in the transcript.

The same switches are in the `/` menu too, in the **Model** section under Context, with two more:
**Switch models when a message is flagged** (switch model when safety flags a message, instead of
pausing the session) and **Switch permission mode…**. So if you look for **Fast mode** and do not
find it in either place, the model you are on does not offer it.

Model, permission mode and interrupt change on the live process, never a restart.

## Permission mode

Shift+Tab cycles it, and while the composer has focus its border takes the mode's colour, so the
change is visible where you are already looking. The modes and what each one asks are in
[Permissions](/cv4vs-agents/chat/permissions/).

## Keyboard

| Key | Does |
|---|---|
| Enter | send; with **Use Ctrl+Enter to send** on, a newline |
| Ctrl+Enter | send, with **Use Ctrl+Enter to send** on |
| Shift+Enter | newline |
| ↑ / ↓ | previous and next prompt (from the first and last line); move in an open list |
| PageUp / PageDown | a page at a time in an open list |
| Tab | in an open list, pick the highlighted entry, like Enter; in an empty prompt showing a suggestion, take it |
| Shift+Tab | cycle the permission mode |
| Home / End | start and end of the line; with Ctrl, of the whole text. Outside a text field they scroll the conversation to its top or bottom |
| Ctrl+F | the chat's own find bar, not Visual Studio's Find |
| Esc | close what is open (a list); on an approval prompt it answers **No**, on a question it cancels it; it stops the turn only when nothing is open |

The keys of the approval prompt are in [Permissions](/cv4vs-agents/chat/permissions/#approving-a-tool).

## Voice input

Dictate the prompt instead of typing it: a mic button in the composer transcribes as you speak (Web
Speech API). The mic pulses while recording, and is hidden when the platform doesn't support it.
Dictation uses the browser's language and inserts at the caret, keeping the text on both sides.

## Related options

**Use Ctrl+Enter to send**, **Spell check in the composer**, **Send the selected text with the
message** and the `@` picker's ignore rules are under
[Options → Chat](/cv4vs-agents/options/#chat).
