'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CS, build, example, approx } = require('./helpers');

const { num, exportNetlist } = CS.spice;
const EMPTY = JSON.stringify({ components: [], wires: [] });

// ---------------------------------------------------------------- a tiny independent SPICE solver
// Understands the linear subset the exporter writes (R, V/I DC, E, G, H, F) with standard SPICE
// sign conventions, so the exported text is checked against SPICE semantics, not against our own code.
const SUFFIX = { t: 1e12, g: 1e9, meg: 1e6, k: 1e3, m: 1e-3, u: 1e-6, n: 1e-9, p: 1e-12, f: 1e-15 };
function spiceNum(s) {
  const m = /^([-+]?[\d.]+(?:e[-+]?\d+)?)(meg|[tgkmunpf])?/i.exec(s);
  if (!m) throw new Error(`bad number ${s}`);
  return parseFloat(m[1]) * (m[2] ? SUFFIX[m[2].toLowerCase()] : 1);
}

function solveSpice(text) {
  const cards = text.split('\n').map((l) => l.split(';')[0].trim()).filter((l) => l && !l.startsWith('*') && !l.startsWith('.'))
    .map((l) => l.split(/\s+/));
  const nodes = new Map([['0', -1]]);
  const node = (n) => { if (!nodes.has(n)) nodes.set(n, nodes.size - 1); return nodes.get(n); };
  cards.forEach((c) => { const k = 'RVIEGHF'.indexOf(c[0][0].toUpperCase()); if (k < 0) throw new Error(`unsupported card ${c.join(' ')}`); node(c[1]); node(c[2]); if ('EG'.includes(c[0][0].toUpperCase())) { node(c[3]); node(c[4]); } });
  const nn = nodes.size - 1;
  const branch = new Map();
  cards.forEach((c) => { if ('VEH'.includes(c[0][0].toUpperCase())) branch.set(c[0].toUpperCase(), nn + branch.size); });
  const N = nn + branch.size;
  const A = Array.from({ length: N }, () => new Float64Array(N)), b = new Float64Array(N);
  const add = (r, c, v) => { if (r >= 0 && c >= 0) A[r][c] += v; };
  const rhs = (r, v) => { if (r >= 0) b[r] += v; };
  for (const c of cards) {
    const kind = c[0][0].toUpperCase(), p = nodes.get(c[1]), m = nodes.get(c[2]);
    const k = branch.get(c[0].toUpperCase());
    const branchKCL = (col) => { add(p, col, 1); add(m, col, -1); };
    const kvl = (row) => { add(row, p, 1); add(row, m, -1); };
    switch (kind) {
      case 'R': { const g = 1 / spiceNum(c[3]); add(p, p, g); add(m, m, g); add(p, m, -g); add(m, p, -g); break; }
      case 'V': branchKCL(k); kvl(k); b[k] = spiceNum(c[4]); break; // V n+ n- DC v
      case 'I': { const i = spiceNum(c[4]); rhs(p, -i); rhs(m, i); break; } // flows n+ → source → n−
      case 'E': { const cp = nodes.get(c[3]), cm = nodes.get(c[4]), g = spiceNum(c[5]); branchKCL(k); kvl(k); add(k, cp, -g); add(k, cm, g); break; }
      case 'G': { const cp = nodes.get(c[3]), cm = nodes.get(c[4]), g = spiceNum(c[5]); add(p, cp, g); add(p, cm, -g); add(m, cp, -g); add(m, cm, g); break; }
      case 'H': { const s = branch.get(c[3].toUpperCase()); branchKCL(k); kvl(k); add(k, s, -spiceNum(c[4])); break; }
      case 'F': { const s = branch.get(c[3].toUpperCase()), g = spiceNum(c[4]); add(p, s, g); add(m, s, -g); break; }
    }
  }
  // Gaussian elimination with partial pivoting
  for (let i = 0; i < N; i++) {
    let piv = i;
    for (let r = i + 1; r < N; r++) if (Math.abs(A[r][i]) > Math.abs(A[piv][i])) piv = r;
    [A[i], A[piv]] = [A[piv], A[i]]; [b[i], b[piv]] = [b[piv], b[i]];
    for (let r = i + 1; r < N; r++) {
      const f = A[r][i] / A[i][i];
      if (!f) continue;
      for (let c = i; c < N; c++) A[r][c] -= f * A[i][c];
      b[r] -= f * b[i];
    }
  }
  const x = new Float64Array(N);
  for (let i = N - 1; i >= 0; i--) { let s = b[i]; for (let c = i + 1; c < N; c++) s -= A[i][c] * x[c]; x[i] = s / A[i][i]; }
  return (name) => (name === '0' ? 0 : x[nodes.get(name)]);
}

/** Export, re-solve with the independent solver, compare every node voltage. */
function roundTrip(nl, what) {
  const { text, nodeName } = exportNetlist(EMPTY, nl);
  const v = solveSpice(text);
  const ours = CS.solver.dcOperatingPoint(nl).frames[0].v;
  for (let n = 1; n < nl.numNodes; n++) approx(v(nodeName[n]), ours[n], { rel: 1e-6, abs: 1e-9 }, `${what}: node ${nodeName[n]}`);
  return text;
}

// ---------------------------------------------------------------- tests
test('num(): SPICE engineering suffixes (Meg, not M)', () => {
  const cases = [[4700, '4.7k'], [1e6, '1Meg'], [2.2e6, '2.2Meg'], [1e-3, '1m'], [2.2e-6, '2.2u'], [47e-9, '47n'], [10e-12, '10p'],
    [0, '0'], [123.456, '123.456'], [-5, '-5'], [1e-18, '1e-18']];
  for (const [v, s] of cases) assert.equal(num(v), s, `num(${v})`);
  for (const [v] of cases) approx(spiceNum(num(v)), v, { rel: 1e-5, abs: 1e-30 }, `${v} parses back`);
});

test('linear examples solve to the same node voltages in SPICE semantics', () => {
  roundTrip(example('divider').nl, 'divider');
  roundTrip(example('bridge').nl, 'bridge');
});

test('dependent sources, op-amp, transformer, switch and current source keep their polarity', () => {
  roundTrip(build([
    ['vsource', 2, 'V1', ['A', '0']], ['resistor', 1e3, 'R1', ['A', 'B']], ['resistor', 2e3, 'R2', ['B', '0']],
    ['vcvs', 3, 'E1', ['B', '0', 'C', '0']], ['resistor', 1e3, 'RC', ['C', '0']],
    ['vccs', 2e-3, 'G1', ['A', 'B', 'D', '0']], ['resistor', 500, 'RD', ['D', '0']],
    ['ccvs', 200, 'H1', ['C', 'E', 'F', '0']], ['resistor', 1e3, 'RE', ['E', '0']], ['resistor', 1e3, 'RF', ['F', '0']],
    ['cccs', 4, 'F1', ['D', 'G', 'H', '0']], ['resistor', 300, 'RG', ['G', '0']], ['resistor', 700, 'RH', ['H', '0']],
    ['isource', 1e-3, 'I1', ['0', 'H']],
  ]), 'dependent sources');
  roundTrip(build([
    ['vsource', 1, 'V1', ['IN', '0']], ['resistor', 1e3, 'R1', ['IN', 'M']], ['resistor', 1e4, 'RF', ['M', 'OUT']],
    ['opamp', 1e5, 'U1', ['0', 'M', 'OUT'], { vsat: 0, gbw: 0 }],
    ['transformer', 2, 'T1', ['OUT', '0', 'S', '0']], ['resistor', 100, 'RL', ['S', 'X']],
    ['switch', 0, 'SW1', ['X', '0'], { closed: true }],
  ]), 'op-amp + transformer + switch');
});

test('the drawing is embedded as a comment and restores exactly', () => {
  const { circuit, nl } = example('npn-ce');
  const { text } = exportNetlist(JSON.stringify(circuit), nl);
  const line = text.split('\n').find((l) => l.startsWith('*@circuit-sim '));
  assert.ok(line);
  assert.deepEqual(JSON.parse(line.slice('*@circuit-sim '.length)), JSON.parse(JSON.stringify(circuit)));
  const body = text.trimEnd().split('\n');
  assert.equal(body[body.length - 1], '.end');
});

test('semiconductor models: names, prefixes and parameters', () => {
  const nl = build([
    ['vsource', 5, 'V1', ['A', '0']], ['resistor', 1e3, 'R1', ['A', 'K']],
    ['diode', 0.7, 'D1', ['K', '0'], { ifr: 1e-3, n: 1 }], ['diode', 0.7, 'D2', ['K', '0'], { ifr: 1e-3, n: 1 }],
    ['zener', 5.1, 'Z1', ['0', 'K']],
    ['npn', 150, '1', ['A', 'K', '0']], ['nmos', 1.5, 'M1', ['A', 'K', '0'], { k: 3e-3, lambda: 0.01 }],
  ]);
  const { text } = exportNetlist(EMPTY, nl);
  const lines = text.split('\n');
  const dm = lines.filter((l) => l.startsWith('.model DMOD'));
  assert.equal(dm.length, 1, 'identical diodes share one model');
  const is = spiceNum(/IS=(\S+)/.exec(dm[0])[1]);
  approx(is * (Math.exp(0.7 / CS.components.VT) - 1), 1e-3, { rel: 1e-4 }, 'IS reproduces "Vf at If"');
  assert.match(text, /^Q1 A K 0 QNPN1$/m, 'name gets the Q prefix');
  assert.match(text, /\.model QNPN1 NPN\(IS=\S+ BF=150 /);
  assert.match(text, /^M1 A K 0 0 NMOD1 W=10u L=10u$/m, 'body tied to source, W = L');
  assert.match(text, /\.model NMOD1 NMOS\(LEVEL=1 VTO=1\.5 KP=3m LAMBDA=10m/);
  assert.match(text, /\.model ZMOD1 D\(.*BV=5\.1 /);
});

test('element names are unique and start with the SPICE letter', () => {
  const nl = build([['vsource', 1, 'X', ['A', '0']], ['resistor', 1, 'X', ['A', 'B']], ['resistor', 1, 'X', ['B', '0']], ['capacitor', 1e-6, 'C1', ['B', '0']]]);
  const names = exportNetlist(EMPTY, nl).text.split('\n').filter((l) => /^[A-Z]/.test(l)).map((l) => l.split(' ')[0]);
  assert.deepEqual([...names], ['VX', 'RX', 'RX_2', 'C1']);
});

test('analysis cards: the chosen one is active, the rest are commented', () => {
  const { ex, circuit, nl } = example('rc-tran');
  const text = exportNetlist(JSON.stringify(circuit), nl, { ...ex.sim, exprs: ex.sim.exprs.join('\n') }).text;
  assert.match(text, /^\.tran 5u 5m UIC$/m);
  assert.match(text, /^\* \.op$/m);
  assert.match(text, /^\* \.ac dec 50 10 1Meg$/m);
  assert.match(text, /^\*\s+V\(OUT\)$/m, 'plot expressions are listed as comments');

  const ac = example('ac-rlc');
  assert.match(exportNetlist(EMPTY, ac.nl, ac.ex.sim).text, /^\.ac dec 100 100 100k$/m);
  const dc = example('bjt-curves');
  assert.match(exportNetlist(EMPTY, dc.nl, dc.ex.sim).text, /^\.dc VCE 0 10 50m IB 10u 50u 10u$/m);
  assert.match(exportNetlist(EMPTY, example('divider').nl, {}).text, /^\.op$/m);
});

test('VAC waveforms, open switches and AC-open sources are exported with notes', () => {
  const nl = build([
    ['vsource', 5, 'V1', ['A', '0']], ['acsource', 1, 'VS', ['A', '0'], { freq: 1e3, offset: 0.5, phase: 30 }],
    ['acsource', 2, 'VP', ['B', '0'], { freq: 1e3, wave: 'square' }], ['resistor', 1e3, 'R1', ['B', '0']],
    ['switch', 0, 'SW1', ['A', 'B'], { closed: false }],
  ]);
  const { text } = exportNetlist(EMPTY, nl);
  assert.match(text, /^VS A 0 DC 500m AC 1 30 SIN\(/m);
  assert.match(text, /^VP B 0 DC 0 AC 2 0 PULSE\(/m);
  assert.match(text, /^\* RSW1 A B — open switch, left out$/m);
  assert.match(text, /NOTE: VS is in parallel with a DC source/);
});
