// Pruebas de la vida de las pestañas de Consolas: apertura, cambio, cierre y
// restauración, con localStorage, URL y recursos (xterm/WebSocket) alineados.
// Se ejecutan con: node --test tests/js/consoles.test.mjs
import test from "node:test";
import assert from "node:assert/strict";

import { FakeElement, loadConsolesPage } from "./fake-browser.mjs";

const CATALOG = [
  { kind: "kvm", id: "vm-1", name: "srv-web", label: "KVM" },
  { kind: "kvm", id: "vm-2", name: "srv-db", label: "KVM" },
  { kind: "lxc", id: "web", name: "web", label: "LXC" },
  { kind: "docker", id: "cache", name: "cache", label: "Docker" },
];

const K1 = "kvm/vm-1";
const K2 = "kvm/vm-2";
const KL = "lxc/web";
const KD = "docker/cache";

// Los paneles y pestañas se crean con innerHTML (texto); el botón de cerrar
// se busca por clase, así que se le añade un hijo con esa clase al pulsar.
function closeButton(page, key) {
  const tab = page.findTab(key);
  if (!tab) return;
  let button = tab.find((child) => child.classList.contains("tab-close"));
  if (!button) {
    button = new FakeElement("button");
    button.className = "tab-close";
    tab.appendChild(button);
  }
  tab.dispatch("click", { target: button });
}

function openAll(page, keys) {
  // Las máquinas ya están en el catálogo: abrirlas con el selector.
  keys.forEach((key) => page.addMachine(key));
}

function assertState(page, expectedTabs, expectedActive) {
  assert.deepEqual(page.storageValue().tabs, expectedTabs, "orden de pestañas guardado");
  assert.equal(page.storageValue().active, expectedActive, "pestaña activa guardada");
  assert.deepEqual(
    page.tabElements().map((tab) => tab.dataset.key),
    expectedTabs,
    "pestañas visibles",
  );
  assert.deepEqual(
    page.paneElements().map((pane) => pane.dataset.key),
    expectedTabs,
    "paneles visibles",
  );
  const url = page.lastUrl();
  const params = new URLSearchParams(url.split("?")[1] || "");
  assert.deepEqual(params.getAll("m"), expectedTabs, "URL con las pestañas");
}

test("restaura las pestañas guardadas y prioriza la pestaña activa guardada", () => {
  const page = loadConsolesPage({
    catalog: CATALOG,
    storage: { tabs: [K1, K2, KL], active: K2 },
  });
  assertState(page, [K1, K2, KL], K2);
  assert.equal(page.activeTab().dataset.key, K2);
  assert.equal(page.empty.hidden, true);
  assert.equal(page.detail.hidden, false);
  // Solo la pestaña activa abre terminal y conexión al restaurar.
  assert.equal(page.terminals().length, 1);
  assert.equal(page.sockets().length, 1);
  assert.equal(page.terminalOn(K2).pane, page.findPane(K2));
});

test("el m de la URL tiene prioridad sobre la pestaña activa guardada", () => {
  const page = loadConsolesPage({
    catalog: [CATALOG[0], CATALOG[1], CATALOG[3]],
    storage: { tabs: [K1, K2], active: K1 },
    url: "/consoles?m=docker/cache",
  });
  assertState(page, [K1, K2, KD], KD);
  assert.equal(page.activeTab().dataset.key, KD);
});

test("si la pestaña activa guardada ya no existe cae en la última pestaña", () => {
  const page = loadConsolesPage({
    catalog: CATALOG,
    storage: { tabs: [K1, K2, KL], active: "kvm/borrada" },
  });
  assertState(page, [K1, K2, KL], KL);
  assert.equal(page.activeTab().dataset.key, KL);
});

test("si las pestañas guardadas ya no existen la página queda en estado vacío", () => {
  const page = loadConsolesPage({
    catalog: CATALOG,
    storage: { tabs: ["kvm/borrada", "lxc/antigua"], active: "kvm/borrada" },
  });
  assertState(page, [], null);
  assert.equal(page.empty.hidden, false);
  assert.equal(page.detail.hidden, true);
  assert.equal(page.terminals().length, 0);
  assert.equal(page.sockets().length, 0);
});

test("una máquina que ya no está en el catálogo se omite sin romper la restauración", () => {
  const page = loadConsolesPage({
    catalog: [CATALOG[0], CATALOG[2]],
    storage: { tabs: [K1, "kvm/retirada", KL], active: KL },
    url: "/consoles?m=kvm/retirada&m=lxc/web",
  });
  assertState(page, [K1, KL], KL);
  assert.equal(page.activeTab().dataset.key, KL);
});

test("abrir una pestaña nueva actualiza localStorage y la URL a la vez", () => {
  const page = loadConsolesPage({ catalog: CATALOG });
  page.addMachine(K1);
  assertState(page, [K1], K1);
  page.addMachine(K2);
  assertState(page, [K1, K2], K2);
  assert.equal(page.terminals().length, 2);
});

test("cambiar de pestaña solo hace fit y resize en la pestaña activa", () => {
  const page = loadConsolesPage({ catalog: CATALOG });
  openAll(page, [K1, K2]);
  page.raf.flush();
  const socket1 = page.socketFor(K1);
  const socket2 = page.socketFor(K2);
  socket1.open();
  socket2.open();
  page.raf.flush();
  socket1.sent.length = 0;
  socket2.sent.length = 0;
  const before = page.terminals().map((term) => term.addon.fitCount);

  page.clickTab(K1);
  page.raf.flush();

  assert.equal(page.activeTab().dataset.key, K1);
  assertState(page, [K1, K2], K1);
  // La terminal de K1 se acondicionó; la de K2 no volvió a hacer fit.
  assert.equal(page.terminals()[0].addon.fitCount, before[0] + 1);
  assert.equal(page.terminals()[1].addon.fitCount, before[1]);
  // Solo el websocket activo recibe el resize.
  assert.ok(socket1.sent.some((msg) => msg.type === "resize"));
  assert.ok(!socket2.sent.some((msg) => msg.type === "resize"));
});

test("cerrar la pestaña activa pasa a la vecina de la derecha y luego a la izquierda", () => {
  const page = loadConsolesPage({
    catalog: CATALOG,
    storage: { tabs: [K1, K2, KL], active: K2 },
  });
  closeButton(page, K2);
  assertState(page, [K1, KL], KL);
  assert.equal(page.activeTab().dataset.key, KL);

  closeButton(page, KL);
  assertState(page, [K1], K1);
  assert.equal(page.activeTab().dataset.key, K1);
});

test("cerrar una pestaña que no está activa no cambia la pestaña activa", () => {
  const page = loadConsolesPage({
    catalog: CATALOG,
    storage: { tabs: [K1, K2, KL], active: KL },
  });
  closeButton(page, K1);
  assertState(page, [K2, KL], KL);
  assert.equal(page.activeTab().dataset.key, KL);
  assert.equal(page.terminalOn(K2), null, "la pestaña no activa no se conecta");
});

test("cerrar la última pestaña deja el estado vacío y limpia la activa", () => {
  const page = loadConsolesPage({
    catalog: CATALOG,
    storage: { tabs: [K1], active: K1 },
  });
  closeButton(page, K1);
  assertState(page, [], null);
  assert.equal(page.empty.hidden, false);
  assert.equal(page.detail.hidden, true);
  assert.equal(page.tabElements().length, 0);
  assert.equal(page.paneElements().length, 0);
});

test("cerrar una pestaña libera su WebSocket, su xterm y sus elementos DOM", () => {
  const page = loadConsolesPage({ catalog: CATALOG });
  openAll(page, [K1, K2]);
  page.raf.flush();

  const socket = page.socketFor(K1);
  const terminal = page.terminalOn(K1);
  socket.open();

  const pane = page.findPane(K1);
  closeButton(page, K1);

  // DOM fuera.
  assert.equal(page.findTab(K1), undefined);
  assert.equal(page.findPane(K1), undefined);
  assert.equal(page.tabElements().length, 1);
  assert.equal(page.paneElements().length, 1);

  // Recursos fuera.
  assert.equal(socket.closeCalls, 1);
  assert.equal(socket.onmessage, null, "la conexión vieja no debe recibir mensajes");
  assert.equal(socket.onopen, null);
  assert.equal(terminal.disposed, true);
  assert.equal(terminal.pane, pane, "se destruyó la terminal de su propio panel");
  // Un mensaje tardío del socket no puede escribir en la terminal destruida.
  assert.doesNotThrow(() => {
    if (socket.onmessage) socket.onmessage({ data: "hola" });
  });
  assert.equal(terminal.written.length, 0);

  // La pestaña que queda sigue viva y activa.
  assert.equal(page.activeTab().dataset.key, K2);
  assert.equal(page.socketFor(K2).closeCalls, 0);
});

test("cerrar todas las pestañas una a una no deja conexiones vivas", () => {
  const page = loadConsolesPage({ catalog: CATALOG });
  openAll(page, [K1, K2, KL]);
  page.raf.flush();
  const sockets = page.sockets();
  const terms = page.terminals();

  closeButton(page, K2);
  closeButton(page, KL);
  closeButton(page, K1);

  assert.equal(page.tabElements().length, 0);
  assert.equal(page.paneElements().length, 0);
  assert.equal(page.storageValue().active, null);
  assert.deepEqual(page.storageValue().tabs, []);
  sockets.forEach((socket) => assert.equal(socket.closeCalls, 1));
  terms.forEach((term) => assert.equal(term.disposed, true));
});

test("un mensaje que llega tras cerrar la pestaña no escribe en la terminal", () => {
  const page = loadConsolesPage({ catalog: CATALOG });
  openAll(page, [K1, K2]);
  page.raf.flush();
  const socket = page.socketFor(K1);
  const terminal = page.terminalOn(K1);
  socket.open();
  socket.message("antes");

  closeButton(page, K1);

  // Aunque el navegador entregue el mensaje en vuelo, el manejador ya no existe.
  assert.equal(socket.onmessage, null);
  assert.equal(terminal.written.length, 1);
  assert.equal(terminal.written[0], "antes");
});
