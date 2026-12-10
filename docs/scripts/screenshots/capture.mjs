// SPDX-FileCopyrightText: Copyright Corsinvest Srl
// SPDX-License-Identifier: GPL-3.0-only

// Takes the documentation's screenshots from a running experimental Visual Studio, as described in
// shots.json, and writes them to docs/images. Run setup.ps1 first: it copies the demo solution, writes
// the English demo session and starts the Exp with the chat's WebView2 reachable over CDP.
//
//   node scripts/screenshots/capture.mjs [id ...]     the shots named, or all of them
//   node scripts/screenshots/capture.mjs --list       every shot, with its kind
//
// Three kinds of shot:
//   "chat"    the chat pane's page, driven over CDP: the steps run in the page, the clip is a set of
//             selectors. The pane is floated at the size in "pane" (device pixels), so every image
//             has the same width; "height" on a shot lays the page out taller than the pane.
//   "window"  a window of Visual Studio itself (a document, a dialog, Options), captured by vs.ps1;
//             "menu" (a main-menu path), "invoke" (a pane control that opens a context menu) and
//             "popup" take a menu or popup from the screen instead.
//   "crop"    a part of another image of the run, cut out by "crop" from "from" (both under
//             docs/images): the glossary's close-ups. Runs after the others.
//   "manual"  a shot nothing here can take. The entry says how; the run only lists them.
//
// Chat steps: click, fill, type, press, hover, waitFor, wait, eval (JavaScript in the page), until
// (JavaScript in the page, waited for until it is true), slash
// (type a command in the composer and run it), resume (open a session from Session History by its
// title; "session" on a shot does it once for a run of shots on the same conversation), host (a message from the host, dispatched to the page as if Visual Studio had sent it),
// vs (arguments for vs.ps1). "reload": true on a shot that leaves something in the transcript.
// Clip: "clip" selectors, their union, plus "padding".
//
// Environment: CV4VS_CDP (default http://127.0.0.1:9222), CV4VS_CHAT (the pane's title, default the
// first chat page).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, '..', '..', 'images');
const CDP = process.env.CV4VS_CDP ?? 'http://127.0.0.1:9222';
const VS = path.join(HERE, 'vs.ps1');

const config = JSON.parse(fs.readFileSync(path.join(HERE, 'shots.json'), 'utf8'));
const args = process.argv.slice(2);

if (args.includes('--list')) {
    for (const shot of config.shots) { console.log(`${shot.kind.padEnd(7)} ${shot.id.padEnd(28)} ${shot.file}`); }
    process.exit(0);
}

const shots = config.shots.filter(a => args.length === 0 || args.includes(a.id));
const manual = shots.filter(a => a.kind === 'manual');

function vs(...params) {
    return execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', VS, ...params],
        { encoding: 'utf8' });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// The port opens with the first WebView2 of the process: a fresh Exp has none until a chat pane
// exists, so open one the way the profile entry of the View menu does, and wait for it.
async function connect() {
    try { return await chromium.connectOverCDP(CDP); } catch { /* no WebView yet */ }
    vs('-Raise', '0x100');
    for (let i = 0; i < 60; i++) {
        await sleep(1000);
        try { return await chromium.connectOverCDP(CDP); } catch { /* still starting */ }
    }
    throw new Error(`Nothing answers on ${CDP}: is the Exp running, started by setup.ps1?`);
}

// On the screen shots.json names, checked: the pane's pixel density, so the images' size, follows it.
console.log(vs('-Monitor', String(config.monitor ?? 0)).trim());
const browser = await connect();
const chatPages = () => browser.contexts().flatMap(a => a.pages()).filter(a => a.url().includes('cv4vs.invalid'));
for (let i = 0; i < 30 && chatPages().length === 0; i++) { await sleep(500); }
// The page loads before the CLI behind it is ready to resume a session.
await sleep(4000);
const pages = chatPages();
let page;
for (const p of pages) {
    if (!process.env.CV4VS_CHAT || (await p.title()) === process.env.CV4VS_CHAT) { page = p; break; }
}
if (!page && shots.some(a => a.kind === 'chat')) { throw new Error('No chat pane found over CDP: open one in the Exp.'); }
const cdp = page ? await page.context().newCDPSession(page) : null;
if (page) {
    console.log(vs('-Monitor', String(config.monitor ?? 0), '-PaneWidth', String(config.pane.width),
        '-PaneHeight', String(config.pane.height)).trim());
}

// The pane is sized for real (vs.ps1 -PaneWidth), so the page is laid out the way users see it.
// A shot taller than the pane gets more height by emulation, never another width: the dialogs
// centre themselves on the width.
async function layout(shot) {
    if (shot.height) {
        const width = await page.evaluate(() => innerWidth);
        await cdp.send('Emulation.setDeviceMetricsOverride', {
            width, height: shot.height, deviceScaleFactor: 0, mobile: false
        });
    } else {
        await cdp.send('Emulation.clearDeviceMetricsOverride');
    }
    await page.waitForTimeout(300);
}

async function composer() {
    const box = page.locator('cv-prompt textarea').first();
    await box.click();
    return box;
}

// Every shot starts from the same composer: empty, no menu open, no focus ring.
async function reset() {
    await page.keyboard.press('Escape');
    await page.locator('cv-prompt textarea').first().fill('');
    await page.evaluate(() => document.activeElement?.blur());
}

// What is on screen ends up in public documentation: every e-mail address (the account's, the
// organization named after it) becomes a placeholder, in the light DOM and in every shadow root.
async function redact() {
    await page.evaluate(() => {
        const pattern = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
        const walk = root => {
            const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            for (let n = texts.nextNode(); n; n = texts.nextNode()) {
                if (pattern.test(n.nodeValue)) { n.nodeValue = n.nodeValue.replace(pattern, 'you@example.com'); }
                pattern.lastIndex = 0;
            }
            for (const e of root.querySelectorAll('*')) { if (e.shadowRoot) { walk(e.shadowRoot); } }
        };
        walk(document);
    });
}

async function run(action, shot) {
    if (action.click) { await page.locator(action.click).first().click(); }
    else if (action.hover) { await page.locator(action.hover).first().hover(); }
    else if (action.fill) { await page.locator(action.fill).first().fill(action.value ?? ''); }
    else if (action.type) { await page.keyboard.type(action.type, { delay: 15 }); }
    else if (action.press) { await page.keyboard.press(action.press); }
    else if (action.waitFor) { await page.locator(action.waitFor).first().waitFor({ state: 'visible', timeout: 30000 }); }
    else if (action.wait) { await page.waitForTimeout(action.wait); }
    else if (action.eval) { await page.evaluate(action.eval); }
    else if (action.until) { await page.waitForFunction(action.until, null, { timeout: action.timeout ?? 120000, polling: 500 }); }
    else if (action.scrollTo) { await page.locator(action.scrollTo).first().scrollIntoViewIfNeeded(); }
    else if (action.slash) {
        const box = await composer();
        await box.fill('');
        await page.keyboard.type(action.slash, { delay: 15 });
        await page.waitForTimeout(500);
        if (action.run !== false) { await page.keyboard.press('Enter'); }
    }
    else if (action.resume) {
        const box = await composer();
        await box.fill('');
        await page.keyboard.type('/resume', { delay: 15 });
        await page.waitForTimeout(500);
        await page.keyboard.press('Enter');
        vs('-PickSession', action.resume);
        await page.waitForTimeout(action.settle ?? 4000);
    }
    else if (action.host) {
        await page.evaluate(m => window.chrome.webview.dispatchEvent(new MessageEvent('message', { data: m })), action.host);
    }
    else if (action.vs) { vs(...action.vs); }
    else { throw new Error(`${shot.id}: unknown step ${JSON.stringify(action)}`); }
}

async function clip(shot) {
    const pad = shot.padding ?? 0;
    const boxes = [];
    for (const selector of shot.clip) {
        // Visible only: a menu component keeps its closed copies in the page too.
        const locator = page.locator(selector).filter({ visible: true });
        const nth = shot.all ? await locator.count() : 1;
        for (let i = 0; i < nth; i++) {
            const box = await locator.nth(i).boundingBox();
            if (box) { boxes.push(box); }
        }
        if (boxes.length === 0) { throw new Error(`${shot.id}: nothing visible matches ${selector}`); }
    }
    const view = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    const x = Math.max(0, Math.min(...boxes.map(a => a.x)) - pad);
    const y = Math.max(0, Math.min(...boxes.map(a => a.y)) - pad);
    const r = Math.min(view.width, Math.max(...boxes.map(a => a.x + a.width)) + pad);
    const b = Math.min(view.height, Math.max(...boxes.map(a => a.y + a.height)) + pad);
    return { x, y, width: r - x, height: b - y };
}

// The session on screen, so a run of shots on the same conversation resumes it once.
let session = null;

// Window steps: vs (arguments for vs.ps1), vsAsync (the same, not waited for: a command that opens
// a modal dialog returns only once it is closed), wait, close (a window title).
async function windowStep(action) {
    if (action.vs) { vs(...action.vs); }
    else if (action.vsAsync) {
        // A child, not detached: a detached one never started here. It ends with the dialog.
        spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', VS, ...action.vsAsync],
            { stdio: 'ignore', windowsHide: true });
    }
    else if (action.wait) { await sleep(action.wait); }
    else if (action.close) { vs('-Close', action.close); }
    // A window the chat opens (the diff of an Edit): the click that opens it happens in the page.
    // "opens" names the window's caption: the click toggles it, and the extension may believe it
    // open when something else closed it, so a click that left it closed is followed by another.
    else if (action.click) {
        const target = page.locator(action.click).first();
        for (let i = 0; i < 2; i++) {
            await target.scrollIntoViewIfNeeded();
            await target.click();
            if (!action.opens) { break; }
            await sleep(2500);
            try { vs('-FindPane', action.opens); break; } catch { if (i) { throw new Error(`no '${action.opens}' after two clicks`); } }
        }
    }
    // A popup the chat opens from its composer (/resume opens Session History).
    else if (action.command) {
        const box = await composer();
        await box.fill('');
        await page.keyboard.type(action.command, { delay: 15 });
        await page.waitForTimeout(500);
        await page.keyboard.press('Enter');
    }
    else { throw new Error(`unknown window step ${JSON.stringify(action)}`); }
}

// A menu is a rounded rectangle taken from the screen: what shows through its corners, and
// through its top border where the menu bar's own popup overlaps it, is whatever was behind it.
// The border rows and columns get their most common colour back, the corners go transparent.
async function roundCorners(file, radius) {
    const sharp = require('sharp');
    const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const { width, height } = info;
    const at = (x, y) => (y * width + x) * 4;
    const mend = cells => {
        const counts = new Map();
        for (const i of cells) { const k = data.readUInt32LE(i); counts.set(k, (counts.get(k) ?? 0) + 1); }
        const common = [...counts].sort((a, b) => b[1] - a[1])[0][0];
        for (const i of cells) { data.writeUInt32LE(common, i); }
    };
    const span = (n, f) => Array.from({ length: n - 2 * radius }, (_, k) => f(k + radius));
    mend(span(width, x => at(x, 0)));
    mend(span(width, x => at(x, height - 1)));
    mend(span(height, y => at(0, y)));
    mend(span(height, y => at(width - 1, y)));
    const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`
        + `<rect width="${width}" height="${height}" rx="${radius}" ry="${radius}"/></svg>`);
    const buffer = await sharp(data, { raw: info }).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
    fs.writeFileSync(file, buffer);
}

// "crop" keeps part of a window capture, in its own pixels: { left, top, width, height }, each
// optional (a missing width or height runs to the edge).
async function cropTo(file, crop) {
    const sharp = require('sharp');
    const meta = await sharp(file).metadata();
    const left = crop.left ?? 0, top = crop.top ?? 0;
    const region = { left, top, width: crop.width ?? meta.width - left, height: crop.height ?? meta.height - top };
    const buffer = await sharp(file).extract(region).png().toBuffer();
    fs.writeFileSync(file, buffer);
}

// "mask" covers what must not be published and the page cannot hide (a path with the user's name
// in a Visual Studio window): rectangles in the window's pixels, before the crop, filled with
// "color" (default white, the property grid's background). "text" writes a stand-in over it,
// right-aligned unless "align" is "start", in "textColor" at "fontSize" pixels, in "fontFamily".
async function maskOut(file, masks) {
    const sharp = require('sharp');
    const escape = t => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const parts = masks.map(m => ({
        input: m.text === undefined
            ? { create: { width: m.width, height: m.height, channels: 4, background: m.color ?? '#ffffff' } }
            : Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${m.width}" height="${m.height}">`
                + `<rect width="100%" height="100%" fill="${m.color ?? '#ffffff'}"/>`
                + `<text x="${m.align === 'start' ? 0 : m.width}" y="50%" dominant-baseline="central"`
                + ` text-anchor="${m.align === 'start' ? 'start' : 'end'}" font-family="${m.fontFamily ?? 'Segoe UI'}"`
                + ` font-size="${m.fontSize ?? 15}" fill="${m.textColor ?? '#000000'}">${escape(m.text)}</text></svg>`),
        left: m.left, top: m.top
    }));
    const buffer = await sharp(file).composite(parts).png().toBuffer();
    fs.writeFileSync(file, buffer);
}

const failed = [];
for (const shot of shots.filter(a => a.kind !== 'manual' && a.kind !== 'crop')) {
    const file = path.join(OUT, shot.file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
        if (shot.kind === 'chat') {
            await layout(shot);
            if (shot.session && shot.session !== session) {
                await run({ resume: shot.session }, shot);
                session = shot.session;
            }
            await reset();
            for (const action of shot.steps ?? []) { await run(action, shot); }
            await page.waitForTimeout(shot.settle ?? 400);
            await redact();
            const area = shot.clip ? await clip(shot) : undefined;
            await page.screenshot({ path: file, clip: area, animations: 'disabled', caret: 'hide' });
        } else if (shot.kind === 'window') {
            for (const action of shot.steps ?? []) { await windowStep(action); }
            // "menu" opens a main-menu path and takes its innermost submenu: one call, or the menu
            // may close before a second one reaches it. "invoke" presses a control of the pane by
            // AutomationId and takes the context menu it opens, which has no shadow to trim. A menu
            // left half-open by the shot before can swallow the first try: once more.
            if (shot.popup) { vs('-ShotPopup', file); }
            else if (shot.menu || shot.invoke) {
                const open = shot.menu ? ['-Menu', shot.menu] : ['-Invoke', shot.invoke, '-Shadow', '0,0,0'];
                try { vs(...open, '-ShotMenu', file); }
                catch { vs('-ClosePopups'); await sleep(1000); vs(...open, '-ShotMenu', file); }
                await roundCorners(file, shot.radius ?? 8);
            }
            else {
                vs('-Shot', file, ...(shot.title ? ['-Title', shot.title] : []), ...(shot.pane ? ['-Pane', shot.pane] : []),
                    ...(shot.fromScreen ? ['-FromScreen'] : []));
            }
            if (shot.mask) { await maskOut(file, shot.mask); }
            if (shot.crop) { await cropTo(file, shot.crop); }
        }
        console.log(`ok      ${shot.id} -> ${path.relative(OUT, file)}`);
    } catch (e) {
        failed.push(shot.id);
        console.error(`FAILED  ${shot.id}: ${(e.stderr?.toString().trim() || e.message).split('\n')[0]}`);
    } finally {
        // A shot that put something into the transcript (an injected prompt leaves its row) makes
        // the next one load its session again, clean; a failed one too, it may have left half.
        if (shot.reload) { session = null; }
        // "after" undoes what the steps set up (a fake sub-agent, a Remote Control state): it runs
        // whatever happened, or the next shots inherit it.
        if (shot.kind === 'chat') {
            for (const action of shot.after ?? []) { await run(action, shot).catch(() => {}); }
        } else if (shot.kind === 'window') {
            for (const action of shot.after ?? []) { await windowStep(action).catch(() => {}); }
        }
        // A menu or popup left open by one shot would end up in the next one.
        if (page) {
            await page.keyboard.press('Escape').catch(() => {});
            // The pane in Visual Studio shows the emulated size too: give it its own back at once.
            await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
        }
        vs('-ClosePopups');
    }
}

if (cdp) { await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {}); }

for (const shot of shots.filter(a => a.kind === 'crop')) {
    const file = path.join(OUT, shot.file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
        fs.copyFileSync(path.join(OUT, shot.from), file);
        await cropTo(file, shot.crop);
        console.log(`ok      ${shot.id} -> ${path.relative(OUT, file)}`);
    } catch (e) {
        failed.push(shot.id);
        console.error(`FAILED  ${shot.id}: ${e.message.split('\n')[0]}`);
    }
}

for (const shot of manual) { console.log(`manual  ${shot.id} -> ${shot.file}: ${shot.how}`); }
if (failed.length > 0) { console.error(`\n${failed.length} failed: ${failed.join(' ')}`); }
// Disconnects only: closing a browser reached over CDP would not end Visual Studio's, but leave it be.
process.exit(failed.length > 0 ? 1 : 0);
