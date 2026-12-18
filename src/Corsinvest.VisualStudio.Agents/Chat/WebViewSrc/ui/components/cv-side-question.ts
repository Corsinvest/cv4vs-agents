/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import ChevronDown16Regular from '@fluentui/svg-icons/icons/chevron_down_16_regular.svg';
import './cv-message';
import './cv-spinner';
import { EMPTY_SIDE, type SideItem, type SideQuestionState } from '../../core/side-question';
import { state as appState } from '../../core/state';
import { StateSubscriptions } from '../../core/state-subscriptions';

/**
 * The Side question tab of the drawer: the questions asked with /btw and their answers, and a
 * text-only composer. Holds no state: cv-app owns it in appState.sideQuestion, so the pill can
 * mark an answer nobody has seen and the reply-text menu can fill the draft with the tab closed.
 * Light DOM, so cv-message keeps the chat's own sheets.
 */
@customElement('cv-side-question')
export class CvSideQuestion extends LitElement {
    @property({ attribute: false }) state: SideQuestionState = EMPTY_SIDE;
    @property({ type: Boolean }) ctrlEnterToSend = false;

    @query('.cv-side-thread') private _thread!: HTMLElement | null;
    @query('.cv-side-input') private _input!: HTMLTextAreaElement | null;
    /** The jump button, with the chat's own hysteresis: shown after 300px up, hidden within 120. */
    @state() private _showJump = false;
    /** Something landed below while the reader was scrolled up. */
    @state() private _unseen = false;
    /** At the bottom before this update: only then does new content pull the list down. */
    private _follow = true;
    private readonly _subs = new StateSubscriptions(this);

    constructor() {
        super();
        this._subs.rerenderOn('sideQuestionDraft');
    }

    override createRenderRoot() {
        return this;
    }

    /** Called when the tab is opened: the list was hidden, with nothing to measure, until now. */
    focusInput(): void {
        void this.updateComplete.then(() => {
            this._toBottom();
            const ta = this._input;
            if (ta) {
                ta.focus();
                ta.setSelectionRange(ta.value.length, ta.value.length);
            }
        });
    }

    private _distance(): number {
        const el = this._thread;
        return el ? el.scrollHeight - el.scrollTop - el.clientHeight : 0;
    }

    /** After the frame: the answer's markdown is laid out once cv-message has rendered it. */
    private _toBottom(): void {
        requestAnimationFrame(() => {
            const el = this._thread;
            if (el) {
                el.scrollTop = el.scrollHeight;
            }
            this._showJump = false;
            this._unseen = false;
        });
    }

    private _onScroll = (): void => {
        const el = this._thread;
        // A hidden tab measures 0: nothing it reports means anything.
        if (!el || el.clientHeight === 0) {
            return;
        }
        const d = this._distance();
        if (!this._showJump && d > 300) {
            this._showJump = true;
        } else if (this._showJump && d < 120) {
            this._showJump = false;
            this._unseen = false;
        }
    };

    protected override willUpdate(changed: PropertyValues<this>): void {
        if (changed.has('state')) {
            this._follow =
                !this._thread || this._thread.clientHeight === 0 || this._distance() <= 80;
        }
    }

    protected override updated(changed: PropertyValues<this>): void {
        const before = changed.get('state') as SideQuestionState | undefined;
        if (
            !before ||
            (before.thread.length === this.state.thread.length &&
                before.pending === this.state.pending)
        ) {
            return;
        }
        // A question the user has just asked always shows; an answer only pulls a reader who was
        // already at the bottom, as in the chat.
        const asked = !!this.state.pending && before.pending !== this.state.pending;
        if (asked || this._follow) {
            this._toBottom();
        } else {
            this._unseen = true;
        }
    }

    private _emit(name: string, detail?: unknown): void {
        this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
    }

    private _send = (): void => {
        const question = this._input?.value.trim() ?? '';
        if (question) {
            this._emit('side-send', { question });
        }
    };

    private _onInput = (e: Event): void => {
        appState.sideQuestionDraft = (e.target as HTMLTextAreaElement).value;
    };

    private _onKeyDown = (e: KeyboardEvent): void => {
        if (e.key !== 'Enter' || e.isComposing) {
            return;
        }
        const ctrlOrMeta = e.ctrlKey || e.metaKey;
        const send = this.ctrlEnterToSend ? ctrlOrMeta : !e.shiftKey && !ctrlOrMeta;
        if (send) {
            e.preventDefault();
            if (!e.repeat) {
                this._send();
            }
        }
    };

    private _answer(i: SideItem) {
        const failed = i.kind !== 'answer';
        const text =
            i.kind === 'answer'
                ? (i.response ?? '')
                : i.kind === 'cancelled'
                  ? 'Cancelled.'
                  : `Couldn't get an answer: ${i.error ?? 'unknown error'}`;
        return html`<cv-message
                msg-role="assistant"
                .text=${text}
                .timestamp=${i.at}
                .isError=${failed}
            ></cv-message>
            ${
                i.fallbackNotice
                    ? html`<div class="cv-side-notice">${i.fallbackNotice}</div>`
                    : nothing
            }`;
    }

    override render() {
        const { thread, pending } = this.state;
        const draft = appState.sideQuestionDraft;
        const empty = thread.length === 0 && !pending;
        return html`<div class="cv-side-thread" aria-live="polite" @scroll=${this._onScroll}>
                ${
                    empty
                        ? html`<div class="cv-side-empty">
                              Ask a quick side question without interrupting Claude.
                          </div>`
                        : nothing
                }
                ${repeat(
                    thread,
                    (i) => i.id,
                    (i) =>
                        html`<cv-message msg-role="user" .text=${i.question}></cv-message>
                            ${this._answer(i)}`,
                )}
                ${
                    pending
                        ? html`<cv-message msg-role="user" .text=${pending.question}></cv-message>
                              <cv-spinner
                                  class="cv-side-pending"
                                  status="answering"
                                  no-tokens
                              ></cv-spinner>`
                        : nothing
                }
                <fluent-button
                    class="cv-side-jump"
                    shape="circular"
                    size="small"
                    icon-only
                    data-tip="Jump to the latest"
                    aria-label="Jump to the latest"
                    ?hidden=${!this._showJump}
                    ?data-unseen=${this._unseen}
                    @click=${(): void => this._toBottom()}
                >
                    ${unsafeHTML(ChevronDown16Regular)}
                </fluent-button>
            </div>
            <div class="cv-side-composer">
                <textarea
                    class="cv-side-input"
                    rows="2"
                    placeholder="Ask a side question"
                    aria-label="Ask a side question"
                    .value=${draft}
                    @input=${this._onInput}
                    @keydown=${this._onKeyDown}
                ></textarea>
                <button
                    class="cv-icon-btn"
                    type="button"
                    data-tip="Send side question"
                    aria-label="Send side question"
                    ?disabled=${!draft.trim()}
                    @click=${this._send}
                >
                    <span class="cv-icon cv-icon-send"></span>
                </button>
            </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'cv-side-question': CvSideQuestion;
    }
}
