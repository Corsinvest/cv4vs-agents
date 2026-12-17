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

Under the panel's title, the count of the session's agents ("78 agents"). The list below is a
tree rooted at the chat's own session: its first row carries the session's name (the title the pane
toolbar shows, or "This chat" before it has one), a dot that pulses while the main turn is working,
and a line such as "Main agent · Opus 4.8 · 298k tokens in context". Its chevron folds everything
under it, and a guide line on the left joins it to its agents.

Under the session the agents are listed in the order they started, oldest first, so the newest is
at the bottom. Agents launched by another agent are indented under it, each level with its own
guide; the chevron on a row folds its agents, and the number after its name ("· 2") counts them.
Every running agent stays in view, with the three finished ones that ended last. The older finished
ones move to the **N earlier agents** section at the bottom of the panel, under a separator: it is
closed when the panel opens, and a click on its title opens it, with those agents in the order they
started.

![The Agents panel: the session at the root and its agents, with the buttons of the row under the pointer](../../../../images/chat/subagents-panel.png)

### A row of the list

| | |
|---|---|
| Dot | pulsing while the agent runs, green once it finished, red if it failed |
| Description | what it was asked to do |
| `· N` | how many agents it launched, after its name, when it launched any |
| Time | how long it has been running, or how long it ran |
| Status | what a running agent is doing now ("Bash · Run the build"), "Working" when it has not said; "Stopped" or "Failed" for one that ended that way; nothing for one that finished normally |
| Tokens | the tokens a running agent has spent, when it has reported them; for a finished one, the total the CLI reported when it ended, and nothing when no total was recorded (an agent that was interrupted) |

The buttons on a row appear when the pointer is over it, or when the keyboard focus is on it, so a
long list stays readable:

| Button | What it does |
|---|---|
| Run in the background | only while the agent runs in the foreground: the main turn stops waiting for it and can finish; the agent keeps running |
| Show in chat (link) | scrolls the conversation to the agent's row and makes it blink; for an agent launched by another one, to the row of the agent that launched it |
| `>` | opens the agent's details |

A click anywhere else on a row opens its details too; from the keyboard, Tab reaches the buttons.
The session row's `>` opens the session's own page: whether it is idle or working, the model, how
many tokens the conversation holds in context, and how many of its agents are working and
finished. While agents run, **Stop all** in that page's header stops every one of them.

The current tool matters more than it looks: with several near-identical agents ("Run build
simulation loop", "Run scan simulation loop") it is often the only thing that tells them apart.

Background and async sub-agents are tracked too: the turn is reported as *finished* only once they
have actually finished, not when the main reply ends.

### An agent's details

The details are the agent's whole run, in order: the prompt it was given, every step it took, and
the report it handed back, drawn like the conversation and with the same view mode. They follow a
running agent live. An Agent row among those steps opens the agent it launched, one level further
down.

![An agent's details: the header, the prompt it was given, its steps and its report](../../../../images/chat/subagent-details.png)

The header stays at the top while the steps scroll:

| | What it is |
|---|---|
| `‹` | back one level: to the agent that launched this one, or to the list |
| Path | the agents from the top-level one down to this one ("Review › Check tests"); each one before the last opens that agent; past three levels the middle ones fold into "…", with the whole path in its tooltip |
| Stop | only while the agent runs: ends this agent; the others carry on |
| Run in the background | only while the agent runs in the foreground, as on its row |
| Show in chat (link) | as on its row |

Showing a row in the chat loads the older part of the conversation when the row is not loaded yet,
closing the panel while it does, closes it too when it covers the conversation, and makes the row
blink three times once it has stopped scrolling. If the row is no longer in the conversation, a notice says so.

## In the conversation: one row per agent

Each sub-agent is a single line in the conversation, whatever its size: its description, a dot for
its state, what it is doing now (or the last tool it ran), and how long it has been running; once
it has finished, the run's totals (`1m 23s · 12k tok · 8 tools`). The row never opens in place.
Clicking it, or its `>`, opens the Agents panel on that agent's details; if the panel is already
open it switches to that agent. While the agent runs in the foreground, a **Run in the
background** button appears beside the `>` when the pointer is over the row.

Opening a session in the pane from the history (the one on screen included), starting a new chat
or clearing it closes the panel and leaves it on the list.

![The row of a sub-agent that has finished, with the run's totals](../../../../images/chat/agent-row.png)

This is the same lazy rule the rest of the chat follows: nothing heavy is loaded until you ask for
it. A sub-agent that ran for two hundred steps costs one line to scroll past, and its file is read
only when its details open.

The row stays in every view mode, Hide tools included: it is the way into the agent's steps. Past
sessions show the same rows, and their details are read from the session's files. A sub-agent
that failed turns its Agent row red; one you stopped does not.

## Stopping one

Open the agent's details in the panel and press **Stop** in their header: that agent only, the
others carry on. To stop every running agent at once, open the session's page (the `>` on the
session row) and press **Stop all** in its header.

There is no confirmation: stopping is immediate. A stopped sub-agent reports back as cancelled and
the main turn continues with what it has.
