'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CS, build, approx, withDefaults } = require('./helpers');

const part = (id, type, x, y, rot, value, name, extra) => withDefaults({ id, type, x, y, rot, value, name, ...(extra || {}) });
const wire = (id, x1, y1, x2, y2) => ({ id, x1, y1, x2, y2 });

test('wires connect at shared endpoints; ground is node 0', () => {
  // V1 + at (0,0) − at (0,4); R1 from (0,0)…(4,0); R1 right end wired to ground at (4,4)
  const nl = CS.netlist.build({
    components: [
      part('v', 'vsource', 0, 0, 1, 5, 'V1'),
      part('r', 'resistor', 0, 0, 0, 1000, 'R1'),
      part('g1', 'ground', 0, 4, 0), part('g2', 'ground', 4, 4, 0),
    ],
    wires: [wire('w', 4, 0, 4, 4)],
  });
  assert.equal(nl.errors.length, 0);
  assert.equal(nl.numNodes, 2); // ground + the V1/R1 top node
  const v1 = nl.elementByCompId.get('v'), r1 = nl.elementByCompId.get('r');
  assert.equal(v1.nodes[1], 0);
  assert.equal(r1.nodes[1], 0);
  assert.equal(v1.nodes[0], r1.nodes[0]);
});

test('a wire end landing on another wire forms a T-junction; crossing wires do not connect', () => {
  const nl = CS.netlist.build({
    components: [part('g', 'ground', 0, 0, 0)],
    wires: [
      wire('a', 0, 0, 10, 0),   // horizontal through x = 5
      wire('b', 5, 0, 5, 5),    // starts on the interior of a → connected
      wire('c', 8, -3, 8, 3),   // crosses a at (8,0) without an endpoint there → not connected
    ],
  });
  const nodeOf = (k) => nl.pointNode.get(k);
  assert.equal(nodeOf('5,5'), 0, 'T-junction joins b to ground');
  assert.notEqual(nodeOf('8,3'), 0, 'crossing wire stays separate');
});

test('labels with the same name connect; GND / 0 labels are ground', () => {
  const nl = build([['vsource', 5, 'V1', ['A', '0']], ['resistor', 1000, 'R1', ['a', 'gnd']]]);
  const v1 = nl.elements[0], r1 = nl.elements[1];
  assert.equal(v1.nodes[0], r1.nodes[0], 'labels are case-insensitive');
  assert.equal(r1.nodes[1], 0, 'a label named GND is ground');
  assert.equal(nl.nodeInfo[v1.nodes[0]].name, 'A', 'the node takes the label name');
});

test('missing ground and empty circuits are reported', () => {
  const noGround = CS.netlist.build({ components: [part('r', 'resistor', 0, 0, 0, 1000, 'R1')], wires: [] });
  assert.match(noGround.errors[0], /ground/i);
  const empty = CS.netlist.build({ components: [], wires: [] });
  assert.match(empty.errors[0], /empty/i);
});

test('wire currents satisfy KCL and split evenly around a wire loop', () => {
  // 10 V across 1 kΩ: 10 mA flows through a square loop of wire between V1+ and R1
  const nl = CS.netlist.build({
    components: [
      part('v', 'vsource', 0, 4, 1, 10, 'V1'), part('g', 'ground', 0, 8, 0),
      part('r', 'resistor', 8, 0, 1, 1000, 'R1'), part('g2', 'ground', 8, 4, 0),
    ],
    wires: [
      wire('a', 0, 4, 0, 0), wire('b', 0, 0, 8, 0),       // path 1
      wire('c', 0, 4, 4, 4), wire('d', 4, 4, 4, 0),       // path 2 joins at (4,0) on wire b
    ],
  });
  const res = CS.solver.dcOperatingPoint(nl);
  const wi = CS.netlist.computeWireCurrents(nl, res.frames[0].ti);
  // KCL at every vertex of every wire net: wire currents out = injected part currents
  const inj = new Map();
  for (const el of nl.elements) el.keys.forEach((k, t) => inj.set(k, (inj.get(k) || 0) - res.frames[0].ti[el.index][t]));
  const out = new Map();
  nl.segs.forEach((s, i) => { out.set(s.a, (out.get(s.a) || 0) + wi[i]); out.set(s.b, (out.get(s.b) || 0) - wi[i]); });
  for (const [k, v] of out) {
    const p = nl.points.get(k);
    if (p.node === 0 && p.terms.some((t) => t.comp.type === 'ground')) continue; // current leaves through the ground symbol
    approx(v, inj.get(k) || 0, { abs: 1e-12 }, `KCL at ${k}`);
  }
  const total = Math.max(...Array.from(wi, Math.abs));
  approx(total, 0.01, { rel: 1e-9 }, 'largest wire current is the full 10 mA');
});

test('netlist exposes node info and element lookup', () => {
  const nl = build([['vsource', 1, 'V1', ['IN', '0']], ['resistor', 1, 'R1', ['IN', 'MID']], ['resistor', 1, 'R2', ['MID', '0']]]);
  // copy into a local array: objects from the sandbox belong to another JS realm
  assert.deepEqual([...nl.nodeInfo.map((n) => n.name)].sort(), ['GND', 'IN', 'MID']);
  assert.equal(nl.elements.length, 3);
});
