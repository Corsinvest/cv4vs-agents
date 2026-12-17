/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAgentRows, pillState, type AgentRow, type PastSubagent } from '../core/agents-panel';
import type { SubagentTask } from '../core/types';

const past = (agentId: string, o: Partial<PastSubagent> = {}): PastSubagent => ({
    agentId,
    toolUseId: `tu-${agentId}`,
    parentAgentId: null,
    description: agentId,
    agentType: 'general-purpose',
    spawnDepth: 0,
    finished: true,
    startedAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:01:00Z',
    ...o,
});

const task = (taskId: string, o: Partial<SubagentTask> = {}): SubagentTask =>
    ({ taskId, description: taskId, recentTools: [], usage: {}, ...o }) as SubagentTask;

const row = (key: string, o: Partial<AgentRow> = {}): AgentRow => ({
    key,
    description: key,
    running: false,
    background: false,
    depth: 0,
    ...o,
});

test('a live task and its meta give one row, the live one', () => {
    const r = buildAgentRows(
        [task('t1', { toolUseId: 'tu-a1' })],
        [past('a1', { finished: false })],
    );
    assert.equal(r.running.length, 1);
    assert.equal(r.finished.length, 0);
    assert.equal(r.running[0].taskId, 't1');
    assert.equal(r.running[0].agentId, 'a1');
});

test('past agents nest under their parentAgentId, depth-first', () => {
    const r = buildAgentRows([], [past('a2', { parentAgentId: 'a1' }), past('a1')]);
    assert.deepEqual(
        r.finished.map((x) => [x.key, x.depth]),
        [
            ['tu-a1', 0],
            ['tu-a2', 1],
        ],
    );
});

test('a row whose parent is unknown goes to the top level', () => {
    const r = buildAgentRows([], [past('a3', { parentAgentId: 'gone' })]);
    assert.equal(r.finished[0].depth, 0);
    assert.equal(r.finished[0].parentKey, undefined);
});

test('running sorts by start, finished by end newest first, ties by key', () => {
    const live = buildAgentRows(
        [
            task('b', { startedAt: 200 }),
            task('a', { startedAt: 200 }),
            task('c', { startedAt: 100 }),
        ],
        [],
    );
    assert.deepEqual(
        live.running.map((x) => x.key),
        ['c', 'a', 'b'],
    );
    const old = buildAgentRows(
        [],
        [
            past('x', { updatedAt: '2026-01-01T00:01:00Z' }),
            past('y', { updatedAt: '2026-01-01T00:05:00Z' }),
            past('w', { updatedAt: '2026-01-01T00:01:00Z' }),
        ],
    );
    assert.deepEqual(
        old.finished.map((x) => x.key),
        ['tu-y', 'tu-w', 'tu-x'],
    );
});

test('pillState is hidden with no rows, idle with only finished, active with the running count', () => {
    const n = (k: number) => Array.from({ length: k }, (_, i) => row(`r${i}`));
    assert.deepEqual(pillState({ running: [], finished: [] }), { kind: 'hidden' });
    assert.deepEqual(pillState({ running: [], finished: n(3) }), { kind: 'idle' });
    assert.deepEqual(pillState({ running: n(2), finished: n(3) }), { kind: 'active', count: 2 });
});

test('a finished child of a running parent is top-level in finished', () => {
    const r = buildAgentRows(
        [task('t1', { toolUseId: 'tu-a1' })],
        [past('a1', { finished: false }), past('a2', { parentAgentId: 'a1' })],
    );
    assert.deepEqual(
        r.running.map((x) => x.key),
        ['tu-a1'],
    );
    assert.equal(r.finished[0].key, 'tu-a2');
    assert.equal(r.finished[0].depth, 0);
    assert.equal(r.finished[0].parentKey, undefined);
});

test('a parent cycle yields bounded depth and both rows at the top level', () => {
    const r = buildAgentRows(
        [],
        [past('a', { parentAgentId: 'b' }), past('b', { parentAgentId: 'a' })],
    );
    assert.equal(r.finished.length, 2);
    assert.deepEqual(
        r.finished.map((x) => x.depth),
        [0, 0],
    );
    assert.ok(r.finished.every((x) => x.parentKey === undefined));
});

test('live rows nest by parentTaskId', () => {
    const r = buildAgentRows(
        [task('c', { parentTaskId: 'p', startedAt: 2 }), task('p', { startedAt: 1 })],
        [],
    );
    assert.deepEqual(
        r.running.map((x) => [x.key, x.depth]),
        [
            ['p', 0],
            ['c', 1],
        ],
    );
});

test('an ended live task linked to a past entry takes endedAt and sorts newest first', () => {
    const r = buildAgentRows(
        [task('t1', { toolUseId: 'tu-a1', status: 'killed' })],
        [
            past('a1', { updatedAt: '2026-01-01T00:09:00Z' }),
            past('a2', { updatedAt: '2026-01-01T00:02:00Z' }),
        ],
    );
    assert.deepEqual(
        r.finished.map((x) => x.key),
        ['tu-a1', 'tu-a2'],
    );
    assert.equal(r.finished[0].endedAt, Date.parse('2026-01-01T00:09:00Z'));
    assert.equal(r.finished[0].taskId, 't1');
});

test('an unfinished past entry with no live counterpart is under finished', () => {
    const r = buildAgentRows([], [past('a1', { finished: false })]);
    assert.equal(r.running.length, 0);
    assert.equal(r.finished[0].running, false);
});

test('a live row carries the task usage: tokens and the reported duration', () => {
    const r = buildAgentRows(
        [task('t1', { usage: { totalTokens: 48000, toolUses: 3, durationMs: 9000 } })],
        [],
    );
    assert.equal(r.running[0].tokens, 48000);
    assert.equal(r.running[0].durationMs, 9000);
});

test('a past row has no tokens: the meta file does not carry them', () => {
    const r = buildAgentRows([], [past('a1')]);
    assert.equal(r.finished[0].tokens, undefined);
});

test('a live row keeps its key when the meta file links it, and meta children point at it', () => {
    const alone = buildAgentRows([task('t1', { toolUseId: 'tu-a1', startedAt: 1 })], []);
    const linked = buildAgentRows(
        [task('t1', { toolUseId: 'tu-a1', startedAt: 1 })],
        [past('a1', { finished: false }), past('a2', { finished: false, parentAgentId: 'a1' })],
    );
    assert.equal(alone.running[0].key, 'tu-a1');
    assert.equal(linked.running[0].key, 'tu-a1');
    assert.equal(linked.running[0].agentId, 'a1');
    // Parents resolve within one list: with the linked task ended, it and its past-only child
    // are both under finished, and the child points at the live key.
    const ended = buildAgentRows(
        [task('t1', { toolUseId: 'tu-a1', startedAt: 1, status: 'completed' })],
        [past('a1'), past('a2', { parentAgentId: 'a1' })],
    );
    assert.equal(ended.finished.find((x) => x.taskId === 't1')?.key, 'tu-a1');
    assert.equal(ended.finished.find((x) => x.agentId === 'a2')?.parentKey, 'tu-a1');
});

test('a live child linked by meta parentAgentId points at the live key of its parent', () => {
    const r = buildAgentRows(
        [
            task('t1', { toolUseId: 'tu-a1', startedAt: 1 }),
            task('t2', { toolUseId: 'tu-a2', startedAt: 2 }),
        ],
        [past('a1', { finished: false }), past('a2', { finished: false, parentAgentId: 'a1' })],
    );
    const child = r.running.find((x) => x.taskId === 't2');
    assert.equal(child?.parentKey, 'tu-a1');
    assert.equal(child?.depth, 1);
});
