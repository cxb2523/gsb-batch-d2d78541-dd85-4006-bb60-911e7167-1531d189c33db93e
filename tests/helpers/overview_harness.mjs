/*
 * Headless harness for static/js/views/overview.js.
 *
 * Runs the real overview view script inside a Node `vm` context with:
 *   • a tiny DOM implementation (just enough for the node-card markup),
 *   • controllable timers (no wall-clock waits, deterministic ordering),
 *   • a controllable `fetch` stub (resolve/reject requests in any order),
 *   • spies for the visible toast used when geocoding is rate limited.
 *
 * No third-party dependencies. Used by tests/test_overview_geocode.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.dirname(path.dirname(__dirname));
export const OVERVIEW_JS = path.join(REPO, 'static', 'js', 'views', 'overview.js');

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#039;': "'", '&nbsp;': ' ' };
export function decodeEntities(s) {
    return String(s).replace(/&(amp|lt|gt|quot|#039|nbsp);/g, m => ENTITIES[m] ?? m);
}

/* ── Mini DOM ─────────────────────────────────────────────────────────── */

class TextNode {
    constructor(text) { this.nodeType = 3; this._text = decodeEntities(text); this.parentNode = null; }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v); }
    get isConnected() { return rootOf(this) === currentDoc; }
}

let currentDoc = null;

function rootOf(node) {
    let n = node;
    while (n && n.parentNode) n = n.parentNode;
    return n;
}

function parseSelector(sel) {
    const out = { tag: null, id: null, classes: [], attrs: [] };
    let s = String(sel).trim();
    const tag = s.match(/^[a-zA-Z][a-zA-Z0-9-]*/);
    if (tag) { out.tag = tag[0].toUpperCase(); s = s.slice(tag[0].length); }
    while (s.length) {
        if (s[0] === '.') {
            const m = s.match(/^\.([A-Za-z0-9_-]+)/);
            if (m) { out.classes.push(m[1]); s = s.slice(m[0].length); } else s = s.slice(1);
        } else if (s[0] === '#') {
            const m = s.match(/^#([A-Za-z0-9_-]+)/);
            if (m) { out.id = m[1]; s = s.slice(m[0].length); } else s = s.slice(1);
        } else if (s[0] === '[') {
            const m = s.match(/^\[([A-Za-z0-9_:-]+)(?:=(?:"([^"]*)"|'([^']*)'))?\]/);
            if (m) { out.attrs.push({ name: m[1], value: m[2] ?? m[3] ?? null }); s = s.slice(m[0].length); } else s = s.slice(1);
        } else {
            s = s.slice(1);
        }
    }
    return out;
}

function matches(el, sel) {
    if (sel.tag && el.tagName !== sel.tag) return false;
    if (sel.id && el.id !== sel.id) return false;
    for (const c of sel.classes) if (!el.classList.contains(c)) return false;
    for (const a of sel.attrs) {
        const v = el.getAttribute(a.name);
        if (v == null) return false;
        if (a.value != null && v !== a.value) return false;
    }
    return true;
}

function walk(el, fn) {
    for (const child of el.children) {
        if (child.nodeType === 1) { fn(child); walk(child, fn); }
    }
}

class Element {
    constructor(tagName, doc) {
        this.nodeType = 1;
        this.tagName = String(tagName).toUpperCase();
        this._attrs = {};
        this.children = [];
        this.parentNode = null;
        this._ownText = '';
        this._doc = doc || currentDoc;
        this.style = {};
        this._listeners = {};
    }

    get id() { return this._attrs.id || ''; }
    set id(v) { this._attrs.id = String(v); if (v) this._doc._register(this); }

    get className() { return this._attrs.class || ''; }
    set className(v) { this._attrs.class = String(v); }

    get classList() {
        const el = this;
        const list = () => (el._attrs.class || '').split(/\s+/).filter(Boolean);
        const write = arr => { el._attrs.class = arr.join(' '); };
        return {
            contains: c => list().includes(c),
            add: (...cs) => { const a = list(); for (const c of cs) if (!a.includes(c)) a.push(c); write(a); },
            remove: (...cs) => write(list().filter(c => !cs.includes(c))),
            toggle: (c, force) => {
                const has = list().includes(c);
                if (force === undefined) return has ? (write(list().filter(x => x !== c)), false) : (list().push(c), write(list()), true);
                if (force) { const a = list(); if (!a.includes(c)) a.push(c); write(a); } else write(list().filter(x => x !== c));
                return !!force;
            },
        };
    }

    get dataset() {
        if (!this._datasetProxy) {
            const el = this;
            const toAttr = name => 'data-' + String(name).replace(/([A-Z])/g, (_m, c) => '-' + c.toLowerCase());
            this._datasetProxy = new Proxy({}, {
                get(_t, name) { const v = el._attrs[toAttr(name)]; return v === undefined ? undefined : v; },
                set(_t, name, value) { el._attrs[toAttr(name)] = String(value); return true; },
                deleteProperty(_t, name) { delete el._attrs[toAttr(name)]; return true; },
                has(_t, name) { return toAttr(name) in el._attrs; },
                ownKeys() { return Object.keys(el._attrs).filter(k => k.startsWith('data-')).map(k => k.slice(5).replace(/-(.)/g, (_m, c) => c.toUpperCase())); },
                getOwnPropertyDescriptor(_t, name) {
                    const k = toAttr(name);
                    return k in el._attrs ? { configurable: true, enumerable: true, value: el._attrs[k] } : undefined;
                },
            });
        }
        return this._datasetProxy;
    }

    getAttribute(name) { return this._attrs[name] ?? null; }
    setAttribute(name, value) {
        this._attrs[name] = String(value);
        if (name === 'id') this._doc._register(this);
    }
    removeAttribute(name) { delete this._attrs[name]; }

    appendChild(child) {
        if (child.parentNode) {
            const arr = child.parentNode.children;
            const i = arr.indexOf(child);
            if (i >= 0) arr.splice(i, 1);
        }
        child.parentNode = this;
        this.children.push(child);
        if (child.nodeType === 1 && child.id) this._doc._register(child);
        return child;
    }
    remove() {
        if (this.parentNode) {
            const arr = this.parentNode.children;
            const i = arr.indexOf(this);
            if (i >= 0) arr.splice(i, 1);
            this.parentNode = null;
        }
    }

    get isConnected() { return rootOf(this) === currentDoc; }

    get textContent() {
        if (this.children.length) return this.children.map(c => c.textContent).join('');
        return this._ownText;
    }
    set textContent(v) {
        for (const c of this.children) c.parentNode = null;
        this.children = [];
        this._ownText = String(v);
    }

    get innerHTML() { return this._serialize(); }
    set innerHTML(html) {
        for (const c of this.children) c.parentNode = null;
        this.children = [];
        this._ownText = '';
        parseInto(html, this);
    }

    _serialize() {
        const attrs = Object.entries(this._attrs).map(([k, v]) => ` ${k}="${v}"`).join('');
        return `<${this.tagName.toLowerCase()}${attrs}>${this.children.map(c => c.textContent).join('')}${this._ownText}</${this.tagName.toLowerCase()}>`;
    }

    querySelectorAll(sel) {
        const parsed = parseSelector(sel);
        const found = [];
        walk(this, el => { if (matches(el, parsed)) found.push(el); });
        return found;
    }
    querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
    }

    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); }
    removeEventListener() {}

    getContext() { return null; }
}

class Document {
    constructor() {
        this.nodeType = 9;
        this._ids = new Map();
        this.documentElement = new Element('html', this);
        this.head = new Element('head', this);
        this.body = new Element('body', this);
        this.documentElement.parentNode = this;
        this.head.parentNode = this.documentElement;
        this.body.parentNode = this.documentElement;
        this.hidden = false;
        this.visibilityState = 'visible';
    }
    _register(el) {
        if (el.id) this._ids.set(el.id, el);
    }
    getElementById(id) { return this._ids.get(id) || null; }
    createElement(tag) { return new Element(tag, this); }
    createTextNode(t) { return new TextNode(t); }
    querySelectorAll(sel) {
        const found = [];
        walk(this.body, el => { if (matches(el, parseSelector(sel))) found.push(el); });
        return found;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    addEventListener() {}
}

const TAG_RE = /<!--[\s\S]*?-->|<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>|<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s>\/=]+(?:\s*=\s*"[^"]*")?)*)\s*(\/?)>/g;
const ATTR_RE = /([^\s=/>]+)(?:\s*=\s*"([^"]*)")?/g;

function parseInto(html, parent) {
    const src = String(html);
    const stack = [parent];
    let last = 0;
    TAG_RE.lastIndex = 0;
    let m;
    const addText = text => {
        if (!text) return;
        if (text.trim() === '') { return; }        // ignore formatting whitespace
        const top = stack[stack.length - 1];
        top.appendChild(new TextNode(text));
    };
    while ((m = TAG_RE.exec(src))) {
        addText(src.slice(last, m.index));
        last = TAG_RE.lastIndex;
        if (m[1]) {                                 // closing tag
            const tag = m[1].toUpperCase();
            for (let i = stack.length - 1; i > 0; i--) {
                if (stack[i].tagName === tag) { stack.length = i; break; }
            }
        } else {
            const el = new Element(m[2], parent._doc || currentDoc);
            const attrText = m[3] || '';
            ATTR_RE.lastIndex = 0;
            let a;
            while ((a = ATTR_RE.exec(attrText))) {
                if (!a[1]) continue;
                el._attrs[a[1].toLowerCase()] = decodeEntities(a[2] ?? '');
            }
            stack[stack.length - 1].appendChild(el);
            if (!m[4]) stack.push(el);              // not self-closing
        }
    }
    addText(src.slice(last));
}

/* ── Deterministic timers ─────────────────────────────────────────────── */

function createTimers() {
    let now = 0;
    let seq = 0;
    const timers = [];
    const schedule = (fn, delay, args, interval) => {
        const id = ++seq;
        timers.push({ id, time: now + (Number(delay) || 0), fn, args, interval });
        return id;
    };
    const cancel = id => {
        for (let i = timers.length - 1; i >= 0; i--) if (timers[i].id === id) timers.splice(i, 1);
    };
    const flush = async () => {
        for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r));
    };
    const tick = async ms => {
        const target = now + (Number(ms) || 0);
        for (;;) {
            let next = null, nextIdx = -1;
            for (let i = 0; i < timers.length; i++) {
                const t = timers[i];
                if (t.time <= target && (!next || t.time < next.time || (t.time === next.time && t.id < next.id))) {
                    next = t; nextIdx = i;
                }
            }
            if (!next) break;
            timers.splice(nextIdx, 1);
            now = next.time;
            try { next.fn.apply(null, next.args || []); }
            catch (err) { console.error('[harness] timer threw:', err); }
            if (next.interval != null) {
                const copy = { ...next, time: now + next.interval };
                timers.push(copy);
            }
            await flush();
        }
        if (target > now) now = target;
        await flush();
    };
    const pendingCount = () => timers.length;
    return {
        setTimeout: (fn, delay, ...args) => schedule(fn, delay, args, null),
        clearTimeout: cancel,
        setInterval: (fn, delay, ...args) => schedule(fn, delay, args, Number(delay) || 0),
        clearInterval: cancel,
        tick,
        flush,
        get now() { return now; },
        pendingCount,
    };
}

/* ── fetch stub ───────────────────────────────────────────────────────── */

function makeResponse(data, ok = true, status = 200) {
    return {
        ok,
        status,
        json: async () => data,
        text: async () => JSON.stringify(data),
    };
}

/* ── Copy of app.js helpers so the view can run standalone ────────────── */

function getMeshVal(n, ...keys) {
    if (!n) return null;
    const nests = ['deviceMetrics', 'user', 'position', 'localConfig', 'lora', 'environmentMetrics'];
    for (const k of keys) {
        if (n[k] != null) return n[k];
        for (const nest of nests) if (n[nest] && n[nest][k] != null) return n[nest][k];
    }
    return null;
}
function escapeHtml(text) {
    if (text == null) return '';
    return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

/* ── Harness factory ──────────────────────────────────────────────────── */

export async function createHarness(opts = {}) {
    const {
        nodes = {},
        slot = 'node_0',
        diskCache = {},
        page = 1,
    } = opts;

    const timers = createTimers();
    const doc = new Document();
    currentDoc = doc;

    // Page skeleton the overview script expects to find.
    const grid = doc.createElement('div');
    grid.id = 'ov-node-grid';
    doc.body.appendChild(grid);

    const toastCalls = [];
    const geocodeRequests = [];      // outstanding + completed geocode fetches
    let geocodeCount = 0;
    let cacheRequests = 0;

    // Mirror real fetch: an aborted signal rejects the pending request.
    function attachAbort(entry, init) {
        const signal = init && init.signal;
        if (!signal) return;
        const onAbort = () => {
            if (entry.resolved) return;
            entry.resolved = true;
            entry.outcome = { aborted: true };
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            entry.reject(err);
        };
        if (signal.aborted) onAbort();
        else if (typeof signal.addEventListener === 'function') signal.addEventListener('abort', onAbort);
    }

    const fetchStub = (url, init = {}) => {
        const u = String(url);
        if (u.startsWith('/api/geocode-cache')) {
            cacheRequests++;
            return Promise.resolve(makeResponse({ ...diskCache }));
        }
        if (u.startsWith('/api/geocode')) {
            geocodeCount++;
            let resolve, reject;
            const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
            const entry = {
                url: u,
                init,
                resolved: false,
                reject,
                resolve(data) {
                    if (entry.resolved) return;
                    entry.resolved = true;
                    entry.outcome = data;
                    resolve(makeResponse(data));
                },
                resolveHttp(status) {
                    if (entry.resolved) return;
                    entry.resolved = true;
                    entry.outcome = { http: status };
                    resolve(makeResponse({}, false, status));
                },
            };
            geocodeRequests.push(entry);
            attachAbort(entry, init);
            return promise;
        }
        // Any other endpoint used during render (e.g. counts) — return empty.
        return Promise.resolve(makeResponse({}));
    };

    const ctx = {
        console,
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
        setInterval: timers.setInterval,
        clearInterval: timers.clearInterval,
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: () => {},
        AbortController: globalThis.AbortController,
        MutationObserver: class { observe() {} disconnect() {} },
        CSS: { escape: s => String(s) },
        navigator: { userAgent: 'harness' },
        fetch: fetchStub,
        Date,
        JSON,
        Math,
        Number,
        String,
        Object,
        Array,
        Promise,
        Map,
        Set,
        document: doc,
    };
    ctx.window = ctx;
    ctx.self = ctx;
    ctx.globalThis = ctx;

    // Globals normally supplied by app.js.
    ctx.meshState = {
        nodes,
        packets: [],
        stats: {},
        currentView: 'overview',
        connectionStatus: 'Connected',
        local_node_id: null,
        dmUnread: {},
        channelUnread: {},
    };
    ctx._activeSlotId = slot;
    ctx.getMeshVal = getMeshVal;
    ctx.escapeHtml = escapeHtml;
    ctx.fmtTime = ts => (ts ? new Date(ts * 1000).toTimeString().split(' ')[0] : 'N/A');
    ctx.fmtUptime = sec => (sec ? Math.floor(sec / 60) + 'm' : '');
    ctx.fmtTimeAgo = () => '1m';
    ctx.triggerToast = (msg, type) => toastCalls.push({ msg, type });
    ctx.window.innerWidth = 1400;

    ctx.C2_ITEMS_PER_PAGE = 30;
    ctx.c2CurrentPage = page;
    ctx._ovLastRenderSlot = slot;

    if (typeof window !== 'undefined') { /* no-op: keep lint quiet on hosts with window */ }

    vm.createContext(ctx);
    const source = fs.readFileSync(OVERVIEW_JS, 'utf8');
    vm.runInContext(source, ctx, { filename: OVERVIEW_JS });
    await timers.flush();               // let the disk-cache fetch settle

    const api = {
        ctx,
        doc,
        timers,
        toastCalls,
        geocodeRequests,
        get geocodeCount() { return geocodeCount; },
        get cacheRequests() { return cacheRequests; },

        render(soft = false) { ctx.c2RenderNodes(soft); },
        setNodes(next) { ctx.meshState.nodes = next; },
        setPage(p) { ctx.c2CurrentPage = p; },
        setSlot(s) { ctx._activeSlotId = s; },
        state() { return ctx._ov; },
        call(name, ...args) { return ctx[name](...args); },
        tick: timers.tick,
        settle: timers.flush,

        pendingGeocode() { return geocodeRequests.filter(r => !r.resolved); },
        abortedRequests() { return geocodeRequests.filter(r => r.outcome && r.outcome.aborted); },
        async resolveRequest(key, data) {
            const req = geocodeRequests.find(r => !r.resolved && r.url.includes('lat=' + key.split(',')[0]));
            if (!req) throw new Error('no pending request for ' + key + '; urls=' + geocodeRequests.map(r => r.url).join(' '));
            req.resolve(data);
            await timers.flush();
            return req;
        },
        async resolveByUrl(fragment, data) {
            const req = geocodeRequests.find(r => !r.resolved && r.url.includes(fragment));
            if (!req) throw new Error('no pending request matching ' + fragment);
            req.resolve(data);
            await timers.flush();
            return req;
        },

        cardElement(nodeId) {
            const cards = grid.querySelectorAll('.ov-nc[data-node-id]');
            return cards.find(c => c.dataset.nodeId === nodeId) || null;
        },
        cardText(nodeId) {
            const card = api.cardElement(nodeId);
            if (!card) return null;
            const el = card.querySelector('.ov-nc-loc-txt');
            return el ? el.textContent.trim() : null;
        },
        cardKeys() {
            return grid.querySelectorAll('.ov-nc[data-node-id]').map(c => [c.dataset.nodeId, c.dataset.geoKey]);
        },
    };
    return api;
}

/* Make a node object shaped like meshState.nodes entries. */
export function makeNode(nodeId, lat, lon, extra = {}) {
    return {
        node_id: nodeId,
        latitude: lat,
        longitude: lon,
        lastHeard: 1000,
        long_name: 'Node ' + nodeId,
        short_name: nodeId.slice(-2),
        snr: 3.5,
        rssi: -80,
        battery_level: 70,
        voltage: 3.9,
        ...extra,
    };
}
