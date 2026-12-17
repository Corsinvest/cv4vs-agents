/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    ancestorChain,
    buildAgentRows,
    crumbLevels,
    DebouncedReads,
    detailRefreshTargets,
    detailStackDiff,
    dropLaunchEcho,
    mergeAgentSteps,
    levelAttach,
    pillState,
    replyTarget,
    visibleTree,
    type AgentRow,
    type PastSubagent,
} from '../core/agents-panel';
import type { SubagentTask, UiEntry } from '../core/types';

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

test('dropLaunchEcho drops the launch prompt and the closing report only', () => {
    const steps = [
        text('user', ' do it '),
        tool('t1'),
        text('assistant', 'working'),
        text('assistant', 'done.'),
    ];
    const out = dropLaunchEcho(steps, 'do it', 'done.');
    assert.deepEqual(
        out.map((e) => (e.kind === 'tool' ? e.toolUseId : e.text)),
        ['t1', 'working'],
    );
});

test('dropLaunchEcho with no prompt or report keeps everything', () => {
    const steps = [text('user', ''), text('assistant', '')];
    assert.equal(dropLaunchEcho(steps, '', '').length, 2);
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
    assert.equal(r.running[0].description, 'Detail test');
    assert.equal(r.running[0].activity, 'Wait 20 seconds');
});

test('a task with no activity yet has none on its row', () => {
    const r = buildAgentRows([task('t1', { description: 'Detail test' })], []);
    assert.equal(r.running[0].activity, undefined);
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
