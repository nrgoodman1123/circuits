'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CS, example } = require('./helpers');

const { parseSI } = CS.units;
const exprList = (e) => (Array.isArray(e) ? e : String(e || '').split('\n')).map((s) => s.trim()).filter(Boolean);

/** Run an example the way the app does for its saved analysis, and evaluate its plot expressions. */
function runConfigured(ex, nl) {
  const sim = ex.sim || {};
  // Ratios like V(VO)/V(VIN) are undefined where the denominator crosses 0 (the plot shows a gap there),
  // so require nearly all points to be finite rather than every one.
  const finite = (c, n, what) => {
    let ok = 0;
    for (let k = 0; k < n; k++) if ([].concat(c.at(k)).every(Number.isFinite)) ok++;
    assert.ok(ok >= 0.95 * n, `${what}: only ${ok} of ${n} points are finite`);
  };
  switch (sim.analysis) {
    case 'tran': {
      const data = {};
      const R = CS.expr.makeResolver(nl, data);
      const compiled = exprList(sim.exprs).map((s) => [s, CS.expr.compile(CS.expr.parse(s), R)]);
      Object.assign(data, CS.solver.transient(nl, { tStop: parseSI(sim.tStop), dt: parseSI(sim.dt), start: sim.start }));
      compiled.forEach(([s, c]) => finite(c, data.steps + 1, s));
      return compiled.length;
    }
    case 'ac': {
      const a = sim.ac, data = {};
      const R = CS.expr.makeResolverAC(nl, data);
      const compiled = exprList(a.exprs).map((s) => [s, CS.expr.compileAC(CS.expr.parse(s), R)]);
      Object.assign(data, CS.solver.acSweep(nl, { fStart: parseSI(a.fStart), fStop: parseSI(a.fStop), points: parseSI(a.points), sweep: a.sweep }));
      compiled.forEach(([s, c]) => finite(c, data.freqs.length, s));
      return compiled.length;
    }
    case 'dcsweep': {
      const d = sim.dcsweep, find = (n) => nl.elements.find((e) => e.comp.name === n);
      const inner = { el: find(d.src), values: CS.solver.sweepValues(parseSI(d.start), parseSI(d.stop), parseSI(d.step)) };
      const outer = d.src2 ? { el: find(d.src2), values: CS.solver.sweepValues(parseSI(d.start2), parseSI(d.stop2), parseSI(d.step2)) } : null;
      assert.ok(inner.el && (!d.src2 || outer.el), 'sweep sources exist');
      const data = {};
      const R = { ...CS.expr.makeResolver(nl, data), noTime: true };
      const compiled = exprList(d.exprs).map((s) => [s, CS.expr.compile(CS.expr.parse(s), R)]);
      const res = CS.solver.dcSweep(nl, { inner, outer });
      for (const run of res.runs) { Object.assign(data, run, { times: res.x }); compiled.forEach(([s, c]) => finite(c, res.x.length, s)); }
      return compiled.length;
    }
    default:
      return 0;
  }
}

test('example ids are unique', () => {
  const ids = CS.examples.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length);
});

for (const ex of CS.examples) {
  test(`example "${ex.id}" builds, has no dangling terminals, solves and runs its analysis`, () => {
    const { nl } = example(ex.id);
    assert.deepEqual([...nl.errors], [], 'netlist errors');
    assert.ok(nl.hasGround, 'has a ground');
    const uses = new Array(nl.numNodes).fill(0);
    for (const el of nl.elements) for (const n of el.nodes) uses[n]++;
    for (let n = 1; n < nl.numNodes; n++) assert.ok(uses[n] >= 2, `node ${nl.nodeInfo[n].name} has only one terminal`);

    const r = CS.solver.dcOperatingPoint(nl);
    assert.ok(Array.from(r.frames[0].v).every(Number.isFinite), 'finite DC voltages');
    runConfigured(ex, nl);
  });
}
