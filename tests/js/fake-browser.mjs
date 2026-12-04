// Entorno mínimo de navegador para ejecutar hangar/static/consoles.js fuera de
// un navegador. Solo implementa lo que usa la página: un DOM diminuto de
// elementos con dataset/clases, localStorage, WebSocket, xterm y requestAnimationFrame.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");

class FakeClassList {
  constructor() {
    this._set = new Set();
  }
  add(...names) { names.forEach((n) => n && this._set.add(n)); }
  remove(...names) { names.forEach((n) => this._set.delete(n)); }
  toggle(name, force) {
    const on = force === undefined ? !this._set.has(name) : Boolean(force);
    if (on) this._set.add(name); else this._set.delete(name);
    return on;
  }
  contains(name) { return this._set.has(name); }
}

export class FakeElement {
  constructor(tagName = "div") {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.parent = null;
    this.dataset = {};
    this.classList = new FakeClassList();
    this.attributes = new Map();
    this.hidden = false;
    this._html = "";
    this._text = "";
    this._listeners = new Map();
    this._style = {};
    this.id = "";
  }
  get className() { return [...this.classList._set].join(" "); }
  set className(value) {
    this.classList._set = new Set(String(value).split(/\s+/).filter(Boolean));
  }
  set innerHTML(value) { this._html = String(value); this.children = []; }
  get innerHTML() { return this._html; }
  set textContent(value) { this._text = String(value); }
  get textContent() { return this._text; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  addEventListener(type, fn) {
    const list = this._listeners.get(type) || [];
    list.push(fn);
    this._listeners.set(type, list);
  }
  removeEventListener(type, fn) {
    this._listeners.set(type, (this._listeners.get(type) || []).filter((x) => x !== fn));
  }
  dispatch(type, event = {}) {
    const handlers = this._listeners.get(type) || [];
    const payload = {
      type, target: event.target || this,
      preventDefault() {}, stopPropagation() {},
      ...event,
    };
    handlers.forEach((fn) => fn(payload));
  }
  closest(selector) {
    let node = this;
    if (selector.startsWith(".")) {
      const name = selector.slice(1);
      while (node) {
        if (node.classList?.contains(name)) return node;
        node = node.parent;
      }
    } else if (selector.startsWith("#")) {
      const id = selector.slice(1);
      while (node) {
        if (node.id === id) return node;
        node = node.parent;
      }
    }
    return null;
  }
  find(predicate) {
    for (const child of this.children) {
      if (predicate(child)) return child;
      const nested = child.find(predicate);
      if (nested) return nested;
    }
    return null;
  }
  findAll(predicate, out = []) {
    for (const child of this.children) {
      if (predicate(child)) out.push(child);
      child.findAll(predicate, out);
    }
    return out;
  }
  select() {}
  focus() {}
  attachCustomKeyEventHandler() {}
}

class FakeStorage {
  constructor(items = {}) { this.items = new Map(Object.entries(items)); }
  getItem(key) { return this.items.has(key) ? this.items.get(key) : null; }
  setItem(key, value) { this.items.set(key, String(value)); }
  removeItem(key) { this.items.delete(key); }
  clear() { this.items.clear(); }
}

export class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = FakeWebSocket.CONNECTING;
    this.binaryType = "blob";
    this.sent = [];
    this.closeCalls = 0;
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    this.onclose = null;
    FakeWebSocket.instances.push(this);
  }
  send(data) {
    if (this.readyState !== FakeWebSocket.OPEN) throw new Error("websocket no abierto");
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closeCalls += 1;
    this.readyState = FakeWebSocket.CLOSED;
    // Como un navegador: onclose se dispara de forma asíncrona.
    queueMicrotask(() => { this.onclose?.({ type: "close" }); });
  }
  // Utilidades de prueba ------------------------------------------------------
  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.({ type: "open" });
  }
  message(data) {
    if (this.readyState !== FakeWebSocket.OPEN) throw new Error("websocket cerrado");
    this.onmessage?.({ type: "message", data });
  }
}

export class FakeTerminal {
  static instances = [];
  constructor(options = {}) {
    this.options = { ...options };
    this.rows = 24;
    this.cols = 80;
    this.written = [];
    this.disposed = false;
    this.pane = null;
    this._dataHandlers = [];
    FakeTerminal.instances.push(this);
  }
  loadAddon(addon) { this.addon = addon; }
  open(parent) { this.pane = parent; }
  write(data) { this.written.push(typeof data === "string" ? data : String(data)); }
  focus() {}
  dispose() { this.disposed = true; }
  onData(fn) { this._dataHandlers.push(fn); }
  attachCustomKeyEventHandler() {}
  getSelection() { return ""; }
  paste() {}
  type(data) { this._dataHandlers.forEach((fn) => fn(data)); }
}

class FakeFitAddon {
  constructor() { this.fitCount = 0; }
  fit() { this.fitCount += 1; }
}

function buildDocument(scriptText) {
  const body = new FakeElement("body");
  const catalogScript = new FakeElement("script");
  catalogScript.id = "console-catalog";
  catalogScript.textContent = scriptText;
  body.appendChild(catalogScript);

  const ids = ["console-tab-list", "console-panes", "console-empty", "console-add", "active-detail"];
  const byId = new Map();
  for (const id of ids) {
    const el = new FakeElement(id === "console-add" ? "select" : "div");
    el.id = id;
    byId.set(id, el);
    body.appendChild(el);
  }
  return {
    body,
    getElementById: (id) => (id === "console-catalog" ? catalogScript : byId.get(id) || null),
    createElement: (tag) => new FakeElement(tag),
  };
}

/** Encola requestAnimationFrame y solo lo ejecuta con flush(), como un frame real. */
export function createRafQueue() {
  const queue = [];
  return {
    requestAnimationFrame: (fn) => { queue.push(fn); return queue.length; },
    flush: () => { while (queue.length) queue.shift()(0); },
    pending: () => queue.length,
  };
}

/**
 * Arranca consoles.js con el catálogo, localStorage y URL indicados.
 * `storage` puede ser un objeto {tabs, active} o null.
 */
export function loadConsolesPage({ catalog = [], storage = null, url = "/consoles" } = {}) {
  const doc = buildDocument(JSON.stringify(catalog));
  const localStorage = new FakeStorage(
    storage ? { "hangar.consoles.v1": JSON.stringify(storage) } : {},
  );
  const raf = createRafQueue();
  const location = {
    protocol: "http:",
    host: "127.0.0.1:8080",
    search: url.includes("?") ? url.slice(url.indexOf("?")) : "",
  };
  const historyCalls = [];
  const history = { replaceState(state, title, next) { historyCalls.push(next); } };

  const termBefore = FakeTerminal.instances.length;
  const wsBefore = FakeWebSocket.instances.length;

  const context = vm.createContext({
    document: doc,
    window: { addEventListener() {}, removeEventListener() {} },
    localStorage,
    location,
    history,
    requestAnimationFrame: raf.requestAnimationFrame,
    URLSearchParams,
    WebSocket: FakeWebSocket,
    Terminal: FakeTerminal,
    FitAddon: { FitAddon: FakeFitAddon },
    navigator: {},
    Uint8Array,
    console,
  });
  const read = (name) => fs.readFileSync(path.join(ROOT, "hangar/static", name), "utf8");
  vm.runInContext(read("xterm-keys.js"), context, { filename: "xterm-keys.js" });
  vm.runInContext(read("consoles.js"), context, { filename: "consoles.js" });

  const terminals = () => FakeTerminal.instances.slice(termBefore);
  const sockets = () => FakeWebSocket.instances.slice(wsBefore);
  const tabElements = () => doc.getElementById("console-tab-list").children;
  const paneElements = () => doc.getElementById("console-panes").children
    .filter((el) => el.classList.contains("console-pane"));

  const findTab = (key) => tabElements().find((child) => child.dataset.key === key);
  const findPane = (key) => paneElements().find((child) => child.dataset.key === key);
  const socketFor = (key) => {
    const [kind, id] = key.split("/");
    return sockets().find((ws) => ws.url.includes(`/m/${kind}/${encodeURIComponent(id)}/console/ws`));
  };

  return {
    doc,
    tabsBar: doc.getElementById("console-tab-list"),
    panes: doc.getElementById("console-panes"),
    empty: doc.getElementById("console-empty"),
    add: doc.getElementById("console-add"),
    detail: doc.getElementById("active-detail"),
    localStorage,
    historyCalls,
    raf,
    terminals,
    sockets,
    tabElements,
    paneElements,
    findTab,
    findPane,
    socketFor,
    terminalOn: (key) => terminals().find((term) => term.pane === findPane(key)) || null,
    storageValue: () => {
      const raw = localStorage.getItem("hangar.consoles.v1");
      return raw ? JSON.parse(raw) : null;
    },
    lastUrl: () => historyCalls[historyCalls.length - 1],
    activeTab: () => tabElements().find((el) => el.classList.contains("active")) || null,
    clickTab: (key) => findTab(key)?.dispatch("click", { target: findTab(key) }),
    closeTab: (key) => {
      const tab = findTab(key);
      const close = tab?.find((child) => child.classList.contains("tab-close"));
      if (close) {
        close.parent = tab;
        tab.dispatch("click", { target: close });
      }
    },
    /** Simula elegir una máquina en «Añadir consola». */
    addMachine: (key) => {
      const option = new FakeElement("option");
      option.value = key;
      const select = doc.getElementById("console-add");
      select.value = key;
      select.dispatch("change", { target: select });
    },
  };
}
