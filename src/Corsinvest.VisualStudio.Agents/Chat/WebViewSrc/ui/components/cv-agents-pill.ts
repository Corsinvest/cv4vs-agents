/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import { LitElement, html, css, nothing } from 'lit';
import { customElement } from 'lit/decorators.js';
import { state as appState } from '../../core/state';
import { StateSubscriptions } from '../../core/state-subscriptions';
import { agentCounts, buildAgentRows, pillState } from '../../core/agents-panel';

/**
 * Composer toolbar pill for the sub-agents of the session, live and past, and its background
 * shell commands. Same button as the
 * model trigger beside it; it only announces the drawer, which cv-app opens on the event.
 */
@customElement('cv-agents-pill')
export class CvAgentsPill extends LitElement {
    static override styles = css`
        :host {
            display: contents;
        }
        .trigger {
            font-size: var(--fontSizeBase200);
            padding-inline: 8px;
            min-width: 0;
        }
        /* Plain text, brighter than the effort tag's grey: a tag of its own would sit inside the
           button's focus and hover box, a box in a box, since the tag is all the button holds. */
        .idle {
            color: var(--colorNeutralForeground2);
        }
        .active {
            color: var(--colorBrandForeground1);
        }
        .dot {
            display: inline-block;
            width: 6px;
            height: 6px;
            margin-inline-end: 6px;
            border-radius: 50%;
            background: currentColor;
            animation: pulse 1.4s ease-in-out infinite;
        }
        /* A side answer nobody has seen yet: still, so it does not read as work going on. */
        .unread {
            display: inline-block;
            width: 6px;
            height: 6px;
            margin-inline-start: 6px;
            border-radius: 50%;
            background: var(--colorBrandForeground1);
        }
        @keyframes pulse {
            50% {
                opacity: 0.3;
            }
        }
        @media (prefers-reduced-motion: reduce) {
            .dot {
                animation: none;
            }
        }
    `;

    private readonly _subs = new StateSubscriptions(this);

    constructor() {
        super();
        this._subs.rerenderOn('pastSubagents', 'subagentTasks', 'shellTaskCount', 'sideQuestion');
    }

    private _onClick = (): void => {
        this.dispatchEvent(
            new CustomEvent('agents-panel-toggle', { bubbles: true, composed: true }),
        );
    };

    override render() {
        const counts = agentCounts(buildAgentRows(appState.subagentTasks, appState.pastSubagents));
        const shells = appState.shellTaskCount;
        const side = appState.sideQuestion;
        // A question still waiting counts: with no agents it is the only way back to its tab.
        const state = pillState(counts, shells, side.thread.length + (side.pending ? 1 : 0));
        if (state.kind === 'hidden') {
            return nothing;
        }
        const { working, finished } = counts;
        const tasks = shells > 0 ? `, ${shells} background ${shells === 1 ? 'task' : 'tasks'}` : '';
        const unread = appState.sideQuestion.unread;
        const news = unread ? ', a side answer to read' : '';
        const onlySide = working + finished + shells === 0;
        const tip = onlySide
            ? `Aside: a side question${news} · Click to open`
            : `${working} ${working === 1 ? 'agent' : 'agents'} working, ${finished} finished${tasks}${news} · Click to open`;
        return html`
            <fluent-button
                class="trigger"
                aria-label=${tip}
                data-tip=${tip}
                appearance="subtle"
                size="small"
                @click=${this._onClick}
            >
                ${
                    state.kind === 'active'
                        ? html`<span class="active"
                              ><span class="dot"></span>${state.count}
                              ${state.count === 1 ? state.noun : `${state.noun}s`}</span
                          >`
                        : html`<span class="idle">${onlySide ? 'Aside' : 'Agents'}</span>`
                }${unread ? html`<span class="unread"></span>` : nothing}
            </fluent-button>
        `;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'cv-agents-pill': CvAgentsPill;
    }
}
