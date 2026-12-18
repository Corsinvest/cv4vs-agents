/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
// The host a ToolRenderer is bound to (implemented by CvToolRow). It exposes
// the row's raw data plus the few actions that touch the bridge / VS, the
// only seam to the app. Renderers read data and call actions through `host`;
// everything else (markup, row layout, string cleanup) lives in ToolRenderer.
// No renderer imports bridge/state: only CvToolRow does.

import type { PatchHunkDto } from '../../core/generated/PatchHunkDto';
import type {
    ToolStatus,
    ToolUseData,
    ToolResultExtrasDto,
    AgentRunTotalsDto,
} from '../../core/types';

/** The slice of CvToolRow's state the host reads/writes. The component
 *  satisfies this; BridgeToolHost wraps it and adds the bridge actions. */
export interface ToolRowState {
    readonly data: ToolUseData | undefined;
    readonly status: ToolStatus;
    readonly result: string;
    readonly fullLineCount: number;
    /** Per-tool fields from the result (edit line range, Agent totals). Absent until the tool
     *  finishes, and for a tool that reports neither. */
    readonly extras?: ToolResultExtrasDto | null;
    readonly elapsedSec: number;
    readonly expanded: boolean;
    /** The sub-agent this row SPAWNED (Agent tool only): the transcript the drawer opens. */
    readonly agentId: string;
    /** The transcript this row LIVES in, routes open-output to that agent-<id>.jsonl.
     *  Empty in the main session. */
    readonly containerAgentId: string;
    /** Name of the last tool among the row's nested steps (Agent tool), '' when none. */
    readonly lastChildTool: string;
    clipsOutput: boolean;
    toggleExpanded(): void;
    /** Agent tool: ask whoever shows this transcript to open the agent it launched. */
    openAgent(): void;
}

// What a renderer sees: everything the component provides (ToolRowState) plus the tool-scoped data
// derived from it and the app actions that touch the bridge/VS. NO global user settings: those live
// in appState.ui, read directly by the renderers.
export interface ToolHost extends ToolRowState {
    readonly name: string;
    readonly input: Record<string, unknown>;
    readonly toolUseId: string;
    /** What a finished Agent run cost, or null: while it runs, for every other tool, and for an
     *  interrupted run: the CLI reports no totals there. */
    readonly agentTotals: AgentRunTotalsDto | null;
    /** The CLI's own hunks for an edit, or null until its result arrives. Unlike a patch built
     *  from the tool's two input fragments, these carry the file's real line numbers. */
    readonly diffPatch: PatchHunkDto[] | null;

    /** Open a file in VS, optionally selecting a line range. */
    openFile(filePath: string, startLine?: number, endLine?: number): void;
    /** Open a file in VS and select the edited region (Edit/Write/MultiEdit). */
    openFileAtEdit(filePath: string): void;
    /** Open an external URL via the host. */
    openUrl(url: string): void;
    /** Open this edit in Visual Studio's native diff viewer (VS icon button). Takes no
     *  arguments: the host reads both sides out of the transcript by tool_use id. */
    openDiffInVs(): void;
    /** Open this tool's IN or OUT content in a temp file in VS. */
    openOutput(which: 'in' | 'out'): void;
    /** Open this ExitPlanMode's plan in VS. The host picks what: the plan file while the request
     *  is pending (edits there are what gets approved), a read-only snapshot once answered. */
    openPlan(): void;
    /** Open this tool's full error output in VS (resolved by toolUseId). */
    openError(): void;
    /** Agent tool: move the running foreground agent `toolUseId` to the background. */
    detachAgent(toolUseId: string): void;
}
