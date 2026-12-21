/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import './cv-elapsed';
import './cv-transcript';
import { formatBytes, formatDuration, formatTokens } from '../helpers/format';
import { fetchTaskOutput, openTaskOutput } from '../../core/lazy';
import { ShellOutputPoller, shellPollStep, type ShellOutputState } from '../../core/shell-output';
import { bridge } from '../../core/bridge';
import { Msg } from '../../core/bridge-messages';
import { state as appState } from '../../core/state';
import { StateSubscriptions } from '../../core/state-subscriptions';
import { consumedTokens, modelLabelShort } from '../../core/ai-models';
import {
    agentCounts,
    agentList,
    agentState,
    agentStatusText,
    ancestorChain,
    crumbLevels,
    detachTarget,
    rowFigures,
    sessionName,
    statusLine,
    stripStatusVerb,
    type AgentOutcome,
    type AgentGroup,
    type AgentRef,
    type AgentRow,
    type DoneShellRow,
    type ShellTaskRow,
    type TreeRow,
    sessionHead,
    shellCounts,
    usedTip,
    usedTokens,
    shellDot,
} from '../../core/agents-panel';
import type {
    AgentRunTotalsDto,
    SubagentCancelNotification,
    SubagentDetachNotification,
    UiEntry,
} from '../../core/types';
import type { AgentOpenDetail } from './cv-tool-row';

/** 'session' is the root's own page: the session's state and its agents' counts. */
export type AgentsPanelView =
    | { kind: 'list' }
    | { kind: 'session' }
    | { kind: 'detail'; stack: string[] }
    /** A background shell's output. The label is kept here: the row leaves the list when the
     *  command ends, and the detail stays open. */
    | { kind: 'shell'; taskId: string; label: string };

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

type GroupKind = 'running' | 'background' | 'done';

const cleanDesc = (d: string): string => stripStatusVerb(d) || 'sub-agent';

/**
 * The Agents tab of the side drawer: the session's sub-agents, running and finished, and the
 * detail of one. Light DOM like cv-app, so the shared .cv-icon-btn / .cv-icon rules in base.css
 * reach the per-row buttons; its own rules are in agents-panel.css.
 */
@customElement('cv-agents-view')
export class CvAgentsView extends LitElement {
    /** buildAgentRows' tree. */
    @property({ attribute: false }) rows: readonly AgentRow[] = [];
    /** shellTaskRows' list: the shell commands running in the background. */
    @property({ attribute: false }) shellTasks: readonly ShellTaskRow[] = [];
    /** The shells that ended this session, newest first. */
    @property({ attribute: false }) doneShells: readonly DoneShellRow[] = [];
    /** The drawer's own state: closing it takes the view back to the list. */
    @property({ type: Boolean }) open = false;
    /** The drawer is open on this tab: another tab keeps this one rendered but out of sight. */
    @property({ type: Boolean }) shown = false;
    @property({ attribute: false }) view: AgentsPanelView = { kind: 'list' };
    @property({ attribute: false }) detail: AgentDetail | null = null;
    /** The call awaiting approval stays visible whatever the view mode, as in the chat. */
    @property({ attribute: false }) pendingToolUseId: string | null = null;
    @property({ attribute: false }) sessionTitle: string | null = null;
    /** How a finished agent ended, by toolUseId, where the row itself does not say: cv-app keeps
     *  what the end notifications reported and what the chat's Agent rows show. */
    @property({ attribute: false }) outcomeOf: (toolUseId: string) => AgentOutcome | undefined =
        () => undefined;
    /** The CLI's totals for a finished agent, by toolUseId, from its Agent row in the chat; null
     *  while that row is not loaded or reported none. */
    @property({ attribute: false }) totalsOf: (toolUseId: string) => AgentRunTotalsDto | null =
        () => null;
    private _known = new Map<string, KnownAgent>();
    /** Branches the user opened or closed, by row key: their choice over the running default.
     *  Per session, never persisted. */
    @state() private _expand = new Map<string, boolean>();
    /** The session row's own fold, kept like a branch's: per session, never persisted. */
    @state() private _rootOpen = true;
    /** The Done group, opened: kept while the drawer is open, reset on close and on a new
     *  session. */
    @state() private _doneOpen = false;
    /** The finished shells' group, opened: like the agents' Done. */
    @state() private _shellDoneOpen = false;
    private _openedFrom: string | null = null;
    /** The shell whose detail is open, so Back lands on its row. */
    private _openedShell: string | null = null;
    @state() private _shellOutput: ShellOutputState | null = null;
    private _pollerTask: string | null = null;
    private _pollerPaused = false;
    private readonly _poller = new ShellOutputPoller(
        (taskId) => fetchTaskOutput(taskId),
        (s) => (this._shellOutput = s),
    );
    private readonly _onVisibility = (): void => this._syncPoller();
    /** The detail was scrolled to its end before this update: a running agent is followed. */
    private _follow = false;
    @query('.cv-agents-body') private _body!: HTMLElement | null;
    private _lastRefs = '';
    private readonly _subs = new StateSubscriptions(this);

    constructor() {
        super();
        // The session row and page show the main turn's state, model and context.
        this._subs.rerenderOn(
            'ui',
            'isBusy',
            'contextUsage',
            'sessionTokens',
            'currentModel',
            'models',
        );
    }

    /** Light DOM on purpose: the detail renders an agent's transcript with the chat's own
     *  cv-tool-row and cv-message, which are light DOM and styled by chat.css and markdown.css;
     *  a shadow root would cut those global sheets off. Rules live in agents-panel.css, all
     *  scoped under cv-agents. */
    override createRenderRoot() {
        return this;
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

    override connectedCallback(): void {
        super.connectedCallback();
        document.addEventListener('visibilitychange', this._onVisibility);
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        document.removeEventListener('visibilitychange', this._onVisibility);
        this._stopPoller();
    }

    private _shellRunning(taskId: string): boolean {
        return this.shellTasks.some((t) => t.taskId === taskId);
    }

    /** Polls only while a shell's detail is open and someone can see it. */
    private _syncPoller(): void {
        const v = this.view;
        const shellTaskId = v.kind === 'shell' ? v.taskId : null;
        const step = shellPollStep({
            shellTaskId,
            polledTaskId: this._pollerTask,
            paused: this._pollerPaused,
            visible: this.shown && document.visibilityState !== 'hidden',
            running: shellTaskId !== null && this._shellRunning(shellTaskId),
        });
        switch (step) {
            case 'stop':
                this._stopPoller();
                break;
            case 'pause':
                // Paused, not left: the tail on screen stays until it is visible again.
                this._poller.stop();
                this._pollerPaused = true;
                break;
            case 'start':
                this._pollerTask = shellTaskId;
                this._pollerPaused = false;
                this._shellOutput = null;
                this._poller.start(shellTaskId!, this._shellRunning(shellTaskId!));
                break;
            case 'resume':
                this._pollerPaused = false;
                this._poller.start(shellTaskId!, this._shellRunning(shellTaskId!));
                break;
            case 'ended':
                this._poller.ended();
                break;
        }
    }

    private _stopPoller(): void {
        this._poller.stop();
        this._pollerTask = null;
        this._pollerPaused = false;
    }

    private _openShell(t: ShellTaskRow): void {
        this._openedShell = t.taskId;
        this.view = { kind: 'shell', taskId: t.taskId, label: t.label };
    }

    /** A new session: its rows are not the ones the choices were made on. */
    resetTree(): void {
        this._expand = new Map();
        this._rootOpen = true;
        this._doneOpen = false;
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
        const stack = ancestorChain(this.rows, key);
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
        return this.rows.find((r) => r.key === key);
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
        this._focusBack();
    }

    /** The session's page, from its row's `>`. Focus goes to `‹`, as for a crumb. */
    private _openSession(): void {
        this.view = { kind: 'session' };
        this._focusBack();
    }

    private _focusBack(): void {
        void this.updateComplete.then(() =>
            this.querySelector<HTMLElement>('.cv-agents-detail-head > .cv-icon-btn')?.focus(),
        );
    }

    private _crumbCurrent(name: string) {
        return html`<span class="cv-agents-crumb-current" aria-current="page" data-tip=${name}
            >${name}</span
        >`;
    }

    /** The title over `names` (the agents of the stack, root first); the last crumb is the page
     *  shown, and no button. */
    private _crumbs(names: string[]) {
        const levels = crumbLevels(names.length);
        const last = levels.length - 1;
        const sep = html`<span class="cv-agents-crumb-sep" aria-hidden="true">›</span>`;
        return html`<nav class="cv-agents-crumbs" aria-label="Agent path">
            ${levels.map((level, n) => {
                const lead = n > 0 ? sep : nothing;
                if (level === 'gap') {
                    return html`${lead}<span
                            class="cv-agents-crumb-gap"
                            data-tip=${names.join(' › ')}
                            >…</span
                        >`;
                }
                const name = names[level];
                return n === last
                    ? html`${lead}${this._crumbCurrent(name)}`
                    : html`${lead}<button
                              class="cv-agents-crumb"
                              type="button"
                              data-tip=${name}
                              @click=${() => this._goToLevel(level)}
                          >
                              ${name}
                          </button>`;
            })}
        </nav>`;
    }

    private _back = (): void => {
        if (this.view.kind === 'shell') {
            this.view = { kind: 'list' };
            const from = this._openedShell;
            void this.updateComplete.then(() => {
                const row = from
                    ? this.querySelector<HTMLElement>(
                          `.cv-agents-shell-row[data-task="${CSS.escape(from)}"] .cv-agents-details`,
                      )
                    : null;
                if (row) {
                    row.focus();
                } else if (
                    from &&
                    !this._shellDoneOpen &&
                    this.doneShells.some((d) => d.taskId === from)
                ) {
                    // Ended while its detail was open: it is under the closed Done now.
                    this._shellDoneOpen = true;
                    void this.updateComplete.then(() =>
                        this.querySelector<HTMLElement>(
                            `.cv-agents-shell-row[data-task="${CSS.escape(from)}"] .cv-agents-details`,
                        )?.focus(),
                    );
                } else {
                    this._focusIn(null);
                }
            });
            return;
        }
        if (this.view.kind === 'session') {
            this.view = { kind: 'list' };
            void this.updateComplete.then(() =>
                this.querySelector<HTMLElement>('.cv-agents-root .cv-agents-details')?.focus(),
            );
            return;
        }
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

    private _findListRow(key: string | null): HTMLElement | null {
        return key
            ? this.querySelector<HTMLElement>(`.cv-agents-row[data-key="${CSS.escape(key)}"]`)
            : null;
    }

    /** Back on the list, on the row the detail came from. A row the session's fold or the
     *  closed Done group hides is shown first; one still hidden (under a collapsed branch)
     *  leaves focus on the Done group's button, else on the first button. */
    private _focusListRow(key: string | null): void {
        if (key && !this._findListRow(key)) {
            const parts = agentList(this.rows, this._expand);
            const has = (rows: readonly TreeRow[]) => rows.some((t) => t.row.key === key);
            const inDone = has(parts.done.rows);
            const inLive = has(parts.running.rows) || has(parts.background.rows);
            if ((!this._rootOpen && (inLive || inDone)) || (!this._doneOpen && inDone)) {
                this._rootOpen = true;
                this._doneOpen ||= inDone;
                void this.updateComplete.then(() => this._focusIn(key));
                return;
            }
        }
        this._focusIn(key);
    }

    private _focusIn(key: string | null): void {
        const target =
            this._findListRow(key)?.querySelector<HTMLElement>('.cv-agents-details') ??
            this._body?.querySelector<HTMLElement>('.cv-agents-group-toggle') ??
            this._body?.querySelector<HTMLElement>('button');
        target?.focus();
    }

    /** The same session read back: its detail asks cv-app for its files again. */
    republishStack(): void {
        this._lastRefs = '';
        this.requestUpdate();
    }

    protected override willUpdate(changed: PropertyValues): void {
        // Closing the drawer leaves the detail too: cv-app hands the rows back to their last 3.
        if (changed.has('open') && !this.open) {
            if (this.view.kind !== 'list') {
                this.view = { kind: 'list' };
            }
            this._doneOpen = false;
            this._shellDoneOpen = false;
        }
        const body = this._body;
        this._follow =
            !changed.has('view') &&
            (this.view.kind === 'detail' || this.view.kind === 'shell') &&
            !!body &&
            body.scrollHeight - body.scrollTop - body.clientHeight < 4;
    }

    protected override updated(changed: PropertyValues): void {
        this._publishStack();
        if (changed.has('view') || changed.has('shellTasks') || changed.has('shown')) {
            this._syncPoller();
        }
        const body = this._body;
        if (body && changed.has('view')) {
            body.scrollTop = 0;
        } else if (body && this._follow && (this._topRunning() || this.view.kind === 'shell')) {
            // After the rows inside have rendered their own new content too.
            requestAnimationFrame(() => (body.scrollTop = body.scrollHeight));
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

    private _stop(taskId: string): void {
        bridge.sendNotification<SubagentCancelNotification>(Msg.fromWebView.chat.subagentCancel, {
            taskId,
        });
    }

    private _stopAll = (): void => {
        for (const r of this.rows) {
            if (r.running && r.taskId) {
                this._stop(r.taskId);
            }
        }
        for (const t of this.shellTasks) {
            this._stop(t.taskId);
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

    /** Shown while anything can still be stopped: the list's header and the session page. */
    private _stopAllBtn() {
        return this.rows.some((r) => r.running && r.taskId) || this.shellTasks.length > 0
            ? html`<button
                  class="cv-icon-btn cv-agents-stop"
                  type="button"
                  data-tip="Stop all"
                  aria-label="Stop all agents and background tasks"
                  @click=${this._stopAll}
              >
                  <span class="cv-icon cv-icon-stop"></span>
              </button>`
            : nothing;
    }

    private _time(r: AgentRow, durationMs: number | undefined) {
        if (r.running) {
            // No startedAt: a task that arrived before we tracked it. The reported total is at
            // least honest about being a total.
            return r.startedAt
                ? html`<cv-elapsed class="cv-agents-time" .startedAt=${r.startedAt}></cv-elapsed>`
                : r.durationMs
                  ? html`<span class="cv-agents-time">${formatDuration(r.durationMs)}</span>`
                  : nothing;
        }
        return durationMs
            ? html`<span class="cv-agents-time">${formatDuration(durationMs)}</span>`
            : nothing;
    }

    private _state(r: AgentRow) {
        return agentState(r, r.toolUseId ? this.outcomeOf(r.toolUseId) : undefined);
    }

    /** Opens the detail: the whole row is the target for the mouse, its `>` for the keyboard (a
     *  row holding buttons cannot be a button itself). `group` sets the button slots: Running has
     *  Stop and Run in background, Background only Stop, Done neither; a row without the button
     *  keeps its slot empty, so time and tokens line up inside the group. */
    private _row(t: TreeRow, group: GroupKind) {
        const r = t.row;
        const desc = cleanDesc(r.description);
        const { key } = r;
        const state = this._state(r);
        const status = agentStatusText(r, state);
        const { tokens, durationMs } = rowFigures(
            r,
            !r.running && r.toolUseId ? this.totalsOf(r.toolUseId) : null,
        );
        const { toolUseId, taskId } = r;
        const detachable = group === 'running' ? detachTarget(r) : undefined;
        const space = html`<span class="cv-agents-btn-space"></span>`;
        return html`<div
            class="cv-agents-row"
            data-key=${key}
            @click=${() => this._openFromList(key)}
        >
            ${
                r.depth > 0
                    ? html`<span
                          class="cv-agents-indent"
                          style=${`width:${r.depth * 16}px`}
                      ></span>`
                    : nothing
            }
            ${
                t.hasChildren
                    ? html`<button
                          class="cv-icon-btn cv-agents-twisty"
                          type="button"
                          aria-expanded=${t.expanded ? 'true' : 'false'}
                          aria-label=${`Sub-agents of ${desc}`}
                          data-tip=${t.expanded ? 'Collapse' : 'Expand'}
                          @click=${(e: Event) => {
                              e.stopPropagation();
                              this._toggleBranch(key, t.expanded);
                          }}
                      >
                          <span class="cv-icon cv-icon-chevron-right"></span>
                      </button>`
                    : html`<span class="cv-agents-twisty-space"></span>`
            }
            <span class="cv-agents-dot ${state}"></span>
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
                    ${this._time(r, durationMs)}
                </div>
                ${
                    status || tokens
                        ? html`<div class="cv-agents-meta">
                              <span class="cv-agents-now ${state}">${status}</span>
                              ${
                                  tokens
                                      ? html`<span class="cv-agents-tok"
                                            >${formatTokens(tokens)} tokens</span
                                        >`
                                      : nothing
                              }
                          </div>`
                        : nothing
                }
            </div>
            ${
                group !== 'done' && r.running && taskId
                    ? html`<button
                          class="cv-icon-btn cv-agents-row-action cv-agents-stop"
                          type="button"
                          data-tip="Stop"
                          aria-label=${`Stop ${desc}`}
                          @click=${(e: Event) => {
                              e.stopPropagation();
                              this._stop(taskId);
                          }}
                      >
                          <span class="cv-icon cv-icon-stop"></span>
                      </button>`
                    : group === 'done'
                      ? nothing
                      : space
            }
            ${
                detachable
                    ? html`<button
                          class="cv-icon-btn cv-agents-row-action"
                          type="button"
                          data-tip="Run in background"
                          aria-label=${`Run ${desc} in background`}
                          @click=${(e: Event) => {
                              e.stopPropagation();
                              this._detach(detachable);
                          }}
                      >
                          <span class="cv-icon cv-icon-picture-in-picture"></span>
                      </button>`
                    : group === 'running'
                      ? space
                      : nothing
            }
            ${
                // The detail header's rule: no toolUseId, no Agent row in the chat to go to.
                toolUseId
                    ? html`<button
                          class="cv-icon-btn cv-agents-link"
                          type="button"
                          data-tip="Show in chat"
                          aria-label=${`Show ${desc} in chat`}
                          @click=${(e: Event) => {
                              e.stopPropagation();
                              this._showInChat(toolUseId);
                          }}
                      >
                          <span class="cv-icon cv-icon-link"></span>
                      </button>`
                    : html`<span class="cv-agents-btn-space"></span>`
            }
            <button
                class="cv-icon-btn cv-agents-details"
                type="button"
                data-tip="Details"
                aria-label=${`Details of ${desc}`}
                @click=${(e: Event) => {
                    e.stopPropagation();
                    this._openFromList(key);
                }}
            >
                <span class="cv-icon cv-icon-chevron-right"></span>
            </button>
        </div>`;
    }

    private _rootRow() {
        const name = sessionName(this.sessionTitle);
        const open = this._rootOpen;
        const usage = appState.contextUsage;
        const used = appState.sessionTokens;
        const line = statusLine(
            'Main agent',
            appState.currentModel ? modelLabelShort(appState.currentModel) : null,
            usage ? formatTokens(consumedTokens(usage)) : null,
            used ? formatTokens(usedTokens(used)) : null,
        );
        return html`<div class="cv-agents-row cv-agents-root" @click=${() => this._openSession()}>
            <button
                class="cv-icon-btn cv-agents-twisty"
                type="button"
                aria-expanded=${open ? 'true' : 'false'}
                aria-label=${`Agents of ${name}`}
                data-tip=${open ? 'Collapse' : 'Expand'}
                @click=${(e: Event) => {
                    e.stopPropagation();
                    this._rootOpen = !open;
                }}
            >
                <span class="cv-icon cv-icon-chevron-right"></span>
            </button>
            <span class="cv-agents-dot ${appState.isBusy ? 'running' : ''}"></span>
            <div class="cv-agents-main">
                <div class="cv-agents-line">
                    <span class="cv-agents-desc" data-tip=${name}>${name}</span>
                </div>
                <div class="cv-agents-meta">
                    <span class="cv-agents-now" data-tip=${used ? usedTip(used) : nothing}
                        >${line}</span
                    >
                </div>
            </div>
            <button
                class="cv-icon-btn cv-agents-details"
                type="button"
                data-tip="Session details"
                aria-label="Session details"
                @click=${(e: Event) => {
                    e.stopPropagation();
                    this._openSession();
                }}
            >
                <span class="cv-icon cv-icon-chevron-right"></span>
            </button>
        </div>`;
    }

    private _renderList() {
        const total = this.rows.length;
        const shells = this.shellTasks.length + this.doneShells.length;
        const parts = total > 0 ? agentList(this.rows, this._expand) : null;
        // Agents and shells together are "tasks"; agents alone keep their own word.
        const all = total + shells;
        const head =
            shells === 0
                ? `${total} ${total === 1 ? 'agent' : 'agents'}`
                : `${all} ${all === 1 ? 'task' : 'tasks'}`;
        return html`
            ${
                // Also with no agents while a shell runs: Stop all lives in this row.
                all > 0
                    ? html`<div class="cv-agents-total">
                          <span>${head}</span>
                          ${this._stopAllBtn()}
                      </div>`
                    : nothing
            }
            ${this._rootRow()}
            ${
                all === 0
                    ? html`<div class="cv-agents-empty cv-agents-none">No agents yet</div>`
                    : nothing
            }
            ${
                this._rootOpen && parts
                    ? html`<div class="cv-agents-under-root">
                          ${this._liveGroup('running', 'Running', parts.running)}
                          ${this._liveGroup('background', 'Background', parts.background)}
                          ${this._doneGroup(parts.done)}
                      </div>`
                    : nothing
            }
            ${this._shellSection()}
        `;
    }

    /** VS Code's agent map keeps these apart from the agents: under a rule, after everything
     *  else, and only while one runs (the list drops a command when it ends). */
    private _shellSection() {
        const tasks = this.shellTasks;
        const done = this.doneShells;
        if (tasks.length === 0 && done.length === 0) {
            return nothing;
        }
        const open = this._shellDoneOpen;
        return html`<div class="cv-agents-shells">
            ${
                tasks.length > 0
                    ? html`<div class="cv-agents-shells-head">
                          ${tasks.length} background ${tasks.length === 1 ? 'task' : 'tasks'}
                      </div>`
                    : nothing
            }
            ${tasks.map((t) => this._shellRow(t))}
            ${
                done.length > 0
                    ? html`<button
                              class="cv-agents-group-head cv-agents-group-toggle"
                              type="button"
                              aria-expanded=${open ? 'true' : 'false'}
                              @mousedown=${(e: Event) => e.preventDefault()}
                              @click=${() => (this._shellDoneOpen = !open)}
                          >
                              <span class="cv-icon cv-icon-chevron-right"></span>
                              Done · ${done.length}
                          </button>
                          ${open ? done.map((d) => this._doneShellRow(d)) : nothing}`
                    : nothing
            }
        </div>`;
    }

    private _doneShellRow(d: DoneShellRow) {
        const state = shellDot(false, d.status);
        const span = d.startedAt && d.endedAt >= d.startedAt ? d.endedAt - d.startedAt : 0;
        return html`<div
            class="cv-agents-row cv-agents-shell-row"
            data-task=${d.taskId}
            @click=${() => this._openShell(d)}
        >
            <span class="cv-agents-twisty-space"></span>
            <span class="cv-agents-dot ${state}"></span>
            <div class="cv-agents-main">
                <div class="cv-agents-line">
                    <span class="cv-agents-desc" data-tip=${d.label}>${d.label}</span>
                    ${span > 0 ? html`<span class="cv-agents-time">${formatDuration(span)}</span>` : nothing}
                </div>
                <div class="cv-agents-meta">
                    <span class="cv-agents-now">shell · ${d.status}</span>
                </div>
            </div>
            <span class="cv-agents-btn-space"></span>
            <button
                class="cv-icon-btn cv-agents-details"
                type="button"
                data-tip="Details"
                aria-label=${`Details of ${d.label}`}
                @click=${(e: Event) => {
                    e.stopPropagation();
                    this._openShell(d);
                }}
            >
                <span class="cv-icon cv-icon-chevron-right"></span>
            </button>
        </div>`;
    }

    private _shellRow(t: ShellTaskRow) {
        return html`<div
            class="cv-agents-row cv-agents-shell-row"
            data-task=${t.taskId}
            @click=${() => this._openShell(t)}
        >
            <span class="cv-agents-twisty-space"></span>
            <span class="cv-agents-dot running"></span>
            <div class="cv-agents-main">
                <div class="cv-agents-line">
                    <span class="cv-agents-desc" data-tip=${t.label}>${t.label}</span>
                    ${
                        t.startedAt
                            ? html`<cv-elapsed
                                  class="cv-agents-time"
                                  .startedAt=${t.startedAt}
                              ></cv-elapsed>`
                            : nothing
                    }
                </div>
                <div class="cv-agents-meta"><span class="cv-agents-now">shell</span></div>
            </div>
            <button
                class="cv-icon-btn cv-agents-row-action cv-agents-stop"
                type="button"
                data-tip="Stop"
                aria-label=${`Stop ${t.label}`}
                @click=${(e: Event) => {
                    e.stopPropagation();
                    this._stop(t.taskId);
                }}
            >
                <span class="cv-icon cv-icon-stop"></span>
            </button>
            <button
                class="cv-icon-btn cv-agents-details"
                type="button"
                data-tip="Details"
                aria-label=${`Details of ${t.label}`}
                @click=${(e: Event) => {
                    e.stopPropagation();
                    this._openShell(t);
                }}
            >
                <span class="cv-icon cv-icon-chevron-right"></span>
            </button>
        </div>`;
    }

    /** Always open: what is running is what the drawer is for. The empty space stands where
     *  Done's chevron is, so the titles line up. */
    private _liveGroup(kind: GroupKind, title: string, g: AgentGroup) {
        return g.rows.length > 0
            ? html`<div class="cv-agents-group-head">
                      <span class="cv-agents-group-space"></span>${title} · ${g.count}
                  </div>
                  ${g.rows.map((t) => this._row(t, kind))}`
            : nothing;
    }

    /** Closed by default: the finished agents pile up, and the running ones are what matters.
     *  A click does not take focus (no ring after a click in the WebView); Tab still does. */
    private _doneGroup(g: AgentGroup) {
        if (g.rows.length === 0) {
            return nothing;
        }
        const open = this._doneOpen;
        return html`<button
                class="cv-agents-group-head cv-agents-group-toggle"
                type="button"
                aria-expanded=${open ? 'true' : 'false'}
                @mousedown=${(e: Event) => e.preventDefault()}
                @click=${() => (this._doneOpen = !open)}
            >
                <span class="cv-icon cv-icon-chevron-right"></span>
                Done · ${g.count}
            </button>
            ${open ? g.rows.map((t) => this._row(t, 'done')) : nothing}`;
    }

    private _renderSession() {
        const busy = appState.isBusy;
        const usage = appState.contextUsage;
        const { working, finished } = agentCounts(this.rows);
        const total = working + finished;
        const shells = shellCounts(this.shellTasks, this.doneShells);
        const shellTotal = shells.running + shells.finished;
        const background =
            shells.running + this.rows.filter((r) => r.running && r.background).length;
        const head = sessionHead(busy, background);
        const used = appState.sessionTokens;
        const state = statusLine(
            head,
            appState.currentModel ? modelLabelShort(appState.currentModel) : null,
            usage ? formatTokens(consumedTokens(usage)) : null,
            used ? formatTokens(usedTokens(used)) : null,
        );
        return html`<div class="cv-agents-detail-head">
                ${this._iconBtn('chevron-left', 'Back', this._back)}
                <span class="cv-agents-dot ${head === 'Idle' ? '' : 'running'}"></span>
                <nav class="cv-agents-crumbs" aria-label="Agent path">
                    ${this._crumbCurrent(sessionName(this.sessionTitle))}
                </nav>
                ${this._stopAllBtn()}
            </div>
            <div class="cv-agents-session">
                <div class="cv-agents-session-state" data-tip=${used ? usedTip(used) : nothing}>
                    ${state}
                </div>
                <div class="cv-agents-section-head">
                    <span>${total} ${total === 1 ? 'agent' : 'agents'}</span>
                </div>
                <div class="cv-agents-session-count">
                    <span class="cv-agents-dot working"></span>${working} working
                </div>
                <div class="cv-agents-session-count">
                    <span class="cv-agents-dot done"></span>${finished} finished
                </div>
                ${
                    shellTotal > 0
                        ? html`<div class="cv-agents-section-head">
                                  <span
                                      >${shellTotal} ${shellTotal === 1 ? 'shell' : 'shells'}</span
                                  >
                              </div>
                              <div class="cv-agents-session-count">
                                  <span class="cv-agents-dot working"></span>${shells.running}
                                  running
                              </div>
                              <div class="cv-agents-session-count">
                                  <span class="cv-agents-dot done"></span>${shells.finished}
                                  finished
                              </div>`
                        : nothing
                }
            </div>`;
    }

    /** The tail the CLI keeps of the command's output (8 KB), followed while it runs. */
    private _renderShell(v: { taskId: string; label: string }) {
        const running = this._shellRunning(v.taskId);
        const out = this._shellOutput;
        return html`<div class="cv-agents-detail-head">
                ${this._iconBtn('chevron-left', 'Back', this._back)}
                <span
                    class="cv-agents-dot ${shellDot(
                        running,
                        this.doneShells.find((d) => d.taskId === v.taskId)?.status,
                    )}"
                ></span>
                <span class="cv-agents-crumb-current cv-agents-shell-title" data-tip=${v.label}
                    >${v.label}</span
                >
                ${
                    running
                        ? this._iconBtn(
                              'stop',
                              'Stop',
                              () => this._stop(v.taskId),
                              'cv-agents-stop',
                          )
                        : nothing
                }
                ${this._iconBtn('open', 'Open full output', () => openTaskOutput(v.taskId))}
            </div>
            ${
                out?.failed && out.text === null
                    ? html`<div class="cv-agents-empty">Output not available.</div>`
                    : out?.text == null
                      ? html`<div class="cv-agents-empty">Loading…</div>`
                      : html`<pre
                                class="cv-agents-shell-output"
                                tabindex="0"
                                aria-label="Command output"
                            >
${out.text}</pre>
                            ${
                                out.failed
                                    ? html`<div class="cv-agents-empty">Output not available.</div>`
                                    : out.truncated
                                      ? html`<div class="cv-agents-shell-note">
                                            Showing the end of ${formatBytes(out.totalBytes)} of
                                            output.
                                        </div>`
                                      : nothing
                            }`
            }`;
    }

    private _renderDetail(stack: string[]) {
        const key = stack[stack.length - 1];
        const row = this._rowByKey(key);
        const top = this._refOf(key);
        const names = stack.map((k) => cleanDesc(this._refOf(k).description));
        const running = row?.running ?? false;
        const taskId = row?.taskId;
        const toolUseId = top.toolUseId;
        const detachable = detachTarget({ running, background: row?.background, toolUseId });
        const detail = this.detail?.key === key ? this.detail : null;
        return html`<div class="cv-agents-detail-head">
                ${this._iconBtn('chevron-left', 'Back', this._back)}
                <span class="cv-agents-dot ${row ? this._state(row) : ''}"></span>
                ${this._crumbs(names)}
                ${
                    detachable
                        ? this._iconBtn('picture-in-picture', 'Run in background', () =>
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

    override render() {
        return html`<div class="cv-agents-body">
            ${
                this.view.kind === 'detail'
                    ? this._renderDetail(this.view.stack)
                    : this.view.kind === 'shell'
                      ? this._renderShell(this.view)
                      : this.view.kind === 'session'
                        ? this._renderSession()
                        : this._renderList()
            }
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'cv-agents-view': CvAgentsView;
    }
}
