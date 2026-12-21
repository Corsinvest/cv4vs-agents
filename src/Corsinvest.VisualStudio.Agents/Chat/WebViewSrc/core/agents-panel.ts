/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import type {
    SessionTokensDto,
    AgentRunTotalsDto,
    BackgroundTaskDto,
    SubagentSummaryDto,
    SubagentTask,
    UiEntry,
    UiToolEntry,
} from './types';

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

/** Every agent in one tree, depth first, each level in listOrder: the drawer's list. */
export function buildAgentRows(live: SubagentTask[], past: SubagentSummaryDto[]): AgentRow[] {
    const pastByTool = new Map<string, SubagentSummaryDto>();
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
    const linkedPast = new Set<SubagentSummaryDto>();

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
        const running = isTaskRunning(t.status);
        const outcome: AgentOutcome | undefined =
            t.status === 'failed'
                ? 'failed'
                : t.status === 'killed' || t.status === 'stopped'
                  ? 'stopped'
                  : p?.stopped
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
            outcome: p.stopped ? 'stopped' : undefined,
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

    const byKey = new Map(rows.map((r) => [r.key, r]));
    for (const r of rows) {
        const parent = parentOf.get(r.key);
        r.parentKey = parent && parent !== r.key && byKey.has(parent) ? parent : undefined;
    }
    // A row on a parent cycle goes to the top level, which breaks the cycle.
    const onCycle: AgentRow[] = [];
    for (const r of rows) {
        let cur = byKey.get(r.parentKey ?? '');
        for (let hops = 0; cur && hops <= rows.length; hops++) {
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
    for (const r of rows) {
        let depth = 0;
        for (
            let cur = r.parentKey;
            cur !== undefined && depth <= rows.length;
            cur = byKey.get(cur)?.parentKey
        ) {
            depth++;
        }
        r.depth = depth;
    }

    const kids = new Map<string | undefined, AgentRow[]>();
    for (const r of rows) {
        (kids.get(r.parentKey) ?? kids.set(r.parentKey, []).get(r.parentKey)!).push(r);
    }
    const out: AgentRow[] = [];
    const walk = (parent: string | undefined) => {
        for (const r of (kids.get(parent) ?? []).sort(listOrder)) {
            out.push(r);
            walk(r.key);
        }
    };
    walk(undefined);
    return out;
}

/** Running first, oldest start on top; then the rest by the most recent end, failed or not, as
 *  `agentList` orders the branches. */
function listOrder(a: AgentRow, b: AgentRow): number {
    if (a.running !== b.running) {
        return a.running ? -1 : 1;
    }
    if (a.running) {
        return startOf(a) - startOf(b) || cmpKey(a, b);
    }
    return (b.endedAt ?? startOf(b)) - (a.endedAt ?? startOf(a)) || cmpKey(a, b);
}

export function agentCounts(rows: readonly AgentRow[]): { working: number; finished: number } {
    const working = rows.filter((r) => r.running).length;
    return { working, finished: rows.length - working };
}

export type PillState =
    | { kind: 'hidden' }
    | { kind: 'idle' }
    | { kind: 'active'; count: number; noun: 'agent' | 'task' };

/** `shells` is the running background shell commands: with no agent at work they are what the
 *  pill counts, since it is the only way into the drawer that lists them. */
export function pillState(
    counts: { working: number; finished: number },
    shells: number,
    sideItems: number,
): PillState {
    return counts.working > 0
        ? { kind: 'active', count: counts.working, noun: 'agent' }
        : shells > 0
          ? { kind: 'active', count: shells, noun: 'task' }
          : counts.finished > 0 || sideItems > 0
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

const settled = (s: string): boolean => s === 'done' || s === 'error';

/** The file's copy of a tool, with what only the held copy knows: a nested Agent's steps, its
 *  agentId (live it comes only from task_started), the result's extras. Its status too, unless
 *  the file's is settled: an error with no result is the replay's mark for a call still open
 *  while the agent runs, and loses to a held copy that settled live. Once the agent has finished
 *  it is final: the CLI can end an agent without a result for a call made beside its last one. */
function keepLive(file: UiToolEntry, held: UiToolEntry, running: boolean): UiToolEntry {
    const merged: UiToolEntry = {
        ...file,
        children: held.children ?? file.children,
        agentId: held.agentId ?? file.agentId,
        extras: held.extras ?? file.extras,
    };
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

/** The agent's file, in file order, plus held steps the read did not have yet. A held text
 *  without a uuid is kept only while streaming: a finished one is in the file already. */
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

/** The open detail levels (agentIds) to read again after a task event. Only depth-1 agents
 *  stream their steps (measured: parent_tool_use_id messages come for those alone); a deeper one
 *  sends task events only, so its file is the one source. On its end the task's file is read
 *  whatever streamed (it settles calls left open), and so is its parent's, where its row settles. */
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

export interface TreeRow {
    row: AgentRow;
    hasChildren: boolean;
    expanded: boolean;
    /** Every row below it, at any depth. */
    descendants: number;
}

/** The rows (in buildAgentRows' order) the expanded branches leave visible. A branch is open
 *  while anything in it runs, unless `overrides` holds the user's choice for it, which wins. */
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

/** The keys from the top of `key`'s branch down to `key`, root first: a detail opened from the
 *  list starts with its whole path on the stack. Stops at a missing parent and on a cycle. */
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

/** Where an agent file's steps go when its read answers: into its row if the row holds all
 *  steps or the stack names it (a nested row can arrive after its read went out), aside while the
 *  stack wants an agent with no row yet, else nowhere. */
export function replyTarget(
    hasRow: boolean,
    rowShowAll: boolean,
    onStack: boolean,
): 'merge' | 'orphan' | 'drop' {
    return hasRow && (rowShowAll || onStack) ? 'merge' : !hasRow && onStack ? 'orphan' : 'drop';
}

/** What a level of the detail stack needs once rows may have arrived (reads answer in any
 *  order, and a deep agent's row comes with its parent's file): 'graft' moves steps read aside
 *  under the row, open or not; 'open' makes the row hold all its steps and reads it again. */
export function levelAttach(
    hasRow: boolean,
    rowShowAll: boolean,
    hasOrphan: boolean,
): 'ok' | 'aside' | 'graft' | 'open' {
    if (!hasRow) {
        return 'aside';
    }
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

export function sessionName(title: string | null | undefined): string {
    return title?.trim() || 'This chat';
}

/** "Idle · Opus 4.8 · 75k tokens in context · 412k used": a part not known yet is left out.
 *  `context` and `used` come formatted. */
export function statusLine(
    head: string,
    model: string | null | undefined,
    context: string | null | undefined,
    used: string | null,
): string {
    return [head, model, context ? `${context} tokens in context` : '', used ? `${used} used` : '']
        .filter(Boolean)
        .join(' · ');
}

/** What the session has consumed: cache reads are left out, since every turn re-reads the same
 *  context and they would swamp the figure. */
export function usedTokens(t: SessionTokensDto | null | undefined): number {
    return t ? t.input + t.output + t.cacheWrite : 0;
}

export function usedTip(t: SessionTokensDto): string {
    return `Input ${t.input} · Output ${t.output} · Cache write ${t.cacheWrite} · Cache read ${t.cacheRead} (not counted)`;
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

/** The CLI prefixes an agent's text with its own status verb ("Running ..."), which the dot
 *  already conveys. */
export function stripStatusVerb(text: string): string {
    return text.trim().replace(/^running\s+/i, '');
}

/** A row's second line, on the left: what a running agent is doing ("Bash · Run the build"),
 *  else how it ended, as VS Code writes it. */
export function agentStatusText(row: AgentRow, state: AgentState): string {
    switch (state) {
        case 'failed':
            return 'Failed';
        case 'stopped':
            return 'Stopped';
        case 'done':
            return 'Finished';
        case 'running': {
            const activity = stripStatusVerb(row.activity ?? '');
            const tool = row.lastTool ?? '';
            if (activity && tool && !activity.toLowerCase().startsWith(tool.toLowerCase())) {
                return `${tool} · ${activity}`;
            }
            return activity || tool || 'Working';
        }
    }
}

export interface AgentGroup {
    count: number;
    rows: TreeRow[];
}

/** The drawer's list under the session row: foreground agents at work, background ones, then
 *  the rest. `count` is the running agents of the group's kind in the first two, every agent in
 *  the last. */
export interface AgentListParts {
    running: AgentGroup;
    background: AgentGroup;
    done: AgentGroup;
}

/** Splits the tree into its three groups. A branch goes whole: to the group of its top agent
 *  while that one runs, else to that of its first running descendant, else to Done. Running
 *  groups by their top's start, oldest first; Done by its top's end, newest first; inside a
 *  branch the tree's order. */
export function agentList(
    tree: readonly AgentRow[],
    overrides: ReadonlyMap<string, boolean>,
): AgentListParts {
    const branches: AgentRow[][] = [];
    for (const r of tree) {
        if (r.depth === 0 || branches.length === 0) {
            branches.push([]);
        }
        branches[branches.length - 1].push(r);
    }
    const fg: AgentRow[][] = [];
    const bg: AgentRow[][] = [];
    const over: AgentRow[][] = [];
    for (const b of branches) {
        const lead = b[0].running ? b[0] : b.find((r) => r.running);
        (lead ? (lead.background ? bg : fg) : over).push(b);
    }
    const byStart = (a: AgentRow[], b: AgentRow[]) =>
        startOf(a[0]) - startOf(b[0]) || cmpKey(a[0], b[0]);
    fg.sort(byStart);
    bg.sort(byStart);
    over.sort(
        (a, b) =>
            (b[0].endedAt ?? startOf(b[0])) - (a[0].endedAt ?? startOf(a[0])) || cmpKey(a[0], b[0]),
    );
    // A branch's other kind of agent is not counted: a foreground child under a background top
    // is not running in the background.
    const live = (group: AgentRow[][], background: boolean): AgentGroup => ({
        count: group.flat().filter((r) => r.running && !!r.background === background).length,
        rows: visibleTree(group.flat(), overrides),
    });
    return {
        running: live(fg, false),
        background: live(bg, true),
        done: { count: over.flat().length, rows: visibleTree(over.flat(), overrides) },
    };
}

/** A shell command the CLI runs in the background, as the drawer's last section shows it. */
export interface ShellTaskRow {
    taskId: string;
    /** The command on one line, else the Bash call's description. */
    label: string;
    /** ms; absent when the CLI sent no start time. */
    startedAt?: number;
}

const oneLine = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();

/** The background shell commands of the CLI's task list, oldest first. Background agents are
 *  left out: they have their own group. `commandOf` reads the command from the Bash call that
 *  launched the task, which the list itself does not carry. */
export function shellTaskRows(
    tasks: readonly BackgroundTaskDto[] | null | undefined,
    commandOf: (toolUseId: string) => string | undefined,
): ShellTaskRow[] {
    return (tasks ?? [])
        .filter((t) => t.taskType === 'local_bash' && !!t.taskId)
        .map((t) => ({
            taskId: t.taskId,
            label:
                oneLine(t.toolUseId ? commandOf(t.toolUseId) : undefined) ||
                oneLine(t.description) ||
                'Shell command',
            startedAt: t.startTime > 0 ? t.startTime : undefined,
        }))
        .sort(
            (a, b) =>
                (a.startedAt ?? Infinity) - (b.startedAt ?? Infinity) ||
                (a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0),
        );
}

/** A background shell command that has ended, kept for the session so its output can still be
 *  read: the CLI's list drops a command the moment it ends. */
export interface DoneShellRow extends ShellTaskRow {
    /** ms, when this page saw it leave the list. */
    endedAt: number;
    /** The CLI's task_notification status: completed, failed, stopped. */
    status: string;
}

/** The done list once `next` replaces `prev`: what left the list goes on top, with the status its
 *  end notification reported (that arrives first), else completed. The same array when nothing
 *  ended, so a caller can skip the update. */
export function settleShells(
    prev: readonly ShellTaskRow[],
    next: readonly ShellTaskRow[],
    done: readonly DoneShellRow[],
    statusOf: ReadonlyMap<string, string>,
    now: number,
): readonly DoneShellRow[] {
    const still = new Set(next.map((t) => t.taskId));
    const known = new Set(done.map((d) => d.taskId));
    const ended = prev
        .filter((t) => !still.has(t.taskId) && !known.has(t.taskId))
        .map((t) => ({ ...t, endedAt: now, status: statusOf.get(t.taskId) ?? 'completed' }));
    return ended.length === 0 ? done : [...ended.reverse(), ...done];
}

/** How a task ended, as the Done rows show it: the CLI's `killed` (a task_updated patch, which
 *  can be the only end signal) reads as stopped. Undefined for a status that ends nothing. */
export function shellEndStatus(status: string | null | undefined): string | undefined {
    return status === 'killed'
        ? 'stopped'
        : isTaskRunning(status ?? undefined)
          ? undefined
          : status!;
}

/** A shell's dot: running, else the way it ended (completed is plain done). */
export function shellDot(running: boolean, status: string | undefined): string {
    return running ? 'running' : status === 'failed' || status === 'stopped' ? status : 'done';
}

export function shellCounts(
    running: readonly ShellTaskRow[],
    done: readonly DoneShellRow[],
): { running: number; finished: number } {
    return { running: running.length, finished: done.length };
}

/** The session's state word: a turn at work, else work still running in the background (shells,
 *  background agents), else idle. */
export function sessionHead(busy: boolean, background: number): string {
    return busy ? 'Working' : background > 0 ? 'Background' : 'Idle';
}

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

/** One page of older history: its items, and the paging state it leaves behind. */
export interface OlderPage<T> {
    items: T[];
    offset: number;
    hasMore: boolean;
}

/** Walk the history back page by page until `found` matches a page, the history runs out, the
 *  offset stops moving (it would be asked for again forever) or `maxPages` are in. `fetchPage`
 *  returns null to stop early. The pages come back joined oldest first, so one prepend places
 *  them all. */
export async function pageBackUntil<T>(
    offset: number,
    maxPages: number,
    fetchPage: (beforeOffset: number) => Promise<OlderPage<T> | null>,
    found: (items: readonly T[]) => boolean,
): Promise<{ items: T[]; found: boolean }> {
    const pages: T[][] = [];
    let hit = false;
    for (let i = 0; i < maxPages; i++) {
        const page = await fetchPage(offset);
        if (!page) {
            break;
        }
        pages.push(page.items);
        if (found(page.items)) {
            hit = true;
            break;
        }
        if (!page.hasMore || page.offset === offset) {
            break;
        }
        offset = page.offset;
    }
    return { items: pages.reverse().flat(), found: hit };
}
