/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import { LitElement, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import Checkmark16Regular from '@fluentui/svg-icons/icons/checkmark_16_regular.svg';
import ChevronDown16Regular from '@fluentui/svg-icons/icons/chevron_down_16_regular.svg';
import ChevronUp16Regular from '@fluentui/svg-icons/icons/chevron_up_16_regular.svg';
import LockClosed16Regular from '@fluentui/svg-icons/icons/lock_closed_16_regular.svg';
import { state as appState } from '../../core/state';
import { StateSubscriptions } from '../../core/state-subscriptions';
import { foldedModels, resolveModelValue } from '../../core/ai-models';
import type { ChatCommand, CommandHost } from '../../core/commands/base';
import {
    EffortCommand,
    FastModeCommand,
    ThinkingCommand,
    UltracodeCommand,
} from '../../core/commands/model-controls';
import type { ModelInfoDto } from '../../core/types';
import './cv-popover-list';

type ToggleCommand = UltracodeCommand | ThinkingCommand | FastModeCommand;

/** The row that folds and unfolds the older models: a row of the list rather than a button, so
 *  the arrows and Enter reach it like any model. */
const MORE_ROW = { more: true } as const;
type Row = ModelInfoDto | typeof MORE_ROW;
import './cv-segmented-slider';
import type { SliderStop } from './cv-segmented-slider';
import type { CvPopoverList } from './cv-popover-list';

/**
 * Model picker shown ABOVE the textarea (like the `/` command menu), opened from the menu's
 * "Switch model…" row. A thin wrapper over cv-popover-list: supplies the models + a renderRow (name +
 * description + a check on the active one, a lock on an unavailable one), marks disabled models
 * non-navigable, folds the older models behind a "More models" row, and re-emits `select-model`. Parent-controlled (cv-prompt): forwards keys via moveSelection()/pickActive().
 */
@customElement('cv-model-list')
export class CvModelList extends LitElement {
    @property({ type: Boolean, reflect: true }) open = false;
    /** The command host (cv-prompt), which the effort slider applies its level through. */
    @property({ attribute: false }) host!: CommandHost;

    // The same command the `/` menu's Effort row uses: its stops, label and setter follow the
    // current model's levels, so the two can't disagree.
    private readonly _effort = new EffortCommand();
    // In the `/` menu's order (its `order` field).
    private readonly _toggles: ToggleCommand[] = [
        new UltracodeCommand(),
        new ThinkingCommand(),
        new FastModeCommand(),
    ];

    // `default` is listed even when another entry resolves to the same model: it follows the
    // CLI's recommendation when that changes, a named entry stays put.
    @state() private _models = appState.models;
    @state() private _current = appState.currentModel;
    // Decided when the list opens (and when the catalogue arrives), not on every render: a fold
    // that followed the current model would move rows under the pointer when it changes.
    @state() private _folded = new Set<string>();
    @state() private _unfolded = false;

    private readonly _subs = new StateSubscriptions(this);

    @query('cv-popover-list') private _list?: CvPopoverList;

    override createRenderRoot() {
        // Light DOM: this wrapper has no styles of its own; cv-popover-list owns the shadow + CSS.
        return this;
    }

    constructor() {
        super();
        this._subs.on('models', (v) => {
            this._models = v;
            this._refold();
        });
        this._subs.on('currentModel', (v) => {
            this._current = v;
        });
    }

    override willUpdate(changed: Map<string, unknown>): void {
        if (changed.has('open') && this.open) {
            this._current = appState.currentModel;
            this._models = appState.models;
            this._refold();
        }
    }

    override updated(changed: Map<string, unknown>): void {
        if (changed.has('open') && this.open) {
            const active = resolveModelValue(this._current);
            const idx = this._navRows().findIndex((r) => 'value' in r && r.value === active);
            this._list?.setActive(idx >= 0 ? idx : 0);
        }
    }

    private _refold(): void {
        this._folded = foldedModels(this._models, [resolveModelValue(this._current)]);
        this._unfolded = false;
    }

    /** What the list shows: the models in view, then "More models", then, once unfolded, the
     *  folded ones below it. */
    private _rows(): Row[] {
        if (this._folded.size === 0) {
            return this._models;
        }
        const shown = this._models.filter((m) => !this._folded.has(m.value));
        const folded = this._models.filter((m) => this._folded.has(m.value));
        return [...shown, MORE_ROW, ...(this._unfolded ? folded : [])];
    }

    private _navRows(): Row[] {
        return this._rows().filter((r) => !('value' in r) || !r.disabled);
    }

    private async _toggleMore(): Promise<void> {
        this._unfolded = !this._unfolded;
        // The list puts its cursor back on the first row when its rows change: keep it on the
        // row that was picked, so Enter folds again and the arrow goes on into the models.
        await this.updateComplete;
        await this._list?.updateComplete;
        this._list?.setActive(this._navRows().indexOf(MORE_ROW));
    }

    // Parent (cv-prompt) drives navigation through these.
    moveSelection(delta: number): void {
        this._list?.moveSelection(delta);
    }
    movePage(dir: number): void {
        this._list?.movePage(dir);
    }
    pickActive(): void {
        this._list?.pickActive();
    }

    private _pick(m: Row): void {
        if (!('value' in m)) {
            void this._toggleMore();
            return;
        }
        if (m.disabled) {
            return;
        }
        this.dispatchEvent(
            new CustomEvent<{ value: string }>('select-model', {
                detail: { value: m.value },
                bubbles: true,
                composed: true,
            }),
        );
    }

    private _renderLabel(cmd: ChatCommand) {
        return html`<span class="footer-label" data-tip=${cmd.description ?? ''}>
            ${cmd.icon ? html`<span class="row-icon">${unsafeHTML(cmd.icon)}</span>` : nothing}
            <span>${cmd.label}</span>
        </span>`;
    }

    /** Effort for the current model, below the list; absent when the model has none (Haiku). */
    private _renderEffort() {
        if (!this._effort.isEnabled()) {
            return nothing;
        }
        const ctrl = this._effort.trailingControl;
        if (ctrl.kind !== 'slider') {
            return nothing;
        }
        return html`<div class="footer-row">
            ${this._renderLabel(this._effort)}
            <span class="dots-wrap">
                <span class="dots-val">${ctrl.label}</span>
                <cv-segmented-slider
                    .stops=${ctrl.stops}
                    .activeValue=${ctrl.value}
                    @change=${(e: CustomEvent<SliderStop<number>>) => {
                        ctrl.onSet(this.host, e.detail.value);
                        this.requestUpdate();
                    }}
                ></cv-segmented-slider>
            </span>
        </div>`;
    }

    private _renderToggle(cmd: ToggleCommand) {
        return html`<div class="footer-row">
            ${this._renderLabel(cmd)}
            <fluent-switch
                class="toggle"
                aria-label=${cmd.label}
                ?checked=${cmd.checked}
                @change=${() => {
                    cmd.run(this.host);
                    this.requestUpdate();
                }}
            ></fluent-switch>
        </div>`;
    }

    /** Undefined when no row applies to the model: the list then draws no empty band. */
    private _renderFooter() {
        const toggles = this._toggles.filter((c) => c.isEnabled());
        return this._effort.isEnabled() || toggles.length > 0
            ? html`<div class="footer-rows">
                  ${this._renderEffort()}${toggles.map((c) => this._renderToggle(c))}
              </div>`
            : undefined;
    }

    private _renderModel(m: ModelInfoDto, active: string) {
        const mark =
            !m.disabled && m.value === active
                ? Checkmark16Regular
                : m.disabled
                  ? LockClosed16Regular
                  : undefined;
        return html`
            <span class="row-text">
                <span class="row-label">${m.displayName}</span>
                <span class="row-desc">${m.description}</span>
            </span>
            ${mark ? html`<span class="row-check">${unsafeHTML(mark)}</span>` : nothing}
        `;
    }

    private _renderMore() {
        return html`
            <span
                class="row-label"
                aria-label=${`More models, ${this._unfolded ? 'expanded' : 'collapsed'}`}
                >More models</span
            >
            <span class="row-check"
                >${unsafeHTML(this._unfolded ? ChevronUp16Regular : ChevronDown16Regular)}</span
            >
        `;
    }

    override render() {
        if (!this.open) {
            return html``;
        }
        const active = resolveModelValue(this._current);
        return html`
            <cv-popover-list
                .items=${this._rows()}
                .isNavigable=${(r: Row) => !('value' in r) || !r.disabled}
                .header=${html`<span>Select a model</span>`}
                .footer=${this._renderFooter()}
                emptyText="No models"
                .renderRow=${(r: Row) =>
                    'value' in r ? this._renderModel(r, active) : this._renderMore()}
                @select=${(e: CustomEvent<{ item: Row }>) => this._pick(e.detail.item)}
            ></cv-popover-list>
        `;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'cv-model-list': CvModelList;
    }
}
