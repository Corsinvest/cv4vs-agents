---
title: "Sub-agents"
description: "See how many sub-agents are running, what each one is doing, and stop any of them."
---

Claude can fan work out to **sub-agents**: separate agents it spawns to handle a piece of the task
in parallel (searching a large codebase, running independent checks, reviewing several files at
once). They run on their own, report back, and the main turn continues.

That is powerful and easy to lose track of: several agents can be running at once, each burning
tokens, and a chat that simply streamed everything would drown you. The extension surfaces them in
two places: the **Agents panel** beside the conversation, and a **one-line row** in the
conversation that opens it.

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

## In the conversation: one row per agent

Each sub-agent is a single line in the conversation, whatever its size: its description, a dot for
its state, what it is doing now (or the last tool it ran), and how long it has been running; once
it has finished, the run's totals (`1m 23s · 12k tok · 8 tools`). The row never opens in place.
Clicking it, or its `>`, opens the Agents panel on that agent's details; if the panel is already
open it switches to that agent. `‹` in the panel goes back to the list.

The details are the agent's whole run, in order: the prompt it was given, every step it took, and
the report it handed back, drawn like the conversation and with the same view mode. An Agent row
among those steps opens the agent it launched, one level further down; the title shows the path,
and `‹` climbs back up one level at a time.

![The row of a sub-agent that has finished, with the run's totals](../../../../images/chat/agent-row.png)

This is the same lazy rule the rest of the chat follows: nothing heavy is loaded until you ask for
it. A sub-agent that ran for two hundred steps costs one line to scroll past, and its file is read
only when its details open.

The row stays in every view mode, Hide tools included: it is the way into the agent's steps. Past
sessions show the same rows, and their details are read from the session's files. A sub-agent
that failed turns its Agent row red; one you stopped does not.

## Stopping them

Two ways, both from the panel:

- **Stop** on a row: that agent only. The others carry on.
- **Stop all**: every running sub-agent.

There is no confirmation: stopping is immediate. A stopped sub-agent reports back as cancelled and
the main turn continues with what it has.
