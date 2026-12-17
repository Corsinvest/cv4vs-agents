/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
// The one place that talks to the host app. Wraps a CvToolRow (as ToolRowState)
// and turns renderer requests into bridge messages / dialog opens. Renderers
// depend on the ToolHost interface, never on this class or the bridge.

import { bridge } from '../../core/bridge';
import { Msg } from '../../core/bridge-messages';
import { editRangeFromHunks } from '../../core/diff-rows';
import type { PatchHunkDto } from '../../core/generated/PatchHunkDto';
import type { ToolHost, ToolRowState } from './types';
import type {
    IdeFileNotification,
    ExternalUrlNotification,
    DiffDialogNotification,
    ToolOutputNotification,
    OpenPlanNotification,
    AgentRunTotalsDto,
    SubagentDetachNotification,
} from '../../core/types';

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;
const TOOL_USE_ERROR_RE = /<tool_use_error>([\s\S]*?)<\/tool_use_error>/i;
// CLI envelope for a large, persisted output: header line + "Preview (first NKB):"
// then the preview, then "</persisted-output>". Capture just the preview body.
const PERSISTED_OUTPUT_RE =
    /<persisted-output>[\s\S]*?Preview \(first[^)]*\):\n([\s\S]*?)<\/persisted-output>/i;

export class BridgeToolHost implements ToolHost {
    constructor(private row: ToolRowState) {}

    // Inherited from ToolRowState (ToolHost extends it); the renderer uses name/input, but the field
    // is part of the contract, so delegate it to the row.
    get data() {
        return this.row.data;
    }
    get name(): string {
        return this.row.data?.name ?? '';
    }
    get input(): Record<string, unknown> {
        return (this.row.data?.input ?? {}) as Record<string, unknown>;
    }
    get status() {
        return this.row.status;
    }
    get result(): string {
        return this.row.result;
    }
    get toolUseId(): string {
        return this.row.data?.id ?? '';
    }
    get fullLineCount(): number {
        return this.row.fullLineCount ?? 0;
    }
    /** The CLI's own hunks for this edit, once its result has arrived. */
    get diffPatch(): PatchHunkDto[] | null {
        return this.row.extras?.patch ?? null;
    }
    /** Where the edit landed, derived from the CLI's own hunks, the same patch the preview
     *  renders, so the jump and the diff can never disagree about the same edit. */
    get editStartLine(): number {
        return editRangeFromHunks(this.row.extras?.patch)[0];
    }
    get editEndLine(): number {
        return editRangeFromHunks(this.row.extras?.patch)[1];
    }
    get agentId(): string {
        return this.row.agentId ?? '';
    }
    get agentTotals(): AgentRunTotalsDto | null {
        return this.row.extras?.agentTotals ?? null;
    }
    get containerAgentId(): string {
        return this.row.containerAgentId ?? '';
    }
    get expanded(): boolean {
        return this.row.expanded;
    }
    get elapsedSec(): number {
        return this.row.elapsedSec;
    }
    get lastChildTool(): string {
        return this.row.lastChildTool;
    }
    get clipsOutput(): boolean {
        return this.row.clipsOutput;
    }
    set clipsOutput(v: boolean) {
        this.row.clipsOutput = v;
    }

    toggleExpanded(): void {
        this.row.toggleExpanded();
    }

    openAgent(): void {
        this.row.openAgent();
    }

    detachAgent(toolUseId: string): void {
        bridge.sendNotification<SubagentDetachNotification>(Msg.fromWebView.chat.subagentDetach, {
            toolUseId,
        });
    }

    openFile(filePath: string, startLine = 0, endLine = 0): void {
        if (!filePath) {
            return;
        }
        bridge.sendNotification<IdeFileNotification>(Msg.fromWebView.open.ideFile, {
            filePath,
            startLine,
            endLine,
        });
    }

    openFileAtEdit(filePath: string): void {
        if (!filePath) {
            return;
        }
        // The lines come from the patch the CLI computed applying the edit, carried on the tool
        // result: no searching the file for text that may well have changed since. 0 while the
        // tool is still running, or when it created a new file: then it just opens.
        this.openFile(filePath, this.editStartLine, this.editEndLine);
    }

    openUrl(url: string): void {
        bridge.sendNotification<ExternalUrlNotification>(Msg.fromWebView.open.externalUrl, { url });
    }

    openDiffInVs(): void {
        // Ids only: the host reads both sides back out of the transcript, so an edit's content
        // does not cross the bridge again on every click.
        bridge.sendNotification<DiffDialogNotification>(Msg.fromWebView.open.diffDialog, {
            toolUseId: this.toolUseId,
            // The transcript that holds this edit: a sub-agent's own file when the row is one of
            // its steps, never the row's agentId, which only an Agent row has.
            agentId: this.containerAgentId,
        });
    }

    /** Open IN/OUT in a temp file in VS. The host holds only the preview-capped
     *  text; the app fetches the full content by toolUseId. */
    openOutput(which: 'in' | 'out'): void {
        bridge.sendNotification<ToolOutputNotification>(Msg.fromWebView.open.toolOutput, {
            toolUseId: this.toolUseId,
            which,
            agentId: this.containerAgentId,
            // Lets the host project the IN to the tool's main field (Agent→prompt,
            // Bash→command) instead of dumping the whole input JSON.
            toolName: this.name,
        });
    }

    openPlan(): void {
        // Ids only: whether the request is still pending (and so whether the live file or a
        // snapshot opens) is the host's to know, and the path comes from the CLI's own request.
        bridge.sendNotification<OpenPlanNotification>(Msg.fromWebView.open.plan, {
            toolUseId: this.toolUseId,
            agentId: this.containerAgentId,
        });
    }

    openError(): void {
        bridge.sendNotification<ToolOutputNotification>(Msg.fromWebView.open.toolOutput, {
            toolUseId: this.toolUseId,
            which: 'out',
            agentId: this.containerAgentId,
        });
    }
}

/** Clean tool output: strip ANSI, unwrap <tool_use_error>, trim trailing ws. */
export function cleanResult(result: string, isError: boolean): string {
    let r = result ?? '';
    if (!r) {
        return '';
    }
    if (isError) {
        const m = r.match(TOOL_USE_ERROR_RE);
        if (m) {
            r = m[1].trim();
        }
    }
    // Large outputs arrive wrapped in the CLI's <persisted-output> envelope; show
    // only the preview body: the full output opens on click (persistedOutputPath).
    const persisted = r.match(PERSISTED_OUTPUT_RE);
    if (persisted) {
        r = persisted[1].replace(/\n\.\.\.\n$/, '\n');
    }
    return r.replace(ANSI_RE, '').replace(/\s+$/, '');
}

/** Clip text to `previewLines`. `clip` forces clipping even when expanded. */
export function previewText(
    text: string,
    previewLines: number,
    expanded: boolean,
    clip: boolean,
): string {
    if (!clip && (expanded || previewLines <= 0)) {
        return text;
    }
    if (previewLines <= 0) {
        return text;
    }
    const lines = text.split('\n');
    if (lines.length <= previewLines) {
        return text;
    }
    return lines.slice(0, previewLines).join('\n') + ' …';
}
