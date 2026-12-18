/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    acceptsAnswer,
    recallStep,
    sideDurationMs,
    stoppedItem,
    appendQuote,
    drawerTabState,
    EMPTY_SIDE,
    historyOf,
    parseBtw,
    rejectionItem,
    type SideItem,
} from '../core/side-question';

const item = (id: string, kind: SideItem['kind'], response?: string): SideItem => ({
    id,
    question: id,
    kind,
    response,
    at: 0,
});

test('historyOf sends back only the answered questions, in order', () => {
    const thread = [
        item('q1', 'answer', 'r1'),
        item('q2', 'error'),
        item('q3', 'cancelled'),
        item('q4', 'answer', 'r4'),
    ];
    assert.deepEqual(historyOf(thread), [
        { question: 'q1', response: 'r1' },
        { question: 'q4', response: 'r4' },
    ]);
});

test('acceptsAnswer only for the question still pending', () => {
    const pending = { ...EMPTY_SIDE, pending: { id: 'a', question: 'x', askedAt: 0 } };
    assert.equal(acceptsAnswer(pending, 'a'), true);
    assert.equal(acceptsAnswer(pending, 'b'), false);
    assert.equal(acceptsAnswer(EMPTY_SIDE, 'a'), false);
});

test('parseBtw recognises /btw only at the start, as a whole word', () => {
    assert.deepEqual(parseBtw('/btw'), { question: '' });
    assert.deepEqual(parseBtw('/btw ciao'), { question: 'ciao' });
    assert.deepEqual(parseBtw('/BTW  ciao  '), { question: 'ciao' });
    assert.deepEqual(parseBtw('/btw\nriga2'), { question: 'riga2' });
    assert.deepEqual(parseBtw(' /btw x'), { question: 'x' });
    assert.equal(parseBtw('/btwx'), null);
    assert.equal(parseBtw('ciao /btw'), null);
});

test('appendQuote puts the quote under the draft, ready for the question', () => {
    assert.equal(appendQuote('', '> a'), '> a\n\n');
    assert.equal(appendQuote('domanda', '> a'), 'domanda\n\n> a\n\n');
});

test('rejectionItem: a bridge timeout is an error, anything else a cancellation', () => {
    assert.deepEqual(rejectionItem('i', 'q', 'bridge request timeout: ask_side_question', 5), {
        id: 'i',
        question: 'q',
        kind: 'error',
        error: 'no answer in time',
        at: 5,
    });
    assert.deepEqual(rejectionItem('i', 'q', 'session changed', 5), {
        id: 'i',
        question: 'q',
        kind: 'cancelled',
        at: 5,
    });
});

test('drawerTabState: the Agents tab stays while chosen, and the shown tab never jumps away', () => {
    // No side question: Agents as always.
    assert.deepEqual(drawerTabState(false, false, 'agents'), {
        agentsVisible: true,
        active: 'agents',
    });
    // A side question and no agents: only its tab.
    assert.deepEqual(drawerTabState(false, true, 'btw'), { agentsVisible: false, active: 'btw' });
    // Agents chosen (an Agent row opened, a detail on screen) keeps its tab with no rows listed.
    assert.deepEqual(drawerTabState(false, true, 'agents'), {
        agentsVisible: true,
        active: 'agents',
    });
    // An agent starting while the Side question tab is chosen adds the tab, does not switch to it.
    assert.deepEqual(drawerTabState(true, true, 'btw'), { agentsVisible: true, active: 'btw' });
    // The Side question chosen but gone (cleared): back to Agents.
    assert.deepEqual(drawerTabState(true, false, 'btw'), { agentsVisible: true, active: 'agents' });
});

test('sideDurationMs is the time from the question to its answer', () => {
    assert.equal(
        sideDurationMs({ id: 'i', question: 'q', kind: 'answer', askedAt: 1000, at: 4200 }),
        3200,
    );
    assert.equal(sideDurationMs({ id: 'i', question: 'q', kind: 'answer', at: 4200 }), 0);
});

test('stoppedItem keeps the question and when it was asked, marked cancelled', () => {
    assert.deepEqual(stoppedItem({ id: 'a', question: 'x', askedAt: 10 }, 50), {
        id: 'a',
        question: 'x',
        kind: 'cancelled',
        askedAt: 10,
        at: 50,
    });
});

test('recallStep walks the questions like the composer history', () => {
    assert.equal(recallStep(0, -1, -1), null, 'nothing to recall');
    assert.equal(recallStep(3, -1, -1), 2, 'first up: newest');
    assert.equal(recallStep(3, 2, -1), 1);
    assert.equal(recallStep(3, 0, -1), 0, 'oldest: stays, key swallowed');
    assert.equal(recallStep(3, -1, 1), null, 'down while not recalling: the caret moves');
    assert.equal(recallStep(3, 1, 1), 2);
    assert.equal(recallStep(3, 2, 1), -1, 'past the newest: back to the draft');
});
