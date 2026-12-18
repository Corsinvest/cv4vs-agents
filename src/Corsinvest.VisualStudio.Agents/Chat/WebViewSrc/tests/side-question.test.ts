/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    acceptsAnswer,
    appendQuote,
    EMPTY_SIDE,
    historyOf,
    parseBtw,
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
    const pending = { ...EMPTY_SIDE, pending: { id: 'a', question: 'x' } };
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
