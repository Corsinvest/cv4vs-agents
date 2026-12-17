/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import type { SubagentSummaryDto, SubagentTask } from './types';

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
    tokens?: number; // live only: the sub-agent's running total
    durationMs?: number; // live only: the reported total, for a row with no startedAt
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
            tokens: t.usage?.totalTokens,
            durationMs: t.usage?.durationMs,
            startedAt: t.startedAt ?? parseTime(p?.startedAt),
            endedAt: running ? undefined : parseTime(p?.updatedAt),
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
