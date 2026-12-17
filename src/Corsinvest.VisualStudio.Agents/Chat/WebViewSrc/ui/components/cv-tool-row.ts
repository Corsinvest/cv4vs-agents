/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import { LitElement } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
// The Agent row's running clock, rendered by AgentRenderer.header() into this row's light DOM.
import './cv-elapsed';
import type { ToolStatus, ToolUseData, UiEntry, ToolResultExtrasDto } from '../../core/types';
import { makeRenderer } from '../tool-renderers';
import { BridgeToolHost } from '../tool-renderers/tool-host';
import type { ToolRowState } from '../tool-renderers/types';
import { StateSubscriptions } from '../../core/state-subscriptions';

// Re-export so existing consumers (e.g. cv-app) can keep importing from here.
export type { ToolStatus, ToolUseData } from '../../core/types';

/** What an Agent row's `agent-open` carries. toolUseId is always there; agentId only once the
 *  agent's id is known (a running one gets it from its meta file). */
export interface AgentOpenDetail {
    agentId?: string;
    toolUseId: string;
    description: string;
}

/**
 * Tool call rendered inline inside an assistant message. The component owns the
 * Lit state (expand, properties) and is the ToolHost the renderer talks to; the
 * resolved renderer draws the whole row via makeRenderer(name, host).row().
 */
@customElement('cv-tool-row')
export class CvToolRow extends LitElement implements ToolRowState {
    @property({ attribute: false }) data!: ToolUseData;
    @property() status: ToolStatus = 'pending';
    @property() result = '';
    /** Full output line count (before preview clipping), 0 when empty; count-only renderers use it. */
    @property({ type: Number }) fullLineCount = 0;
    /** Per-tool fields from the result: the edit's line range (what clicking the path jumps to),
     *  what an Agent run cost. Null until the tool finishes, and for a tool that reports neither.
     *  attribute:false; it is an object, which an attribute could not carry.
     *
     *  Lit dirty-checks by REFERENCE, so this only re-renders when a new object arrives. That holds
     *  because the entry is rebuilt rather than edited (applyToolResult spreads, Transcript.update
     *  replaces): mutating an extras in place would update nothing, silently. */
    @property({ attribute: false }) extras: ToolResultExtrasDto | null = null;
    @property({ type: Number }) elapsedSec = 0;
    // Named childItems, not `children`: HTMLElement.children (the DOM child collection) is reserved.
    // Not drawn here (the drawer's detail shows an agent's steps): read for the last tool only.
    @property({ attribute: false }) childItems: readonly UiEntry[] = [];
    /** The sub-agent this row SPAWNED (Agent tool only): the transcript the drawer opens. */
    @property() agentId = '';
    /** The transcript this row LIVES in, i.e. which agent-<id>.jsonl holds its untruncated
     *  text. Empty in the main session. A nested Agent row has both, and they differ. */
    @property() containerAgentId = '';

    @state() private _expanded = false;

    // Re-render when subagentTasks changes so AgentRenderer.header() picks up the active task.
    private readonly _subs = new StateSubscriptions(this);

    constructor() {
        super();
        this._subs.rerenderOn('subagentTasks');
        // A row's resting state reads the options (Collapse tool results, View mode), and the
        // parent re-rendering does not reach a row whose own properties did not change.
        this._subs.rerenderOn('ui');
    }

    get expanded(): boolean {
        return this._expanded;
    }
    clipsOutput = false;
    toggleExpanded(): void {
        this._expanded = !this._expanded;
    }
    get lastChildTool(): string {
        for (let i = this.childItems.length - 1; i >= 0; i--) {
            const c = this.childItems[i];
            if (c.kind === 'tool') {
                return c.data?.name ?? '';
            }
        }
        return '';
    }
    openAgent(): void {
        const data = this.data;
        if (!data?.id) {
            return;
        }
        // Bubbles to whoever owns the transcript: the drawer's detail stacks the agent one
        // level down, cv-app opens the drawer on it.
        this.dispatchEvent(
            new CustomEvent<AgentOpenDetail>('agent-open', {
                detail: {
                    agentId: this.agentId || undefined,
                    toolUseId: data.id,
                    description: String(data.input?.description ?? ''),
                },
                bubbles: true,
                composed: true,
            }),
        );
    }

    override createRenderRoot() {
        return this;
    }

    override render() {
        return makeRenderer(this.data?.name, new BridgeToolHost(this)).row();
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'cv-tool-row': CvToolRow;
    }
}
