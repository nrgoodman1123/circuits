/*
 * Resizable panels. Each drag handle (a thin bar on a panel edge) changes one CSS variable on
 * <html>; the grid layout reads those variables. Sizes are remembered in localStorage.
 *
 *   --tool-w   width of the parts toolbar (left)
 *   --side-w   width of the sidebar (right)
 *   --plot-h   height of the plot panel (bottom)
 *   --expr-w   width of the expression list inside the plot panel
 *
 * Drag a handle to resize, double-click it to reset, or focus it and use the arrow keys.
 */
(function (CS) {
  'use strict';
  const KEY = 'circuit-sim-layout';
  const root = document.documentElement;

  // name → { css var, default px, axis, sign (+1: dragging right/down grows), limits(px) }
  const SIZES = {
    tool: { v: '--tool-w', def: 124, axis: 'x', sign: 1, min: 96, max: () => 260 },
    side: { v: '--side-w', def: 310, axis: 'x', sign: -1, min: 220, max: () => Math.max(240, window.innerWidth * 0.6) },
    plot: { v: '--plot-h', def: 300, axis: 'y', sign: -1, min: 120, max: () => Math.max(160, centerHeight() - 80) },
    expr: { v: '--expr-w', def: 300, axis: 'x', sign: 1, min: 160, max: () => Math.max(200, plotWidth() - 220) },
  };
  const centerHeight = () => { const c = document.querySelector('.center'); return c ? c.clientHeight : window.innerHeight; };
  const plotWidth = () => { const p = document.getElementById('tran-panel'); return p && p.clientWidth ? p.clientWidth : window.innerWidth; };

  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { saved = {}; }

  const clamp = (name, px) => {
    const s = SIZES[name];
    return Math.round(Math.max(s.min, Math.min(s.max(), px)));
  };
  const current = (name) => saved[name] || SIZES[name].def;

  function apply(name, px, persist = true) {
    if (px == null) { delete saved[name]; root.style.removeProperty(SIZES[name].v); }
    else { saved[name] = px; root.style.setProperty(SIZES[name].v, px + 'px'); }
    if (persist) { try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (e) { /* storage unavailable */ } }
  }

  function attach(handle) {
    const name = handle.dataset.split, s = SIZES[name];
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', s.axis === 'x' ? 'vertical' : 'horizontal');
    handle.tabIndex = 0;
    handle.title = 'Drag to resize · double-click to reset';

    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      const start = s.axis === 'x' ? e.clientX : e.clientY, size0 = current(name);
      document.body.classList.add('resizing', s.axis === 'x' ? 'resizing-x' : 'resizing-y');
      handle.classList.add('dragging');
      const move = (ev) => {
        const d = (s.axis === 'x' ? ev.clientX : ev.clientY) - start;
        apply(name, clamp(name, size0 + s.sign * d), false);
      };
      const up = (ev) => {
        if (ev && ev.type === 'pointerup') move(ev);
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        document.body.classList.remove('resizing', 'resizing-x', 'resizing-y');
        handle.classList.remove('dragging');
        apply(name, current(name));
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
    handle.addEventListener('dblclick', () => apply(name, null));
    handle.addEventListener('keydown', (e) => {
      const grow = s.axis === 'x' ? { ArrowRight: 1, ArrowLeft: -1 } : { ArrowDown: 1, ArrowUp: -1 };
      if (!(e.key in grow)) return;
      e.preventDefault();
      e.stopPropagation();
      apply(name, clamp(name, current(name) + s.sign * grow[e.key] * (e.shiftKey ? 64 : 16)));
    });
  }

  function init() {
    for (const name of Object.keys(saved)) {
      if (SIZES[name] && saved[name] > 0) root.style.setProperty(SIZES[name].v, saved[name] + 'px');
      else delete saved[name];
    }
    document.querySelectorAll('[data-split]').forEach(attach);
    // Keep stored sizes valid when the window shrinks.
    window.addEventListener('resize', () => {
      for (const name of Object.keys(saved)) {
        const c = clamp(name, saved[name]);
        if (c !== saved[name]) apply(name, c);
      }
    });
  }

  CS.layout = { init, reset: () => Object.keys(SIZES).forEach((n) => apply(n, null)) };
})(window.CS = window.CS || {});
