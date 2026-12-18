/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, query } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import './cv-message';
import { EMPTY_SIDE, type SideItem, type SideQuestionState } from '../../core/side-question';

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

    override createRenderRoot() {
        return this;
    }

    focusInput(): void {
        void this.updateComplete.then(() => {
            const ta = this._input;
            if (ta) {
                ta.focus();
                ta.setSelectionRange(ta.value.length, ta.value.length);
            }
        });
    }

    protected override updated(changed: PropertyValues<this>): void {
        const before = changed.get('state') as SideQuestionState | undefined;
        if (
            this._thread &&
            before &&
            (before.thread.length !== this.state.thread.length ||
                before.pending !== this.state.pending)
        ) {
            this._thread.scrollTop = this._thread.scrollHeight;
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
        this._emit('side-draft', { text: (e.target as HTMLTextAreaElement).value });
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
        const { thread, pending, draft } = this.state;
        const empty = thread.length === 0 && !pending;
        return html`<div class="cv-side-thread" aria-live="polite">
                ${
                    empty
                        ? html`<div class="cv-agents-empty">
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
                              <div class="cv-side-pending">Answering…</div>`
                        : nothing
                }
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
