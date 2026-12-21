/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    agentCounts,
    agentList,
    agentState,
    agentStatusText,
    ancestorChain,
    buildAgentRows,
    crumbLevels,
    DebouncedReads,
    detailRefreshTargets,
    detachTarget,
    detailStackDiff,
    isTaskRunning,
    mergeAgentSteps,
    pageBackUntil,
    levelAttach,
    pillState,
    replyTarget,
    rowFigures,
    sessionName,
    shellTaskRows,
    settleShells,
    shellCounts,
    sessionHead,
    usedTokens,
    usedTip,
    shellDot,
    shellEndStatus,
    statusLine,
    stripStatusVerb,
    topLevelToolId,
    visibleTree,
    type AgentRow,
} from '../core/agents-panel';
import type { BackgroundTaskDto, SubagentSummaryDto, SubagentTask, UiEntry } from '../core/types';

const past = (agentId: string, o: Partial<SubagentSummaryDto> = {}): SubagentSummaryDto => ({
    agentId,
    toolUseId: `tu-${agentId}`,
    parentAgentId: null,
    description: agentId,
    agentType: 'general-purpose',
    spawnDepth: 0,
    finished: true,
    stopped: false,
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
    assert.equal(r.length, 1);
    assert.equal(r[0].running, true);
    assert.equal(r[0].taskId, 't1');
    assert.equal(r[0].agentId, 'a1');
});

test('past agents nest under their parentAgentId, depth-first', () => {
    const r = buildAgentRows([], [past('a2', { parentAgentId: 'a1' }), past('a1')]);
    assert.deepEqual(
        r.map((x) => [x.key, x.depth]),
        [
            ['tu-a1', 0],
            ['tu-a2', 1],
        ],
    );
});

test('a row whose parent is unknown goes to the top level', () => {
    const r = buildAgentRows([], [past('a3', { parentAgentId: 'gone' })]);
    assert.equal(r[0].depth, 0);
    assert.equal(r[0].parentKey, undefined);
});

test('rows sort by start, ties by key', () => {
    const r = buildAgentRows(
        [
            task('b', { startedAt: 200 }),
            task('a', { startedAt: 200 }),
            task('c', { startedAt: 100 }),
        ],
        [],
    );
    assert.deepEqual(
        r.map((x) => x.key),
        ['c', 'a', 'b'],
    );
});

test('pillState is hidden with no rows, idle with only finished, active with the running count', () => {
    assert.deepEqual(pillState({ working: 0, finished: 0 }, 0, 0), { kind: 'hidden' });
    assert.deepEqual(pillState({ working: 0, finished: 3 }, 0, 0), { kind: 'idle' });
    assert.deepEqual(pillState({ working: 2, finished: 3 }, 0, 0), {
        kind: 'active',
        count: 2,
        noun: 'agent',
    });
});

test('pillState: a side question alone keeps the pill, idle', () => {
    assert.deepEqual(pillState({ working: 0, finished: 0 }, 0, 1), { kind: 'idle' });
    assert.deepEqual(pillState({ working: 1, finished: 0 }, 0, 1), {
        kind: 'active',
        count: 1,
        noun: 'agent',
    });
});

test('pillState: running shells with no agent at work show the pill as tasks', () => {
    assert.deepEqual(pillState({ working: 0, finished: 0 }, 1, 0), {
        kind: 'active',
        count: 1,
        noun: 'task',
    });
    assert.deepEqual(pillState({ working: 0, finished: 3 }, 2, 0), {
        kind: 'active',
        count: 2,
        noun: 'task',
    });
    // Agents at work keep counting agents.
    assert.deepEqual(pillState({ working: 1, finished: 0 }, 2, 0), {
        kind: 'active',
        count: 1,
        noun: 'agent',
    });
});

test('agentCounts: running rows work, the rest finished', () => {
    assert.deepEqual(agentCounts([row('a', { running: true }), row('b'), row('c')]), {
        working: 1,
        finished: 2,
    });
    assert.deepEqual(agentCounts([]), { working: 0, finished: 0 });
});

test('a finished child of a running parent nests under it', () => {
    const r = buildAgentRows(
        [task('t1', { toolUseId: 'tu-a1' })],
        [past('a1', { finished: false }), past('a2', { parentAgentId: 'a1' })],
    );
    assert.deepEqual(
        r.map((x) => [x.key, x.running, x.depth, x.parentKey]),
        [
            ['tu-a1', true, 0, undefined],
            ['tu-a2', false, 1, 'tu-a1'],
        ],
    );
});

test('a parent cycle yields bounded depth and both rows at the top level', () => {
    const r = buildAgentRows(
        [],
        [past('a', { parentAgentId: 'b' }), past('b', { parentAgentId: 'a' })],
    );
    assert.equal(r.length, 2);
    assert.deepEqual(
        r.map((x) => x.depth),
        [0, 0],
    );
    assert.ok(r.every((x) => x.parentKey === undefined));
});

test('live rows nest by parentTaskId', () => {
    const r = buildAgentRows(
        [task('c', { parentTaskId: 'p', startedAt: 2 }), task('p', { startedAt: 1 })],
        [],
    );
    assert.deepEqual(
        r.map((x) => [x.key, x.depth]),
        [
            ['p', 0],
            ['c', 1],
        ],
    );
});

test('an ended live task linked to a past entry takes endedAt', () => {
    const r = buildAgentRows(
        [task('t1', { toolUseId: 'tu-a1', status: 'killed' })],
        [past('a1', { updatedAt: '2026-01-01T00:09:00Z' })],
    );
    assert.equal(r[0].running, false);
    assert.equal(r[0].endedAt, Date.parse('2026-01-01T00:09:00Z'));
    assert.equal(r[0].taskId, 't1');
});

test('an unfinished past entry with no live counterpart is not running', () => {
    const r = buildAgentRows([], [past('a1', { finished: false })]);
    assert.equal(r[0].running, false);
});

test('a live row carries the task usage: tokens and the reported duration', () => {
    const r = buildAgentRows(
        [task('t1', { usage: { totalTokens: 48000, toolUses: 3, durationMs: 9000 } })],
        [],
    );
    assert.equal(r[0].tokens, 48000);
    assert.equal(r[0].durationMs, 9000);
});

test('a past row has no tokens when its file held no figure, null or absent', () => {
    const r = buildAgentRows([], [past('a1'), past('a2', { tokens: null as unknown as number })]);
    assert.deepEqual(
        r.map((x) => x.tokens),
        [undefined, undefined],
    );
});

test('a past row carries the tokens read from its file', () => {
    const r = buildAgentRows([], [past('a1', { tokens: 52000 })]);
    assert.equal(r[0].tokens, 52000);
});

test('an ended live row takes the file figure over its last progress, a running one keeps live', () => {
    const ended = buildAgentRows(
        [
            task('t1', {
                toolUseId: 'tu-a1',
                status: 'completed',
                usage: { totalTokens: 40000, toolUses: 0, durationMs: 0 },
            }),
        ],
        [past('a1', { tokens: 52000 })],
    );
    assert.equal(ended[0].tokens, 52000);
    const noFigure = buildAgentRows(
        [
            task('t1', {
                toolUseId: 'tu-a1',
                status: 'completed',
                usage: { totalTokens: 40000, toolUses: 0, durationMs: 0 },
            }),
        ],
        [past('a1')],
    );
    assert.equal(noFigure[0].tokens, 40000);
    const running = buildAgentRows(
        [
            task('t1', {
                toolUseId: 'tu-a1',
                usage: { totalTokens: 40000, toolUses: 0, durationMs: 0 },
            }),
        ],
        [past('a1', { finished: false, tokens: 52000 })],
    );
    assert.equal(running[0].tokens, 40000);
});

test('rowFigures: a finished row takes the chat totals over its own figures', () => {
    const r = row('k', { tokens: 100, startedAt: 1000, endedAt: 61000 });
    assert.deepEqual(rowFigures(r, { tokens: 900, durationMs: 45000, toolUses: 3 }), {
        tokens: 900,
        durationMs: 45000,
    });
});

test('rowFigures: without totals a finished row keeps its tokens and the span of its times', () => {
    const r = row('k', { tokens: 100, startedAt: 1000, endedAt: 61000 });
    assert.deepEqual(rowFigures(r, null), { tokens: 100, durationMs: 60000 });
    assert.deepEqual(rowFigures(row('k', { startedAt: 5, endedAt: 1 }), undefined), {
        tokens: undefined,
        durationMs: undefined,
    });
});

test('rowFigures: a zero total is no figure', () => {
    const r = row('k', { tokens: 100, startedAt: 1000, endedAt: 3000 });
    assert.deepEqual(rowFigures(r, { tokens: 0, durationMs: 0, toolUses: 0 }), {
        tokens: 100,
        durationMs: 2000,
    });
});

test('rowFigures: a running row keeps its live figures and ignores totals', () => {
    const r = row('k', { running: true, tokens: 7, durationMs: 3000 });
    assert.deepEqual(rowFigures(r, { tokens: 900, durationMs: 45000, toolUses: 3 }), {
        tokens: 7,
        durationMs: 3000,
    });
});

test('a live row keeps its key when the meta file links it, and meta children point at it', () => {
    const alone = buildAgentRows([task('t1', { toolUseId: 'tu-a1', startedAt: 1 })], []);
    const linked = buildAgentRows(
        [task('t1', { toolUseId: 'tu-a1', startedAt: 1 })],
        [past('a1', { finished: false }), past('a2', { finished: false, parentAgentId: 'a1' })],
    );
    assert.equal(alone[0].key, 'tu-a1');
    assert.equal(linked[0].key, 'tu-a1');
    assert.equal(linked[0].agentId, 'a1');
    // With the linked task ended, its past-only child still points at the live key.
    const ended = buildAgentRows(
        [task('t1', { toolUseId: 'tu-a1', startedAt: 1, status: 'completed' })],
        [past('a1'), past('a2', { parentAgentId: 'a1' })],
    );
    assert.equal(ended.find((x) => x.taskId === 't1')?.key, 'tu-a1');
    assert.equal(ended.find((x) => x.agentId === 'a2')?.parentKey, 'tu-a1');
});

test('a live child linked by meta parentAgentId points at the live key of its parent', () => {
    const r = buildAgentRows(
        [
            task('t1', { toolUseId: 'tu-a1', startedAt: 1 }),
            task('t2', { toolUseId: 'tu-a2', startedAt: 2 }),
        ],
        [past('a1', { finished: false }), past('a2', { finished: false, parentAgentId: 'a1' })],
    );
    const child = r.find((x) => x.taskId === 't2');
    assert.equal(child?.parentKey, 'tu-a1');
    assert.equal(child?.depth, 1);
});

// Detail stack and steps

const tool = (toolUseId: string, id = 0): UiEntry =>
    ({
        kind: 'tool',
        id,
        toolUseId,
        data: { id: toolUseId, name: 'Bash', input: {} },
        status: 'done',
        result: '',
        fullLineCount: 0,
        elapsedSec: 0,
    }) as UiEntry;

const text = (role: 'user' | 'assistant' | 'thinking', t: string, o: object = {}): UiEntry =>
    ({ kind: 'text', id: 0, role, text: t, ...o }) as UiEntry;

const keyOf = (e: UiEntry): string =>
    e.kind === 'tool'
        ? e.toolUseId
        : ((('uuid' in e ? e.uuid : undefined) ?? `t${e.id}`) as string);

test('detailStackDiff: a push enters, a pop leaves', () => {
    const a = { key: 'a', agentId: 'A' };
    const b = { key: 'b', agentId: 'B' };
    assert.deepEqual(detailStackDiff([a], [a, b]), { entered: [b], left: [], resolved: [] });
    assert.deepEqual(detailStackDiff([a, b], [a]), { entered: [], left: [b], resolved: [] });
    assert.deepEqual(detailStackDiff([a, b], []), { entered: [], left: [a, b], resolved: [] });
});

test('detailStackDiff: an agentId arriving for an open level resolves it, once', () => {
    const before = { key: 'a', toolUseId: 'tu' };
    const after = { key: 'a', toolUseId: 'tu', agentId: 'A' };
    assert.deepEqual(detailStackDiff([before], [after]).resolved, [after]);
    assert.deepEqual(detailStackDiff([after], [after]).resolved, []);
});

test('mergeAgentSteps: file order, then live steps the file did not have yet', () => {
    const t2File = { ...(tool('t2') as object), result: 'file' } as UiEntry;
    const t2Held = { ...(tool('t2') as object), result: 'held' } as UiEntry;
    const file = [text('assistant', 'a', { uuid: 'u1' }), tool('t1'), t2File];
    const held = [t2Held, tool('t3')];
    const out = mergeAgentSteps(file, held, keyOf, { running: false });
    assert.deepEqual(out.map(keyOf), ['u1', 't1', 't2', 't3']);
    // Both settled: the file's copy of a step both hold.
    assert.ok(out[2].kind === 'tool' && out[2].result === 'file');
});

test('mergeAgentSteps: a held text with no uuid stays only while streaming', () => {
    const held = [
        text('thinking', 'old', { id: 7 }),
        text('assistant', 'live', { id: 8, streaming: true }),
        text('assistant', 'kept', { id: 9, uuid: 'u9' }),
    ];
    const out = mergeAgentSteps([tool('t1')], held, keyOf, { running: false });
    assert.deepEqual(out.map(keyOf), ['t1', 't8', 'u9']);
});

test('mergeAgentSteps: a step twice in the file keeps its first place, last version', () => {
    const first = tool('t1', 1);
    const again = tool('t1', 2);
    const out = mergeAgentSteps([first, tool('t2'), again], [], keyOf, { running: false });
    assert.deepEqual(out.map(keyOf), ['t1', 't2']);
    assert.equal(out[0], again);
});

test('mergeAgentSteps: a nested Agent row keeps its live children, showAll and agentId', () => {
    const fileCopy = {
        ...(tool('ag') as object),
        data: { id: 'ag', name: 'Agent', input: {} },
        status: 'pending',
    } as UiEntry;
    const child = tool('c1');
    const heldCopy = {
        ...(fileCopy as object),
        agentId: 'B',
        children: { items: [child], hasMore: false, showAll: true },
    } as UiEntry;
    const [out] = mergeAgentSteps([fileCopy], [heldCopy], keyOf, { running: false });
    assert.equal(out.kind, 'tool');
    if (out.kind === 'tool') {
        assert.equal(out.agentId, 'B');
        assert.equal(out.children?.showAll, true);
        assert.deepEqual(out.children?.items, [child]);
    }
});

test('mergeAgentSteps: a held done result survives a file copy still running', () => {
    const fileCopy = { ...(tool('t1') as object), status: 'pending', result: '' } as UiEntry;
    const heldCopy = {
        ...(tool('t1') as object),
        status: 'done',
        result: 'ok',
        fullLineCount: 1,
    } as UiEntry;
    const [out] = mergeAgentSteps([fileCopy], [heldCopy], keyOf, { running: false });
    assert.ok(out.kind === 'tool' && out.status === 'done' && out.result === 'ok');
    assert.ok(out.kind === 'tool' && out.fullLineCount === 1);
});

test('mergeAgentSteps: a finished file copy wins over a held one still running', () => {
    const fileCopy = { ...(tool('t1') as object), status: 'done', result: 'file' } as UiEntry;
    const heldCopy = { ...(tool('t1') as object), status: 'pending', result: '' } as UiEntry;
    const [out] = mergeAgentSteps([fileCopy], [heldCopy], keyOf, { running: false });
    assert.ok(out.kind === 'tool' && out.status === 'done' && out.result === 'file');
});

test('a progress activity sets the row activity and leaves its title alone', () => {
    const r = buildAgentRows(
        [task('t1', { description: 'Detail test', activity: 'Wait 20 seconds' })],
        [],
    );
    assert.equal(r[0].description, 'Detail test');
    assert.equal(r[0].activity, 'Wait 20 seconds');
});

test('a task with no activity yet has none on its row', () => {
    const r = buildAgentRows([task('t1', { description: 'Detail test' })], []);
    assert.equal(r[0].activity, undefined);
});

test('mergeAgentSteps: running, a held pending call outranks a result-less file error', () => {
    const fileCopy = { ...(tool('t1') as object), status: 'error', result: '' } as UiEntry;
    const heldCopy = { ...(tool('t1') as object), status: 'pending', result: '' } as UiEntry;
    const [out] = mergeAgentSteps([fileCopy], [heldCopy], keyOf, { running: true });
    assert.ok(out.kind === 'tool' && out.status === 'pending');
});

test('mergeAgentSteps: an error the tool reported still wins over a held pending copy', () => {
    const fileCopy = { ...(tool('t1') as object), status: 'error', result: 'boom' } as UiEntry;
    const heldCopy = { ...(tool('t1') as object), status: 'pending', result: '' } as UiEntry;
    const [out] = mergeAgentSteps([fileCopy], [heldCopy], keyOf, { running: false });
    assert.ok(out.kind === 'tool' && out.status === 'error' && out.result === 'boom');
});

// Refreshing the detail of agents that stream no steps

test('detailRefreshTargets: an open agent with no live steps is read again', () => {
    const stack = [{ key: 'k1', agentId: 'A', toolUseId: 'tuA' }];
    const none = () => false;
    assert.deepEqual(detailRefreshTargets(stack, { agentId: 'A' }, undefined, none, false), ['A']);
    // Matched by toolUseId too, the stack's agentId wins.
    assert.deepEqual(
        detailRefreshTargets(stack, { agentId: 'x', toolUseId: 'tuA' }, undefined, none, false),
        ['A'],
    );
});

test('detailRefreshTargets: an agent whose steps stream live, or not open, is left alone', () => {
    const stack = [{ key: 'k1', agentId: 'A', toolUseId: 'tuA' }];
    assert.deepEqual(
        detailRefreshTargets(stack, { agentId: 'A' }, undefined, (t) => t === 'tuA', false),
        [],
    );
    assert.deepEqual(
        detailRefreshTargets(stack, { agentId: 'B' }, undefined, () => false, false),
        [],
    );
});

test('detailRefreshTargets: an ending child reads its open parent again', () => {
    const stack = [
        { key: 'k1', agentId: 'P', toolUseId: 'tuP' },
        { key: 'k2', agentId: 'C', toolUseId: 'tuC' },
    ];
    assert.deepEqual(
        detailRefreshTargets(stack, { agentId: 'C' }, { agentId: 'P' }, () => false, true),
        ['C', 'P'],
    );
    // A parent at depth 1 gets the child's result live.
    assert.deepEqual(
        detailRefreshTargets(stack, { agentId: 'C' }, { agentId: 'P' }, (t) => t === 'tuP', true),
        ['C'],
    );
});

class FakeTimers {
    private _next = 1;
    readonly due = new Map<number, () => void>();
    set = (fn: () => void): unknown => {
        const h = this._next++;
        this.due.set(h, fn);
        return h;
    };
    clear = (h: unknown): void => {
        this.due.delete(h as number);
    };
    fire(): void {
        const fns = [...this.due.values()];
        this.due.clear();
        fns.forEach((f) => f());
    }
}

const tick = () => new Promise((r) => setImmediate(r));

test('DebouncedReads: a burst gives one read', async () => {
    const t = new FakeTimers();
    const runs: string[] = [];
    const d = new DebouncedReads(async (k) => void runs.push(k), 400, t);
    d.request('A');
    d.request('A');
    d.request('A');
    assert.equal(t.due.size, 1);
    t.fire();
    await tick();
    assert.deepEqual(runs, ['A']);
});

test('DebouncedReads: one read in flight, one queued behind it, never more', async () => {
    const t = new FakeTimers();
    const runs: string[] = [];
    let release: () => void = () => undefined;
    const d = new DebouncedReads(
        (k) => {
            runs.push(k);
            return new Promise<void>((r) => (release = r));
        },
        400,
        t,
    );
    d.request('A');
    t.fire(); // first read starts
    d.request('A');
    t.fire(); // queued
    d.request('A');
    t.fire(); // still the same single queued read
    assert.deepEqual(runs, ['A']);
    release();
    await tick();
    assert.deepEqual(runs, ['A', 'A']);
    release();
    await tick();
    assert.deepEqual(runs, ['A', 'A']);
});

test('DebouncedReads: cancel drops the timer and the queued read', async () => {
    const t = new FakeTimers();
    const runs: string[] = [];
    const d = new DebouncedReads(async (k) => void runs.push(k), 400, t);
    d.request('A');
    d.cancel('A');
    assert.equal(t.due.size, 0);
    await tick();
    assert.deepEqual(runs, []);
});

test('mergeAgentSteps: finished, a result-less file error is final over a held pending', () => {
    const fileCopy = { ...(tool('t1') as object), status: 'error', result: '' } as UiEntry;
    const heldCopy = { ...(tool('t1') as object), status: 'pending', result: '' } as UiEntry;
    const [out] = mergeAgentSteps([fileCopy], [heldCopy], keyOf, { running: false });
    assert.ok(out.kind === 'tool' && out.status === 'error');
});

// The collapsible tree

const tree = (): AgentRow[] => [
    row('a'),
    row('b', { parentKey: 'a', depth: 1 }),
    row('c', { parentKey: 'b', depth: 2 }),
    row('d'),
];
const keys = (t: ReturnType<typeof visibleTree>) => t.map((x) => x.row.key);

test('visibleTree: a finished branch is collapsed by default and hides every level below', () => {
    const t = visibleTree(tree(), new Map());
    assert.deepEqual(keys(t), ['a', 'd']);
    assert.equal(t[0].expanded, false);
    assert.equal(t[0].hasChildren, true);
    assert.equal(t[1].hasChildren, false);
});

test('visibleTree: a running descendant opens its branch by default', () => {
    const rows = tree();
    rows[2].running = true;
    assert.deepEqual(keys(visibleTree(rows, new Map())), ['a', 'b', 'c', 'd']);
});

test('visibleTree: the user collapsing wins over a running default', () => {
    const rows = tree();
    rows[2].running = true;
    assert.deepEqual(keys(visibleTree(rows, new Map([['a', false]]))), ['a', 'd']);
    assert.deepEqual(keys(visibleTree(rows, new Map([['b', false]]))), ['a', 'b', 'd']);
});

test('visibleTree: a branch the user opened stays open once it finishes', () => {
    const t = visibleTree(tree(), new Map([['a', true]]));
    // a open, b (finished, no choice) collapsed: c stays out.
    assert.deepEqual(keys(t), ['a', 'b', 'd']);
    assert.equal(t[0].expanded, true);
});

test('visibleTree: descendants counts every level below', () => {
    const t = visibleTree(
        tree(),
        new Map([
            ['a', true],
            ['b', true],
        ]),
    );
    assert.deepEqual(
        t.map((x) => [x.row.key, x.descendants]),
        [
            ['a', 2],
            ['b', 1],
            ['c', 0],
            ['d', 0],
        ],
    );
});

test('ancestorChain: root first, down to the row', () => {
    assert.deepEqual(ancestorChain(tree(), 'c'), ['a', 'b', 'c']);
    assert.deepEqual(ancestorChain(tree(), 'a'), ['a']);
    assert.deepEqual(ancestorChain(tree(), 'zz'), []);
});

test('ancestorChain: stops at a missing parent and on a cycle', () => {
    assert.deepEqual(ancestorChain([row('x', { parentKey: 'gone', depth: 1 })], 'x'), ['x']);
    const cyc = [row('p', { parentKey: 'q' }), row('q', { parentKey: 'p' })];
    assert.deepEqual(ancestorChain(cyc, 'p'), ['q', 'p']);
});

test('detailRefreshTargets: on its end an agent with live steps still reads its own file', () => {
    const stack = [{ key: 'k1', agentId: 'A', toolUseId: 'tuA' }];
    const live = (t: string) => t === 'tuA';
    assert.deepEqual(detailRefreshTargets(stack, { agentId: 'A' }, undefined, live, true), ['A']);
    // Its progress does not: the steps arrive live.
    assert.deepEqual(detailRefreshTargets(stack, { agentId: 'A' }, undefined, live, false), []);
});

test('mergeAgentSteps: finished, a held result beats a result-less file error', () => {
    const fileCopy = { ...(tool('t1') as object), status: 'error', result: '' } as UiEntry;
    const heldCopy = { ...(tool('t1') as object), status: 'done', result: 'ok' } as UiEntry;
    const [out] = mergeAgentSteps([fileCopy], [heldCopy], keyOf, { running: false });
    assert.ok(out.kind === 'tool' && out.status === 'done' && out.result === 'ok');
});

test('DebouncedReads: cancelAll drops every timer', async () => {
    const t = new FakeTimers();
    const runs: string[] = [];
    const d = new DebouncedReads(async (k) => void runs.push(k), 400, t);
    d.request('A');
    d.request('B');
    d.cancelAll();
    assert.equal(t.due.size, 0);
    await tick();
    assert.deepEqual(runs, []);
});

// A deep agent opened from the list: its own read and its parent's answer in any order

test('reply order: the deep agent answers first, then its parent', () => {
    // L3 answers: its row is not in the transcript yet, the stack wants it.
    assert.equal(replyTarget(false, false, true), 'orphan');
    // L2 answers: L3's row arrives with L2's steps, closed; L3's steps are aside.
    assert.equal(levelAttach(true, false, true), 'graft');
    // Grafted and open: nothing more to do.
    assert.equal(levelAttach(true, true, false), 'ok');
});

test('reply order: the parent answers first, then the deep agent', () => {
    // L2 answers: L3's row arrives closed, L3's read was answered earlier with no row and no
    // steps kept (or is still out): open it and read again.
    assert.equal(levelAttach(true, false, false), 'open');
    // L3's read answers on a row the stack names, closed or open: it is merged.
    assert.equal(replyTarget(true, false, true), 'merge');
    assert.equal(replyTarget(true, true, true), 'merge');
});

test('replyTarget: nobody is looking any more', () => {
    assert.equal(replyTarget(true, false, false), 'drop');
    assert.equal(replyTarget(false, false, false), 'drop');
    // The inline Show all, off the stack, still takes its read.
    assert.equal(replyTarget(true, true, false), 'merge');
});

test('levelAttach: a row paged in from history while its steps wait aside takes them', () => {
    // Replayed with its last 3 steps, not holding all: the steps read aside go under it.
    assert.equal(levelAttach(true, false, true), 'graft');
});

test('levelAttach: a level with no row yet waits aside', () => {
    assert.equal(levelAttach(false, false, true), 'aside');
    assert.equal(levelAttach(false, false, false), 'aside');
});

test('crumbLevels: every level up to three', () => {
    assert.deepEqual(crumbLevels(1), [0]);
    assert.deepEqual(crumbLevels(3), [0, 1, 2]);
});

test('crumbLevels: past three, the first, a gap, the parent and the open agent', () => {
    assert.deepEqual(crumbLevels(4), [0, 'gap', 2, 3]);
    assert.deepEqual(crumbLevels(6), [0, 'gap', 4, 5]);
});

test('sessionName: the title, else a stand-in', () => {
    assert.equal(sessionName('Fix the build'), 'Fix the build');
    assert.equal(sessionName('  '), 'This chat');
    assert.equal(sessionName(null), 'This chat');
    assert.equal(sessionName(undefined), 'This chat');
});

test('statusLine: head, model and context, an unknown part left out', () => {
    assert.equal(
        statusLine('Idle', 'Opus 4.8', '75k', null),
        'Idle · Opus 4.8 · 75k tokens in context',
    );
    assert.equal(statusLine('Working', 'Opus 4.8', null, null), 'Working · Opus 4.8');
    assert.equal(statusLine('Main agent', null, '12k', null), 'Main agent · 12k tokens in context');
    assert.equal(statusLine('Working', null, null, null), 'Working');
});

test('stripStatusVerb: the leading "Running" goes, the rest is trimmed', () => {
    assert.equal(stripStatusVerb('  Running cd /k/src '), 'cd /k/src');
    assert.equal(stripStatusVerb('running Build'), 'Build');
    assert.equal(stripStatusVerb('Runner up'), 'Runner up');
});

test('levelAttach: steps aside go under the row even when it is already open', () => {
    assert.equal(levelAttach(true, true, true), 'graft');
});

test('reply order: parent first, then a running deep agent whose row has no agentId yet', () => {
    // L2 answers: L3's row arrives closed, without agentId (no tool_result yet); L3's read is
    // still out, so the row is only opened.
    assert.equal(levelAttach(true, false, false), 'open');
    // L3 answers: the row is found through the stack by toolUseId (and the agentId stamped),
    // so the reply merges into it instead of going aside.
    assert.equal(replyTarget(true, true, true), 'merge');
    // Had it gone aside before the row was reachable, the next pass grafts it into the open row.
    assert.equal(levelAttach(true, true, true), 'graft');
});

test('topLevelToolId: the row itself, or the top-level ancestor of a nested one', () => {
    const grand = tool('g');
    const child = { ...tool('c'), children: { items: [grand] } } as UiEntry;
    const top = { ...tool('t'), children: { items: [child] } } as UiEntry;
    const other = tool('o');
    const list = [text('user', 'hi'), top, other];
    assert.equal(topLevelToolId(list, 't'), 't');
    assert.equal(topLevelToolId(list, 'c'), 't');
    assert.equal(topLevelToolId(list, 'g'), 't');
    assert.equal(topLevelToolId(list, 'o'), 'o');
    assert.equal(topLevelToolId(list, 'missing'), null);
});

test('tree: finished agents most recent first, a running child under its finished parent', () => {
    const r = buildAgentRows(
        [task('t2', { toolUseId: 'tu-b', startedAt: Date.parse('2026-01-01T00:05:00Z') })],
        [
            past('a', { startedAt: '2026-01-01T00:02:00Z' }),
            past('b', { parentAgentId: 'a', finished: false }),
            past('c', { startedAt: '2026-01-01T00:01:00Z' }),
        ],
    );
    assert.deepEqual(
        r.map((x) => [x.key, x.depth]),
        [
            ['tu-a', 0],
            ['tu-b', 1],
            ['tu-c', 0],
        ],
    );
});

test('tree: running on top oldest first, then the rest by latest end, failed or not', () => {
    const at = (m: number) => `2026-01-01T00:${String(m).padStart(2, '0')}:00Z`;
    const r = buildAgentRows(
        [
            task('r2', { toolUseId: 'tu-r2', startedAt: Date.parse(at(9)) }),
            task('r1', { toolUseId: 'tu-r1', startedAt: Date.parse(at(3)) }),
            task('f', { toolUseId: 'tu-f', status: 'failed', startedAt: Date.parse(at(1)) }),
        ],
        [
            past('d1', { startedAt: at(1), updatedAt: at(4) }),
            past('d2', { startedAt: at(2), updatedAt: at(8) }),
        ],
    );
    assert.deepEqual(
        r.map((x) => x.key),
        ['tu-r1', 'tu-r2', 'tu-d2', 'tu-d1', 'tu-f'],
    );
});

test('tree: a past agent the user stopped carries the stopped outcome', () => {
    const r = buildAgentRows([], [past('s', { finished: false, stopped: true }), past('d')]);
    assert.deepEqual(
        r.map((x) => [x.key, x.outcome]),
        [
            ['tu-d', undefined],
            ['tu-s', 'stopped'],
        ],
    );
});

test('tree: a live status that ended names the outcome', () => {
    const r = buildAgentRows(
        [task('t1', { status: 'failed' }), task('t2', { status: 'killed' }), task('t3')],
        [],
    );
    const of = (k: string) => r.find((x) => x.key === k)?.outcome;
    assert.equal(of('t1'), 'failed');
    assert.equal(of('t2'), 'stopped');
    assert.equal(of('t3'), undefined);
});

test('agentState: running, an outcome from the row or from outside, else done', () => {
    assert.equal(agentState(row('a', { running: true }), 'failed'), 'running');
    assert.equal(agentState(row('a', { outcome: 'stopped' }), 'failed'), 'stopped');
    assert.equal(agentState(row('a'), 'failed'), 'failed');
    assert.equal(agentState(row('a')), 'done');
});

test('agentStatusText: tool and activity, the status verb dropped, no tool twice', () => {
    const r = (o: Partial<AgentRow>) => row('a', { running: true, ...o });
    assert.equal(
        agentStatusText(r({ lastTool: 'Bash', activity: 'Running cd /k/src' }), 'running'),
        'Bash · cd /k/src',
    );
    assert.equal(
        agentStatusText(r({ lastTool: 'Bash', activity: 'Bash: ls' }), 'running'),
        'Bash: ls',
    );
    assert.equal(agentStatusText(r({ lastTool: 'Read' }), 'running'), 'Read');
    assert.equal(agentStatusText(r({ activity: 'Wait 20 seconds' }), 'running'), 'Wait 20 seconds');
    assert.equal(agentStatusText(r({}), 'running'), 'Working');
    assert.equal(agentStatusText(row('a'), 'failed'), 'Failed');
    assert.equal(agentStatusText(row('a'), 'stopped'), 'Stopped');
    assert.equal(agentStatusText(row('a'), 'done'), 'Finished');
});

/** Finished top-level agents f1..fN, ended in that order, then whatever `extra` adds. */
const finishedTops = (n: number, extra: AgentRow[] = []): AgentRow[] => [
    ...Array.from({ length: n }, (_, i) =>
        row(`f${i + 1}`, { startedAt: i * 10, endedAt: i * 10 + 5 }),
    ),
    ...extra,
];

const listKeys = (parts: ReturnType<typeof agentList>): string[] => [
    `running:${parts.running.count}`,
    ...parts.running.rows.map((t) => t.row.key),
    `bg:${parts.background.count}`,
    ...parts.background.rows.map((t) => t.row.key),
    `done:${parts.done.count}`,
    ...parts.done.rows.map((t) => t.row.key),
];

test('agentList: no agents, every group empty', () => {
    assert.deepEqual(listKeys(agentList([], new Map())), ['running:0', 'bg:0', 'done:0']);
});

test('agentList: running oldest start first, done newest end first', () => {
    const tree = [
        ...finishedTops(3),
        row('r2', { running: true, startedAt: 50 }),
        row('r1', { running: true, startedAt: 40 }),
        row('x', { startedAt: 1, endedAt: 20, outcome: 'failed' }),
        row('s', { startedAt: 1, endedAt: 30, outcome: 'stopped' }),
    ];
    assert.deepEqual(listKeys(agentList(tree, new Map())), [
        'running:2',
        'r1',
        'r2',
        'bg:0',
        'done:5',
        's',
        'f3',
        'x',
        'f2',
        'f1',
    ]);
});

test('agentList: a running child keeps its finished parent in Running, whole branch', () => {
    const tree = [
        row('p', { startedAt: 0, endedAt: 5 }),
        row('k1', { depth: 1, parentKey: 'p', running: true, startedAt: 1 }),
        row('k2', { depth: 1, parentKey: 'p', startedAt: 1, endedAt: 2 }),
        row('f', { startedAt: 3, endedAt: 4 }),
    ];
    // A running descendant opens its branch by default.
    assert.deepEqual(listKeys(agentList(tree, new Map())), [
        'running:1',
        'p',
        'k1',
        'k2',
        'bg:0',
        'done:1',
        'f',
    ]);
    // Once it ends the branch moves to Done at once, collapsed as any finished branch.
    tree[1].running = false;
    tree[1].endedAt = 6;
    assert.deepEqual(listKeys(agentList(tree, new Map())), [
        'running:0',
        'bg:0',
        'done:4',
        'p',
        'f',
    ]);
});

test('agentList: a stopped agent leaves Running at once', () => {
    const tree = [
        row('c', { running: true, startedAt: 4 }),
        row('d', { running: true, startedAt: 5 }),
        row('a', { startedAt: 1, endedAt: 2 }),
    ];
    assert.deepEqual(listKeys(agentList(tree, new Map())), [
        'running:2',
        'c',
        'd',
        'bg:0',
        'done:1',
        'a',
    ]);
    tree[0] = row('c', { startedAt: 4, endedAt: 9, outcome: 'stopped' });
    assert.deepEqual(listKeys(agentList(tree, new Map())), [
        'running:1',
        'd',
        'bg:0',
        'done:2',
        'c',
        'a',
    ]);
});

test('agentList: background agents get their own group, a running child decides the branch', () => {
    const tree = [
        row('w1', { running: true, startedAt: 5 }),
        row('b2', { running: true, background: true, startedAt: 9 }),
        row('b1', { running: true, background: true, startedAt: 3 }),
        row('p', { startedAt: 0, endedAt: 2 }),
        row('k', { depth: 1, parentKey: 'p', running: true, background: true, startedAt: 1 }),
        row('q', { startedAt: 1, endedAt: 2 }),
        row('kq', { depth: 1, parentKey: 'q', running: true, startedAt: 1 }),
        row('f', { startedAt: 0, endedAt: 1 }),
    ];
    assert.deepEqual(listKeys(agentList(tree, new Map())), [
        'running:2',
        'q',
        'kq',
        'w1',
        'bg:3',
        'p',
        'k',
        'b1',
        'b2',
        'done:1',
        'f',
    ]);
    // "Run in background" moves an agent across at once.
    tree[0].background = true;
    assert.deepEqual(listKeys(agentList(tree, new Map())).slice(0, 4), [
        'running:1',
        'q',
        'kq',
        'bg:4',
    ]);
});

test('agentList: a group counts only its own kind of running agent', () => {
    const tree = [
        row('b', { running: true, background: true, startedAt: 1 }),
        row('c', { depth: 1, parentKey: 'b', running: true, startedAt: 2 }),
    ];
    assert.deepEqual(listKeys(agentList(tree, new Map())), [
        'running:0',
        'bg:1',
        'b',
        'c',
        'done:0',
    ]);
});

test('detachTarget: only a running foreground agent with a toolUseId', () => {
    assert.equal(detachTarget({ running: true, background: false, toolUseId: 'tu' }), 'tu');
    assert.equal(detachTarget({ running: true, toolUseId: 'tu' }), 'tu');
    assert.equal(detachTarget({ running: true, background: true, toolUseId: 'tu' }), undefined);
    assert.equal(detachTarget({ running: false, background: false, toolUseId: 'tu' }), undefined);
    assert.equal(detachTarget({ running: true, background: false }), undefined);
});

test('isTaskRunning: an end status ends it, none or a live one does not', () => {
    assert.equal(isTaskRunning(undefined), true);
    assert.equal(isTaskRunning('running'), true);
    assert.equal(isTaskRunning('paused'), true);
    for (const s of ['killed', 'completed', 'failed', 'stopped']) {
        assert.equal(isTaskRunning(s), false);
    }
});

/** History of numbered pages, newest last; page p sits at offset p and holds items p*10, p*10+1. */
const pager = (count: number, opts: { stuckAt?: number; nullAt?: number } = {}) => {
    const asked: number[] = [];
    const fetchPage = async (before: number) => {
        asked.push(before);
        const p = before - 1;
        if (p === opts.nullAt) {
            return null;
        }
        const offset = p === opts.stuckAt ? before : p;
        return { items: [p * 10, p * 10 + 1], offset, hasMore: p > 0 && p < count };
    };
    return { asked, fetchPage };
};

test('pageBackUntil: stops at the page that holds the item, pages joined oldest first', async () => {
    const { asked, fetchPage } = pager(10);
    const r = await pageBackUntil(10, 100, fetchPage, (items) => items.includes(70));
    assert.deepEqual(asked, [10, 9, 8]);
    assert.equal(r.found, true);
    assert.deepEqual(r.items, [70, 71, 80, 81, 90, 91]);
});

test('pageBackUntil: runs out of history without finding it', async () => {
    const { asked, fetchPage } = pager(3);
    const r = await pageBackUntil(3, 100, fetchPage, () => false);
    assert.deepEqual(asked, [3, 2, 1]);
    assert.equal(r.found, false);
    assert.deepEqual(r.items, [0, 1, 10, 11, 20, 21]);
});

test('pageBackUntil: the page cap bounds the walk', async () => {
    const { asked, fetchPage } = pager(50);
    const r = await pageBackUntil(50, 2, fetchPage, () => false);
    assert.deepEqual(asked, [50, 49]);
    assert.equal(r.found, false);
});

test('pageBackUntil: an offset that does not move ends the walk instead of asking again', async () => {
    const { asked, fetchPage } = pager(10, { stuckAt: 8 });
    const r = await pageBackUntil(10, 100, fetchPage, () => false);
    assert.deepEqual(asked, [10, 9]);
    assert.deepEqual(r.items, [80, 81, 90, 91]);
});

test('pageBackUntil: a null page stops it and keeps the pages already fetched', async () => {
    const { asked, fetchPage } = pager(10, { nullAt: 7 });
    const r = await pageBackUntil(10, 100, fetchPage, () => false);
    assert.deepEqual(asked, [10, 9, 8]);
    assert.equal(r.found, false);
    assert.deepEqual(r.items, [80, 81, 90, 91]);
});

const bg = (taskId: string, o: Partial<BackgroundTaskDto> = {}): BackgroundTaskDto => ({
    taskId,
    taskType: 'local_bash',
    description: `desc ${taskId}`,
    toolUseId: `tu-${taskId}`,
    startTime: 1000,
    ...o,
});

test('shellTaskRows: shell commands only, background agents stay in their group', () => {
    const rows = shellTaskRows([bg('a'), bg('b', { taskType: 'local_agent' })], () => 'ls');
    assert.deepEqual(
        rows.map((r) => r.taskId),
        ['a'],
    );
});

test('shellTaskRows: the command on one line, else the description, else a fallback', () => {
    const commands: Record<string, string> = { 'tu-a': '  for i in 1 2; do\n  echo $i\ndone  ' };
    const rows = shellTaskRows(
        [bg('a'), bg('b'), bg('c', { description: '', toolUseId: null })],
        (id) => commands[id],
    );
    assert.deepEqual(
        rows.map((r) => r.label),
        ['for i in 1 2; do echo $i done', 'desc b', 'Shell command'],
    );
});

test('shellTaskRows: oldest first, an unknown start last, ties by id', () => {
    const rows = shellTaskRows(
        [
            bg('z', { startTime: 0 }),
            bg('c', { startTime: 3000 }),
            bg('b', { startTime: 2000 }),
            bg('a', { startTime: 2000 }),
        ],
        () => undefined,
    );
    assert.deepEqual(
        rows.map((r) => r.taskId),
        ['a', 'b', 'c', 'z'],
    );
    assert.equal(rows[3].startedAt, undefined);
    assert.equal(rows[0].startedAt, 2000);
});

test('shellTaskRows: no list, no rows', () => {
    assert.deepEqual(
        shellTaskRows(null, () => 'x'),
        [],
    );
    assert.deepEqual(
        shellTaskRows([], () => 'x'),
        [],
    );
});

const sh = (taskId: string, startedAt?: number) => ({ taskId, label: `cmd ${taskId}`, startedAt });

test('settleShells: a shell that left the list is done, newest first, with its status', () => {
    const done = settleShells(
        [sh('a', 1), sh('b', 2)],
        [sh('b', 2)],
        [],
        new Map([['a', 'failed']]),
        100,
    );
    assert.deepEqual(done, [
        { taskId: 'a', label: 'cmd a', startedAt: 1, endedAt: 100, status: 'failed' },
    ]);
    const more = settleShells([sh('b', 2)], [], done, new Map(), 200);
    assert.deepEqual(
        more.map((d) => [d.taskId, d.status]),
        [
            ['b', 'completed'],
            ['a', 'failed'],
        ],
    );
});

test('settleShells: nothing left the list, the same done list', () => {
    const done = [{ taskId: 'a', label: 'x', endedAt: 1, status: 'completed' }];
    assert.equal(settleShells([sh('b')], [sh('b')], done, new Map(), 5), done);
});

test('settleShells: a shell already done is not added twice', () => {
    const done = [{ taskId: 'a', label: 'x', endedAt: 1, status: 'completed' }];
    assert.equal(settleShells([sh('a')], [], done, new Map(), 5).length, 1);
});

test('shellCounts: running and finished', () => {
    assert.deepEqual(
        shellCounts([sh('a')], [{ taskId: 'b', label: 'y', endedAt: 1, status: 'completed' }]),
        {
            running: 1,
            finished: 1,
        },
    );
});

test('sessionHead: a turn is Working; with only background work left, Background', () => {
    assert.equal(sessionHead(true, 0), 'Working');
    assert.equal(sessionHead(true, 2), 'Working');
    assert.equal(sessionHead(false, 1), 'Background');
    assert.equal(sessionHead(false, 0), 'Idle');
});

test('statusLine: the consumed tokens come last, when known', () => {
    assert.equal(
        statusLine('Idle', 'Opus 5.5', '67k', '412k'),
        'Idle · Opus 5.5 · 67k tokens in context · 412k used',
    );
    assert.equal(
        statusLine('Idle', 'Opus 5.5', '67k', null),
        'Idle · Opus 5.5 · 67k tokens in context',
    );
});

test('usedTokens: input, output and cache writes; cache reads left out', () => {
    assert.equal(
        usedTokens({ input: 1306, output: 42, cacheWrite: 46553, cacheRead: 5000 }),
        47901,
    );
    assert.equal(usedTokens(null), 0);
});

test('usedTip: every part, cache reads included', () => {
    assert.equal(
        usedTip({ input: 1306, output: 42, cacheWrite: 46553, cacheRead: 5000 }),
        'Input 1306 · Output 42 · Cache write 46553 · Cache read 5000 (not counted)',
    );
});

test('shellDot: running, else how it ended, failed and stopped kept apart from done', () => {
    assert.equal(shellDot(true, undefined), 'running');
    assert.equal(shellDot(false, 'failed'), 'failed');
    assert.equal(shellDot(false, 'stopped'), 'stopped');
    assert.equal(shellDot(false, 'completed'), 'done');
    assert.equal(shellDot(false, undefined), 'done');
});

test('shellEndStatus: the CLI killed is our stopped; a status that ends nothing is undefined', () => {
    assert.equal(shellEndStatus('killed'), 'stopped');
    assert.equal(shellEndStatus('stopped'), 'stopped');
    assert.equal(shellEndStatus('failed'), 'failed');
    assert.equal(shellEndStatus('completed'), 'completed');
    assert.equal(shellEndStatus('running'), undefined);
    assert.equal(shellEndStatus(undefined), undefined);
});
