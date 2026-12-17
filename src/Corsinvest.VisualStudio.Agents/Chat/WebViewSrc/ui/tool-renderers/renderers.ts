/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
// One class per tool. Each overrides only what differs: row() picks a layout,
// header()/body() supply content. Adding a tool is a single class here,
// registered in index.ts. No name-switching anywhere else.

import { html, nothing, type TemplateResult } from 'lit';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import Open16Regular from '@fluentui/svg-icons/icons/open_16_regular.svg';
import { renderMarkdown } from '../../core/markdown';
import { langForFile } from '../../core/lang';
import { hasPlanToOpen } from '../../core/plan';
import { fileName } from '../../core/path';
import { displayPathUi } from '../paths';
import { truncate } from '../helpers/format';
import { ToolRenderer, type ClipMode } from './base';
import { state as appState } from '../../core/state';
import { formatDuration, formatTokens } from '../helpers/format';
import { bridge } from '../../core/bridge';
import { Msg } from '../../core/bridge-messages';
import { detachTarget, isTaskRunning } from '../../core/agents-panel';
import type { AskQuestion, SubagentDetachNotification } from '../../core/types';

interface TodoItem {
    content?: string;
    status?: 'pending' | 'in_progress' | 'completed' | string;
}

export class ReadRenderer extends ToolRenderer {
    readonly name = 'Read';
    override row(): TemplateResult {
        return this.rowHeaderOnly();
    }
    override header(): TemplateResult {
        const i = this.host.input;
        const fp = String(i.file_path ?? '');
        const offset = i.offset != null ? Number(i.offset) : null;
        const limit = i.limit != null ? Number(i.limit) : null;
        const range =
            offset != null && limit != null
                ? ` (lines ${offset + 1}-${offset + limit})`
                : offset != null
                  ? ` (from line ${offset + 1})`
                  : '';
        const start = offset != null ? offset + 1 : 0;
        const end = start > 0 && limit != null && limit > 0 ? start + limit - 1 : start;
        const link = this.fileLink(fp, html`${displayPathUi(fp)}${range}`, start, end);
        return html`${this.nameSpan('Read')}${this.detailSpan(link)}`;
    }
}

export class EditRenderer extends ToolRenderer {
    readonly name: string = 'Edit';
    override label(): string {
        return 'Edit';
    }
    override row(): TemplateResult {
        return this.rowDiff();
    }
    override header(): TemplateResult {
        const fp = String(this.host.input.file_path ?? '');
        const oldS = String(this.host.input.old_string ?? '');
        const newS = String(this.host.input.new_string ?? '');
        // Counts trail the path inside the link's own span so they follow its last line when a
        // long path wraps, instead of sitting on a line of their own below the row.
        const link = this.editFileLink(
            fp,
            html`${displayPathUi(fp)} ${this.diffSummary(oldS, newS)}`,
        );
        return html`${this.nameSpan(this.label())}${this.detailSpan(link)}`;
    }
}

/** Write creates a file, so there is no "before" to diff against: rendered as the plain content,
 *  not as a diff where every line is an addition. Deliberately NOT extending EditRenderer: it
 *  would bring rowDiff(), which has nothing to compare here.
 *  Same split VS Code makes (Edit → diff component, Write → the content). */
export class WriteRenderer extends ToolRenderer {
    readonly name = 'Write';
    override label(): string {
        return 'Write';
    }
    override header(): TemplateResult {
        const fp = String(this.host.input.file_path ?? '');
        const content = this.inputText();
        // Size in the header, like Read's line range: tells a 5-line file from a 500-line one
        // without expanding the row.
        const lines = content ? ` (${content.split('\n').length} lines)` : '';
        return html`${this.nameSpan('Write')}${this.detailSpan(
            this.editFileLink(fp, html`${displayPathUi(fp)}${lines}`),
        )}`;
    }
    /** The file's content, not the raw input JSON the base class would print. */
    override inputText(): string {
        return String(this.host.input.content ?? '');
    }
    /** No IN label: there is no in/out pair to tell apart, the body IS the file. And on success
     *  the result only repeats the path already in the header ("File created successfully at: …"),
     *  so it is dropped too: an error still gets its row, being the one thing the header can't say.
     *  The body is a file, so it is highlighted as one, by its own extension. */
    override body(): TemplateResult | null {
        return this.ioGrid(this.inputText(), {
            showOut: this.host.status === 'error',
            inLabel: '',
            highlightInputAs: this.highlightInputAs(),
        });
    }
    override highlightInputAs(): string {
        // An extensionless name IS its own language when the map knows it: Dockerfile, Makefile.
        return langForFile(String(this.host.input.file_path ?? ''));
    }
}

export class MultiEditRenderer extends EditRenderer {
    override readonly name = 'MultiEdit';
}

export class NotebookEditRenderer extends ToolRenderer {
    readonly name = 'NotebookEdit';
    override header(): TemplateResult {
        const fp = String(this.host.input.notebook_path ?? this.host.input.file_path ?? '');
        return html`${this.nameSpan('NotebookEdit')}${this.detailSpan(
            this.fileLink(fp, html`${fileName(fp)}`),
        )}`;
    }
    override inputText(): string {
        return String(this.host.input.new_source ?? '');
    }
}

export class GrepRenderer extends ToolRenderer {
    readonly name = 'Grep';
    override row(): TemplateResult {
        return this.rowCount('matches', 'No matches');
    }
    override header(): TemplateResult {
        const i = this.host.input;
        const pat = String(i.pattern ?? i.query ?? '');
        const extras: string[] = [];
        // Shorten the search path relative to the workdir, exactly like Edit/Read.
        if (i.path) {
            extras.push(`in ${displayPathUi(String(i.path))}`);
        }
        if (i.glob) {
            extras.push(`glob: ${String(i.glob)}`);
        }
        if (i.type) {
            extras.push(`type: ${String(i.type)}`);
        }
        const text = (pat ? `"${pat}"` : '') + (extras.length ? ` (${extras.join(', ')})` : '');
        return html`${this.nameSpan('Grep')}${this.detailSpan(text)}`;
    }
}

export class GlobRenderer extends ToolRenderer {
    readonly name = 'Glob';
    override row(): TemplateResult {
        return this.rowCount('files', 'No files');
    }
    override header(): TemplateResult {
        const pat = String(this.host.input.pattern ?? '');
        return html`${this.nameSpan('Glob')}${this.detailSpan(pat ? `pattern: "${pat}"` : '')}`;
    }
}

export class WebSearchRenderer extends ToolRenderer {
    readonly name = 'WebSearch';
    override row(): TemplateResult {
        return this.rowCount('results', 'No results');
    }
    override header(): TemplateResult {
        const q = String(this.host.input.query ?? '');
        const detail = q
            ? this.urlLink(
                  `https://www.google.com/search?q=${encodeURIComponent(q)}`,
                  truncate(q, 80),
              )
            : '';
        return html`${this.nameSpan('Web Search')}${this.detailSpan(detail)}`;
    }
}

export class ShellRenderer extends ToolRenderer {
    readonly name: string = 'Bash';
    constructor(host: ConstructorParameters<typeof ToolRenderer>[0]) {
        super(host);
        this.host.clipsOutput = true;
    }
    /** A command is code, and the thing that gets re-read most: pipes, redirections, quoting.
     *  Both shells are hljs natives, so the language is what tells the two renderers apart. */
    override highlightInputAs(): string {
        return 'bash';
    }
    /** The command is never clipped, unlike the output it produces: half a pipeline says nothing,
     *  where the first lines of a log still do. Cheap in practice: half the commands are one line. */
    protected override clipsInput(): ClipMode {
        return 'never';
    }
    override header(): TemplateResult {
        const i = this.host.input;
        const cmd = String(i.command ?? i.script ?? i.code ?? '');
        const desc = String(i.description ?? '');
        return html`${this.nameSpan(this.host.name)}${this.detailSpan(desc || truncate(cmd, 60))}`;
    }
    override inputText(): string {
        const i = this.host.input;
        return String(i.command ?? i.script ?? i.code ?? '');
    }
}

export class PowerShellRenderer extends ShellRenderer {
    override readonly name = 'PowerShell';
    override highlightInputAs(): string {
        return 'powershell';
    }
}

export class WebFetchRenderer extends ToolRenderer {
    readonly name = 'WebFetch';
    override header(): TemplateResult {
        const url = String(this.host.input.url ?? '');
        const text = truncate(url, 80);
        const detail = /^https?:\/\//.test(url) ? this.urlLink(url, text) : text;
        return html`${this.nameSpan('Web Fetch')}${this.detailSpan(detail)}`;
    }
    override inputText(): string {
        return String(this.host.input.prompt ?? '');
    }
}

export class AgentRenderer extends ToolRenderer {
    readonly name = 'Agent';
    /** The active sub-agent task backing this row, if it's still running. */
    private _activeTask() {
        return appState.subagentTasks.find((t) => t.toolUseId === this.host.toolUseId);
    }
    // The Agent tool_result is just launch metadata and arrives immediately, so the
    // row would flip to "done" at once. Keep it running while its sub-agent task is
    // live, so the dot keeps spinning for the whole run.
    override isRunning(): boolean {
        return this.host.status === 'pending' || this._activeTask() != null;
    }
    /** One line, never expanded: the steps, the prompt and the report are read in the agents
     *  drawer, which a click on the row opens on this agent. */
    override row(): TemplateResult {
        return this.chrome({
            body: null,
            open: false,
            onClick: () => this.host.openAgent(),
            chevron: false,
        });
    }
    override header(): TemplateResult {
        const desc = truncate(String(this.host.input.description ?? ''), 80);
        // Elapsed time while the sub-agent runs (the dot handles the spinner). cv-elapsed owns the
        // 1s tick: a renderer is rebuilt per render and could not hold a timer.
        const active = this._activeTask();
        // Running: our own clock. Finished: the CLI's totals, which are the authoritative figures
        // (they measure the run, not when the WebView noticed it) and survive into history. An
        // interrupted run reports neither, so it keeps no badge at all.
        const done = this.host.agentTotals;
        const badge = active
            ? html`<cv-elapsed .startedAt=${active.startedAt ?? 0}></cv-elapsed>`
            : done
              ? html`<span class="cv-agent-time cv-agent-totals"
                    ><span class="v">${formatDuration(done.durationMs)}</span> ·
                    <span class="v">${formatTokens(done.tokens)}</span> tok ·
                    <span class="v">${done.toolUses}</span>
                    ${done.toolUses === 1 ? 'tool' : 'tools'}</span
                >`
              : nothing;
        // While it runs, what it is doing now (task_progress) beats the name of its last tool.
        const last = active
            ? active.activity ||
              active.recentTools[active.recentTools.length - 1] ||
              this.host.lastChildTool
            : this.host.lastChildTool;
        return html`${this.nameSpan('Agent')}${this.detailSpan(
            html`<span class="cv-agent-desc" data-tip=${desc}>${desc}</span>`,
        )}${
            last
                ? html`<span class="cv-agent-last" data-tip=${last}
                      >${truncate(last.replace(/^running\s+/i, ''), 40)}</span
                  >`
                : nothing
        }${badge}`;
    }
    protected override renderHeaderActions(): TemplateResult | typeof nothing {
        const task = this._activeTask();
        const desc = String(this.host.input.description ?? '');
        // The drawer's detail header rule: a foreground agent still running.
        const detachable = task
            ? detachTarget({
                  running: isTaskRunning(task.status),
                  background: task.background,
                  toolUseId: this.host.toolUseId,
              })
            : undefined;
        return html`${
                detachable
                    ? html`<button
                          class="cv-icon-btn cv-agent-detach"
                          type="button"
                          data-tip="Run in background"
                          aria-label=${`Run ${desc} in background`}
                          @click=${(e: Event) => {
                              e.stopPropagation();
                              bridge.sendNotification<SubagentDetachNotification>(
                                  Msg.fromWebView.chat.subagentDetach,
                                  { toolUseId: detachable },
                              );
                          }}
                      >
                          <span class="cv-icon cv-icon-arrow-minimize"></span>
                      </button>`
                    : nothing
            }<button
                class="cv-icon-btn"
                type="button"
                data-tip="Open in the agents panel"
                aria-label="Open in the agents panel"
                @click=${(e: Event) => {
                    e.stopPropagation();
                    this.host.openAgent();
                }}
            >
                <span class="cv-icon cv-icon-chevron-right"></span>
            </button>`;
    }
}

export class SkillRenderer extends ToolRenderer {
    readonly name = 'Skill';
    override header(): TemplateResult {
        return html`${this.nameSpan('Skill')}${this.detailSpan(
            String(this.host.input.name ?? this.host.input.skill ?? ''),
        )}`;
    }
    override inputText(): string {
        return String(this.host.input.args ?? '');
    }
}

abstract class HeaderOnlyRenderer extends ToolRenderer {
    override row(): TemplateResult {
        return this.rowHeaderOnly();
    }
}

export class ToolSearchRenderer extends HeaderOnlyRenderer {
    readonly name = 'ToolSearch';
    override header(): TemplateResult {
        const q = String(this.host.input.query ?? '');
        return html`${this.nameSpan('Search tools')}${this.detailSpan(q ? `"${q}"` : '')}`;
    }
}

export class EnterWorktreeRenderer extends HeaderOnlyRenderer {
    readonly name = 'EnterWorktree';
    override header(): TemplateResult {
        return html`${this.nameSpan('Enter Worktree')}${this.detailSpan(
            String(this.host.input.name ?? ''),
        )}`;
    }
}

export class ExitWorktreeRenderer extends HeaderOnlyRenderer {
    readonly name = 'ExitWorktree';
    override header(): TemplateResult {
        return html`${this.nameSpan('Exit Worktree')}${this.detailSpan(
            String(this.host.input.action ?? ''),
        )}`;
    }
}

/** TaskOutput, and BashOutput which is its former name: the CLI still maps the old one onto it,
 *  so a transcript from either era lands here. The id field was renamed along with the tool. */
export class TaskOutputRenderer extends HeaderOnlyRenderer {
    readonly name: string = 'TaskOutput';
    override header(): TemplateResult {
        const i = this.host.input;
        return html`${this.nameSpan('Task Output')}${this.detailSpan(
            String(i.task_id ?? i.bash_id ?? ''),
        )}`;
    }
}

export class BashOutputRenderer extends TaskOutputRenderer {
    override readonly name = 'BashOutput';
    override header(): TemplateResult {
        return html`${this.nameSpan('Bash Output')}${this.detailSpan(
            String(this.host.input.bash_id ?? ''),
        )}`;
    }
}

/** The task tools: one line each, since what matters is which task and what happened to it.
 *  Subject for the ones that carry it, id for the ones that only point at a task. */
export class TaskCreateRenderer extends HeaderOnlyRenderer {
    readonly name = 'TaskCreate';
    override header(): TemplateResult {
        return html`${this.nameSpan('Create Task')}${this.detailSpan(
            truncate(String(this.host.input.subject ?? ''), 80),
        )}`;
    }
}

export class TaskUpdateRenderer extends HeaderOnlyRenderer {
    readonly name = 'TaskUpdate';
    override header(): TemplateResult {
        const i = this.host.input;
        // Status is the update worth seeing at a glance; the subject says which task it was.
        const what = [i.status, i.subject].filter(Boolean).map(String).join(' · ');
        return html`${this.nameSpan('Update Task')}${this.detailSpan(
            truncate(what || String(i.taskId ?? ''), 80),
        )}`;
    }
}

export class TaskGetRenderer extends HeaderOnlyRenderer {
    readonly name = 'TaskGet';
    override header(): TemplateResult {
        return html`${this.nameSpan('Get Task')}${this.detailSpan(
            String(this.host.input.taskId ?? ''),
        )}`;
    }
}

export class TaskListRenderer extends ToolRenderer {
    readonly name = 'TaskList';
    /** A count, like Grep and Glob: the list itself is the result, and it is long. */
    override row(): TemplateResult {
        return this.rowCount('tasks', 'No tasks');
    }
    override header(): TemplateResult {
        const s = String(this.host.input.status ?? '');
        return html`${this.nameSpan('List Tasks')}${this.detailSpan(s ? `status: ${s}` : '')}`;
    }
}

export class TaskStopRenderer extends HeaderOnlyRenderer {
    readonly name = 'TaskStop';
    override header(): TemplateResult {
        const i = this.host.input;
        return html`${this.nameSpan('Stop Task')}${this.detailSpan(
            String(i.task_id ?? i.shell_id ?? ''),
        )}`;
    }
}

/** The team tools, and the message that travels between their agents. */
export class TeamCreateRenderer extends HeaderOnlyRenderer {
    readonly name = 'TeamCreate';
    override header(): TemplateResult {
        return html`${this.nameSpan('Create Team')}${this.detailSpan(
            truncate(String(this.host.input.team_name ?? ''), 80),
        )}`;
    }
}

export class TeamDeleteRenderer extends HeaderOnlyRenderer {
    readonly name = 'TeamDelete';
    override header(): TemplateResult {
        return html`${this.nameSpan('Delete Team')}${this.detailSpan(
            String(this.host.input.name ?? ''),
        )}`;
    }
}

export class SendMessageRenderer extends ToolRenderer {
    readonly name = 'SendMessage';
    /** Recipient in the header, the message itself in the body: it is prose, and the point. */
    override header(): TemplateResult {
        const i = this.host.input;
        const to = String(i.to ?? '');
        const summary = truncate(String(i.summary ?? ''), 60);
        return html`${this.nameSpan('Send Message')}${this.detailSpan(
            [to, summary].filter(Boolean).join(' · '),
        )}`;
    }
    override inputText(): string {
        return String(this.host.input.message ?? '');
    }
}

/** Brief, whose wire name is still the older SendUserMessage. */
export class BriefRenderer extends ToolRenderer {
    readonly name: string = 'Brief';
    override header(): TemplateResult {
        return html`${this.nameSpan('Brief')}${this.detailSpan(
            truncate(String(this.host.input.message ?? ''), 80),
        )}`;
    }
    override inputText(): string {
        return String(this.host.input.message ?? '');
    }
}

/** The scheduled-job tools. */
export class CronCreateRenderer extends HeaderOnlyRenderer {
    readonly name = 'CronCreate';
    override header(): TemplateResult {
        const i = this.host.input;
        // The schedule is the identity of a cron job; the prompt says what it will do.
        const what = [i.cron, truncate(String(i.prompt ?? ''), 60)].filter(Boolean).join(' · ');
        return html`${this.nameSpan('Create Schedule')}${this.detailSpan(what)}`;
    }
}

export class CronDeleteRenderer extends HeaderOnlyRenderer {
    readonly name = 'CronDelete';
    override header(): TemplateResult {
        return html`${this.nameSpan('Delete Schedule')}${this.detailSpan(
            String(this.host.input.id ?? ''),
        )}`;
    }
}

export class CronListRenderer extends ToolRenderer {
    readonly name = 'CronList';
    override row(): TemplateResult {
        return this.rowCount('schedules', 'No schedules');
    }
    override header(): TemplateResult {
        return html`${this.nameSpan('List Schedules')}`;
    }
}

export class SleepRenderer extends HeaderOnlyRenderer {
    readonly name = 'Sleep';
    override header(): TemplateResult {
        const i = this.host.input;
        const s = i.seconds ?? i.duration ?? i.ms;
        return html`${this.nameSpan('Sleep')}${this.detailSpan(s != null ? String(s) : '')}`;
    }
}

export class RemoteTriggerRenderer extends HeaderOnlyRenderer {
    readonly name = 'RemoteTrigger';
    override header(): TemplateResult {
        const i = this.host.input;
        return html`${this.nameSpan('Remote Trigger')}${this.detailSpan(
            [i.action, i.trigger_id].filter(Boolean).map(String).join(' · '),
        )}`;
    }
}

export class ConfigRenderer extends HeaderOnlyRenderer {
    readonly name = 'Config';
    override header(): TemplateResult {
        const i = this.host.input;
        const setting = String(i.setting ?? '');
        // Reads and writes are the same tool; a value is what tells them apart.
        const detail = i.value != null ? `${setting} = ${String(i.value)}` : setting;
        return html`${this.nameSpan('Config')}${this.detailSpan(truncate(detail, 80))}`;
    }
}

export class LspRenderer extends HeaderOnlyRenderer {
    readonly name = 'LSP';
    override header(): TemplateResult {
        const i = this.host.input;
        const fp = String(i.filePath ?? '');
        const line = i.line != null ? Number(i.line) : null;
        const where = fp
            ? this.fileLink(
                  fp,
                  html`${displayPathUi(fp)}${line != null ? `:${line + 1}` : ''}`,
                  line != null ? line + 1 : 0,
              )
            : '';
        const op = String(i.operation ?? '');
        return html`${this.nameSpan(op ? `LSP ${op}` : 'LSP')}${this.detailSpan(where)}`;
    }
}

export class ReplRenderer extends ToolRenderer {
    readonly name = 'REPL';
    /** Code, so it is highlighted and never clipped, the same call ShellRenderer makes. */
    override highlightInputAs(): string {
        return 'javascript';
    }
    protected override clipsInput(): ClipMode {
        return 'never';
    }
    override header(): TemplateResult {
        return html`${this.nameSpan('REPL')}${this.detailSpan(
            truncate(this.inputText().split('\n')[0] ?? '', 60),
        )}`;
    }
    override inputText(): string {
        const i = this.host.input;
        return String(i.code ?? i.script ?? i.input ?? '');
    }
}

export class EnterPlanModeRenderer extends HeaderOnlyRenderer {
    readonly name = 'EnterPlanMode';
    override label(): string {
        return 'Plan Mode';
    }
    override header(): TemplateResult {
        return html`${this.nameSpan('Plan Mode')}`;
    }
}

export class ExitPlanModeRenderer extends ToolRenderer {
    readonly name = 'ExitPlanMode';
    /** Same shape as TodoWrite: the outcome IS the body, so no chevron, and nothing to show
     *  while the banner is still up. */
    override row(): TemplateResult {
        const done = this.host.status !== 'pending';
        return this.chrome({
            body: done ? this.outcomeBody() : null,
            open: done,
            onClick: null,
            chevron: false,
        });
    }
    override header(): TemplateResult {
        return html`${this.nameSpan("Claude's Plan")}`;
    }
    /** Reopen the plan. The host picks what: the file while this request waits for its answer
     *  (editable: what the banner will approve), that call's own plan read-only once answered. */
    protected override renderHeaderActions(): TemplateResult | typeof nothing {
        // A call that carries no plan (the model left plan mode without writing one) has nothing
        // to open: a button there would only lead to an error notice.
        if (!hasPlanToOpen(this.host.input)) {
            return nothing;
        }
        return html`<fluent-button
            class="trigger"
            appearance="subtle"
            shape="rounded"
            size="small"
            icon-only
            data-tip="Open plan in editor"
            aria-label="Open plan in editor"
            @click=${(e: Event) => {
                e.stopPropagation();
                this.host.openPlan();
            }}
        >
            ${unsafeHTML(Open16Regular)}
        </fluent-button>`;
    }
    /** What the user decided, in the Ask answer's shape: a chip for the question, the
     *  choice next to it. The plan itself was read in the banner and is in the approved-plan
     *  message that follows: repeating it here would say the same thing three times. */
    private outcomeBody(): TemplateResult {
        const approved = this.host.status !== 'error';
        return html`
            <div class="cv-tool-body">
                <div class="cv-question-list cv-question-compact">
                    <div class="cv-question-answer">
                        <span class="cv-question-chip">Plan</span>
                        <span class="cv-question-answer-val"
                            >${approved ? 'Approved' : 'Kept planning'}</span
                        >
                    </div>
                </div>
            </div>
        `;
    }
}

export class KillShellRenderer extends HeaderOnlyRenderer {
    readonly name = 'KillShell';
    override header(): TemplateResult {
        return html`${this.nameSpan('Kill Shell')}`;
    }
}

export class ReadMcpResourceRenderer extends HeaderOnlyRenderer {
    readonly name = 'ReadMcpResourceTool';
    override header(): TemplateResult {
        return html`${this.nameSpan('Read MCP Resource')}`;
    }
}

export class TodoWriteRenderer extends ToolRenderer {
    readonly name = 'TodoWrite';
    /** The list is the whole content: no chevron, there is no second view to expand into. */
    override row(): TemplateResult {
        const done = this.host.status !== 'pending';
        return this.chrome({
            body: done ? this.todoBody() : null,
            open: done,
            onClick: null,
            chevron: false,
        });
    }
    override header(): TemplateResult {
        return html`${this.nameSpan('Update Todos')}`;
    }
    private todoBody(): TemplateResult {
        const todos = ((this.host.input ?? {}) as { todos?: TodoItem[] }).todos ?? [];
        if (!todos.length) {
            return html`${nothing}`;
        }
        return html`
            <div class="cv-tool-body">
                <div class="cv-todo-list">
                    ${todos.map((t) => {
                        const done = t.status === 'completed';
                        const inProgress = t.status === 'in_progress';
                        const icon = done ? '✓' : inProgress ? '›' : '○';
                        const cls = done
                            ? 'cv-todo-done'
                            : inProgress
                              ? 'cv-todo-progress'
                              : 'cv-todo-pending';
                        return html`<div class="cv-todo-item ${cls}">
                            <span class="cv-todo-icon">${icon}</span>
                            <span class="cv-todo-text">${t.content ?? ''}</span>
                        </div>`;
                    })}
                </div>
            </div>
        `;
    }
}

export class AskUserQuestionRenderer extends ToolRenderer {
    readonly name = 'AskUserQuestion';
    /** Folds like any other row once it has an outcome. Nothing to show while the banner is
     *  still up: the questions are being answered there. */
    override row(): TemplateResult {
        const done = this.host.status !== 'pending';
        return this.chrome({
            body: done ? this.questionsBody() : null,
            open: done && this.isOpen(),
            onClick: null,
            chevron: done,
        });
    }
    /** Closed at rest outside Full: Focus and Hide tools are for reading the conversation, and
     *  the row stays in both (the user took part in it), so there it keeps to its header. */
    protected override autoOpen(): boolean {
        return super.autoOpen() && appState.ui.viewMode === 'full';
    }
    override header(): TemplateResult {
        const n = this.questions().length;
        const count = `${n} ${n === 1 ? 'question' : 'questions'}`;
        const state =
            this.host.status === 'pending'
                ? ''
                : this.host.status === 'error'
                  ? 'Declined · '
                  : 'Answered · ';
        return html`${this.nameSpan(n === 1 ? 'Question' : 'Questions')}${this.detailSpan(
            `${state}${count}`,
        )}`;
    }

    private questions(): AskQuestion[] {
        return ((this.host.input ?? {}) as { questions?: AskQuestion[] }).questions ?? [];
    }

    /** What the Ask body's copy button copies: markdown built from the questions,
     *  "**N. Header: question**" + one bullet per option, a ✅ prefixing the chosen ones (the
     *  unchosen have no marker). NOT the CLI's raw "Your questions have been answered: …" result.
     *  A declined Ask copies too, what was asked being worth pasting elsewhere: it says so on a
     *  last line, or it would read as an answer with the ticks missing. */
    private answerMarkdown(questions: AskQuestion[], answered: string, declined: boolean): string {
        // The header is a one-word chip: alone, the options under it answer nothing.
        const title = (q: AskQuestion): string =>
            q.header && q.question ? `${q.header}: ${q.question}` : q.header || q.question || '';
        const blocks = questions.map((q, i) => {
            const chosen = chosenLabels(q, answered);
            const rows = (q.options ?? []).map((o) => {
                const label = o.label ?? '';
                const mark = chosen.includes(label) ? '✅ ' : '';
                const desc = o.description ? `: ${o.description}` : '';
                return `- ${mark}${label}${desc}`;
            });
            // Typed into "Other": no declared option carries it, so it needs a row of
            // its own or the copied markdown lists the choices with none of them ticked.
            const free = chosen.length ? '' : questionAnswer(q, answered);
            if (free) {
                rows.push(`- ✅ ${free}`);
            }
            return `**${i + 1}. ${title(q)}**\n\n${rows.join('\n')}`;
        });
        if (declined) {
            blocks.push('_Declined_');
        }
        return blocks.join('\n\n');
    }

    /** The marker of one option: the banner's own radio/checkbox, so a multi-select question
     *  reads as one here too. */
    private optionMark(multi: boolean, picked: boolean): TemplateResult {
        return multi
            ? html`<fluent-checkbox
                  class="cv-question-opt-mark"
                  tabindex="-1"
                  ?checked=${picked}
              ></fluent-checkbox>`
            : html`<fluent-radio
                  class="cv-question-opt-mark"
                  tabindex="-1"
                  ?checked=${picked}
              ></fluent-radio>`;
    }

    private questionsBody(): TemplateResult {
        const questions = this.questions();
        if (!questions.length) {
            return html`${nothing}`;
        }
        const declined = this.host.status === 'error';
        const answered = cleanText(this.host.result);
        return html`
            <div
                class="cv-tool-body cv-question-body"
                data-copy
                tabindex="0"
                .copyText=${this.answerMarkdown(questions, answered, declined)}
            >
                <div class="cv-question-list">
                    ${questions.map((q) => {
                        const opts = q.options ?? [];
                        const multi = !!q.multiSelect;
                        // Once per question, not once per option: every option would otherwise
                        // re-run the same regex over the whole result text.
                        const chosen = chosenLabels(q, answered);
                        const free = chosen.length ? '' : questionAnswer(q, answered);
                        return html`<div class="cv-question">
                            <div class="cv-question-head">
                                ${
                                    q.header
                                        ? html`<span class="cv-question-chip">${q.header}</span>`
                                        : nothing
                                }
                                <span class="cv-question-text">${q.question ?? ''}</span>
                            </div>
                            ${opts.map((o) => {
                                const label = o.label ?? '';
                                const isPicked = chosen.includes(label);
                                return html`<div
                                    class="cv-question-opt ${isPicked ? 'chosen' : ''}"
                                >
                                    ${this.optionMark(multi, isPicked)}
                                    <span class="cv-question-opt-text">
                                        <span class="cv-question-opt-label">${label}</span>
                                        ${
                                            o.description
                                                ? html`<span class="cv-question-opt-desc"
                                                      >${o.description}</span
                                                  >`
                                                : nothing
                                        }
                                    </span>
                                </div>`;
                            })}
                            ${
                                // A free-text answer matches none of the options above, so without
                                // this the question renders as if it had gone unanswered.
                                free
                                    ? html`<div class="cv-question-opt chosen">
                                          ${this.optionMark(multi, true)}
                                          <span class="cv-question-opt-text">
                                              <span class="cv-question-opt-label">${free}</span>
                                          </span>
                                      </div>`
                                    : nothing
                            }
                        </div>`;
                    })}
                </div>
                ${
                    // The refusal is prose addressed to the model, so it follows the option the
                    // other failed rows follow instead of always taking room here.
                    declined && answered && appState.ui.showInlineToolErrors
                        ? html`<div class="cv-tool-body-error">${this.outputText()}</div>`
                        : nothing
                }
            </div>
        `;
    }
}

function cleanText(s: string): string {
    return (s ?? '').replace(/\s+$/, '');
}

/**
 * The option labels chosen for `q`.
 *
 * Matched against this question's own answer (the `"<question>"="<answer>"` pair) and not
 * against the whole result text. Two things go wrong when the blob is searched instead: one
 * option's label can sit inside a longer one ("Tab" inside "Tab to indent, spaces to align"),
 * and with several questions the labels of one can appear in another's answer. Either way more
 * than one row comes back marked chosen for a single-answer question.
 *
 * Within that answer, membership is still a substring test: multi-select answers arrive as one
 * string with the labels run together, so there is no separator to split on.
 */
function chosenLabels(q: AskQuestion, answered: string): string[] {
    const mine = questionAnswer(q, answered);
    if (!mine) {
        return [];
    }
    return (q.options ?? []).map((o) => o.label ?? '').filter((l) => !!l && mine.includes(l));
}

/**
 * The answer the user gave to `q` (a declared option's label or free text alike) or '' when it
 * cannot be told apart.
 *
 * The CLI reports answers as prose wrapping `"<question>"="<answer>"` pairs, followed by
 * instructions addressed to the model. Keying on the question text is what makes this safe with
 * several questions at once: each one picks its own pair instead of the whole blob, which would
 * otherwise put another question's answer under this header.
 *
 * Returns '' when the shape isn't there: a CLI that words this differently gets nothing, not
 * a paragraph of its own prose rendered as if the user had typed it.
 */
function questionAnswer(q: AskQuestion, answered: string): string {
    const question = q.question ?? '';
    if (!question || !answered) {
        return '';
    }
    const escaped = question.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`"${escaped}"\\s*=\\s*"([^"]*)"`).exec(answered);
    return m ? m[1].trim() : '';
}

interface Finding {
    file?: string;
    line?: number;
    summary?: string;
    short_summary?: string;
    failure_scenario?: string;
    category?: string;
    verdict?: 'CONFIRMED' | 'PLAUSIBLE' | string;
    outcome?: 'fixed' | 'skipped' | 'no_change_needed' | string;
}

/** A code review's findings. The one tool whose input is the whole point: it performs nothing,
 *  it carries a verified list from the model to the UI (its result only echoes that list back).
 *  So the row reads from the input, which arrives with the call instead of one turn later.
 *
 *  The body is the list itself, like TodoWrite's and Ask's, NOT the IN/OUT grid. That grid's
 *  cells cap their height and scroll inside the row, which is right for a prompt or a log the
 *  user glances at, and wrong here: a review IS the row, so it gets as tall as it needs and the
 *  chat scrolls, rather than hiding half the findings behind a scrollbar the moment it opens.
 *  The findings themselves are still markdown: that is what turns the bare "path/x.cs:42" into
 *  the link that opens the file, so the reference is written plain, never as [label](href). */
export class ReportFindingsRenderer extends ToolRenderer {
    readonly name = 'ReportFindings';

    private findings(): Finding[] {
        const f = (this.host.input as { findings?: unknown }).findings;
        return Array.isArray(f) ? (f as Finding[]) : [];
    }

    /** "3 findings · high", and what a --fix run settled once there is one. Deliberately not the
     *  first finding (the shape Ask uses for its first question): they are ordered by severity but
     *  rank equally, and lifting one into the header would read as it being THE result.
     *
     *  The level stays when fixes are reported: it says how wide the sweep was, which is what tells
     *  the user whether an empty-looking review means "clean" or "barely looked". */
    override header(): TemplateResult {
        const items = this.findings();
        const n = items.length;
        const fixed = items.filter((f) => f.outcome === 'fixed').length;
        const parts = [
            n === 0 ? 'No findings' : n === 1 ? '1 finding' : `${n} findings`,
            String(this.host.input.level ?? ''),
            fixed > 0 ? `${fixed} fixed` : '',
        ].filter(Boolean);
        return html`${this.nameSpan('Report Findings')}${this.detailSpan(parts.join(' · '))}`;
    }

    /** ❌/⚠️/✅ carry the severity: markdown has no way to colour a glyph, and these read in a
     *  prose cell where the monochrome ✓/○ of the todo list would not. Once a --fix run has been
     *  through, `outcome` replaces the category: the question is no longer "is this a bug" but
     *  "did you deal with it", and a fixed finding drops its failure scenario, having none left.
     *
     *  Only an explicit CONFIRMED earns ❌. An inline-only review runs no verify pass and reports
     *  every finding without a verdict at all, so treating absent as confirmed would dress its
     *  guesses up as verified defects: the one error the glyph must not make. */
    override inputText(): string {
        return this.findings()
            .map((f) => {
                const fixed = f.outcome === 'fixed' || f.outcome === 'no_change_needed';
                const icon = fixed ? '✅' : f.verdict === 'CONFIRMED' ? '❌' : '⚠️';
                const tag = f.outcome ?? f.category ?? '';
                const title = f.short_summary || f.summary || '';
                // Struck through once settled, so a skimmed list separates what is left to do.
                const head = fixed ? `~~${title}~~` : `**${title}**`;
                const where = f.file ? (f.line ? `${f.file}:${f.line}` : f.file) : '';
                return [
                    `${icon} ${tag ? `\`${tag}\` ` : ''}${head}`,
                    where,
                    fixed ? '' : (f.failure_scenario ?? ''),
                ]
                    .filter(Boolean)
                    .join('\n');
            })
            .join('\n\n');
    }

    /** A clean review is a one-line row: `findings: []` is the good outcome and says everything
     *  the header already shows. */
    override body(): TemplateResult | null {
        const text = this.inputText();
        return text
            ? html`<div class="cv-tool-body">
                  <div class="md" @click=${this.onMarkdownClick}>
                      ${unsafeHTML(renderMarkdown(text))}
                  </div>
              </div>`
            : null;
    }
}

/** Catch-all for unknown tools: best-effort header + standard IN/OUT body. */
export class DefaultToolRenderer extends ToolRenderer {
    readonly name = '';
}

/** Fallback for any mcp__server__tool, whichever server provides it. */
export class McpToolRenderer extends ToolRenderer {
    readonly name = '';
    /** JSON on both sides by protocol, which is why this is the one renderer that colours its OUT
     *  cell. A server answering prose matches nothing and hljs leaves it as plain text. */
    override highlightInputAs(): string {
        return 'json';
    }
    override highlightOutputAs(): string {
        return 'json';
    }
    /** Never clipped, for the reason a shell command isn't: a preview cut at three lines of
     *  indented JSON ends on an unclosed brace, which reads as broken rather than as a preview.
     *  The cells scroll inside their height cap, so a long result costs the row nothing. */
    protected override clipsInput(): ClipMode {
        return 'never';
    }
    protected override clipsOutput(): ClipMode {
        return 'never';
    }
    /** Indented: a result arrives as one long line, unreadable without scrolling sideways.
     *  Anything that is not JSON falls through untouched. */
    override outputText(): string {
        const raw = super.outputText();
        try {
            return JSON.stringify(JSON.parse(raw), null, 2);
        } catch {
            return raw;
        }
    }
    /** Named for what it is, like every other row names what it does: 'Read', 'Web Search'. The
     *  server used to be the name, which read as a label nobody could place: nothing said the call
     *  went to an MCP server at all. It is the detail now, next to the tool it provides. */
    override header(): TemplateResult {
        const parts = this.host.name.slice('mcp__'.length).split('__');
        const server = parts[0] ?? '';
        const tool = parts.slice(1).join('__');
        return html`${this.nameSpan('MCP Tool')}${this.detailSpan(
            tool ? `${server} · ${tool}` : server,
        )}`;
    }
}
