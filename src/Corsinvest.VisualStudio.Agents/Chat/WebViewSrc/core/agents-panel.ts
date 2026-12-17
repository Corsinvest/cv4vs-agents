/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import type { SubagentTask } from './types';

/** Mirrors the C# SubagentSummaryDto; replaced by the generated type once it exists. */
export interface PastSubagent {
    agentId: string;
    toolUseId: string;
    parentAgentId: string | null;
    description: string;
    agentType: string;
    spawnDepth: number;
    finished: boolean;
    startedAt: string;
    updatedAt: string;
}

export interface AgentRow {
    key: string; // agentId when known, else taskId
    agentId?: string; // opens the detail; absent for a live task not yet linked
    toolUseId?: string; // scroll target in the chat
    taskId?: string; // present only while live: stop/detach
    description: string;
    running: boolean;
    background: boolean;
    depth: number; // 0 = top level
    parentKey?: string;
    lastTool?: string;
    startedAt?: number; // ms
    endedAt?: number; // ms, finished only
}

export interface AgentRows {
    running: AgentRow[];
    finished: AgentRow[];
}

const ENDED_STATUSES = new Set(['killed', 'completed', 'failed', 'stopped']);

const parseTime = (iso: string | undefined): number | undefined => {
    if (!iso) {
        return undefined;
    }
    const ms = Date.parse(iso);
    return Number.isNaN(ms) ? undefined : ms;
};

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
    const parentTaskOf = new Map<string, string | undefined>();
    const linkedPast = new Set<PastSubagent>();

    for (const t of live) {
        const p = t.toolUseId ? pastByTool.get(t.toolUseId) : undefined;
        if (p) {
            linkedPast.add(p);
        }
        const key = p?.agentId ?? t.taskId;
        keyOfTask.set(t.taskId, key);
        parentTaskOf.set(key, t.parentTaskId);
        const running = !ENDED_STATUSES.has(t.status ?? '');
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
            startedAt: t.startedAt ?? parseTime(p?.startedAt),
            endedAt: running ? undefined : parseTime(p?.updatedAt),
        });
    }

    const parentOf = new Map<string, string | undefined>();
    for (const [key, parentTask] of parentTaskOf) {
        parentOf.set(key, parentTask ? keyOfTask.get(parentTask) : undefined);
    }

    for (const p of past) {
        if (linkedPast.has(p)) {
            const own = p.parentAgentId ?? undefined;
            // The live parent link wins; the meta file fills the gap while it is unsettled.
            if (own && !parentOf.get(p.agentId)) {
                parentOf.set(p.agentId, own);
            }
            continue;
        }
        parentOf.set(p.agentId, p.parentAgentId ?? undefined);
        rows.push({
            key: p.agentId,
            agentId: p.agentId,
            toolUseId: p.toolUseId || undefined,
            description: p.description,
            running: false,
            background: false,
            depth: 0,
            startedAt: parseTime(p.startedAt),
            endedAt: parseTime(p.updatedAt),
        });
    }

    const group = (list: AgentRow[], cmp: (a: AgentRow, b: AgentRow) => number): AgentRow[] => {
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
    };
}

export type PillState = { kind: 'hidden' } | { kind: 'idle' } | { kind: 'active'; count: number };

export function pillState(rows: AgentRows): PillState {
    return rows.running.length > 0
        ? { kind: 'active', count: rows.running.length }
        : rows.finished.length > 0
          ? { kind: 'idle' }
          : { kind: 'hidden' };
}
