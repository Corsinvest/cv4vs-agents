---
title: "Sub-agents"
description: "See how many sub-agents are running, what each one is doing, and stop any of them."
---

Claude can fan work out to **sub-agents**: separate agents it spawns to handle a piece of the task
in parallel (searching a large codebase, running independent checks, reviewing several files at
once). They run on their own, report back, and the main turn continues.

That is powerful and easy to lose track of: several agents can be running at once, each burning
tokens, and a chat that simply streamed everything would drown you. The extension surfaces them in
two places: the **Agents panel** beside the conversation, and **collapsible rows** in the
conversation.

## The Agents pill and panel

As soon as the session has a sub-agent, an **Agents** pill appears in the composer toolbar. While
some are running it is blue, with a pulsing dot and the count ("2 agents"); once they have all
finished it turns grey and just says "Agents". A session that never launched one shows no pill.
Opening a past session counts the sub-agents it ran too.

Clicking the pill opens the **Agents panel** on the right of the chat, and clicking it again closes
it, as do the panel's close button and **Esc**. While the panel is open, the first Esc closes it
and a second one stops the turn. Drag the panel's left edge to resize it; the width is remembered.
When the pane is too narrow to fit both, the panel covers the conversation instead of sitting
beside it.

The panel lists the running agents first, oldest first, then a closed **N finished** section,
newest first, which opens on a click. Agents launched by another agent are indented under it. Each
running row shows:

| | |
|---|---|
| A live dot | the agent is running |
| Description | what it was asked to do |
| Elapsed | how long it has been running |
| Current tool · tokens | the tool it is using right now, then the tokens it has spent |
| Run in the background | lets the main turn finish without waiting for this agent; it keeps running |
| Stop | ends that agent |
| Show in chat | the agent's row in the conversation |
| `>` | the agent's details |

**Stop all**, above the running rows, stops every one of them. A finished row keeps the last two
buttons and shows how long the agent ran.

The current tool matters more than it looks: with several near-identical agents ("Run build
simulation loop", "Run scan simulation loop") it is often the only thing that tells them apart.

Background and async sub-agents are tracked too: the turn is reported as *finished* only once they
have actually finished, not when the main reply ends.

## In the conversation: nested rows

The Agent row starts closed: its title, a running clock and the chevron. Open it and you get the
prompt the sub-agent was given (**IN**), its report once it has one (**OUT**), and its own tool
calls nested underneath, populated as they happen. The box shows the **last 3** steps; a `…` line
above them says there are earlier ones.

**Show all**, in the row's header, loads the whole run, every step in order. **Reduce** goes back
to the last 3. A button under the nested rows copies the sub-agent's output.

![An Agent row opened: the prompt it was given, its report, and the run's totals in the title](../../../../images/chat/agent-row.png)

This is the same lazy rule the rest of the chat follows: nothing heavy is loaded until you ask for
it. A sub-agent that ran for two hundred steps costs nothing to scroll past, and shows everything
the moment you ask.

Sub-agent transcripts are replayed in history too, so re-opening an old session shows the same
nested structure; again, fetched only when you ask. A sub-agent that failed turns its Agent row
red; one you stopped does not.

## Stopping them

Two ways, both from the panel:

- **Stop** on a row: that agent only. The others carry on.
- **Stop all**: every running sub-agent.

There is no confirmation: stopping is immediate. A stopped sub-agent reports back as cancelled and
the main turn continues with what it has.
