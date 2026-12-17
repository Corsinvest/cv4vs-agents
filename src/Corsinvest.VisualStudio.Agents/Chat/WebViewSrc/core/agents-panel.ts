/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import type {
    AgentRunTotalsDto,
    SubagentSummaryDto,
    SubagentTask,
    UiEntry,
    UiToolEntry,
} from './types';

export type PastSubagent = SubagentSummaryDto;

export interface AgentRow {
    key: string; // stable: toolUseId, else taskId (live) or agentId (past)
    agentId?: string; // opens the detail; absent for a live task not yet linked
    toolUseId?: string; // scroll target in the chat
    taskId?: string; // present only while live: stop/detach
    description: string;
    running: boolean;
    background: boolean;
    depth: number; // 0 = top level
    parentKey?: string;
    lastTool?: string;
    activity?: string; // live only: what it is doing now, not its name
    /** Running: the live total. Finished: the figure read from its file, else the last live one. */
    tokens?: number;
    durationMs?: number; // live only: the reported total, for a row with no startedAt
    startedAt?: number; // ms
    endedAt?: number; // ms, finished only
    /** How it ended, when the live status said so: past files do not record it. */
    outcome?: AgentOutcome;
}

export type AgentOutcome = 'failed' | 'stopped';

export interface AgentRows {
    running: AgentRow[];
    finished: AgentRow[];
    /** Every row in one tree, top level oldest first: the drawer's list. Its own copies, so a
     *  row's parent here may be in the other group. */
    tree: AgentRow[];
}

const ENDED_STATUSES = new Set(['killed', 'completed', 'failed', 'stopped']);

const parseTime = (iso: string | undefined): number | undefined => {
    if (!iso) {
        return undefined;
    }
    const ms = Date.parse(iso);
    return Number.isNaN(ms) ? undefined : ms;
};

const startOf = (r: AgentRow): number => r.startedAt ?? r.endedAt ?? 0;

const cmpKey = (a: AgentRow, b: AgentRow) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

export function buildAgentRows(live: SubagentTask[], past: PastSubagent[]): AgentRows {
    const pastByTool = new Map<string, PastSubagent>();
    for (const p of past) {
        if (p.toolUseId) {
            pastByTool.set(p.toolUseId, p);
        }
    }

    const rows: AgentRow[] = [];
    const keyOfTask = new Map<string, string>();
    // Meta files name parents by agentId; a linked row answers to its live key.
    const keyOfAgent = new Map<string, string>();
    const parentTaskOf = new Map<string, string | undefined>();
    const parentAgentOf = new Map<string, string | undefined>();
    const linkedPast = new Set<PastSubagent>();

    for (const t of live) {
        const p = t.toolUseId ? pastByTool.get(t.toolUseId) : undefined;
        // The live key, linked or not: the meta link arrives later and must not rename the row
        // (an open detail holds it).
        const key = t.toolUseId ?? t.taskId;
        if (p) {
            linkedPast.add(p);
            keyOfAgent.set(p.agentId, key);
            parentAgentOf.set(key, p.parentAgentId ?? undefined);
        }
        keyOfTask.set(t.taskId, key);
        parentTaskOf.set(key, t.parentTaskId);
        const running = !ENDED_STATUSES.has(t.status ?? '');
        const outcome: AgentOutcome | undefined =
            t.status === 'failed'
                ? 'failed'
                : t.status === 'killed' || t.status === 'stopped'
                  ? 'stopped'
                  : undefined;
        rows.push({
            key,
            agentId: p?.agentId,
            toolUseId: t.toolUseId,
            taskId: t.taskId,
            description: t.description,
            running,
            background: t.background === true,
            depth: 0,
            lastTool: t.recentTools[t.recentTools.length - 1],
            activity: t.activity || undefined,
            // A progress event can lag the end; the file's last usage is what the CLI reports.
            tokens: running
                ? t.usage?.totalTokens
                : (p?.tokens ?? undefined) || t.usage?.totalTokens,
            durationMs: t.usage?.durationMs,
            startedAt: t.startedAt ?? parseTime(p?.startedAt),
            endedAt: running ? undefined : parseTime(p?.updatedAt),
            outcome,
        });
    }

    for (const p of past) {
        if (linkedPast.has(p)) {
            continue;
        }
        const key = p.toolUseId || p.agentId;
        keyOfAgent.set(p.agentId, key);
        parentAgentOf.set(key, p.parentAgentId ?? undefined);
        rows.push({
            key,
            agentId: p.agentId,
            toolUseId: p.toolUseId || undefined,
            description: p.description,
            running: false,
            background: false,
            depth: 0,
            // The bridge may send null for a figure the file did not hold.
            tokens: p.tokens ?? undefined,
            startedAt: parseTime(p.startedAt),
            endedAt: parseTime(p.updatedAt),
        });
    }

    const parentOf = new Map<string, string | undefined>();
    for (const r of rows) {
        const parentTask = parentTaskOf.get(r.key);
        const parentAgent = parentAgentOf.get(r.key);
        // The live parent link wins; the meta file fills the gap while it is unsettled.
        parentOf.set(
            r.key,
            (parentTask ? keyOfTask.get(parentTask) : undefined) ??
                (parentAgent ? (keyOfAgent.get(parentAgent) ?? parentAgent) : undefined),
        );
    }

    const group = (src: AgentRow[], cmp: (a: AgentRow, b: AgentRow) => number): AgentRow[] => {
        // Copies: a row sits in its group and in the tree, with a parent and depth in each.
        const list = src.map((r) => ({ ...r }));
        const byKey = new Map(list.map((r) => [r.key, r]));
        // A parent in the other list does not count: the row is top level in its own.
        for (const r of list) {
            const parent = parentOf.get(r.key);
            r.parentKey = parent && parent !== r.key && byKey.has(parent) ? parent : undefined;
        }
        // A row on a parent cycle goes to the top level, which breaks the cycle.
        const onCycle: AgentRow[] = [];
        for (const r of list) {
            let cur = byKey.get(r.parentKey ?? '');
            for (let hops = 0; cur && hops <= list.length; hops++) {
                if (cur === r) {
                    onCycle.push(r);
                    break;
                }
                cur = byKey.get(cur.parentKey ?? '');
            }
        }
        for (const r of onCycle) {
            r.parentKey = undefined;
        }
        for (const r of list) {
            let depth = 0;
            for (
                let cur = r.parentKey;
                cur !== undefined && depth <= list.length;
                cur = byKey.get(cur)?.parentKey
            ) {
                depth++;
            }
            r.depth = depth;
        }

        const kids = new Map<string | undefined, AgentRow[]>();
        for (const r of list) {
            (kids.get(r.parentKey) ?? kids.set(r.parentKey, []).get(r.parentKey)!).push(r);
        }
        const out: AgentRow[] = [];
        const walk = (parent: string | undefined) => {
            for (const r of (kids.get(parent) ?? []).sort(cmp)) {
                out.push(r);
                walk(r.key);
            }
        };
        walk(undefined);
        return out;
    };

    return {
        running: group(
            rows.filter((r) => r.running),
            (a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0) || cmpKey(a, b),
        ),
        finished: group(
            rows.filter((r) => !r.running),
            (a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0) || cmpKey(a, b),
        ),
        tree: group(rows, (a, b) => startOf(a) - startOf(b) || cmpKey(a, b)),
    };
}

export type PillState = { kind: 'hidden' } | { kind: 'idle' } | { kind: 'active'; count: number };

export function pillState(rows: Pick<AgentRows, 'running' | 'finished'>): PillState {
    return rows.running.length > 0
        ? { kind: 'active', count: rows.running.length }
        : rows.finished.length > 0
          ? { kind: 'idle' }
          : { kind: 'hidden' };
}

/** One level of the detail stack, as the drawer knows it: the agentId reads the file, the
 *  toolUseId finds the Agent row in the transcript. Either may be missing for a while. */
export interface AgentRef {
    key: string;
    agentId?: string;
    toolUseId?: string;
}

export interface DetailStackDiff {
    entered: AgentRef[];
    left: AgentRef[];
    /** Still on the stack, and its agentId arrived since: its file can be read now. */
    resolved: AgentRef[];
}

export function detailStackDiff(
    prev: readonly AgentRef[],
    next: readonly AgentRef[],
): DetailStackDiff {
    const before = new Map(prev.map((r) => [r.key, r]));
    const after = new Set(next.map((r) => r.key));
    const entered: AgentRef[] = [];
    const resolved: AgentRef[] = [];
    for (const r of next) {
        const old = before.get(r.key);
        if (!old) {
            entered.push(r);
        } else if (!old.agentId && r.agentId) {
            resolved.push(r);
        }
    }
    return { entered, left: prev.filter((r) => !after.has(r.key)), resolved };
}

/**
 * The agent's file, in file order, plus what the row holds that the file did not have yet: steps
 * that arrived live between the read and its answer. A held text without a uuid has nothing to
 * match on, so it is kept only while still streaming (the file has no partial message); a
 * finished one is in the file already and would show twice. A tool both hold keeps what only
 * the live side knows (see keepLive).
 */
const settled = (s: string): boolean => s === 'done' || s === 'error';

/** The file's copy of a tool, with what the held copy knows that the file cannot: a nested
 *  Agent's steps and showAll (an open detail holds them), its agentId (live it comes only from
 *  task_started), the result's extras, and its status while the file has no result yet (a
 *  result that landed after the read, or a call still running). */
function keepLive(file: UiToolEntry, held: UiToolEntry, running: boolean): UiToolEntry {
    const merged: UiToolEntry = {
        ...file,
        children: held.children ?? file.children,
        agentId: held.agentId ?? file.agentId,
        extras: held.extras ?? file.extras,
    };
    // While the agent runs, an error with no result is the replay's mark for a tool still open in
    // the file, not a failure the tool reported: it does not outrank a live row. Once the agent
    // has finished it is final: the CLI can end an agent without writing a result for a call
    // made alongside its last one, and that call is interrupted, as history shows it.
    // Nor does it ever beat a held copy that has settled: a result that came live is real.
    const fileSettled =
        settled(file.status) &&
        !(file.status === 'error' && !file.result && (running || settled(held.status)));
    if (!fileSettled) {
        merged.status = held.status;
        merged.result = held.result;
        merged.fullLineCount = held.fullLineCount;
    }
    return merged;
}

export function mergeAgentSteps(
    fromFile: readonly UiEntry[],
    held: readonly UiEntry[],
    keyOf: (e: UiEntry) => string,
    opts: { running: boolean },
): UiEntry[] {
    const out: UiEntry[] = [];
    const at = new Map<string, number>();
    for (const e of fromFile) {
        const k = keyOf(e);
        const i = at.get(k);
        if (i === undefined) {
            at.set(k, out.length);
            out.push(e);
        } else {
            out[i] = e;
        }
    }
    for (const e of held) {
        const i = at.get(keyOf(e));
        if (i !== undefined) {
            const f = out[i];
            if (f.kind === 'tool' && e.kind === 'tool') {
                out[i] = keepLive(f, e, opts.running);
            }
            continue;
        }
        const keep =
            e.kind === 'tool' || ('uuid' in e && !!e.uuid) || ('streaming' in e && !!e.streaming);
        if (keep) {
            at.set(keyOf(e), out.length);
            out.push(e);
        }
    }
    return out;
}

/**
 * Which open detail levels to read again after a task event. Only agents at depth 1 stream their
 * steps (measured: the CLI sends assistant/user messages with parent_tool_use_id for those
 * alone); a deeper one reports only task_started / task_progress / task_notification, so its
 * file is the one source of its steps. `task` is the agent the event is about; `parent`, given
 * on its end, the agent that launched it, whose Agent row for it settles in its own file.
 * On its end (`taskEnded`) the task's own detail is read whatever streamed: the final file
 * settles what the live steps left open (a call the CLI never answered). Returns agentIds,
 * without repeats.
 */
export function detailRefreshTargets(
    stack: readonly AgentRef[],
    task: { agentId: string; toolUseId?: string },
    parent: { agentId?: string; toolUseId?: string } | undefined,
    hasLiveSteps: (toolUseId: string) => boolean,
    taskEnded: boolean,
): string[] {
    const out: string[] = [];
    for (const c of parent ? [task, parent] : [task]) {
        const always = taskEnded && c === task;
        const ref = stack.find(
            (r) =>
                (!!c.agentId && r.agentId === c.agentId) ||
                (!!c.toolUseId && r.toolUseId === c.toolUseId),
        );
        if (!ref) {
            continue;
        }
        const toolUseId = ref.toolUseId ?? c.toolUseId;
        const agentId = ref.agentId ?? c.agentId;
        const live = !always && !!toolUseId && hasLiveSteps(toolUseId);
        if (agentId && !live && !out.includes(agentId)) {
            out.push(agentId);
        }
    }
    return out;
}

export interface Timers {
    set(fn: () => void, ms: number): unknown;
    clear(handle: unknown): void;
}

const realTimers: Timers = {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/**
 * Trailing debounce per key, with at most one read in flight and one queued behind it: a burst
 * of progress events gives one read, and an event during a read gives exactly one more after it,
 * so the last state is always read.
 */
export class DebouncedReads {
    private readonly _timers = new Map<string, unknown>();
    private readonly _inFlight = new Set<string>();
    private readonly _queued = new Set<string>();
    private readonly _run: (key: string) => Promise<unknown>;
    private readonly _delayMs: number;
    private readonly _t: Timers;

    // No parameter properties: the tests run under Node's type stripping, which rejects them.
    constructor(
        run: (key: string) => Promise<unknown>,
        delayMs = 400,
        timers: Timers = realTimers,
    ) {
        this._run = run;
        this._delayMs = delayMs;
        this._t = timers;
    }

    request(key: string): void {
        const pending = this._timers.get(key);
        if (pending !== undefined) {
            this._t.clear(pending);
        }
        this._timers.set(
            key,
            this._t.set(() => {
                this._timers.delete(key);
                if (this._inFlight.has(key)) {
                    this._queued.add(key);
                } else {
                    this._start(key);
                }
            }, this._delayMs),
        );
    }

    /** Forget every key: a session change or the owner going away. Reads in flight finish. */
    cancelAll(): void {
        for (const h of this._timers.values()) {
            this._t.clear(h);
        }
        this._timers.clear();
        this._queued.clear();
    }

    /** Forget a key: its timer and any read queued behind the one in flight. */
    cancel(key: string): void {
        const pending = this._timers.get(key);
        if (pending !== undefined) {
            this._t.clear(pending);
            this._timers.delete(key);
        }
        this._queued.delete(key);
    }

    private _start(key: string): void {
        this._inFlight.add(key);
        void this._run(key)
            .catch(() => undefined)
            .finally(() => {
                this._inFlight.delete(key);
                if (this._queued.delete(key)) {
                    this._start(key);
                }
            });
    }
}

/** One row of a group's tree as the drawer shows it. */
export interface TreeRow {
    row: AgentRow;
    hasChildren: boolean;
    expanded: boolean;
    /** Every row below it, at any depth. */
    descendants: number;
}

/**
 * The rows of one group (as buildAgentRows orders them: depth first, each parent before its
 * children) left visible by the expanded branches. A branch is open by default while it or
 * anything under it runs; `overrides` holds the user's own choice per row key, which wins, so a
 * branch the user opened stays open once it finishes. The rows under a collapsed branch are left
 * out, not hidden: a long session holds many and nobody is looking at them.
 */
export function visibleTree(
    rows: readonly AgentRow[],
    overrides: ReadonlyMap<string, boolean>,
): TreeRow[] {
    const kids = new Map<string, AgentRow[]>();
    for (const r of rows) {
        if (r.parentKey !== undefined) {
            (kids.get(r.parentKey) ?? kids.set(r.parentKey, []).get(r.parentKey)!).push(r);
        }
    }
    const stats = new Map<string, { descendants: number; running: boolean }>();
    const visit = (r: AgentRow, seen: Set<string>): { descendants: number; running: boolean } => {
        const known = stats.get(r.key);
        if (known) {
            return known;
        }
        let descendants = 0;
        let running = r.running;
        seen.add(r.key);
        for (const c of kids.get(r.key) ?? []) {
            if (seen.has(c.key)) {
                continue;
            }
            const s = visit(c, seen);
            descendants += 1 + s.descendants;
            running ||= s.running;
        }
        const s = { descendants, running };
        stats.set(r.key, s);
        return s;
    };

    const out: TreeRow[] = [];
    // Rows deeper than this belong to a collapsed branch.
    let collapsedAt = Infinity;
    for (const r of rows) {
        if (r.depth > collapsedAt) {
            continue;
        }
        collapsedAt = Infinity;
        const s = visit(r, new Set());
        const hasChildren = s.descendants > 0;
        const expanded = hasChildren && (overrides.get(r.key) ?? s.running);
        if (hasChildren && !expanded) {
            collapsedAt = r.depth;
        }
        out.push({ row: r, hasChildren, expanded, descendants: s.descendants });
    }
    return out;
}

/** The keys from the top of `key`'s branch down to `key`, root first, through parentKey within
 *  its group: a detail opened from the list starts with its whole path on the stack. Stops at a
 *  parent the group does not hold, and on a cycle. Empty when the key is not in the group. */
export function ancestorChain(rows: readonly AgentRow[], key: string): string[] {
    const byKey = new Map(rows.map((r) => [r.key, r]));
    const chain: string[] = [];
    const seen = new Set<string>();
    for (let r = byKey.get(key); r && !seen.has(r.key); r = byKey.get(r.parentKey ?? '')) {
        seen.add(r.key);
        chain.push(r.key);
        if (r.parentKey === undefined) {
            break;
        }
    }
    return chain.reverse();
}

/**
 * Where an agent file's steps go when its read answers. A row in showAll takes them (an open
 * detail holds it); a row the detail stack names takes them too, opening it: a nested
 * agent's row can arrive with its parent's file after its own read went out. With no row yet
 * they wait aside, if the stack still wants them; otherwise nobody is looking.
 */
export function replyTarget(
    hasRow: boolean,
    rowShowAll: boolean,
    onStack: boolean,
): 'merge' | 'orphan' | 'drop' {
    return hasRow && (rowShowAll || onStack) ? 'merge' : !hasRow && onStack ? 'orphan' : 'drop';
}

/**
 * What a level of the detail stack needs once rows may have arrived. Opened from the list, all
 * the levels are read at once and answer in any order: a deep agent's Agent row only exists once
 * its parent's file is in. 'graft' moves steps read before the row existed under it; 'open'
 * opens a row that came after its own read was answered, and reads it again.
 */
export function levelAttach(
    hasRow: boolean,
    rowShowAll: boolean,
    hasOrphan: boolean,
): 'ok' | 'aside' | 'graft' | 'open' {
    if (!hasRow) {
        return 'aside';
    }
    // Steps aside always go under the row once it exists, open or not: an open row with none
    // would otherwise hide them.
    if (hasOrphan) {
        return 'graft';
    }
    return rowShowAll ? 'ok' : 'open';
}

/** The stack levels the breadcrumb shows, by index, with 'gap' where levels are left out: up to
 *  `max` all of them, past that the first and the last two (the parent and the open agent). */
export function crumbLevels(depth: number, max = 3): Array<number | 'gap'> {
    if (depth <= max) {
        return Array.from({ length: depth }, (_, i) => i);
    }
    return [0, 'gap', depth - 2, depth - 1];
}

/** A crumb of the drawer's title: the session at the root, then the agents of the detail stack
 *  by level, with 'gap' where levels are left out. */
export type Crumb = { kind: 'session' } | { kind: 'agent'; level: number } | { kind: 'gap' };

/** The breadcrumb over `stackDepth` open agents: each agent by level, the session left out (a
 *  top-level agent is the session's anyway, and its long title would crowd the names out). A depth
 *  of 0 is the session's own page, its name alone. */
export function crumbPath(stackDepth: number, max = 3): Crumb[] {
    if (stackDepth === 0) {
        return [{ kind: 'session' }];
    }
    return crumbLevels(stackDepth, max).map((i): Crumb =>
        i === 'gap' ? { kind: 'gap' } : { kind: 'agent', level: i },
    );
}

/** The name the drawer gives the session: its title, or a stand-in while it has none. */
export function sessionName(title: string | null | undefined): string {
    return title?.trim() || 'This chat';
}

/** The session page's state line, "Idle · Opus 4.8 · 75k tokens in context": a part not known
 *  yet (no model, no usage) is left out rather than shown empty. `context` comes formatted. */
export function sessionStateLine(
    busy: boolean,
    model: string | null | undefined,
    context: string | null | undefined,
): string {
    return [busy ? 'Working' : 'Idle', model, context ? `${context} tokens in context` : '']
        .filter(Boolean)
        .join(' · ');
}

/** The session row's second line, "Main agent · Opus 4.8 · 298k tokens in context", an unknown
 *  part left out. */
export function mainAgentLine(
    model: string | null | undefined,
    context: string | null | undefined,
): string {
    return ['Main agent', model, context ? `${context} tokens in context` : '']
        .filter(Boolean)
        .join(' · ');
}

/** What a row shows on the right. A running agent keeps its live figures. A finished one takes
 *  the CLI's own totals from its Agent row in the chat, when that row is loaded, then what the row
 *  holds; its duration falls back to the span of its file's times. A zero is no figure: the CLI
 *  reports none for an interrupted run, and a 0 would claim it ran for nothing. */
export function rowFigures(
    row: AgentRow,
    totals: AgentRunTotalsDto | null | undefined,
): { tokens?: number; durationMs?: number } {
    if (row.running) {
        return { tokens: row.tokens || undefined, durationMs: row.durationMs || undefined };
    }
    const span =
        row.startedAt && row.endedAt && row.endedAt >= row.startedAt
            ? row.endedAt - row.startedAt
            : undefined;
    return {
        tokens: totals?.tokens || row.tokens || undefined,
        durationMs: totals?.durationMs || span || row.durationMs || undefined,
    };
}

export type AgentState = 'running' | 'done' | AgentOutcome;

export function agentState(row: AgentRow, outcome?: AgentOutcome): AgentState {
    return row.running ? 'running' : (row.outcome ?? outcome ?? 'done');
}

/** A row's second line, on the left: what a running agent is doing ("Bash · Run the build"),
 *  how it ended when that was not a plain finish, nothing for one that finished (its dot says so).
 *  The CLI prefixes the activity with its own status verb ("Running ..."), which is dropped. */
export function agentStatusText(row: AgentRow, state: AgentState): string {
    switch (state) {
        case 'failed':
            return 'Failed';
        case 'stopped':
            return 'Stopped';
        case 'done':
            return '';
        case 'running': {
            const activity = (row.activity ?? '').trim().replace(/^running\s+/i, '');
            const tool = row.lastTool ?? '';
            if (activity && tool && !activity.toLowerCase().startsWith(tool.toLowerCase())) {
                return `${tool} · ${activity}`;
            }
            return activity || tool || 'Working';
        }
    }
}

/** The drawer's list in two parts: the tree under the session row, and the section of earlier
 *  agents below it. Null when there is nothing earlier: no section at all. */
export interface AgentListParts {
    rows: TreeRow[];
    earlier: { count: number; rows: TreeRow[] } | null;
}

/**
 * The drawer's list: the tree (top level oldest first), with the older finished top-level agents
 * moved out into the 'earlier' section, oldest first too. Kept under the session: every
 * top-level agent with something running in its branch, and the `keep` finished ones that ended
 * last. `count` is every row the section holds, nested ones included, whatever their branches
 * show.
 */
export function agentList(
    tree: readonly AgentRow[],
    overrides: ReadonlyMap<string, boolean>,
    keep = 3,
): AgentListParts {
    const topOf = new Map<string, string>();
    const branchRunning = new Map<string, boolean>();
    const branchSize = new Map<string, number>();
    let top = '';
    for (const r of tree) {
        if (r.depth === 0) {
            top = r.key;
        }
        topOf.set(r.key, top);
        branchRunning.set(top, (branchRunning.get(top) ?? false) || r.running);
        branchSize.set(top, (branchSize.get(top) ?? 0) + 1);
    }
    const tops = tree.filter((r) => r.depth === 0);
    const kept = new Set(
        tops
            .filter((r) => !branchRunning.get(r.key))
            .sort((a, b) => (b.endedAt ?? startOf(b)) - (a.endedAt ?? startOf(a)) || cmpKey(a, b))
            .slice(0, keep)
            .map((r) => r.key),
    );
    const hidden = new Set(
        tops.filter((r) => !branchRunning.get(r.key) && !kept.has(r.key)).map((r) => r.key),
    );
    let count = 0;
    for (const k of hidden) {
        count += branchSize.get(k) ?? 0;
    }

    const rows: TreeRow[] = [];
    const earlier: TreeRow[] = [];
    for (const t of visibleTree(tree, overrides)) {
        (hidden.has(topOf.get(t.row.key) ?? '') ? earlier : rows).push(t);
    }
    return { rows, earlier: count > 0 ? { count, rows: earlier } : null };
}

/** The earlier section's header. */
export function earlierLabel(count: number): string {
    return `${count} earlier ${count === 1 ? 'agent' : 'agents'}`;
}

/** A task the CLI still runs: no end status reported yet. */
export function isTaskRunning(status: string | undefined): boolean {
    return !ENDED_STATUSES.has(status ?? '');
}

/** "Run in background" applies: the agent runs in the foreground, and has the toolUseId the
 *  CLI's request takes. Returns that id, else undefined. */
export function detachTarget(a: {
    running: boolean;
    background?: boolean;
    toolUseId?: string;
}): string | undefined {
    return a.running && !a.background && a.toolUseId ? a.toolUseId : undefined;
}

/** The top-level tool row that holds `toolUseId`: the row itself, or the ancestor a nested
 *  agent hangs under. The chat draws only top-level rows, so that is the one to scroll to.
 *  Null when no tool row in the list holds it. */
export function topLevelToolId(entries: readonly UiEntry[], toolUseId: string): string | null {
    const holds = (list: readonly UiEntry[]): boolean =>
        list.some(
            (e) =>
                e.kind === 'tool' &&
                (e.toolUseId === toolUseId || (!!e.children && holds(e.children.items))),
        );
    for (const e of entries) {
        if (e.kind === 'tool' && holds([e])) {
            return e.toolUseId;
        }
    }
    return null;
}
