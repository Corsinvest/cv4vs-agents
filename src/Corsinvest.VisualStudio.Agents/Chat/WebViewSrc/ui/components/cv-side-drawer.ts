/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';

/** One tab of the drawer. Every tab's content stays rendered, the inactive ones hidden: a view
 *  keeps its own state (an open agent detail, a scroll position) while another tab is shown. */
export interface DrawerTab {
    id: string;
    label: string;
    /** Something new the user has not seen yet. */
    dot?: boolean;
    content: unknown;
    /** Buttons for the head, beside Close, while this tab is active. */
    actions?: unknown;
    /** No tab button, but the content stays rendered (hidden), keeping its own state. */
    hidden?: boolean;
}

const WIDTH_KEY = 'cv.agentsPanel.width';
const MIN_WIDTH = 240;
const MAX_FRACTION = 0.7;
const DEFAULT_WIDTH = 360;
/** Below this the conversation is too narrow to share the row, so the drawer covers it. */
const MIN_CHAT_WIDTH = 360;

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

const tabDomId = (id: string): string => `cv-drawer-tab-${id}`;

/**
 * Right-side drawer of the chat: width, resize, overlay and close, and a tab per view. It knows
 * nothing of what the tabs show. Light DOM like cv-app: the views inside use the chat's global
 * sheets (cv-tool-row, cv-message, .cv-icon-btn), which a shadow root would cut off.
 */
@customElement('cv-side-drawer')
export class CvSideDrawer extends LitElement {
    @property({ type: Boolean }) open = false;
    @property({ attribute: false }) tabs: readonly DrawerTab[] = [];
    @property() active = '';
    /** Reflected for agents-panel.css: the drawer leaves the flow and covers the chat. */
    @property({ type: Boolean, reflect: true }) overlay = false;

    @state() private _width = readWidth();
    @query('fluent-drawer') private _drawer!: DrawerElement | null;

    private _shown = false;
    private _resizeObs: ResizeObserver | null = null;
    private _dragStartX = 0;
    private _dragStartWidth = 0;
    /** The last input was a key: only then may the resizer hold focus. */
    private _keyboardNav = false;
    private _onAnyKey = (): void => {
        this._keyboardNav = true;
    };
    private _onAnyPointer = (): void => {
        this._keyboardNav = false;
    };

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
        window.addEventListener('keydown', this._onAnyKey, true);
        window.addEventListener('pointerdown', this._onAnyPointer, true);
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        this._resizeObs?.disconnect();
        this._resizeObs = null;
        window.removeEventListener('keydown', this._onAnyKey, true);
        window.removeEventListener('pointerdown', this._onAnyPointer, true);
    }

    /** The resizer is the drawer's first focusable element, so focus the user did not move there
     *  (the dialog's own focusing, a focused button going away) can land on it, and a script
     *  focus after a key counts as :focus-visible: a lit bar after a click. Only Tab keeps it. */
    private _onResizerFocus = (e: FocusEvent): void => {
        if (!this._keyboardNav) {
            (e.currentTarget as HTMLElement).blur();
        }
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
        this.dispatchEvent(new CustomEvent('drawer-close', { bubbles: true, composed: true }));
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
        handle.classList.add('dragging');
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
        handle.classList.remove('dragging');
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
        const domId = (e.target as HTMLElement & { activetab?: HTMLElement }).activetab?.id;
        const tab = this.tabs.find((t) => tabDomId(t.id) === domId);
        if (tab && tab.id !== this.active) {
            this.dispatchEvent(
                new CustomEvent<{ id: string }>('drawer-tab-change', {
                    detail: { id: tab.id },
                    bubbles: true,
                    composed: true,
                }),
            );
        }
    };

    override render() {
        const shown = this.tabs.filter((t) => !t.hidden);
        const current = shown.find((t) => t.id === this.active) ?? shown[0];
        return html`<fluent-drawer
            type="inline"
            position="end"
            aria-label=${current?.label ?? 'Side panel'}
            style=${`--drawer-width:${this._width}px`}
            @toggle=${this._onDrawerToggle}
        >
            <div class="cv-drawer-shell">
                <div
                    class="cv-drawer-resizer"
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Resize the side panel"
                    tabindex="0"
                    @pointerdown=${this._onResizeDown}
                    @keydown=${this._onResizeKey}
                    @focus=${this._onResizerFocus}
                ></div>
                <div class="cv-drawer-head">
                    <fluent-tablist
                        class="cv-drawer-tabs"
                        size="small"
                        activeid=${current ? tabDomId(current.id) : nothing}
                        @change=${this._onTabChange}
                    >
                        ${repeat(
                            shown,
                            (t) => t.id,
                            (t) =>
                                html`<fluent-tab id=${tabDomId(t.id)}
                                    >${t.label}${
                                        t.dot
                                            ? html`<span
                                                      class="cv-drawer-dot"
                                                      aria-hidden="true"
                                                  ></span
                                                  ><span class="cv-drawer-sr">, new</span>`
                                            : nothing
                                    }</fluent-tab
                                >`,
                        )}
                    </fluent-tablist>
                    ${current?.actions ?? nothing}
                    <button
                        class="cv-icon-btn"
                        type="button"
                        data-tip="Close"
                        aria-label="Close"
                        @click=${this._close}
                    >
                        <span class="cv-icon cv-icon-dismiss"></span>
                    </button>
                </div>
                ${repeat(
                    this.tabs,
                    (t) => t.id,
                    (t) =>
                        html`<div class="cv-drawer-pane" ?hidden=${t !== current}>
                            ${t.content}
                        </div>`,
                )}
            </div>
        </fluent-drawer>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'cv-side-drawer': CvSideDrawer;
    }
}
