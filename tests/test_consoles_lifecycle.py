"""Invariantes del ciclo de vida de las pestañas de Consolas.

La lógica vive en hangar/static/consoles.js y su comportamiento se prueba de
verdad en tests/js/consoles.test.mjs (Node, sin navegador). Aquí se comprueban
las invariantes textuales del fichero para que un cambio accidental no las
rompa aunque no se ejecute la suite de Node en este equipo.
"""
from pathlib import Path

CONSOLES_JS = Path(__file__).resolve().parent.parent / "hangar" / "static" / "consoles.js"


def test_consoles_js_exists():
    assert CONSOLES_JS.is_file()


def test_every_lifecycle_change_persists_tabs_and_active_tab():
    source = CONSOLES_JS.read_text(encoding="utf-8")
    # Una única función escribe localStorage y la URL juntas, y se llama al
    # abrir, activar, cerrar y al terminar de restaurar.
    assert "function persistState()" in source
    assert "localStorage.setItem" in source
    assert "history.replaceState" in source
    assert source.count("persistState();") >= 4


def test_restore_prefers_url_then_saved_active_then_last_tab():
    source = CONSOLES_JS.read_text(encoding="utf-8")
    assert "getAll(\"m\")" in source
    # El m de la URL manda; si no, la pestaña guardada; si no existe, la última.
    assert "saved.active && tabs.has(saved.active)" in source
    assert "[...tabs.keys()].pop()" in source


def test_closing_releases_websocket_terminal_and_dom():
    source = CONSOLES_JS.read_text(encoding="utf-8")
    assert "function releaseTab(" in source
    assert "ws.onmessage = null" in source
    assert "ws.close()" in source
    assert "term.dispose()" in source
    assert "state.tab.remove()" in source
    assert "state.pane.remove()" in source
