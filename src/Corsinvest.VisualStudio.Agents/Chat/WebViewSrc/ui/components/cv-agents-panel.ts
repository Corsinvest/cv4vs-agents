/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import './cv-elapsed';
import './cv-transcript';
import { formatDuration, formatTokens } from '../helpers/format';
import { bridge } from '../../core/bridge';
import { Msg } from '../../core/bridge-messages';
import { state as appState } from '../../core/state';
import { StateSubscriptions } from '../../core/state-subscriptions';
import {
    ancestorChain,
    crumbLevels,
    visibleTree,
    type AgentRef,
    type AgentRow,
    type AgentRows,
    type TreeRow,
} from '../../core/agents-panel';
import type {
    SubagentCancelNotification,
    SubagentDetachNotification,
    UiEntry,
} from '../../core/types';
import type { AgentOpenDetail } from './cv-tool-row';

export type AgentsPanelView = { kind: 'list' } | { kind: 'detail'; stack: string[] };

/** The steps of the agent on top of the detail stack, as cv-app holds them: under its Agent row
 *  in the transcript, or read from its file alone when the chat has no such row. */
export interface AgentDetail {
    key: string;
    agentId?: string;
    items: readonly UiEntry[];
    loading: boolean;
}

/** What the drawer last knew of an agent on the stack: its row can leave the lists (a running
 *  one ends before the past list has it) while its detail is open. */
export interface KnownAgent {
    description: string;
    agentId?: string;
    toolUseId?: string;
}

const WIDTH_KEY = 'cv.agentsPanel.width';
const MIN_WIDTH = 240;
const MAX_FRACTION = 0.7;
const DEFAULT_WIDTH = 360;
/** Below this the conversation is too narrow to share the row, so the drawer covers it. */
const MIN_CHAT_WIDTH = 360;

/** One entry per tab: a second panel (/btw) is a second entry and a second case in _renderTab. */
const TABS = [{ id: 'cv-agents-tab-agents', label: 'Agents' }] as const;
type TabId = (typeof TABS)[number]['id'];

const EMPTY_ROWS: AgentRows = { running: [], finished: [] };

interface DrawerElement extends HTMLElement {
    show(): void;
    hide(): void;
}

const clampWidth = (w: number): number =>
    Math.round(Math.max(MIN_WIDTH, Math.min(w, window.innerWidth * MAX_FRACTION)));

const readWidth = (): number => {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    return clampWidth(saved > 0 ? saved : DEFAULT_WIDTH);
};

/** The CLI prefixes the description with its own status verb ("Running Run build..."), which the
 *  dot already conveys. */
const cleanDesc = (d: string): string => d.trim().replace(/^running\s+/i, '') || 'sub-agent';

/**
 * Right-side drawer of the chat: the session's sub-agents, running and finished, and the detail
 * of one. Light DOM like cv-app, so the shared .cv-icon-btn / .cv-icon rules in base.css reach the
 * per-row buttons; its own rules are in agents-panel.css.
 */
@customElement('cv-agents-panel')
export class CvAgentsPanel extends LitElement {
    @property({ attribute: false }) rows: AgentRows = EMPTY_ROWS;
    @property({ type: Boolean }) open = false;
    @property({ attribute: false }) view: AgentsPanelView = { kind: 'list' };
    @property({ attribute: false }) detail: AgentDetail | null = null;
    /** The call awaiting approval stays visible whatever the view mode, as in the chat. */
    @property({ attribute: false }) pendingToolUseId: string | null = null;

    @state() private _tab: TabId = 'cv-agents-tab-agents';
    @state() private _width = readWidth();
    /** Reflected for agents-panel.css: the drawer leaves the flow and covers the chat. */
    @property({ type: Boolean, reflect: true }) overlay = false;

    @query('fluent-drawer') private _drawer!: DrawerElement | null;

    private _shown = false;
    private _known = new Map<string, KnownAgent>();
    /** Branches the user opened or closed, by row key: their choice over the running default.
     *  Per session, never persisted. */
    @state() private _expand = new Map<string, boolean>();
    /** The list row the detail was opened from: focus goes back to it. */
    private _openedFrom: string | null = null;
    /** The detail was scrolled to its end before this update: a running agent is followed. */
    private _follow = false;
    @query('.cv-agents-body') private _body!: HTMLElement | null;
    private _lastRefs = '';
    // The detail renders with the chat's view mode, read from appState.
    private readonly _subs = new StateSubscriptions(this);
    private _resizeObs: ResizeObserver | null = null;
    private _dragStartX = 0;
    private _dragStartWidth = 0;

    constructor() {
        super();
        this._subs.rerenderOn('ui');
    }

    /** Light DOM on purpose: the detail renders an agent's transcript with the chat's own
     *  cv-tool-row and cv-message, which are light DOM and styled by chat.css and markdown.css;
     *  a shadow root would cut those global sheets off. Rules live in agents-panel.css, all
     *  scoped under cv-agents. */
    override createRenderRoot() {
        return this;
    }

    override connectedCallback(): void {
        super.connectedCallback();
        const container = this.parentElement;
        if (container) {
            this._resizeObs = new ResizeObserver(() => this._updateOverlay());
            this._resizeObs.observe(container);
        }
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        this._resizeObs?.disconnect();
        this._resizeObs = null;
    }

    /** Opens the detail of one agent by its row key, on top of whatever detail is showing. Keyed
     *  by row, not agentId: a running agent may not have its agentId yet. `known` comes with an
     *  agent opened from inside a detail: the lists may not hold it, or not its agentId yet. */
    openDetail(key: string, known?: KnownAgent): void {
        // A double click would otherwise stack the same agent twice.
        if (this.view.kind === 'detail' && this.view.stack[this.view.stack.length - 1] === key) {
            return;
        }
        if (known) {
            this._known.set(key, known);
        }
        if (this.view.kind === 'list') {
            this._openedFrom = key;
        }
        const stack = this.view.kind === 'detail' ? [...this.view.stack, key] : [key];
        this.view = { kind: 'detail', stack };
    }

    /** A new session: its rows are not the ones the choices were made on. */
    resetTree(): void {
        this._expand = new Map();
    }

    private _toggleBranch(key: string, expanded: boolean): void {
        this._expand = new Map(this._expand).set(key, !expanded);
    }

    private _topRunning(): boolean {
        return (
            this.view.kind === 'detail' &&
            !!this._rowByKey(this.view.stack[this.view.stack.length - 1])?.running
        );
    }

    /** From the list: the stack starts with the row's whole branch, so the title reads the full
     *  path and `‹` climbs through its parents before the list. */
    private _openFromList(key: string): void {
        const { running, finished } = this.rows;
        const chain = ancestorChain(running, key);
        const stack = chain.length > 0 ? chain : ancestorChain(finished, key);
        this._openedFrom = key;
        this.view = { kind: 'detail', stack: stack.length > 0 ? stack : [key] };
    }

    /** From outside the drawer (an Agent row in the chat): whatever it showed, it now shows this
     *  agent, at the top of its branch as from the list. `known` covers an agent the lists do not
     *  hold yet. */
    openAgent(key: string, known?: KnownAgent): void {
        if (known) {
            this._known.set(key, known);
        }
        this._openFromList(key);
    }

    private _rowByKey(key: string): AgentRow | undefined {
        return (
            this.rows.running.find((r) => r.key === key) ??
            this.rows.finished.find((r) => r.key === key)
        );
    }

    /** The row when the lists have it, else what was last known of it. */
    private _refOf(key: string): AgentRef & { description: string } {
        const row = this._rowByKey(key);
        const known = this._known.get(key);
        const ref = {
            key,
            agentId: row?.agentId ?? known?.agentId,
            toolUseId: row?.toolUseId ?? known?.toolUseId,
            description: row?.description || known?.description || '',
        };
        this._known.set(key, ref);
        return ref;
    }

    /** Back to stack level `i`, as pressing ‹ that many times would. The crumb clicked becomes
     *  the open agent, which is no button: focus goes to ‹. */
    private _goToLevel(i: number): void {
        if (this.view.kind !== 'detail' || i >= this.view.stack.length - 1) {
            return;
        }
        this.view = { kind: 'detail', stack: this.view.stack.slice(0, i + 1) };
        void this.updateComplete.then(() =>
            this.querySelector<HTMLElement>('.cv-agents-detail-head > .cv-icon-btn')?.focus(),
        );
    }

    private _crumbs(names: string[]) {
        const last = names.length - 1;
        const sep = html`<span class="cv-agents-crumb-sep" aria-hidden="true">›</span>`;
        return html`<nav class="cv-agents-crumbs" aria-label="Agent path">
            ${crumbLevels(names.length).map((i, n) => {
                const lead = n > 0 ? sep : nothing;
                if (i === 'gap') {
                    return html`${lead}<span
                            class="cv-agents-crumb-gap"
                            data-tip=${names.join(' › ')}
                            >…</span
                        >`;
                }
                return i === last
                    ? html`${lead}<span
                              class="cv-agents-crumb-current"
                              aria-current="page"
                              data-tip=${names[i]}
                              >${names[i]}</span
                          >`
                    : html`${lead}<button
                              class="cv-agents-crumb"
                              type="button"
                              data-tip=${names[i]}
                              @click=${() => this._goToLevel(i)}
                          >
                              ${names[i]}
                          </button>`;
            })}
        </nav>`;
    }

    private _back = (): void => {
        if (this.view.kind !== 'detail') {
            return;
        }
        const stack = this.view.stack.slice(0, -1);
        if (stack.length > 0) {
            this.view = { kind: 'detail', stack };
            return;
        }
        this.view = { kind: 'list' };
        // The back button is gone with the detail: without this, focus falls to the body.
        const from = this._openedFrom;
        void this.updateComplete.then(() => this._focusListRow(from));
    };

    private _focusListRow(key: string | null): void {
        const row = key
            ? this.querySelector<HTMLElement>(`.cv-agents-row[data-key="${CSS.escape(key)}"]`)
            : null;
        const details = row?.closest('details');
        if (details && !details.open) {
            details.open = true;
        }
        const target =
            row?.querySelector<HTMLElement>('.cv-agents-details') ??
            this._body?.querySelector<HTMLElement>('button, summary, fluent-button');
        target?.focus();
    }

    protected override willUpdate(changed: PropertyValues): void {
        // Closing the drawer leaves the detail too: cv-app hands the rows back to their last 3.
        if (changed.has('open') && !this.open && this.view.kind === 'detail') {
            this.view = { kind: 'list' };
        }
        const body = this._body;
        this._follow =
            !changed.has('view') &&
            this.view.kind === 'detail' &&
            !!body &&
            body.scrollHeight - body.scrollTop - body.clientHeight < 4;
    }

    protected override updated(changed: PropertyValues): void {
        this._publishStack();
        const body = this._body;
        if (body && changed.has('view')) {
            body.scrollTop = 0;
        } else if (body && this._follow && this._topRunning()) {
            // After the rows inside have rendered their own new content too.
            requestAnimationFrame(() => (body.scrollTop = body.scrollHeight));
        }
        if (changed.has('open') && this.open !== this._shown) {
            this._shown = this.open;
            if (this.open) {
                this._drawer?.show();
            } else {
                this._drawer?.hide();
            }
        }
        if (changed.has('open') || changed.has('_width')) {
            this._updateOverlay();
        }
    }

    /** Tells cv-app which agents the detail shows, so it loads their files and keeps their steps
     *  whole. Sent again when an agentId arrives for one already open (a running agent's id
     *  comes from its meta file, read after it started). */
    private _publishStack(): void {
        const stack = this.view.kind === 'detail' ? this.view.stack : [];
        const refs: AgentRef[] = stack.map((k) => {
            const { key, agentId, toolUseId } = this._refOf(k);
            return { key, agentId, toolUseId };
        });
        for (const k of this._known.keys()) {
            if (!stack.includes(k)) {
                this._known.delete(k);
            }
        }
        const sig = JSON.stringify(refs);
        if (sig === this._lastRefs) {
            return;
        }
        this._lastRefs = sig;
        this.dispatchEvent(
            new CustomEvent<{ refs: AgentRef[] }>('agents-detail-change', {
                detail: { refs },
                bubbles: true,
                composed: true,
            }),
        );
    }

    private _updateOverlay(): void {
        const container = this.parentElement;
        if (!container) {
            return;
        }
        const overlay = this.open && container.clientWidth - this._width < MIN_CHAT_WIDTH;
        if (overlay !== this.overlay) {
            this.overlay = overlay;
        }
    }

    private _close = (): void => {
        this.dispatchEvent(
            new CustomEvent('agents-panel-close', { bubbles: true, composed: true }),
        );
    };

    /** The drawer can close itself (its dialog's cancel): tell the owner, which holds `open`. */
    private _onDrawerToggle = (e: Event): void => {
        const detail = (e as CustomEvent<{ newState?: string } | undefined>).detail;
        if (e.target === this._drawer && detail?.newState === 'closed' && this.open) {
            this._shown = false;
            this._close();
        }
    };

    // Resize from the left edge: the drawer sits at the right, so dragging left widens it.
    private _onResizeDown = (e: PointerEvent): void => {
        if (e.button !== 0) {
            return;
        }
        e.preventDefault();
        const handle = e.currentTarget as HTMLElement;
        handle.setPointerCapture(e.pointerId);
        this._dragStartX = e.clientX;
        this._dragStartWidth = this._width;
        handle.addEventListener('pointermove', this._onResizeMove);
        handle.addEventListener('pointerup', this._onResizeUp);
        handle.addEventListener('pointercancel', this._onResizeUp);
    };

    private _onResizeMove = (e: PointerEvent): void => {
        this._width = clampWidth(this._dragStartWidth + this._dragStartX - e.clientX);
    };

    private _onResizeUp = (e: PointerEvent): void => {
        const handle = e.currentTarget as HTMLElement;
        handle.releasePointerCapture(e.pointerId);
        handle.removeEventListener('pointermove', this._onResizeMove);
        handle.removeEventListener('pointerup', this._onResizeUp);
        handle.removeEventListener('pointercancel', this._onResizeUp);
        localStorage.setItem(WIDTH_KEY, String(this._width));
    };

    private _onResizeKey = (e: KeyboardEvent): void => {
        const step = e.key === 'ArrowLeft' ? 16 : e.key === 'ArrowRight' ? -16 : 0;
        if (step === 0) {
            return;
        }
        e.preventDefault();
        this._width = clampWidth(this._width + step);
        localStorage.setItem(WIDTH_KEY, String(this._width));
    };

    private _onTabChange = (e: Event): void => {
        const id = (e.target as HTMLElement & { activetab?: HTMLElement }).activetab?.id;
        const tab = TABS.find((t) => t.id === id);
        if (tab) {
            this._tab = tab.id;
        }
    };

    private _stop(taskId: string): void {
        bridge.sendNotification<SubagentCancelNotification>(Msg.fromWebView.chat.subagentCancel, {
            taskId,
        });
    }

    private _stopAll = (): void => {
        for (const r of this.rows.running) {
            if (r.taskId) {
                this._stop(r.taskId);
            }
        }
    };

    /** Keyed by toolUseId, which is what the CLI's request takes. */
    private _detach(toolUseId: string): void {
        bridge.sendNotification<SubagentDetachNotification>(Msg.fromWebView.chat.subagentDetach, {
            toolUseId,
        });
    }

    private _showInChat(toolUseId: string): void {
        this.dispatchEvent(
            new CustomEvent('agent-show-in-chat', {
                detail: { toolUseId },
                bubbles: true,
                composed: true,
            }),
        );
    }

    private _iconBtn(icon: string, label: string, onClick: () => void, extra = '') {
        return html`<button
            class="cv-icon-btn ${extra}"
            type="button"
            data-tip=${label}
            aria-label=${label}
            @click=${onClick}
        >
            <span class="cv-icon cv-icon-${icon}"></span>
        </button>`;
    }

    private _time(r: AgentRow) {
        if (r.running) {
            // No startedAt: a task that arrived before we tracked it. The reported total is at
            // least honest about being a total.
            return r.startedAt
                ? html`<cv-elapsed class="cv-agents-time" .startedAt=${r.startedAt}></cv-elapsed>`
                : r.durationMs
                  ? html`<span class="cv-agents-time">${formatDuration(r.durationMs)}</span>`
                  : nothing;
        }
        return r.startedAt && r.endedAt && r.endedAt >= r.startedAt
            ? html`<span class="cv-agents-time">${formatDuration(r.endedAt - r.startedAt)}</span>`
            : nothing;
    }

    private _row(t: TreeRow) {
        const r = t.row;
        const desc = cleanDesc(r.description);
        const { key, taskId, toolUseId } = r;
        // Only a row still attached to the turn: the CLI answers backgrounded:false when there is
        // nothing to detach, so offering it on one already down would be a button doing nothing.
        const detachable = r.running && !r.background ? toolUseId : undefined;
        return html`<div
            class="cv-agents-row"
            data-key=${key}
            style=${r.depth > 0 ? `padding-inline-start:${r.depth * 16}px` : ''}
        >
            ${
                t.hasChildren
                    ? html`<button
                          class="cv-icon-btn cv-agents-twisty"
                          type="button"
                          aria-expanded=${t.expanded ? 'true' : 'false'}
                          aria-label=${`Sub-agents of ${desc}`}
                          data-tip=${t.expanded ? 'Collapse' : 'Expand'}
                          @click=${() => this._toggleBranch(key, t.expanded)}
                      >
                          <span class="cv-icon cv-icon-chevron-right"></span>
                      </button>`
                    : html`<span class="cv-agents-twisty-space"></span>`
            }
            <span class="cv-agents-dot ${r.running ? 'active' : ''}"></span>
            <div class="cv-agents-main">
                <div class="cv-agents-line">
                    <span class="cv-agents-desc" data-tip=${desc}>${desc}</span>
                    ${
                        t.hasChildren && !t.expanded
                            ? html`<span class="cv-agents-count"
                                  ><span aria-hidden="true">· </span>${t.descendants}</span
                              >`
                            : nothing
                    }
                    ${this._time(r)}
                </div>
                ${
                    r.running && (r.activity || r.lastTool || r.tokens)
                        ? html`<div class="cv-agents-meta">
                              ${
                                  r.activity || r.lastTool
                                      ? html`<span class="cv-agents-now"
                                            >${cleanDesc(r.activity || r.lastTool || '')}</span
                                        >`
                                      : nothing
                              }
                              ${
                                  r.tokens
                                      ? html`<span class="cv-agents-tok"
                                            >${formatTokens(r.tokens)} tok</span
                                        >`
                                      : nothing
                              }
                          </div>`
                        : nothing
                }
            </div>
            <div class="cv-agents-actions">
                ${
                    detachable
                        ? this._iconBtn('arrow-minimize', 'Run in background', () =>
                              this._detach(detachable),
                          )
                        : nothing
                }
                ${
                    r.running && taskId
                        ? this._iconBtn('stop', 'Stop', () => this._stop(taskId), 'cv-agents-stop')
                        : nothing
                }
                ${
                    toolUseId
                        ? this._iconBtn('link', 'Show in chat', () => this._showInChat(toolUseId))
                        : nothing
                }
                ${this._iconBtn('chevron-right', 'Details', () => this._openFromList(key), 'cv-agents-details')}
            </div>
        </div>`;
    }

    private _renderList() {
        const { running, finished } = this.rows;
        if (running.length === 0 && finished.length === 0) {
            return html`<div class="cv-agents-empty">No sub-agents in this session yet.</div>`;
        }
        const stoppable = running.some((r) => r.taskId);
        return html`
            ${
                running.length > 0
                    ? html`<div class="cv-agents-section-head">
                              <span>Running</span>
                              ${
                                  stoppable
                                      ? html`<fluent-button
                                            class="cv-agents-stopall"
                                            appearance="subtle"
                                            size="small"
                                            @click=${this._stopAll}
                                        >
                                            <span
                                                class="cv-icon cv-icon-stop cv-agents-stop-glyph"
                                            ></span>
                                            Stop all
                                        </fluent-button>`
                                      : nothing
                              }
                          </div>
                          ${visibleTree(running, this._expand).map((t) => this._row(t))}`
                    : nothing
            }
            ${
                finished.length > 0
                    ? html`<details class="cv-agents-finished">
                          <summary>${finished.length} finished</summary>
                          ${visibleTree(finished, this._expand).map((t) => this._row(t))}
                      </details>`
                    : nothing
            }
        `;
    }

    private _renderDetail(stack: string[]) {
        const key = stack[stack.length - 1];
        const row = this._rowByKey(key);
        const top = this._refOf(key);
        const names = stack.map((k) => cleanDesc(this._refOf(k).description));
        const running = row?.running ?? false;
        const taskId = row?.taskId;
        const toolUseId = top.toolUseId;
        const detachable = running && !row?.background ? toolUseId : undefined;
        const detail = this.detail?.key === key ? this.detail : null;
        return html`<div class="cv-agents-detail-head">
                ${this._iconBtn('chevron-left', 'Back', this._back)}
                <span class="cv-agents-dot ${running ? 'active' : ''}"></span>
                ${this._crumbs(names)}
                ${
                    detachable
                        ? this._iconBtn('arrow-minimize', 'Run in background', () =>
                              this._detach(detachable),
                          )
                        : nothing
                }
                ${
                    running && taskId
                        ? this._iconBtn('stop', 'Stop', () => this._stop(taskId), 'cv-agents-stop')
                        : nothing
                }
                ${
                    toolUseId
                        ? this._iconBtn('link', 'Show in chat', () => this._showInChat(toolUseId))
                        : nothing
                }
            </div>
            ${
                detail && detail.items.length > 0
                    ? html`<cv-transcript
                          class="cv-agents-detail-steps"
                          .items=${detail.items}
                          .viewMode=${appState.ui.viewMode ?? 'full'}
                          .pendingToolUseId=${this.pendingToolUseId}
                          ?live=${running}
                          .containerAgentId=${detail.agentId ?? ''}
                          @agent-open=${this._onStepAgentOpen}
                      ></cv-transcript>`
                    : html`<div class="cv-agents-empty">
                          ${!detail || detail.loading ? 'Loading…' : 'No steps yet.'}
                      </div>`
            }`;
    }

    /** An Agent row among the steps: the agent it launched opens one level down, here, rather
     *  than at the top as the chat's rows do (cv-app handles those). */
    private _onStepAgentOpen = (e: Event): void => {
        e.stopPropagation();
        const d = (e as CustomEvent<AgentOpenDetail>).detail;
        const key = d?.toolUseId || d?.agentId;
        if (key) {
            this.openDetail(key, {
                description: d.description ?? '',
                agentId: d.agentId || undefined,
                toolUseId: d.toolUseId || undefined,
            });
        }
    };

    private _renderTab() {
        switch (this._tab) {
            case 'cv-agents-tab-agents':
                return this.view.kind === 'detail'
                    ? this._renderDetail(this.view.stack)
                    : this._renderList();
        }
    }

    override render() {
        return html`<fluent-drawer
            type="inline"
            position="end"
            aria-label="Agents"
            style=${`--drawer-width:${this._width}px`}
            @toggle=${this._onDrawerToggle}
        >
            <div class="cv-agents-shell">
                <div
                    class="cv-agents-resizer"
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Resize the agents panel"
                    tabindex="0"
                    @pointerdown=${this._onResizeDown}
                    @keydown=${this._onResizeKey}
                ></div>
                <div class="cv-agents-head">
                    <fluent-tablist
                        class="cv-agents-tabs"
                        size="small"
                        activeid=${this._tab}
                        @change=${this._onTabChange}
                    >
                        ${TABS.map((t) => html`<fluent-tab id=${t.id}>${t.label}</fluent-tab>`)}
                    </fluent-tablist>
                    ${this._iconBtn('dismiss', 'Close', this._close)}
                </div>
                <div class="cv-agents-body">${this._renderTab()}</div>
            </div>
        </fluent-drawer>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'cv-agents-panel': CvAgentsPanel;
    }
}
