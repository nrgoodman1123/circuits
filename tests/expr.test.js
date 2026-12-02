'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CS, build, approx, mag, phaseDeg } = require('./helpers');
const { parse, compile, compileAC, makeResolver, makeResolverAC, ExprError } = CS.expr;

// A tiny fake transient result: 3 nodes (GND, A, B), parts R1 and Q1-less → V(A)=2, V(B)=0.5, I(R1)=1.5 mA
const nl = build([['vsource', 2, 'V1', ['A', '0']], ['resistor', 1000, 'R1', ['A', 'B']], ['resistor', 333.33, 'R2', ['B', '0']],
  ['npn', 100, 'Q1', ['A', 'B', '0']], ['nmos', 1, 'M1', ['A', 'B', '0']]]);
const nA = nl.nodeInfo.find((n) => n.name === 'A').node, nB = nl.nodeInfo.find((n) => n.name === 'B').node;
const nn = nl.numNodes, ne = nl.elements.length;
const data = { V: new Float64Array(nn), I: new Float64Array(ne), IB: new Float64Array(ne), times: Float64Array.of(1e-3) };
data.V[nA] = 2; data.V[nB] = 0.5;
data.I[1] = 1.5e-3; // R1
data.I[3] = 2e-3; data.IB[3] = 20e-6; // Q1: Ic, Ib
const R = makeResolver(nl, data);
const ev = (src) => { const c = compile(parse(src), R); return { v: c.at(0), unit: c.unit }; };

test('V(), I(), V(a,b), labels are case-insensitive', () => {
  assert.equal(ev('V(A)').v, 2);
  assert.equal(ev('v(a)').v, 2);
  assert.equal(ev('V(A, B)').v, 1.5);
  assert.equal(ev('V(A,0)').v, 2);
  assert.equal(ev('V(gnd)').v, 0);
  assert.equal(ev('I(R1)').v, 1.5e-3);
});

test('arithmetic, precedence, functions, constants, SI numbers', () => {
  approx(ev('2 + 3 * 4').v, 14);
  approx(ev('(2 + 3) * 4').v, 20);
  approx(ev('-2^2').v, -4);
  approx(ev('2^3^2').v, 512); // right-associative
  approx(ev('V(A) / V(B)').v, 4);
  approx(ev('4.7k * 1m').v, 4.7);
  approx(ev('abs(-3) + sqrt(16) + max(1, 2) + min(1, 2)').v, 10);
  approx(ev('db(10)').v, 20);
  approx(ev('pi').v, Math.PI);
  approx(ev('t').v, 1e-3);
});

test('units are inferred: V, A, W, Ω, ratios', () => {
  assert.equal(ev('V(A)').unit, 'V');
  assert.equal(ev('I(R1)').unit, 'A');
  assert.equal(ev('V(A) * I(R1)').unit, 'W');
  assert.equal(ev('V(A) / I(R1)').unit, 'Ω');
  assert.equal(ev('V(A) / V(B)').unit, '');
  assert.equal(ev('2 * V(A)').unit, 'V');
  assert.equal(ev('V(A) - V(B)').unit, 'V');
  assert.equal(ev('db(V(A))').unit, 'dB');
});

test('transistor current probes', () => {
  assert.equal(ev('Ic(Q1)').v, 2e-3);
  assert.equal(ev('Ib(Q1)').v, 20e-6);
  approx(ev('Ie(Q1)').v, -2.02e-3);
  assert.throws(() => ev('Id(Q1)'), /BJT/);
  assert.throws(() => ev('Ib(M1)'), /MOSFET/);
  assert.throws(() => ev('Ib(R1)'), /only works on transistors/);
});

test('helpful errors for typos and bad syntax', () => {
  const err = (src) => { try { ev(src); } catch (e) { assert.ok(e instanceof ExprError, `${src}: ${e}`); return e.message; } assert.fail(`${src} should fail`); };
  assert.match(err('V(NOPE)'), /No node named “NOPE”.*Nodes:.*A/);
  assert.match(err('I(R9)'), /No part named “R9”.*Parts:.*R1/);
  assert.match(err('V()'), /needs a name/);
  assert.match(err('2*(V(A)'), /Missing “\)”/);
  assert.match(err('foo(1)'), /Unknown function/);
  assert.match(err('bogus'), /Unknown name/);
  assert.match(err('V'), /needs a name in parentheses/);
  assert.match(err('max(1)'), /takes 2 arguments/);
  assert.match(err('f'), /only available in AC/);
  assert.match(err(''), /Empty/);
});

test('DC sweep resolvers forbid t', () => {
  const r = { ...R, noTime: true };
  assert.throws(() => compile(parse('t'), r), /only available in transient/);
});

test('AC: complex phasors, mag/db/ph, f and j', () => {
  const acData = {
    Vre: new Float64Array(nn * 2), Vim: new Float64Array(nn * 2), freqs: Float64Array.of(100, 1000),
    Ire: new Float64Array(ne * 2), Iim: new Float64Array(ne * 2), IBre: new Float64Array(ne * 2), IBim: new Float64Array(ne * 2),
  };
  acData.Vre[nA] = 1; // V(A) = 1∠0
  acData.Vre[nB] = 0; acData.Vim[nB] = -1; // V(B) = 1∠−90°
  const RA = makeResolverAC(nl, acData);
  const z = (src, k = 0) => { const c = compileAC(parse(src), RA); return { z: c.at(k), real: c.real, unit: c.unit }; };
  approx(mag(z('V(B) / V(A)').z), 1);
  approx(phaseDeg(z('V(B) / V(A)').z), -90);
  approx(z('db(V(A) * 10)').z[0], 20);
  assert.equal(z('db(V(A))').real, true);
  assert.equal(z('V(A)').real, false);
  approx(z('ph(V(B))').z[0], -90);
  approx(z('f', 1).z[0], 1000);
  approx(mag(z('1 / (1 + j * f / 100)').z), 1 / Math.SQRT2); // a formula overlay at its corner
  approx(z('mag(j*j)').z[0], 1);
  assert.throws(() => compileAC(parse('sin(V(A))'), RA), /not available in AC/);
  assert.throws(() => compileAC(parse('t'), RA), /only available in transient/);
});
