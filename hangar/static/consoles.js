// Varias consolas xterm.js en pestañas, dentro de la misma ventana.
(() => {
  const catalog = JSON.parse(document.getElementById("console-catalog").textContent || "[]");
  const byKey = new Map(catalog.map((m) => [`${m.kind}/${m.id}`, m]));
  const tabs = new Map();
  const tabList = document.getElementById("console-tab-list");
  const panes = document.getElementById("console-panes");
  const empty = document.getElementById("console-empty");
  const add = document.getElementById("console-add");
  const detail = document.getElementById("active-detail");
  let activeKey = null;
  const STORAGE_KEY = "hangar.consoles.v1";

  const keyOf = (m) => `${m.kind}/${m.id}`;

  function loadState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      if (saved && Array.isArray(saved.tabs)) {
        return {
          tabs: saved.tabs.filter((key) => typeof key === "string"),
          active: typeof saved.active === "string" ? saved.active : null,
        };
      }
    } catch (error) {
      // localStorage puede estar deshabilitado; se sigue usando la URL.
    }
    return { tabs: [], active: null };
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        tabs: [...tabs.keys()],
        active: activeKey,
      }));
    } catch (error) {
      // Sin persistencia local: la URL de la página sigue sirviendo.
    }
  }

  const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));

  const wsUrl = (m) => {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    return `${proto}://${location.host}/m/${encodeURIComponent(m.kind)}`
      + `/${encodeURIComponent(m.id)}/console/ws`;
  };

  // Estado en disco y URL: siempre reflejan el mismo orden de pestañas y la
  // pestaña activa que se ve en la página. Se llama tras abrir, activar o
  // cerrar una pestaña (y al terminar de restaurar).
  function persistState() {
    saveState();
    const params = new URLSearchParams();
    tabs.forEach((state) => params.append("m", state.key));
    const query = params.toString();
    history.replaceState(null, "", `/consoles${query ? `?${query}` : ""}`);
  }

  function syncSelection() {
    tabs.forEach((state, key) => {
      const selected = key === activeKey;
      state.tab.classList.toggle("active", selected);
      state.tab.setAttribute("aria-selected", selected ? "true" : "false");
      state.pane.classList.toggle("active", selected);
    });
  }

  // La interfaz sin pestañas activas (o sin pestañas) debe enseñar el estado
  // vacío, no un panel en blanco con la «Ficha» de una máquina ya cerrada.
  function syncChrome() {
    const state = tabs.get(activeKey);
    detail.hidden = !state;
    if (state) {
      detail.href = `/m/${encodeURIComponent(state.m.kind)}/${encodeURIComponent(state.m.id)}`;
    }
    empty.hidden = tabs.size > 0;
  }

  // activateNow = false se usa al restaurar: las pestañas se crean en orden,
  // pero solo la activa abre terminal y websocket.
  function openTab(m, activateNow = true) {
    const key = keyOf(m);
    const existing = tabs.get(key);
    if (existing) {
      if (activateNow) activate(key);
      return existing;
    }

    const tab = document.createElement("div");
    tab.className = "console-tab";
    tab.dataset.key = key;
    tab.setAttribute("role", "tab");
    tab.tabIndex = 0;
    tab.innerHTML = `<span class="badge ${escapeHtml(m.kind)}">${escapeHtml(m.label)}</span>`
      + `<span class="tab-name">${escapeHtml(m.name)}</span>`
      + `<button class="tab-close" type="button" aria-label="Cerrar ${escapeHtml(m.name)}">×</button>`;
    tabList.appendChild(tab);

    const pane = document.createElement("div");
    pane.className = "console-pane";
    pane.dataset.key = key;
    panes.appendChild(pane);

    const state = {
      key, m, tab, pane, term: null, fit: null, ws: null, closed: false,
    };
    tabs.set(key, state);
    tab.addEventListener("click", (event) => {
      if (event.target.closest(".tab-close")) {
        closeTab(key);
        return;
      }
      activate(key);
    });
    tab.addEventListener("keydown", (event) => {
      if (event.target.closest(".tab-close")) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        activate(key);
      }
    });
    if (activateNow) {
      activate(key);
    } else {
      syncSelection();
    }
    return state;
  }

  function activate(key) {
    const state = tabs.get(key);
    if (!state || state.closed) return;
    activeKey = key;
    syncSelection();
    syncChrome();
    if (!state.term) {
      createTerminal(state);
    } else {
      scheduleFit(state);
    }
    persistState();
  }

  function scheduleFit(state) {
    const key = state.key;
    requestAnimationFrame(() => {
      // Al cambiar de pestaña, los frames pendientes de la anterior ya no
      // deben gastar fit ni mandar un resize a un panel oculto.
      if (state.closed || activeKey !== key || !state.fit) return;
      state.fit.fit();
      state.term?.focus();
      sendResize(state);
    });
  }

  function createTerminal(state) {
    const key = state.key;
    const term = new Terminal({
      cursorBlink: true, fontSize: 14, scrollback: 5000,
      fontFamily: 'ui-monospace, "JetBrains Mono", Menlo, monospace',
      theme: { background: "#0b0e12", foreground: "#e6e8eb", cursor: "#e6e8eb" },
    });
    const fit = new FitAddon.FitAddon();
    term.loadAddon(fit);
    attachTerminalClipboard(term);
    term.open(state.pane);
    state.term = term;
    state.fit = fit;

    const ws = new WebSocket(wsUrl(state.m));
    ws.binaryType = "arraybuffer";
    state.ws = ws;
    ws.onopen = () => {
      if (state.closed) return;
      state.tab.classList.remove("offline");
      // Si se cambió de pestaña mientras conectaba, el fit llegará al activarla.
      if (activeKey === key) scheduleFit(state);
    };
    ws.onmessage = (event) => {
      // Una conexión cerrada no debe seguir escribiendo en un xterm destruido.
      if (state.closed) return;
      term.write(typeof event.data === "string" ? event.data : new Uint8Array(event.data));
    };
    ws.onclose = () => {
      if (state.closed || state.ws !== ws) return;
      state.tab.classList.add("offline");
      if (state.term) state.term.options.cursorBlink = false;
    };
    term.onData((data) => {
      if (state.closed || ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ type: "input", data }));
    });
    scheduleFit(state);
  }

  function sendResize(state) {
    if (state.closed || activeKey !== state.key) return;
    if (state.term && state.ws?.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify({
        type: "resize", rows: state.term.rows, cols: state.term.cols,
      }));
    }
  }

  function releaseTab(state) {
    state.closed = true;
    const ws = state.ws;
    state.ws = null;
    if (ws) {
      // Quitar los manejadores antes de cerrar: ningún mensaje en vuelo puede
      // llegar al terminal que estamos a punto de destruir.
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try { ws.close(); } catch (error) { /* ya cerrado */ }
    }
    const term = state.term;
    state.term = null;
    state.fit = null;
    if (term) {
      try { term.dispose(); } catch (error) { /* ya destruido */ }
    }
    state.tab.remove();
    state.pane.remove();
  }

  function closeTab(key) {
    const state = tabs.get(key);
    if (!state) return;
    const wasActive = activeKey === key;
    const order = [...tabs.keys()];
    const index = order.indexOf(key);

    releaseTab(state);
    tabs.delete(key);

    updateAdd();
    if (!wasActive) {
      persistState();
      return;
    }
    // Vecina de la derecha; si era la última, la de la izquierda.
    const remaining = [...tabs.keys()];
    activeKey = remaining.length ? remaining[Math.min(index, remaining.length - 1)] : null;
    if (activeKey) {
      activate(activeKey);
    } else {
      syncSelection();
      syncChrome();
      persistState();
    }
  }

  function updateAdd() {
    add.innerHTML = "";
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = catalog.length ? "Añadir consola…" : "No hay máquinas encendidas";
    add.appendChild(placeholder);

    let available = 0;
    catalog.forEach((m) => {
      if (tabs.has(keyOf(m))) return;
      const option = document.createElement("option");
      option.value = keyOf(m);
      option.textContent = `${m.name} · ${m.label}`;
      add.appendChild(option);
      available += 1;
    });
    if (catalog.length && !available) placeholder.textContent = "Todas abiertas";
    add.disabled = available === 0;
  }

  add.addEventListener("change", () => {
    const machine = byKey.get(add.value);
    if (machine) openTab(machine);
    add.value = "";
    updateAdd();
  });

  window.addEventListener("resize", () => {
    const state = tabs.get(activeKey);
    if (state?.fit) {
      state.fit.fit();
      sendResize(state);
    }
  });

  // Primero las pestañas guardadas y luego las que pida la URL. Así, al volver
  // desde «Máquinas» o «Ficha», se recuperan las consolas que estaban abiertas.
  // Las que ya no están en el catálogo del servidor se omiten sin error.
  const requested = new URLSearchParams(location.search).getAll("m");
  const saved = loadState();
  const keys = [];
  saved.tabs.forEach((key) => {
    if (byKey.has(key) && !keys.includes(key)) keys.push(key);
  });
  requested.forEach((key) => {
    if (byKey.has(key) && !keys.includes(key)) keys.push(key);
  });
  keys.forEach((key) => openTab(byKey.get(key), false));

  // Prioridad al m de la URL; después la pestaña guardada y, si esa ya no
  // existe, la última pestaña abierta.
  let target = null;
  if (requested.length) {
    target = [...requested].reverse().find((key) => tabs.has(key)) || null;
  }
  if (!target && saved.active && tabs.has(saved.active)) target = saved.active;
  if (!target && tabs.size) target = [...tabs.keys()].pop() || null;

  if (target) {
    activate(target);
  } else {
    activeKey = null;
    syncSelection();
    syncChrome();
    persistState();
  }
  updateAdd();
})();
