---
title: "Side questions (/btw)"
description: "Ask a quick question about the conversation while Claude keeps working, without interrupting the turn or adding to the session."
---

A long turn is running and you want to know something small: the name of the file it mentioned
earlier, what a word in its last answer means, which option it picked. Sending that as a message
would put it in the queue behind the work, or stop the work to answer it. A **side question** is
answered at once, beside the turn, and leaves the conversation as it was.

## Asking one

- Type **`/btw`** followed by the question in the composer and send it. It works while a turn is
  running: that is what it is for.
- Type **`/btw`** alone, or pick **Side question…** from the `/` menu, to open the tab with an empty
  box.
- Select text in one of Claude's answers, right-click, and choose **Ask side question about reply
  text**. The selection goes into the side question's box as a quote; write your question under it
  and send.

![The Aside tab: two side questions and their answers, with the row of the last one under the pointer](../../../../images/chat/side-question.png)

The question and its answer appear in the **Aside** tab of the panel on the right of the
chat, next to the [Agents](/cv4vs-agents/chat/sub-agents/) tab. The box at the bottom of the tab
asks the next one. Enter sends, or Ctrl+Enter when the composer is set to send with Ctrl+Enter.
Up and down arrows in the box recall the questions you asked before, as in the composer.

## What Claude knows when it answers

The answer comes from the conversation so far: everything up to the last turn that finished, and
the side questions you asked before in the tab. Claude has **no tools** here: it cannot read a file,
run a command or search. If the answer is not in the conversation, it says so; ask in the main
conversation instead.

![A side question waiting for its answer, with the send button turned into Stop](../../../../images/chat/side-question-stop.png)

While a question waits, the send button turns into **Stop** (or press `Esc` in the box): Claude
stops answering and the question stays in the tab, marked cancelled. A new question asked while the
previous one is still waiting replaces it the same way, and so does clearing the tab.

Under each answer, hovering shows the same row as in the chat: copy, read aloud, when it came and
how long it took.

## What stays, and where

Side questions are **not part of the conversation**: they never show in the chat and are not
written to the session file, so Claude does not see them in later turns either.

The tab keeps them while the panel is closed. An answer that arrives with the tab out of sight puts
a dot on the tab and on the composer's pill, which reads **Aside** when there are side questions
and no agents. The bin in the tab's header clears them;
starting a new conversation or switching to another session clears them too.

Each answer is a request to the model like any other, and counts toward your usage.
