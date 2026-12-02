'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CS, build, example, op, approx } = require('./helpers');

test('linear: voltage divider and Wheatstone bridge', () => {
  const d = op(example('divider').nl);
  approx(d.v('N2'), 10 * 2000 / 3000, { rel: 1e-9 });
  approx(d.i('R1'), 10 / 3000, { rel: 1e-9 });
  approx(d.i('V1'), -10 / 3000, { rel: 1e-9 }, 'source current flows − → + inside, so it is negative');

  const b = op(example('bridge').nl);
  approx(b.v('N2'), 60 / 11, { rel: 1e-9 }); // solved by hand with nodal analysis: 5.4545 V
  approx(b.v('N3'), 50 / 11, { rel: 1e-9 });
  approx(b.i('R5'), (60 / 11 - 50 / 11) / 500, { rel: 1e-9 });
});

test('current source, capacitor open, inductor short at DC', () => {
  const r = op(build([['isource', 1e-3, 'I1', ['0', 'A']], ['resistor', 1000, 'R1', ['A', '0']]]));
  approx(r.v('A'), 1, { rel: 1e-9 }, 'I flows ground → through source → A');
  const lc = op(build([['vsource', 5, 'V1', ['A', '0']], ['inductor', 1e-3, 'L1', ['A', 'B']], ['resistor', 100, 'R1', ['B', 'C']], ['capacitor', 1e-6, 'C1', ['C', '0']]]));
  approx(lc.v('B'), 5, { rel: 1e-9 }, 'inductor: no DC drop');
  approx(lc.v('C'), 5, { rel: 1e-6 }, 'capacitor: no DC current');
  approx(lc.i('C1'), 0, { abs: 1e-12 });
});

test('a loop of voltage sources is reported as unsolvable', () => {
  const nl = build([['vsource', 5, 'V1', ['A', '0']], ['vsource', 3, 'V2', ['A', '0']]]);
  assert.throws(() => CS.solver.dcOperatingPoint(nl), /cannot be solved/);
  const lShort = build([['vsource', 5, 'V1', ['A', '0']], ['inductor', 1e-3, 'L1', ['A', '0']]]);
  assert.throws(() => CS.solver.dcOperatingPoint(lShort), /cannot be solved/);
});

test('VAC: its DC value is the offset; it is shorted in series and left open across a DC source', () => {
  const series = op(build([['vsource', 5, 'V1', ['A', '0']], ['acsource', 1, 'VS', ['B', 'A'], { offset: 0 }], ['resistor', 1000, 'R1', ['B', '0']]]));
  approx(series.v('B'), 5, { rel: 1e-9 }, 'zero-offset VAC is a short');
  const offset = op(build([['acsource', 1, 'VS', ['A', '0'], { offset: 2 }], ['resistor', 1000, 'R1', ['A', '0']]]));
  approx(offset.v('A'), 2, { rel: 1e-9 }, 'offset is the DC value');
  const parallel = op(build([['vsource', 5, 'V1', ['A', '0']], ['acsource', 1, 'VS', ['A', '0']], ['resistor', 1000, 'R1', ['A', '0']]]));
  approx(parallel.v('A'), 5, { rel: 1e-9 }, 'VAC across a DC source is left open instead of failing');
  assert.equal(parallel.res.acOpened.length, 1);
});

test('dependent sources: magnitude and polarity', () => {
  approx(op(build([['vsource', 1, 'V1', ['A', '0']], ['vcvs', 10, 'E1', ['A', '0', 'O', '0']], ['resistor', 1e3, 'RL', ['O', '0']]])).v('O'), 10, { rel: 1e-9 });
  const g = op(build([['vsource', 2, 'V1', ['A', '0']], ['vccs', 1e-3, 'G1', ['A', '0', 'O', '0']], ['resistor', 1e3, 'RL', ['O', '0']]]));
  approx(g.v('O'), -2, { rel: 1e-9 }, 'VCCS current flows o+ → through source → o−');
  approx(g.i('G1'), 2e-3, { rel: 1e-9 });
  const h = op(build([['vsource', 5, 'V1', ['A', '0']], ['resistor', 1e3, 'R1', ['A', 'B']], ['ccvs', 500, 'H1', ['B', '0', 'O', '0']], ['resistor', 1e3, 'RL', ['O', '0']]]));
  approx(h.v('O'), 2.5, { rel: 1e-9 }, 'V = r·i_x with i_x = 5 mA');
  approx(h.v('B'), 0, { abs: 1e-12 }, 'the sense port is a 0 V short');
  const f = op(build([['vsource', 1, 'V1', ['A', '0']], ['resistor', 1e3, 'R1', ['A', 'B']], ['cccs', 10, 'F1', ['B', '0', 'O', '0']], ['resistor', 100, 'RL', ['O', '0']]]));
  approx(f.v('O'), -1, { rel: 1e-9 });
});

test('op-amp: inverting / non-inverting gain with finite A, saturation, comparator', () => {
  const A = 1e5;
  const inv = op(build([['vsource', 1, 'V1', ['IN', '0']], ['resistor', 1e3, 'R1', ['IN', 'M']], ['resistor', 1e4, 'RF', ['M', 'OUT']], ['opamp', A, 'U1', ['0', 'M', 'OUT'], { vsat: 0 }]]));
  approx(inv.v('OUT'), -10 / (1 + 11 / A), { rel: 1e-6 });
  approx(inv.v('M'), 0, { abs: 2e-4 }, 'virtual ground');
  const ni = op(build([['vsource', 0.5, 'V1', ['IN', '0']], ['resistor', 1e3, 'R1', ['M', '0']], ['resistor', 1e4, 'RF', ['M', 'OUT']], ['opamp', A, 'U1', ['IN', 'M', 'OUT'], { vsat: 0 }]]));
  approx(ni.v('OUT'), 5.5 / (1 + 11 / A), { rel: 1e-6 });
  // With the default ±15 V rails, the tanh soft limit costs a little gain well below the rail.
  const soft = op(build([['vsource', 1, 'V1', ['IN', '0']], ['resistor', 1e3, 'R1', ['IN', 'M']], ['resistor', 1e4, 'RF', ['M', 'OUT']], ['opamp', A, 'U1', ['0', 'M', 'OUT']]]));
  approx(soft.v('OUT'), -10, { rel: 1e-3 });
  const sat = op(build([['vsource', 2, 'V1', ['IN', '0']], ['resistor', 1e3, 'R1', ['IN', 'M']], ['resistor', 1e4, 'RF', ['M', 'OUT']], ['opamp', A, 'U1', ['0', 'M', 'OUT']]]));
  approx(sat.v('OUT'), -15, { rel: 1e-4 }, 'clips at the −15 V rail');
  const cmp = op(build([['vsource', 0.1, 'V1', ['IN', '0']], ['opamp', A, 'U1', ['IN', '0', 'OUT']], ['resistor', 1e4, 'RL', ['OUT', '0']]]));
  approx(cmp.v('OUT'), 15, { rel: 1e-4 }, 'no feedback → comparator at the + rail');
});

test('switch: closed is R_on, open is open', () => {
  const mk = (closed) => op(build([['vsource', 10, 'V1', ['A', '0']], ['resistor', 1e3, 'R1', ['A', 'B']], ['switch', 0, 'SW1', ['B', 'C'], { closed }], ['resistor', 1e3, 'R2', ['C', '0']]]));
  approx(mk(true).v('C'), 10 * 1000 / 2000.01, { rel: 1e-9 });
  approx(mk(false).v('C'), 0, { abs: 1e-9 });
  approx(mk(false).v('B'), 10, { rel: 1e-9 });
});

test('ideal transformer: v2 = v1/n, load reflected as n²·R', () => {
  const t = op(build([['vsource', 10, 'V1', ['P', '0']], ['transformer', 2, 'T1', ['P', '0', 'S', '0']], ['resistor', 100, 'RL', ['S', '0']]]));
  approx(t.v('S'), 5, { rel: 1e-9 });
  approx(t.i('T1'), 10 / 400, { rel: 1e-9 });
});

test('diodes: Vf spec, Zener regulation, LED on/off', () => {
  // A source set to exactly Vf across the diode must give exactly If.
  const d = op(build([['vsource', 0.7, 'V1', ['A', '0']], ['diode', 0.7, 'D1', ['A', '0'], { ifr: 1e-3, n: 1 }]]));
  approx(d.i('D1'), 1e-3, { rel: 1e-6 });
  const ex = op(example('diodes').nl);
  approx(ex.v('VREG'), 5.089, { abs: 0.005 }, 'Zener holds close to Vz = 5.1 V at 3.2 mA (< Izt)');
  assert.ok(ex.i('LED1') > 10e-3, 'forward LED is lit');
  approx(ex.i('LED2'), 0, { abs: 1e-9 }, 'reversed LED is off');
  approx(ex.v('N4'), 0.7 + CS.components.VT * Math.log(ex.i('D1') / 1e-3), { abs: 1e-4 }, 'D1 obeys the Shockley law');
});

test('BJT: CE bias point satisfies β, KVL and KCL', () => {
  const { nl } = example('npn-ce');
  const r = op(nl);
  const [ic, ib, ie] = Array.from(r.ti('Q1'));
  approx(ic / ib, 100, { rel: 2e-3 }, 'β = I_C / I_B in forward active');
  approx(ic + ib + ie, 0, { abs: 1e-12 });
  approx(r.v('N4'), -ie * 1000, { rel: 1e-6 }, 'V_E = I_E · R_E');
  approx(r.v('OUT'), 12 - ic * 4700, { rel: 1e-6 }, 'V_C = V_CC − I_C · R_C');
  // base node: divider current difference feeds the base
  approx((12 - r.v('N2')) / 47e3 - r.v('N2') / 10e3, ib, { rel: 1e-6 });
  approx(r.v('N2') - r.v('N4'), 0.662, { abs: 0.01 }, 'V_BE ≈ 0.66 V');
});

test('PNP and MOSFETs follow their equations', () => {
  const p = op(example('pnp-hs').nl);
  const [ic, ib] = Array.from(p.ti('Q1'));
  approx(ic / ib, 100, { rel: 2e-3 });
  assert.ok(ic < 0, 'PNP collector current flows out of the collector');

  const m = op(example('mos').nl);
  const vg = 10 * 47 / 147, k = 2e-3, vth = 1;
  approx(m.i('M1'), (k / 2) * (vg - vth) ** 2, { rel: 1e-6 }, 'M1 saturation: I_D = k/2·V_ov²');
  // M2 (PMOS) in triode: I_D = k·(V_ov·V_SD − V_SD²/2)
  const vsg = 10 - m.v('OUT'), vsd = 10 - m.v('N4');
  approx(-m.i('M2'), k * ((vsg - vth) * vsd - vsd * vsd / 2), { rel: 1e-6 });
});

test('every example circuit satisfies KCL at every node', () => {
  for (const ex of CS.examples) {
    const { nl } = example(ex.id);
    const r = CS.solver.dcOperatingPoint(nl);
    const sum = new Float64Array(nl.numNodes);
    for (const el of nl.elements) el.nodes.forEach((n, t) => { sum[n] += r.frames[0].ti[el.index][t]; });
    for (let n = 1; n < nl.numNodes; n++) approx(sum[n], 0, { abs: 1e-9 }, `${ex.id} node ${nl.nodeInfo[n].name}`);
  }
});

test('Newton falls back to source stepping instead of failing', () => {
  // A stiff BJT bias (tiny base resistor, high β) — must still converge.
  const nl = build([['vsource', 12, 'VCC', ['VCC', '0']], ['resistor', 100, 'RB', ['VCC', 'B']], ['npn', 1e4, 'Q1', ['VCC', 'B', 'E']], ['resistor', 1, 'RE', ['E', '0']]]);
  const r = op(nl);
  assert.ok(Number.isFinite(r.v('E')));
});
