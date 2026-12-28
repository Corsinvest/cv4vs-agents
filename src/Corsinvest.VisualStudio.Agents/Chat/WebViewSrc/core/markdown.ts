/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
// Markdown → sanitized HTML pipeline. Pure string-only; output is
// DOMPurified and fed to lit-html via `unsafeHTML`.

import { Marked, marked, type Renderer, type Tokens } from 'marked';
import DOMPurify from 'dompurify';
import { resolveLang, highlightCode, clearHighlightCache } from './lang';
import { escapeHtml } from './html';
import { findFileRefs, firstRefHint, parseFileRef, decodePath } from './file-links';
import { fileTip, renderCodespanInner } from './codespan-link';
import { parseForgeLink, type ForgeProvider } from './forge-links';
import AzureDevOpsMark from './forge-icons/azuredevops.svg';
import BitbucketMark from './forge-icons/bitbucket.svg';
import CodebergMark from './forge-icons/codeberg.svg';
import GitMark from './forge-icons/git.svg';
import GiteaMark from './forge-icons/gitea.svg';
import GiteeMark from './forge-icons/gitee.svg';
import GithubMark from './forge-icons/github.svg';
import GitlabMark from './forge-icons/gitlab.svg';

// CLI-internal tags that look like HTML but are content; DOMPurify would
// drop them silently, so escape up-front to render as literal text.
const _LITERAL_TAG_RE =
    /<\/?(?:tool_use_error|system-reminder|ide_[a-z_]+|local-command-(?:stdout|stderr)|post-tool-use-hook|browser_instruction|browser|terminal|function_calls|invoke|parameter)\b[^>]*>/gi;

// Configure marked once with our custom code/link renderers.
const renderer = new marked.Renderer() as Renderer & {
    code: (token: Tokens.Code) => string;
    link: (token: Tokens.Link) => string;
    codespan: (token: Tokens.Codespan) => string;
    table: (token: Tokens.Table) => string;
};

// Inline `code` that is a file reference and nothing else becomes a link inside the span. marked
// tokenizes code spans before any extension runs, so the fileLink tokenizer below never sees them,
// which is the right rule for a fence and the wrong one here, since the model backticks a filename
// precisely because it is one. The decision lives in codespan-link.ts so it can be tested.
renderer.codespan = function (token: Tokens.Codespan): string {
    return `<code>${renderCodespanInner(token.text ?? '', { parseFileRef, escapeHtml })}</code>`;
};

renderer.code = function (token: Tokens.Code): string {
    const code = token.text ?? '';
    const lang = resolveLang(token.lang ?? '');
    const hl = highlightCode(code, lang);
    const language = hl !== null ? lang : 'plaintext';
    // No button here: `data-copy` marks the block and reveal.ts adds one under the pointer,
    // which reads its text from the <pre> at click time.
    return (
        `<div class="cv-md-code-wrap" data-copy="" tabindex="0">` +
        `<pre><code class="hljs language-${language}">${hl ?? escapeHtml(code)}</code></pre>` +
        `</div>`
    );
};

// The mark carries the markdown source: unlike a fence, a table's textContent is the cells run
// together with no pipes or newlines, so there is nothing in the DOM to copy.
// `.call(this)`, never `.bind`: the base renderer reaches its cells through `this.parser`, which
// marked injects on the instance it parses with, not on the one built here.
// Two nested divs, not one: the inner takes the horizontal scroll a wide table needs, the outer
// stays the positioning context so the copy button does not scroll away with the columns.
const baseTable = renderer.table;
renderer.table = function (this: Renderer, token: Tokens.Table): string {
    return (
        `<div class="cv-md-table-wrap" data-copy="${escapeHtml(token.raw.trim())}" tabindex="0">` +
        `<div class="cv-md-table-scroll">` +
        baseTable.call(this, token) +
        `</div>` +
        `</div>`
    );
};

// The <title> goes: inside a link it would answer the hover with "GitHub" in place of the URL.
const brandIcon = (svg: string, provider: ForgeProvider): string =>
    svg
        .replace(/<title>.*?<\/title>/, '')
        .replace('<svg ', `<svg class="cv-forge-icon cv-forge-${provider}" aria-hidden="true" `);
const FORGE_ICON: Record<ForgeProvider, string> = {
    github: brandIcon(GithubMark, 'github'),
    gitlab: brandIcon(GitlabMark, 'gitlab'),
    bitbucket: brandIcon(BitbucketMark, 'bitbucket'),
    gitea: brandIcon(GiteaMark, 'gitea'),
    codeberg: brandIcon(CodebergMark, 'codeberg'),
    gitee: brandIcon(GiteeMark, 'gitee'),
    azure: brandIcon(AzureDevOpsMark, 'azure'),
    // Gerrit's own drawing is 10 KB, repeated in every link.
    gerrit: brandIcon(GitMark, 'gerrit'),
    git: brandIcon(GitMark, 'git'),
};

renderer.link = function (token: Tokens.Link): string {
    const href = token.href || '';
    const title = token.title || '';
    const text = token.text || '';
    if (/^(https?|mailto):/.test(href)) {
        const forge = parseForgeLink(href);
        if (forge) {
            // A label the model wrote stays. The tooltip says what the link is and ends on the
            // URL either way: the short form hides where the link goes.
            const naked = text === href || text === escapeHtml(href);
            const label = naked ? escapeHtml(forge.label) : text;
            return (
                `<a class="cv-forge-link" href="${escapeHtml(href)}" data-tip="${escapeHtml(forge.tooltip)}" target="_blank" rel="noopener noreferrer">` +
                `${FORGE_ICON[forge.provider]}${label}</a>`
            );
        }
        return `<a href="${escapeHtml(href)}" data-tip="${escapeHtml(title)}" target="_blank" rel="noopener noreferrer">${text}</a>`;
    }
    // A markdown link to a local file: the model writes [X.cs:192](src/.../X.cs:192). If the href
    // parses as a file ref, render a clickable file link (cv-message routes the click to VS) using
    // the LABEL text as-is. Otherwise fall back to plain text.
    // 'plausible-path', not the prose allow-list: the model wrote this AS a link, so any extension is
    // fine (.rb/.kt/.tf …). Unlike VS Code we still degrade to text when the href isn't path-shaped
    // at all, instead of leaving a blue link that does nothing on click.
    const ref = parseFileRef(href, 'plausible-path');
    if (ref) {
        const line = ref.lines[0] ?? 0;
        const path = escapeHtml(decodePath(ref.path));
        return `<a class="cv-file-link" data-file="${path}" data-line="${line}"${fileTip(path, line, line, escapeHtml(text))}>${escapeHtml(text)}</a>`;
    }
    return escapeHtml(text);
};

// Inline extension: turn a bare "path:line" reference (ClientEvents.cs:208, Core/x.ts:45) into a
// clickable link that cv-message routes to VS. It runs on inline TEXT only: marked tokenizes fenced
// code and inline `code` first, so those are never touched, and http(s) autolinks are consumed by
// marked's own inline link/url rules before this. The heavy lifting (which substrings qualify, the
// allow-list, the :line[:col] suffix shapes) lives in findFileRefs; here we just anchor it to the
// current cursor. Idempotent by construction: marked always re-parses from the markdown source.
const fileLinkExtension = {
    name: 'fileLink',
    level: 'inline' as const,
    // Where marked should jump to next: a potential index, per marked's contract. firstRefHint
    // shares ANCHOR/BACK with the parser so it can't drift: a hint that misses a shape silently
    // stops the tokenizer from ever being offered that position.
    start: firstRefHint,
    tokenizer(src: string) {
        // A file-ref only counts if it starts at the cursor (offset 0 of the remaining src). Only the
        // first ref can qualify: findFileRefs returns them in order, so stop at it.
        const ref = findFileRefs(src)[0];
        if (!ref || ref.start !== 0) {
            return undefined;
        }
        return {
            type: 'fileLink',
            raw: ref.match,
            path: ref.path,
            suffix: ref.suffix,
            lines: ref.lines,
            ends: ref.ends,
        };
    },
    renderer(token: { path: string; suffix: string; lines: number[]; ends: number[] }): string {
        const file = escapeHtml(token.path);
        // data-line-end carries the last line of a range so the host selects the whole block
        // (Options → Chat → SelectLinesOnOpen); it equals data-line for a single line.
        const anchor = (label: string, line: number, end = line): string =>
            `<a class="cv-file-link" data-file="${file}" data-line="${line}" data-line-end="${end}"${fileTip(file, line, end, label)}>${label}</a>`;
        // No line → single link on the whole path (the path carries no file:// scheme: it is noise).
        if (token.lines.length === 0) {
            return anchor(file, 0);
        }
        // Single line → label the link with what the model actually wrote, so a range keeps its end
        // ("x.ts:100-120" stays readable) and "#L128" keeps its GitHub shape.
        if (token.lines.length === 1) {
            return anchor(escapeHtml(token.path + token.suffix), token.lines[0], token.ends[0]);
        }
        // "file.cs:124,185,202" → the first link carries "file.cs:124", the rest are just the bare
        // line numbers (same file, different line), commas as plain text between them. Each label is
        // the element as written, so a range inside the list keeps its end ("100-120,130").
        const written = token.suffix.replace(/^:/, '').split(',');
        const [first, ...rest] = token.lines;
        let html = anchor(
            `${file}:${escapeHtml(written[0] ?? String(first))}`,
            first,
            token.ends[0],
        );
        rest.forEach((ln, i) => {
            html += ',' + anchor(escapeHtml(written[i + 1] ?? String(ln)), ln, token.ends[i + 1]);
        });
        return html;
    },
};

// [x](C:/my docs/a.html): CommonMark ends a link target at a space, so marked leaves the whole thing
// as text, but the model writes Windows paths that way. Drive paths only: anything else with a space
// in the target is no link here either.
const SPACED_LINK =
    /^\[((?:[^[\]\n]|\[[^[\]\n]*\])+)\]\(((?:file:\/\/\/?)?[A-Za-z]:[\\/](?:[^()\n<>"]|\([^()\n<>"]*\))*)\)/i;
const spacedLinkExtension = {
    name: 'spacedLink',
    level: 'inline' as const,
    start(src: string): number | undefined {
        const i = src.indexOf('[');
        return i < 0 ? undefined : i;
    },
    tokenizer(src: string) {
        const m = SPACED_LINK.exec(src);
        if (!m || !m[2].includes(' ') || !parseFileRef(m[2], 'plausible-path')) {
            return undefined;
        }
        return { type: 'spacedLink', raw: m[0], text: m[1], href: m[2] };
    },
    renderer(token: { text: string; href: string }): string {
        return renderer.link(token as unknown as Tokens.Link);
    },
};

marked.use({
    gfm: true,
    breaks: true,
    renderer,
    extensions: [fileLinkExtension, spacedLinkExtension],
});

// marked + DOMPurify is expensive, and the callers are Lit render() bodies: a component re-renders
// whenever ANY of its properties changes (a hover row appearing, a timer ticking, a sibling
// expanding), while the text it renders usually hasn't. Caching the last N results makes those
// re-renders free. Bounded because a long chat holds hundreds of settled messages and an unbounded
// map would keep every version of every one of them alive.
const MD_CACHE_MAX = 200;
const _mdCache = new Map<string, string>();

/** Drop the memoized renders. Called when the transcript they belonged to goes away (session
 *  switch, /clear): the LRU would evict them eventually, but until then a new session's first
 *  messages compete with a dead one's for the same 200 slots. */
export function clearMarkdownCache(): void {
    _mdCache.clear();
    // The highlight memo holds fragments of the same messages, so it goes with them.
    clearHighlightCache();
}

/**
 * Render markdown to sanitized HTML for `unsafeHTML` (DOMPurify has run).
 * On parse failure, falls back to escaped plaintext instead of a blank bubble.
 * Memoized by input text; see MD_CACHE_MAX.
 */
export function renderMarkdown(text: string | undefined | null): string {
    const key = text ?? '';
    const cached = _mdCache.get(key);
    if (cached !== undefined) {
        // Re-insert so the most recently used entries are the last to be evicted.
        _mdCache.delete(key);
        _mdCache.set(key, cached);
        return cached;
    }
    const normalized = key.replace(_LITERAL_TAG_RE, (m) => escapeHtml(m));
    let out: string;
    try {
        const html = marked.parse(normalized, { async: false }) as string;
        out = DOMPurify.sanitize(html, {
            // data-line-end is what makes a range select rather than just scroll; data-copy is
            // what gives a block its copy button, tabindex what lets the keyboard reach it, and
            // data-tip what a link says when pointed at.
            // Dropped here, each silently stops working.
            ADD_ATTR: [
                'target',
                'tabindex',
                'data-copy',
                'data-tip',
                'data-file',
                'data-line',
                'data-line-end',
            ],
        });
    } catch (err) {
        // Not cached: an error render is cheap to redo, and caching it would pin the failure for
        // the rest of the session even if the cause was transient.
        return `<pre>${escapeHtml(key)}</pre><div style="color:var(--danger);font-size:11px">⚠ markdown error: ${escapeHtml(String(err))}</div>`;
    }
    _mdCache.set(key, out);
    if (_mdCache.size > MD_CACHE_MAX) {
        // Map iterates in insertion order, so the first key is the least recently used.
        _mdCache.delete(_mdCache.keys().next().value as string);
    }
    return out;
}

// Its own instance, not the transcript's: a notice row has nothing that handles a file link's
// click, and its text is not the model's. It comes from the CLI, a hook, a file name, so raw HTML
// is shown as the characters it is rather than handed to the sanitizer, which would drop a `<T>`
// and leave a sentence with a hole in it. Exported for the tests, which cannot run DOMPurify.
export const inlineMarked = new Marked({
    gfm: true,
    renderer: {
        html: (token: Tokens.HTML | Tokens.Tag): string => escapeHtml(token.text),
        image: (token: Tokens.Image): string => escapeHtml(token.raw),
        link(this: Renderer, token: Tokens.Link): string {
            return /^https?:/i.test(token.href)
                ? `<a href="${escapeHtml(token.href)}" target="_blank" rel="noopener noreferrer">${this.parser.parseInline(token.tokens)}</a>`
                : escapeHtml(token.raw);
        },
    },
});

/**
 * Render one line of markdown (bold, italic, code, http links) to sanitized HTML for `unsafeHTML`.
 * For text that is a sentence, not a document: no paragraphs, no blocks, no HTML passed through.
 */
export function renderInlineMarkdown(text: string | undefined | null): string {
    const src = text ?? '';
    try {
        return DOMPurify.sanitize(inlineMarked.parseInline(src, { async: false }) as string, {
            ALLOWED_TAGS: ['a', 'code', 'del', 'em', 'strong'],
            ALLOWED_ATTR: ['href', 'target', 'rel'],
        });
    } catch {
        return escapeHtml(src);
    }
}

/**
 * Temporarily close markdown constructs left open by mid-stream text, so the
 * partial render is stable (no code-fence swallowing the rest, no half-open
 * bold/italic). The closers are only for *this* render; the next chunk re-runs
 * on the real (still-growing) text, and the final render uses `renderMarkdown`
 * on the complete text. Same sanitized pipeline → same safety.
 */
export function closeOpenMarkdown(text: string): string {
    // Walk lines tracking whether we're inside a fenced code block. A line that
    // *starts* with ``` flips the state, so ``` that appear as content (not at
    // line start, or while already inside a block) don't throw off the count.
    // This is the key difference from a naive `/^```/gm` tally, which miscounts
    // a code block whose content shows other fences (markdown-in-markdown).
    const lines = text.split('\n');
    let inFence = false;
    for (const line of lines) {
        if (/^\s*```/.test(line)) {
            inFence = !inFence;
        }
    }
    if (inFence) {
        // Unclosed code block → close it so the partial render stays a code box
        // instead of swallowing everything after it.
        return text + '\n```';
    }
    // Outside any code block: balance an odd inline-code backtick on the tail
    // line (inside a block backticks are literal, so we skip that case above).
    const lastLine = text.slice(text.lastIndexOf('\n') + 1);
    const ticks = (lastLine.match(/`/g) ?? []).length;
    return ticks % 2 === 1 ? text + '`' : text;
}

/**
 * Render markdown for the in-flight (streaming) assistant text. Closes open
 * constructs first so a partial chunk renders stably, then runs the normal
 * sanitized pipeline. Use `renderMarkdown` for the final, complete text.
 */
export function renderMarkdownStreaming(text: string | undefined | null): string {
    return renderMarkdown(closeOpenMarkdown(text ?? ''));
}
