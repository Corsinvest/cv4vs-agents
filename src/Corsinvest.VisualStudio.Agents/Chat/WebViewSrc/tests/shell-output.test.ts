/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    MAX_FAILURES,
    POLL_MS,
    ShellOutputPoller,
    shellPollStep,
    type ShellOutputState,
} from '../core/shell-output.ts';
import type { TaskOutputResponse } from '../core/types.ts';

const lastOf = <T>(a: readonly T[]): T | undefined => a[a.length - 1];

/** A hand-driven clock and a fetch whose answers the test settles one by one. */
function harness() {
    const timers: { fn: () => void; ms: number }[] = [];
    const calls: {
        taskId: string;
        resolve: (r: TaskOutputResponse) => void;
        reject: () => void;
    }[] = [];
    const states: ShellOutputState[] = [];
    const poller = new ShellOutputPoller(
        (taskId) =>
            new Promise<TaskOutputResponse>((resolve, reject) =>
                calls.push({ taskId, resolve, reject: () => reject(new Error('x')) }),
            ),
        (s) => states.push(s),
        (fn, ms) => {
            const t = { fn, ms };
            timers.push(t);
            return t;
        },
        (h) => {
            const i = timers.indexOf(h as (typeof timers)[number]);
            if (i >= 0) {
                timers.splice(i, 1);
            }
        },
    );
    const answer = (output: string, extra: Partial<TaskOutputResponse> = {}) => ({
        taskId: 't1',
        output,
        totalBytes: output.length,
        truncated: false,
        ...extra,
    });
    /** Lets the awaited fetch settle. */
    const flush = () => new Promise<void>((r) => setTimeout(r, 0));
    const tick = () => {
        const t = timers.shift();
        assert.ok(t, 'a fetch was scheduled');
        assert.equal(t.ms, POLL_MS);
        t.fn();
    };
    return { poller, timers, calls, states, answer, flush, tick };
}

test('a running task is fetched at once, then again only after the answer and POLL_MS', async () => {
    const h = harness();
    h.poller.start('t1', true);
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].taskId, 't1');
    assert.equal(h.timers.length, 0, 'nothing scheduled while a fetch is in flight');
    h.calls[0].resolve(h.answer('line 1\n'));
    await h.flush();
    assert.equal(lastOf(h.states)?.text, 'line 1\n');
    assert.equal(h.timers.length, 1);
    h.tick();
    assert.equal(h.calls.length, 2);
});

test('a task already ended is fetched once and never again', async () => {
    const h = harness();
    h.poller.start('t1', false);
    h.calls[0].resolve(h.answer('done\n'));
    await h.flush();
    assert.equal(h.calls.length, 1);
    assert.equal(h.timers.length, 0);
});

test('ended() while running: one last fetch, then nothing', async () => {
    const h = harness();
    h.poller.start('t1', true);
    h.calls[0].resolve(h.answer('a'));
    await h.flush();
    h.poller.ended();
    assert.equal(h.timers.length, 0, 'the pending poll is dropped');
    assert.equal(h.calls.length, 2, 'the final fetch goes out at once');
    h.calls[1].resolve(h.answer('a\n[exited with code 0]\n'));
    await h.flush();
    assert.equal(h.timers.length, 0);
    assert.equal(lastOf(h.states)?.text, 'a\n[exited with code 0]\n');
});

test('ended() with a fetch in flight: that answer is the last, no extra fetch', async () => {
    const h = harness();
    h.poller.start('t1', true);
    h.poller.ended();
    assert.equal(h.calls.length, 2, 'the in-flight answer may predate the end, so one more');
    h.calls[0].resolve(h.answer('old'));
    h.calls[1].resolve(h.answer('final'));
    await h.flush();
    assert.equal(h.timers.length, 0);
    assert.equal(lastOf(h.states)?.text, 'final');
});

test('stop() drops a fetch in flight: its late answer changes nothing', async () => {
    const h = harness();
    h.poller.start('t1', true);
    h.poller.stop();
    h.calls[0].resolve(h.answer('late'));
    await h.flush();
    assert.equal(h.states.length, 0);
    assert.equal(h.timers.length, 0);
});

test('MAX_FAILURES errors in a row: failed, and no more fetches', async () => {
    const h = harness();
    h.poller.start('t1', true);
    for (let i = 0; i < MAX_FAILURES; i++) {
        h.calls[i].reject();
        await h.flush();
        if (i < MAX_FAILURES - 1) {
            h.tick();
        }
    }
    assert.equal(lastOf(h.states)?.failed, true);
    assert.equal(h.timers.length, 0);
    assert.equal(h.calls.length, MAX_FAILURES);
});

test('a success between errors resets the count, and an error keeps the last text', async () => {
    const h = harness();
    h.poller.start('t1', true);
    h.calls[0].reject();
    await h.flush();
    h.tick();
    h.calls[1].reject();
    await h.flush();
    h.tick();
    h.calls[2].resolve(h.answer('ok'));
    await h.flush();
    h.tick();
    h.calls[3].reject();
    await h.flush();
    h.tick();
    h.calls[4].reject();
    await h.flush();
    const last = lastOf(h.states);
    assert.equal(last?.failed, false);
    assert.equal(last?.text, 'ok');
    assert.equal(h.timers.length, 1, 'still polling after two errors');
});

test('empty output is an answer, not "nothing yet"', async () => {
    const h = harness();
    h.poller.start('t1', true);
    h.calls[0].resolve(h.answer(''));
    await h.flush();
    assert.equal(lastOf(h.states)?.text, '');
});

test('the size figures come through', async () => {
    const h = harness();
    h.poller.start('t1', true);
    h.calls[0].resolve(h.answer('tail', { totalBytes: 108_908, truncated: true }));
    await h.flush();
    assert.deepEqual(lastOf(h.states), {
        text: 'tail',
        totalBytes: 108_908,
        truncated: true,
        failed: false,
    });
});

test('a failed last fetch is final: failed, not "Loading…" forever', async () => {
    const h = harness();
    h.poller.start('t1', true);
    h.calls[0].reject();
    await h.flush();
    h.poller.ended();
    h.calls[1].reject();
    await h.flush();
    assert.equal(lastOf(h.states)?.failed, true);
    assert.equal(h.timers.length, 0);
});

test('a task already ended whose one fetch fails: failed', async () => {
    const h = harness();
    h.poller.start('t1', false);
    h.calls[0].reject();
    await h.flush();
    assert.equal(lastOf(h.states)?.failed, true);
});

const step = (o: Partial<Parameters<typeof shellPollStep>[0]>) =>
    shellPollStep({
        shellTaskId: 't1',
        polledTaskId: 't1',
        paused: false,
        visible: true,
        running: true,
        ...o,
    });

test('shellPollStep: no shell open stops a poller, else nothing', () => {
    assert.equal(step({ shellTaskId: null }), 'stop');
    assert.equal(step({ shellTaskId: null, polledTaskId: null }), 'none');
});

test('shellPollStep: not on screen (page hidden, other drawer tab) pauses once', () => {
    assert.equal(step({ visible: false }), 'pause');
    assert.equal(step({ visible: false, paused: true }), 'none');
});

test('shellPollStep: another shell starts, a paused one resumes', () => {
    assert.equal(step({ polledTaskId: null }), 'start');
    assert.equal(step({ polledTaskId: 't0' }), 'start');
    assert.equal(step({ paused: true }), 'resume');
});

test('shellPollStep: the task left the list ends it, a running one is left alone', () => {
    assert.equal(step({ running: false }), 'ended');
    assert.equal(step({}), 'none');
});
