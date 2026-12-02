'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CS, build, example, approx, par, element, nodeIndex } = require('./helpers');

// ---------------------------------------------------------------- DC sweep
test('sweepValues: inclusive grid, auto step direction, limits', () => {
  assert.deepEqual([...CS.solver.sweepValues(0, 1, 0.25)], [0, 0.25, 0.5, 0.75, 1]);
  assert.deepEqual([...CS.solver.sweepValues(1, 0, 0.5)], [1, 0.5, 0], 'step sign follows stop');
  assert.throws(() => CS.solver.sweepValues(0, 1, 0), /cannot be 0/);
  assert.throws(() => CS.solver.sweepValues(0, 1e6, 1), /max 20,000/);
});

test('DC sweep: diode I–V passes through its Vf spec and is monotonic', () => {
  const nl = build([['vsource', 0, 'V1', ['A', '0']], ['diode', 0.7, 'D1', ['A', '0']]]);
  const values = CS.solver.sweepValues(-1, 0.8, 0.05);
  const r = CS.solver.dcSweep(nl, { inner: { el: element(nl, 'V1'), values } });
  const d = element(nl, 'D1').index, I = (k) => r.runs[0].I[k * r.ne + d];
  approx(I(34), 1e-3, { rel: 1e-6 }, 'I(0.7 V) = 1 mA');
  for (let k = 1; k < values.length; k++) assert.ok(I(k) >= I(k - 1), `monotonic at ${values[k]} V`);
});

test('DC sweep with a stepped second source: BJT output curves with Early slope', () => {
  const { nl } = example('bjt-curves');
  const r = CS.solver.dcSweep(nl, {
    inner: { el: element(nl, 'VCE'), values: CS.solver.sweepValues(0, 10, 0.05) },
    outer: { el: element(nl, 'IB'), values: CS.solver.sweepValues(10e-6, 30e-6, 10e-6) },
  });
  assert.equal(r.runs.length, 3);
  const q = element(nl, 'Q1').index;
  r.outer.forEach((ib, o) => {
    const ic = (v) => r.runs[o].I[Math.round(v / 0.05) * r.ne + q];
    approx(ic(10) / ic(2), (1 + 10 / 50) / (1 + 2 / 50), { rel: 0.01 }, `Early slope at I_B = ${ib}`);
    approx(ic(5), 100 * ib * (1 + 5 / 50), { rel: 0.03 }, 'I_C ≈ β·I_B·(1 + V_CE/V_A)');
    assert.ok(ic(0.05) < 0.5 * ic(5), 'saturation near V_CE = 0');
  });
});

test('DC sweep: NMOS inverter switches from VDD to near 0', () => {
  const { nl } = example('nmos-vtc');
  const r = CS.solver.dcSweep(nl, { inner: { el: element(nl, 'VIN'), values: CS.solver.sweepValues(0, 5, 0.01) } });
  const out = nodeIndex(nl, 'OUT'), V = (k) => r.runs[0].V[k * r.nn + out];
  approx(V(0), 5, { rel: 1e-6 });
  assert.ok(V(500) < 0.2, 'output low at VIN = 5 V');
  for (let k = 1; k <= 500; k++) assert.ok(V(k) <= V(k - 1) + 1e-9, 'output never rises as VIN rises');
});

// ---------------------------------------------------------------- R_in / R_out
const Z = (nl, node, remove = [], extra = {}) => CS.solver.impedance(nl, {
  node: nodeIndex(nl, node), remove: new Set(remove.map((n) => element(nl, n))), midband: true, ...extra,
}).z[0][0];

test('CE amplifier: R_in = R1∥R2∥(rπ+(β+1)RE), R_out = RC (with RL removed)', () => {
  const { nl } = example('ce-amp');
  const opr = CS.solver.dcOperatingPoint(nl);
  const q = element(nl, 'Q1'), st = opr.state[q.index];
  const m = CS.components.bjtEval(q.comp, st.vbe, st.vbc);
  const rpi = 1 / m.dIb_dvbe, beta = m.dIc_dvbe / m.dIb_dvbe;
  approx(Z(nl, 'VIN', ['VS']), par(47e3, 10e3, rpi + (beta + 1) * 1000), { rel: 1e-6 });
  approx(Z(nl, 'VO', ['RL']), 4700, { rel: 1e-6 });
  approx(Z(nl, 'VO'), par(4700, 10e3), { rel: 1e-6 }, 'keeping RL puts it in parallel');
});

test('emitter follower: R_out = RE∥(rπ + RS∥RB)/(β+1)', () => {
  const nl = build([['vsource', 12, 'VCC', ['VCC', '0']], ['resistor', 100e3, 'RB', ['VCC', 'B']], ['acsource', 0.01, 'VS', ['S', '0']],
    ['resistor', 1e3, 'RS', ['S', 'B2']], ['capacitor', 10e-6, 'C1', ['B2', 'B']], ['npn', 100, 'Q1', ['VCC', 'B', 'E']], ['resistor', 1e3, 'RE', ['E', '0']]]);
  const opr = CS.solver.dcOperatingPoint(nl);
  const q = element(nl, 'Q1'), st = opr.state[q.index];
  const m = CS.components.bjtEval(q.comp, st.vbe, st.vbc);
  const rpi = 1 / m.dIb_dvbe, beta = m.dIc_dvbe / m.dIb_dvbe;
  approx(Z(nl, 'E'), par(1000, (rpi + par(1e3, 100e3)) / (beta + 1)), { rel: 1e-6 });
  approx(Z(nl, 'B', ['VS']), par(100e3, rpi + (beta + 1) * 1000), { rel: 1e-6 });
});

test('op-amp: inverting R_in = R1, R_out = 0; non-inverting R_in is effectively infinite', () => {
  const { nl } = example('opamp-inv');
  approx(Z(nl, 'VIN', ['V1']), 1000 * (1 + 1 / (1e5 / 11 + 1)), { rel: 1e-4 });
  approx(Z(nl, 'VOUT'), 0, { abs: 1e-9 });
  const ni = build([['acsource', 1, 'VS', ['IN', '0']], ['resistor', 1e3, 'R1', ['M', '0']], ['resistor', 1e4, 'RF', ['M', 'OUT']], ['opamp', 1e5, 'U1', ['IN', 'M', 'OUT']]]);
  assert.ok(Z(ni, 'IN', ['VS']) > 1e12);
});

test('impedance sweep: coupling capacitor raises |Z_in| at low frequency, Cπ lowers it at high', () => {
  const { nl } = example('ce-amp');
  const r = CS.solver.impedance(nl, { node: nodeIndex(nl, 'VIN'), remove: new Set([element(nl, 'VS')]), midband: false, freqs: Float64Array.of(0.1, 1e3, 1e8) });
  const m = r.z.map((z) => Math.hypot(z[0], z[1]));
  assert.ok(m[0] > 10 * m[1] && m[2] < 0.5 * m[1], `|Z| = ${m}`);
  approx(m[1], Z(nl, 'VIN', ['VS']), { rel: 0.01 }, 'mid-band value appears at 1 kHz');
});

test('differential measurement and bad input', () => {
  const nl = build([['vsource', 5, 'V1', ['A', '0']], ['resistor', 1000, 'R1', ['A', 'K']], ['diode', 0.7, 'D1', ['K', '0']]]);
  const id = CS.solver.dcOperatingPoint(nl).frames[0].i[element(nl, 'D1').index];
  approx(Z(nl, 'K'), par(CS.components.VT / id, 1000), { rel: 1e-6 }, 'r_d ∥ R1');
  approx(Z(nl, 'K', [], { ref: nodeIndex(nl, 'A') }), par(CS.components.VT / id, 1000), { rel: 1e-6 }, 'A is AC ground, same result');
  assert.throws(() => Z(nl, 'K', [], { ref: nodeIndex(nl, 'K') }), /same/);
});
