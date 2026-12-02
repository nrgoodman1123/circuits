/*
 * Test harness: loads the simulator's browser scripts (js/*.js) into a sandbox, exactly as the
 * page does, and provides small helpers for building circuits and comparing numbers.
 *
 * The editor, plot and app modules need a real browser (canvas, DOM) and are not loaded; they are
 * covered by manual checks in the browser.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
// Same order as index.html, without the DOM-only modules (editor, plot, app).
const SCRIPTS = ['units', 'components', 'parts-active', 'solver', 'netlist', 'equivalents', 'expr', 'plot', 'spice', 'examples'];

/** A fresh, isolated copy of the simulator (window.CS). */
function loadCS() {
  const ctx = { console };
  ctx.window = ctx;
  // Labels measure their text with a canvas; a fixed-width stand-in is enough here.
  ctx.document = {
    createElement: () => ({ getContext: () => ({ font: '', measureText: (t) => ({ width: String(t).length * 6 }) }) }),
  };
  vm.createContext(ctx);
  for (const name of SCRIPTS) {
    const file = path.join(ROOT, 'js', name + '.js');
    vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
  }
  return ctx.CS;
}

const CS = loadCS();
const T = CS.components.types;

/** Fill in default parameter values the way the editor does. */
function withDefaults(c) {
  for (const p of T[c.type].params) if (c[p.key] === undefined) c[p.key] = p.default;
  return c;
}

/**
 * Build a netlist from parts whose terminals are tied to named nodes ('0' = ground), using net
 * labels so no wire geometry is needed:
 *   build([['vsource', 10, 'V1', ['A', '0']], ['resistor', 1e3, 'R1', ['A', '0']]])
 * Each part is [type, value, name, nodes[], extraProps].
 */
function build(parts) {
  const comps = [];
  let id = 1, x = 0;
  for (const [type, value, name, nodes, extra] of parts) {
    if (!T[type]) throw new Error(`unknown part type ${type}`);
    const c = withDefaults({ id: 'c' + id++, type, x, y: 0, rot: 0, value, name, ...(extra || {}) });
    comps.push(c);
    const pins = CS.components.terminalPositions(c);
    if (pins.length !== nodes.length) throw new Error(`${name}: expected ${pins.length} nodes, got ${nodes.length}`);
    pins.forEach(([tx, ty], i) => {
      comps.push({ id: 'c' + id++, type: 'label', x: tx, y: ty, rot: 0, name: nodes[i] === '0' ? 'GND' : nodes[i] });
    });
    x += 12; // keep parts far apart so only the labels connect them
  }
  return CS.netlist.build({ components: comps, wires: [] });
}

/** Circuit + netlist of a built-in example (ids and defaults filled in like the editor does). */
function example(id) {
  const ex = CS.examples.find((e) => e.id === id);
  if (!ex) throw new Error(`no example ${id}`);
  const circuit = JSON.parse(JSON.stringify(ex.circuit));
  let k = 1;
  circuit.components.forEach((c) => { c.id = 'c' + k++; withDefaults(c); });
  circuit.wires.forEach((w) => { w.id = 'w' + k++; });
  return { ex, circuit, nl: CS.netlist.build(circuit) };
}

const nodeIndex = (nl, name) => {
  const info = nl.nodeInfo.find((n) => n.name.toLowerCase() === name.toLowerCase());
  if (!info) throw new Error(`no node ${name}; nodes: ${nl.nodeInfo.map((n) => n.name).join(', ')}`);
  return info.node;
};
const element = (nl, name) => {
  const el = nl.elements.find((e) => e.comp.name === name);
  if (!el) throw new Error(`no part ${name}`);
  return el;
};

/** DC operating point → { v(name), i(part), ti(part), res }. */
function op(nl) {
  const res = CS.solver.dcOperatingPoint(nl);
  const f = res.frames[0];
  return {
    res,
    v: (name) => f.v[nodeIndex(nl, name)],
    i: (part) => f.i[element(nl, part).index],
    ti: (part) => f.ti[element(nl, part).index],
  };
}

/** assert |actual − expected| ≤ max(abs, rel·|expected|). */
function approx(actual, expected, { rel = 1e-6, abs = 1e-12 } = {}, msg = '') {
  const tol = Math.max(abs, rel * Math.abs(expected));
  assert.ok(Number.isFinite(actual), `${msg} expected a finite number, got ${actual}`);
  assert.ok(Math.abs(actual - expected) <= tol,
    `${msg} expected ${expected} ± ${tol.toPrecision(3)}, got ${actual} (off by ${Math.abs(actual - expected).toPrecision(3)})`);
}

const par = (...r) => 1 / r.reduce((s, x) => s + 1 / x, 0);
const mag = (z) => Math.hypot(z[0], z[1]);
const phaseDeg = (z) => (Math.atan2(z[1], z[0]) * 180) / Math.PI;

module.exports = { CS, T, loadCS, build, example, nodeIndex, element, op, approx, par, mag, phaseDeg, withDefaults };
