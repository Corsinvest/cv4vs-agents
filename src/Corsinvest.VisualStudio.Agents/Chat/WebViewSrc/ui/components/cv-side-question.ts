/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import ChevronDown16Regular from '@fluentui/svg-icons/icons/chevron_down_16_regular.svg';
import Send16Filled from '@fluentui/svg-icons/icons/send_16_filled.svg';
import Stop16Filled from '@fluentui/svg-icons/icons/stop_16_filled.svg';
import { renderActionsRow } from '../helpers/actions-row';
import './cv-message';
import './cv-spinner';
import {
    EMPTY_SIDE,
    recallStep,
    sideDurationMs,
    type SideItem,
    type SideQuestionState,
} from '../../core/side-question';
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
            this._recallIdx = -1;
            this._emit('side-send', { question });
        }
    };

    // ↑/↓ recall: -1 is the draft, which _recallDraft keeps while an older question is shown.
    private _recallIdx = -1;
    private _recallDraft = '';

    private _onInput = (e: Event): void => {
        this._recallIdx = -1;
        appState.sideQuestionDraft = (e.target as HTMLTextAreaElement).value;
    };

    /** Same rule as the composer: the key goes to the history only when the caret did not move,
     *  that is from the first line (↑) or the last one (↓), so a multi-line draft still navigates. */
    private _recallOnArrow(dir: -1 | 1): void {
        const ta = this._input;
        if (!ta || ta.selectionStart !== ta.selectionEnd) {
            return;
        }
        const before = ta.selectionStart;
        // A macrotask, to read the caret after the key's default action has moved it.
        setTimeout(() => {
            if (ta.selectionStart !== before) {
                return;
            }
            const questions = this.state.thread.map((i) => i.question);
            const next = recallStep(questions.length, this._recallIdx, dir);
            if (next === null) {
                return;
            }
            if (this._recallIdx === -1) {
                this._recallDraft = ta.value;
            }
            this._recallIdx = next;
            const text = next === -1 ? this._recallDraft : questions[next];
            appState.sideQuestionDraft = text;
            ta.value = text;
            const caret = dir === -1 ? 0 : text.length;
            ta.setSelectionRange(caret, caret);
        }, 0);
    }

    private _stop = (): void => {
        this.dispatchEvent(new CustomEvent('side-stop', { bubbles: true, composed: true }));
    };

    private _onKeyDown = (e: KeyboardEvent): void => {
        // Esc stops the question still waiting, as in the main composer; otherwise it is the
        // drawer's to close.
        if (e.key === 'Escape' && this.state.pending) {
            e.preventDefault();
            e.stopPropagation();
            this._stop();
            return;
        }
        if (
            (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
            !e.shiftKey &&
            !e.ctrlKey &&
            !e.altKey &&
            !e.metaKey
        ) {
            this._recallOnArrow(e.key === 'ArrowUp' ? -1 : 1);
            return;
        }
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
        // Same row as an answer in the chat (copy, read aloud, time, how long it took), revealed by
        // the .cv-response container. Duration always: a side answer has no cost or tokens to
        // gate behind the Options switch, and how long it took is what the user wants to know.
        const ms = sideDurationMs(i);
        return html`<div class="cv-response">
            <cv-message msg-role="assistant" .text=${text} .isError=${failed}></cv-message>
            ${
                i.fallbackNotice
                    ? html`<div class="cv-side-notice">${i.fallbackNotice}</div>`
                    : nothing
            }
            ${
                failed
                    ? nothing
                    : renderActionsRow(
                          text,
                          i.at,
                          '',
                          true,
                          ms > 0 ? { costUsd: 0, durationMs: ms, usage: null } : null,
                      )
            }
        </div>`;
    }

    override render() {
        const { thread, pending } = this.state;
        const draft = appState.sideQuestionDraft;
        const empty = thread.length === 0 && !pending;
        const busy = !!pending;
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
                        html`<cv-message
                                msg-role="user"
                                .text=${i.question}
                                .timestamp=${i.askedAt ?? 0}
                            ></cv-message>
                            ${this._answer(i)}`,
                )}
                ${
                    pending
                        ? html`<cv-message
                                  msg-role="user"
                                  .text=${pending.question}
                                  .timestamp=${pending.askedAt}
                              ></cv-message>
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
            <div class="cv-side-composer" data-tip-above>
                <textarea
                    class="cv-side-input"
                    rows="2"
                    placeholder="Ask a side question"
                    aria-label="Ask a side question"
                    .value=${draft}
                    @input=${this._onInput}
                    @keydown=${this._onKeyDown}
                ></textarea>
                <fluent-button
                    class="cv-side-send ${busy ? 'is-busy' : ''}"
                    aria-label=${busy ? 'Stop' : 'Send side question'}
                    data-tip=${busy ? 'Stop: Esc' : `Send: ${this.ctrlEnterToSend ? 'Ctrl+Enter' : 'Enter'}`}
                    appearance="primary"
                    shape="rounded"
                    size="small"
                    icon-only
                    ?disabled=${!busy && !draft.trim()}
                    @click=${busy ? this._stop : this._send}
                >
                    ${unsafeHTML(busy ? Stop16Filled : Send16Filled)}
                </fluent-button>
            </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'cv-side-question': CvSideQuestion;
    }
}
