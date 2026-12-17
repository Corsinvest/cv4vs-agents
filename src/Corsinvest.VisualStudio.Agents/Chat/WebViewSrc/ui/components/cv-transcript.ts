/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import { LitElement, html, nothing, type PropertyValues, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import './cv-fold-row';
import './cv-message';
import './cv-remote-card';
import './cv-thinking';
import './cv-tool-row';
import {
    buildFoldRuns,
    foldLabel,
    foldLiveLabel,
    isHiddenToolCall,
    isPending,
    type FoldRun,
} from '../../core/exchanges';
import { pendingPrompts } from '../../core/pending-prompts';
import {
    EMPTY,
    type UiEntry,
    type UiThinkingEntry,
    type UiToolEntry,
    type ViewMode,
} from '../../core/types';

/** What an entry's bindings need beyond the entry itself. */
export interface EntryContext {
    /** User bubbles the CLI has not read yet. */
    queuedUuids: ReadonlySet<string>;
    /** The agent transcript the rows live in ('' for the session): routes their open-output. */
    containerAgentId: string;
    /** Draws an Agent tool row with something around it (the drawer adds its way in). The row
     *  passed is never hidden: hiding is then the wrapper's job. */
    wrapAgent?: (e: UiToolEntry, row: TemplateResult, hidden: boolean) => TemplateResult;
}

/** How a view mode lays out a list of entries: which are hidden, where the Focus folds sit. */
export interface ViewLayout {
    focus: boolean;
    /** Fold runs keyed by the index of their first entry; null outside Focus. */
    runs: Map<number, FoldRun> | null;
    lastRunStart: number;
    hides: (e: UiEntry, idx: number) => boolean;
}

/** Rows are hidden in place, never left out of the list: it renders without keys, so taking one
 *  out would hand its element (open/closed state included) to the next row. */
export function layoutView(
    entries: readonly UiEntry[],
    mode: ViewMode,
    pendingToolUseId: string | null,
    openFolds: ReadonlySet<string>,
): ViewLayout {
    const focus = mode === 'focus';
    const runs = focus ? buildFoldRuns(entries, pendingToolUseId) : null;
    const lastRunStart = runs && runs.size > 0 ? Math.max(...runs.keys()) : -1;
    const runOf = new Map<number, FoldRun>();
    for (const run of runs?.values() ?? []) {
        for (let r = run.start; r < run.end; r++) {
            runOf.set(r, run);
        }
    }
    const hides = (e: UiEntry, idx: number): boolean => {
        if (mode === 'hideToolCalls') {
            return isHiddenToolCall(e, pendingToolUseId);
        }
        const run = runOf.get(idx);
        return !!run && !openFolds.has(run.key);
    };
    return { focus, runs, lastRunStart, hides };
}

export interface StepsContext extends EntryContext {
    openFolds: ReadonlySet<string>;
    /** The list is still growing: its last fold run gets the live label. */
    live: boolean;
    onFoldToggle: (key: string, live: boolean, row: HTMLElement) => void;
}

/** The entries with their fold rows. A fold row rides inside its run's first slot, never as a
 *  list item of its own: the list has no keys, so an extra item would hand every later row the
 *  element (and state) of the one before. */
export function renderSteps(
    entries: readonly UiEntry[],
    layout: ViewLayout,
    ctx: StepsContext,
): TemplateResult[] {
    const foldRow = (run: FoldRun) => {
        const liveLabel = ctx.live && run.start === layout.lastRunStart ? foldLiveLabel(run) : null;
        return html`<cv-fold-row
            .label=${foldLabel(run)}
            .liveLabel=${liveLabel ?? ''}
            ?live=${!!liveLabel}
            ?failed=${run.errorCount > 0}
            ?expanded=${ctx.openFolds.has(run.key)}
            @cv-fold-toggle=${(ev: Event) => {
                ev.stopPropagation();
                ctx.onFoldToggle(run.key, !!liveLabel, ev.currentTarget as HTMLElement);
            }}
        ></cv-fold-row>`;
    };
    return entries.map(
        (e, idx) =>
            html`${layout.runs?.has(idx) ? foldRow(layout.runs.get(idx)!) : nothing}${renderEntry(
                e,
                ctx,
                layout.hides(e, idx),
            )}`,
    );
}

/** `hidden` reaches tool rows and thinking: the kinds the view modes fold or remove. */
export function renderEntry(e: UiEntry, ctx: EntryContext, hidden = false) {
    if (e.kind === 'tool') {
        if (ctx.wrapAgent && e.data?.name === 'Agent') {
            return ctx.wrapAgent(e, renderToolRow(e, ctx, false), hidden);
        }
        return renderToolRow(e, ctx, hidden);
    }
    return e.role === 'thinking'
        ? html`<cv-thinking
              .text=${e.text}
              ?streaming=${!!e.streaming}
              .tokens=${e.tokens ?? 0}
              .durationMs=${e.durationMs ?? 0}
              .startedAt=${e.startedAt ?? 0}
              ?redacted=${!!e.redacted}
              ?hidden=${hidden}
          ></cv-thinking>`
        : e.role === 'remote-control'
          ? html`<cv-remote-card .url=${e.text}></cv-remote-card>`
          : renderMessage(e, ctx);
}

function renderMessage(e: Exclude<UiEntry, UiToolEntry | UiThinkingEntry>, ctx: EntryContext) {
    return html`<cv-message
        .role=${e.role}
        .text=${e.text}
        .trigger=${e.role === 'compact' ? e.trigger : ''}
        .preTokens=${e.role === 'compact' ? e.preTokens : 0}
        .summary=${e.role === 'compact' ? (e.summary ?? '') : ''}
        ?loaded=${e.role === 'compact' ? !!e.loaded : false}
        .uuid=${e.role === 'compact' || e.role === 'user' ? (e.uuid ?? '') : ''}
        ?queued=${isPending(e, ctx.queuedUuids)}
        ?later=${e.role === 'user' && !!e.uuid && (pendingPrompts.get(e.uuid)?.later ?? false)}
        .images=${e.role === 'user' ? (e.images ?? EMPTY) : EMPTY}
        .files=${e.role === 'user' ? (e.files ?? EMPTY) : EMPTY}
        .ideRefs=${e.role === 'user' ? (e.ideRefs ?? EMPTY) : EMPTY}
        ?streaming=${e.role === 'assistant' ? !!e.streaming : false}
        ?isError=${e.role === 'slash-result' ? e.isError : e.role === 'assistant' && !!e.error}
        .timestamp=${
            e.role === 'user' || e.role === 'assistant' || e.role === 'slash-result'
                ? (e.timestamp ?? 0)
                : 0
        }
    ></cv-message>`;
}

function renderToolRow(e: UiToolEntry, ctx: EntryContext, hidden: boolean) {
    return html`<cv-tool-row
        ?hidden=${hidden}
        .data=${e.data}
        .status=${e.status}
        .result=${e.result}
        .elapsedSec=${e.elapsedSec}
        .childItems=${e.children?.items ?? EMPTY}
        .fullLineCount=${e.fullLineCount}
        .extras=${e.extras ?? null}
        .agentId=${e.agentId ?? ''}
        .containerAgentId=${ctx.containerAgentId}
        .hasMore=${e.children?.hasMore ?? false}
        .showAll=${e.children?.showAll ?? false}
    ></cv-tool-row>`;
}

const NO_QUEUE: ReadonlySet<string> = new Set();

/**
 * A plain list of entries drawn the way the chat draws them, view mode included: the agent
 * detail, and any other transcript shown beside the chat. The chat itself keeps its own list
 * (exchanges, history pages, scroll anchoring) and renders each entry through the same functions.
 * Light DOM on purpose: cv-message and cv-tool-row are light DOM, styled by chat.css and
 * markdown.css, which a shadow root would cut off.
 */
@customElement('cv-transcript')
export class CvTranscript extends LitElement {
    @property({ attribute: false }) items: readonly UiEntry[] = EMPTY;
    @property({ attribute: false }) viewMode: ViewMode = 'full';
    @property({ attribute: false }) pendingToolUseId: string | null = null;
    /** Still growing: the last fold run shows what is running. */
    @property({ type: Boolean }) live = false;
    @property() containerAgentId = '';
    @property({ attribute: false }) wrapAgent: EntryContext['wrapAgent'] = undefined;

    /** Focus folds the user opened, by FoldRun.key. */
    @state() private _openFolds = new Set<string>();

    override createRenderRoot() {
        return this;
    }

    protected override willUpdate(changed: PropertyValues): void {
        // Another transcript, or another view: the folds opened belonged to the one before (as
        // cv-app's _onViewModeChanged does for the chat).
        if (changed.has('containerAgentId') || changed.has('viewMode')) {
            this._openFolds = new Set();
        }
    }

    private _toggleFold = (key: string): void => {
        const open = new Set(this._openFolds);
        if (!open.delete(key)) {
            open.add(key);
        }
        this._openFolds = open;
    };

    override render() {
        const layout = layoutView(
            this.items,
            this.viewMode,
            this.pendingToolUseId,
            this._openFolds,
        );
        return renderSteps(this.items, layout, {
            queuedUuids: NO_QUEUE,
            containerAgentId: this.containerAgentId,
            wrapAgent: this.wrapAgent,
            openFolds: this._openFolds,
            live: this.live,
            onFoldToggle: this._toggleFold,
        });
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'cv-transcript': CvTranscript;
    }
}
