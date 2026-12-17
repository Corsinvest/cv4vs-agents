/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import './cv-elapsed';
import { formatDuration, formatTokens } from '../helpers/format';
import { bridge } from '../../core/bridge';
import { Msg } from '../../core/bridge-messages';
import type { AgentRow, AgentRows } from '../../core/agents-panel';
import type { SubagentCancelNotification, SubagentDetachNotification } from '../../core/types';

export type AgentsPanelView = { kind: 'list' } | { kind: 'detail'; stack: string[] };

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

    @state() private _tab: TabId = 'cv-agents-tab-agents';
    @state() private _width = readWidth();
    /** Reflected for agents-panel.css: the drawer leaves the flow and covers the chat. */
    @property({ type: Boolean, reflect: true }) overlay = false;

    @query('fluent-drawer') private _drawer!: DrawerElement | null;

    private _shown = false;
    private _resizeObs: ResizeObserver | null = null;
    private _dragStartX = 0;
    private _dragStartWidth = 0;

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
     *  by row, not agentId: a running agent may not have its agentId yet. */
    openDetail(key: string): void {
        const stack = this.view.kind === 'detail' ? [...this.view.stack, key] : [key];
        this.view = { kind: 'detail', stack };
    }

    private _back = (): void => {
        if (this.view.kind !== 'detail') {
            return;
        }
        const stack = this.view.stack.slice(0, -1);
        this.view = stack.length > 0 ? { kind: 'detail', stack } : { kind: 'list' };
    };

    protected override updated(changed: PropertyValues): void {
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

    private _row(r: AgentRow) {
        const desc = cleanDesc(r.description);
        const { key, taskId, toolUseId } = r;
        // Only a row still attached to the turn: the CLI answers backgrounded:false when there is
        // nothing to detach, so offering it on one already down would be a button doing nothing.
        const detachable = r.running && !r.background ? toolUseId : undefined;
        return html`<div
            class="cv-agents-row"
            style=${r.depth > 0 ? `padding-inline-start:${r.depth * 16}px` : ''}
        >
            <span class="cv-agents-dot ${r.running ? 'active' : ''}"></span>
            <div class="cv-agents-main">
                <div class="cv-agents-line">
                    <span class="cv-agents-desc" data-tip=${desc}>${desc}</span>
                    ${this._time(r)}
                </div>
                ${
                    r.running && (r.lastTool || r.tokens)
                        ? html`<div class="cv-agents-meta">
                              ${
                                  r.lastTool
                                      ? html`<span class="cv-agents-now">${r.lastTool}</span>`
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
                        ? this._iconBtn('chat', 'Show in chat', () => this._showInChat(toolUseId))
                        : nothing
                }
                ${this._iconBtn('chevron-right', 'Details', () => this.openDetail(key))}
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
                          ${running.map((r) => this._row(r))}`
                    : nothing
            }
            ${
                finished.length > 0
                    ? html`<details class="cv-agents-finished">
                          <summary>${finished.length} finished</summary>
                          ${finished.map((r) => this._row(r))}
                      </details>`
                    : nothing
            }
        `;
    }

    /** Placeholder until the detail view lands: the title and the way back. */
    private _renderDetail(stack: string[]) {
        const key = stack[stack.length - 1];
        const row = [...this.rows.running, ...this.rows.finished].find((r) => r.key === key);
        return html`<div class="cv-agents-detail-head">
            ${this._iconBtn('chevron-left', 'Back', this._back)}
            <span class="cv-agents-detail-title"
                >${row ? cleanDesc(row.description) : 'sub-agent'}</span
            >
        </div>`;
    }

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
