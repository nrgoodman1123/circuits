/*
 * Modified Nodal Analysis solver.
 *
 * Unknown vector x = [V(1) .. V(N-1), I(branch 0) .. I(branch B-1)]
 * Node 0 is ground and is not part of the matrix.
 *
 * Analyses:
 *   dcOperatingPoint(netlist)    linear circuits: one solve; with transistors: Newton–Raphson,
 *                                falling back to source stepping if plain Newton does not converge
 *   transient(netlist, opts)     backward Euler with Newton–Raphson at every step (transistors),
 *                                starting from the DC operating point or from all-zero
 *   estimateTimeScale(netlist)   suggests a stop time / time step from the circuit
 *   acSweep(netlist, opts)       small-signal frequency sweep around the DC operating point
 */
(function (CS) {
  'use strict';

  const GMIN = 1e-15;        // tiny conductance to ground on every node (keeps floating nodes solvable)
  const MAX_NEWTON = 150;
  const MAX_STEPS = 50000;

  class CircuitError extends Error {}

  /** Dense Gaussian elimination with partial pivoting. Mutates A and b. */
  function solveLinear(A, b) {
    const n = b.length;
    for (let c = 0; c < n; c++) {
      let p = c, max = Math.abs(A[c][c]);
      for (let r = c + 1; r < n; r++) {
        const v = Math.abs(A[r][c]);
        if (v > max) { max = v; p = r; }
      }
      if (max < 1e-30) throw new CircuitError('singular');
      if (p !== c) {
        const t = A[p]; A[p] = A[c]; A[c] = t;
        const tb = b[p]; b[p] = b[c]; b[c] = tb;
      }
      const Ac = A[c], piv = Ac[c];
      for (let r = c + 1; r < n; r++) {
        const Ar = A[r];
        const f = Ar[c] / piv;
        if (f === 0) continue;
        for (let k = c; k < n; k++) Ar[k] -= f * Ac[k];
        b[r] -= f * b[c];
      }
    }
    const x = new Float64Array(n);
    for (let r = n - 1; r >= 0; r--) {
      const Ar = A[r];
      let s = b[r];
      for (let k = r + 1; k < n; k++) s -= Ar[k] * x[k];
      x[r] = s / Ar[r];
    }
    for (let i = 0; i < n; i++) {
      if (!isFinite(x[i]) || Math.abs(x[i]) > 1e15) throw new CircuitError('singular');
    }
    return x;
  }

  function makeMatrix(n) {
    const A = new Array(n);
    for (let i = 0; i < n; i++) A[i] = new Float64Array(n);
    return A;
  }

  /** Real-valued MNA system with stamping helpers used by component definitions. */
  class MNASystem {
    constructor(numNodes, numBranches) {
      this.nn = numNodes - 1;
      this.size = this.nn + numBranches;
      this.A = makeMatrix(this.size);
      this.b = new Float64Array(this.size);
    }
    /** Conductance g between nodes a and b. */
    addG(a, b, g) {
      const A = this.A, i = a - 1, j = b - 1;
      if (i >= 0) A[i][i] += g;
      if (j >= 0) A[j][j] += g;
      if (i >= 0 && j >= 0) { A[i][j] -= g; A[j][i] -= g; }
    }
    /** Current source pushing I through itself from node a to node b. */
    addIsrc(a, b, I) {
      if (a > 0) this.b[a - 1] -= I;
      if (b > 0) this.b[b - 1] += I;
    }
    /** Branch k with equation V(a) - V(b) - R*I_k = V; I_k flows a -> b through the element. */
    addVBranch(k, a, b, V, R = 0) {
      const A = this.A, r = this.nn + k;
      if (a > 0) { A[a - 1][r] += 1; A[r][a - 1] += 1; }
      if (b > 0) { A[b - 1][r] -= 1; A[r][b - 1] -= 1; }
      A[r][r] -= R;
      this.b[r] += V;
    }
    /** Raw entry: KCL row of node `row`, coefficient of V(col). */
    addTerm(row, col, g) {
      if (row > 0 && col > 0) this.A[row - 1][col - 1] += g;
    }
    /** Raw right-hand-side entry for the KCL row of node `row`. */
    addRhs(row, v) {
      if (row > 0) this.b[row - 1] += v;
    }
    // Controlled sources need entries beyond the standard patterns:
    /** Branch-k equation row, coefficient of V(node). */
    addBranchTerm(k, node, g) {
      if (node > 0) this.A[this.nn + k][node - 1] += g;
    }
    /** KCL row of `node`, coefficient of branch current I_k. */
    addNodeBranchTerm(node, k, g) {
      if (node > 0) this.A[node - 1][this.nn + k] += g;
    }
    /** Branch-k1 equation row, coefficient of branch current I_k2. */
    addBranchBranch(k1, k2, g) {
      this.A[this.nn + k1][this.nn + k2] += g;
    }
  }

  const SINGULAR_MSG =
    'The circuit cannot be solved. Check for a loop made only of voltage sources and/or ' +
    'inductors (inductors are short circuits in DC), parallel voltage sources, or a ' +
    'current source in series with a capacitor/open circuit.';

  /** Build and solve the MNA system once (at the current linearisation point for nonlinear parts). */
  function solveFrame(netlist, analysis, state) {
    const els = netlist.elements;
    let nb = 0;
    for (const el of els) {
      const c = el.def.branchCount(el, analysis);
      el.branch = c ? nb : -1;
      nb += c;
    }
    const sys = new MNASystem(netlist.numNodes, nb);
    for (const el of els) el.def.stamp(sys, el, analysis, state);
    for (let i = 0; i < netlist.numNodes - 1; i++) sys.A[i][i] += GMIN;

    let x;
    try {
      x = solveLinear(sys.A, sys.b);
    } catch (e) {
      if (e instanceof CircuitError) throw new CircuitError(SINGULAR_MSG);
      throw e;
    }
    const nn = netlist.numNodes;
    const sol = { v: (n) => (n === 0 ? 0 : x[n - 1]), i: (k) => x[nn - 1 + k] };
    const v = new Float64Array(nn);
    for (let n = 1; n < nn; n++) v[n] = x[n - 1];
    const cur = new Float64Array(els.length);
    const ti = new Array(els.length);
    for (const el of els) {
      cur[el.index] = el.def.current(el, sol, analysis, state);
      ti[el.index] = el.def.terminalCurrents(el, sol, analysis, state);
    }
    return { v, i: cur, ti, sol };
  }

  /** Newton–Raphson loop; returns the converged frame or null. */
  function newton(netlist, analysis, state, nonlin, maxIter) {
    for (let it = 0; it < maxIter; it++) {
      const f = solveFrame(netlist, analysis, state);
      let converged = it > 0;
      for (const el of nonlin) if (!el.def.update(el, f.sol, state)) converged = false;
      if (converged) return f;
    }
    return null;
  }

  function freshState(netlist) {
    return netlist.elements.map((el) => (el.def.initState ? el.def.initState(el) : {}));
  }

  /** DC operating point into `state` (mutated). Returns { frame, method }. */
  function solveOP(netlist, acOpen, state, extra = {}) {
    const nonlin = netlist.elements.filter((el) => el.def.nonlinear);
    if (!nonlin.length) return { frame: solveFrame(netlist, { kind: 'dc', acOpen, ...extra }, state), method: 'linear' };
    const saved = state.map((s) => ({ ...s }));
    let f = newton(netlist, { kind: 'dc', acOpen, ...extra }, state, nonlin, MAX_NEWTON);
    if (f) return { frame: f, method: 'newton' };
    // Source stepping: ramp all sources up from 0, reusing each solution as the next start point.
    saved.forEach((s, i) => Object.assign(state[i], s));
    const steps = 20;
    for (let k = 1; k <= steps; k++) {
      f = newton(netlist, { kind: 'dc', acOpen, ...extra, srcScale: k / steps }, state, nonlin, MAX_NEWTON);
      if (!f) {
        throw new CircuitError('The transistor circuit did not converge to a DC operating point. ' +
          'Check the transistor connections and that bias resistors are reasonable.');
      }
    }
    return { frame: f, method: 'source-stepping' };
  }

  /**
   * For DC, a sine source (no DC offset) is a 0 V short. If it sits across nodes that DC
   * voltage sources / inductors (also fixed-voltage branches in DC) already tie together,
   * shorting it would create an unsolvable loop, so it is left open instead.
   */
  function acSourcesToOpen(netlist, { ac = false } = {}) {
    const parent = new Map();
    const find = (n) => { while (parent.get(n) !== n) n = parent.get(n); return n; };
    const union = (a, b) => parent.set(find(a), find(b));
    for (let n = 0; n < netlist.numNodes; n++) parent.set(n, n);
    for (const el of netlist.elements) {
      // DC voltage sources are fixed-voltage branches in DC and AC (an AC short). Inductors (and a
      // transformer's magnetizing inductance) are only shorts in DC; in AC they are jωL.
      if (el.comp.type === 'vsource') union(el.nodes[0], el.nodes[1]);
      if (!ac && el.comp.type === 'inductor') union(el.nodes[0], el.nodes[1]);
      if (!ac && el.comp.type === 'transformer' && el.comp.lm > 0) union(el.nodes[0], el.nodes[1]);
    }
    const open = new Set();
    for (const el of netlist.elements) {
      if (el.comp.type !== 'acsource') continue;
      if (find(el.nodes[0]) === find(el.nodes[1])) open.add(el);
      else union(el.nodes[0], el.nodes[1]);
    }
    return open;
  }

  function dcOperatingPoint(netlist) {
    const acOpen = acSourcesToOpen(netlist);
    const state = freshState(netlist);
    const { frame: f, method } = solveOP(netlist, acOpen, state);
    let vmax = 0, imax = 0;
    for (const v of f.v) vmax = Math.max(vmax, Math.abs(v));
    for (const t of f.ti) for (const i of t) imax = Math.max(imax, Math.abs(i));
    const warnings = [];
    if (vmax > 1e6) {
      warnings.push('Some node voltages are extremely large — a current source may have no closed path for its current.');
    }
    return {
      kind: 'dc',
      frames: [{ v: f.v, i: f.i, ti: f.ti }],
      vmax: vmax || 1, imax, warnings, method,
      acShorted: netlist.elements.filter((el) => el.comp.type === 'acsource' && !acOpen.has(el)),
      acOpened: [...acOpen],
      state, // converged operating point of nonlinear parts (used for small-signal models)
    };
  }

  /** start, stop, step → values (inclusive of stop when it lands on the grid). */
  function sweepValues(start, stop, step) {
    if (![start, stop, step].every(isFinite)) throw new CircuitError('Sweep start, stop and step must be numbers.');
    if (step === 0) throw new CircuitError('The sweep step cannot be 0.');
    if ((stop - start) * step < 0) step = -step; // step towards stop
    const n = Math.floor((stop - start) / step + 1e-9) + 1;
    if (n > 20000) throw new CircuitError(`That sweep has ${n.toLocaleString()} points (max 20,000). Use a bigger step.`);
    const vals = new Float64Array(n);
    for (let k = 0; k < n; k++) vals[k] = start + k * step;
    return vals;
  }

  /**
   * DC sweep: re-solve the DC operating point while a DC source steps through values
   * (the previous point is the starting guess for the next — fast and robust for transistor
   * curves). An optional second source is stepped in an outer loop, giving a family of curves.
   *   inner: { el, values }   outer: { el, values } | null
   * Returns { x, outer, runs: [{ V, I, IB }], nn, ne } with V[k·nn + node] etc. per run.
   */
  function dcSweep(netlist, { inner, outer = null }) {
    const n = inner.values.length, nOuter = outer ? outer.values.length : 1;
    if (n * nOuter > 50000) throw new CircuitError('The two sweeps together have too many points (max 50,000).');
    const acOpen = acSourcesToOpen(netlist);
    const nonlin = netlist.elements.filter((el) => el.def.nonlinear);
    const nn = netlist.numNodes, ne = netlist.elements.length;
    const runs = [];
    let state = freshState(netlist);
    for (let o = 0; o < nOuter; o++) {
      const override = new Map();
      if (outer) override.set(outer.el.comp, outer.values[o]);
      const V = new Float64Array(n * nn), I = new Float64Array(n * ne), IB = new Float64Array(n * ne);
      for (let k = 0; k < n; k++) {
        override.set(inner.el.comp, inner.values[k]);
        const an = { kind: 'dc', acOpen, override };
        let f = nonlin.length ? newton(netlist, an, state, nonlin, MAX_NEWTON) : solveFrame(netlist, an, state);
        if (!f) { // hard point: restart from scratch with source stepping
          state = freshState(netlist);
          f = solveOP(netlist, acOpen, state, { override }).frame;
        }
        V.set(f.v, k * nn);
        I.set(f.i, k * ne);
        for (const el of netlist.elements) if (f.ti[el.index].length === 3) IB[k * ne + el.index] = f.ti[el.index][1];
      }
      runs.push({ V, I, IB });
    }
    return { kind: 'dcsweep', x: inner.values, outer: outer ? outer.values : null, runs, nn, ne };
  }

  /**
   * Transient analysis.
   *   start: 'op'   — begin from the DC operating point (sine sources at 0 V), like SPICE
   *          'zero' — all voltages/currents start at 0 and sources switch on at t = 0
   * Returns flat arrays: V[k·numNodes + node], I[k·numEls + el] (main current: through a
   * two-terminal part, collector current of a transistor), IB[...] (base current, transistors).
   */
  function transient(netlist, { tStop, dt, start = 'op' }) {
    if (!(tStop > 0) || !(dt > 0)) throw new CircuitError('Stop time and time step must both be positive numbers.');
    if (dt > tStop) throw new CircuitError('The time step must be smaller than the stop time.');
    const steps = Math.ceil(tStop / dt - 1e-9);
    if (steps > MAX_STEPS) {
      throw new CircuitError(`That is ${steps.toLocaleString()} time steps (max ${MAX_STEPS.toLocaleString()}). Increase the time step or shorten the stop time.`);
    }
    const els = netlist.elements;
    const nonlin = els.filter((el) => el.def.nonlinear);
    const nn = netlist.numNodes, ne = els.length;
    const state = freshState(netlist);
    const times = new Float64Array(steps + 1);
    const V = new Float64Array((steps + 1) * nn);
    const I = new Float64Array((steps + 1) * ne);
    const IB = new Float64Array((steps + 1) * ne);
    const record = (k, f) => {
      V.set(f.v, k * nn);
      I.set(f.i, k * ne);
      for (const el of els) if (f.ti[el.index].length === 3) IB[k * ne + el.index] = f.ti[el.index][1];
    };

    if (start === 'op') {
      const { frame } = solveOP(netlist, acSourcesToOpen(netlist), state);
      const an = { kind: 'dc' };
      for (const el of els) if (el.def.updateState) el.def.updateState(el, frame.sol, an, state);
      record(0, frame);
    } // 'zero': frame 0 stays all zeros

    let t = 0;
    for (let s = 1; s <= steps; s++) {
      const tNext = s * dt;
      record(s, advance(netlist, state, nonlin, t, tNext - t, 0));
      times[s] = tNext;
      t = tNext;
    }
    return { kind: 'tran', times, V, I, IB, nn, ne, steps, tStop, dt, start };
  }

  /** One time step (split into smaller sub-steps if Newton does not converge). */
  function advance(netlist, state, nonlin, t0, h, depth) {
    const an = { kind: 'tran', dt: h, t: t0 + h };
    const f = nonlin.length ? newton(netlist, an, state, nonlin, 60) : solveFrame(netlist, an, state);
    if (!f) {
      if (depth >= 3) {
        throw new CircuitError(`Transient analysis did not converge at t = ${CS.units.formatSI(t0 + h, 's')}. Try a smaller time step.`);
      }
      let last = null;
      for (let k = 0; k < 4; k++) last = advance(netlist, state, nonlin, t0 + (k * h) / 4, h / 4, depth + 1);
      return last;
    }
    for (const el of netlist.elements) if (el.def.updateState) el.def.updateState(el, f.sol, an, state);
    return f;
  }

  /**
   * Suggest a transient window: Thevenin resistance seen by every C and L (R·C, L/R, found by
   * injecting a test current around the DC operating point), LC periods and sine periods.
   */
  function estimateTimeScale(netlist) {
    const acOpen = acSourcesToOpen(netlist);
    const state = freshState(netlist);
    try { solveOP(netlist, acOpen, state); } catch (e) { /* use initial linearisation */ }
    const taus = [], Cs = [], Ls = [];
    for (const el of netlist.elements) {
      const type = el.comp.type;
      if (type !== 'capacitor' && type !== 'inductor') continue;
      (type === 'capacitor' ? Cs : Ls).push(el.comp.value);
      try {
        const f1 = solveFrame(netlist, { kind: 'test', target: el, testI: 1, acOpen }, state);
        const f0 = solveFrame(netlist, { kind: 'test', target: el, testI: 0, acOpen }, state);
        const [a, b] = el.nodes;
        const rth = Math.abs((f1.v[a] - f1.v[b]) - (f0.v[a] - f0.v[b]));
        if (type === 'capacitor' && rth < 1e9) taus.push(rth * el.comp.value);
        if (type === 'inductor' && rth > 1e-9 && rth < 1e9) taus.push(el.comp.value / rth);
      } catch (e) { /* ignore */ }
    }
    for (const L of Ls) for (const C of Cs) taus.push(2 * Math.PI * Math.sqrt(L * C));
    const periods = netlist.elements
      .filter((el) => el.comp.type === 'acsource' && el.comp.freq > 0)
      .map((el) => 1 / el.comp.freq);
    const good = taus.filter((t) => t > 0 && isFinite(t));
    if (!good.length && !periods.length) return null;
    const maxTau = good.length ? Math.max(...good) : 0;
    const minTau = good.length ? Math.min(...good) : Infinity;
    let tStop = Math.max(5 * maxTau, periods.length ? 5 * Math.max(...periods) : 0);
    let dt = Math.min(tStop / 1000, minTau / 20, periods.length ? Math.min(...periods) / 100 : Infinity);
    dt = Math.max(dt, tStop / 20000);
    return { tStop: Number(tStop.toPrecision(2)), dt: Number(dt.toPrecision(2)) };
  }

  // ---------------------------------------------------------------- AC small-signal analysis
  // Complex numbers are [re, im] pairs.

  /** Complex-valued MNA system (same layout as MNASystem). */
  class ComplexMNA {
    constructor(numNodes, numBranches) {
      this.nn = numNodes - 1;
      this.size = this.nn + numBranches;
      this.Ar = makeMatrix(this.size);
      this.Ai = makeMatrix(this.size);
      this.br = new Float64Array(this.size);
      this.bi = new Float64Array(this.size);
    }
    /** Admittance y = yr + j·yi between nodes a and b. */
    addY(a, b, yr, yi) {
      const i = a - 1, j = b - 1, R = this.Ar, I = this.Ai;
      if (i >= 0) { R[i][i] += yr; I[i][i] += yi; }
      if (j >= 0) { R[j][j] += yr; I[j][j] += yi; }
      if (i >= 0 && j >= 0) { R[i][j] -= yr; I[i][j] -= yi; R[j][i] -= yr; I[j][i] -= yi; }
    }
    /** Raw entry: KCL row of node `row`, coefficient of V(col). */
    addTerm(row, col, gr, gi = 0) {
      if (row > 0 && col > 0) { this.Ar[row - 1][col - 1] += gr; this.Ai[row - 1][col - 1] += gi; }
    }
    /** Branch k: V(a) − V(b) − Z·I_k = V (complex V and Z). */
    addVBranch(k, a, b, vr, vi, zr = 0, zi = 0) {
      const r = this.nn + k, R = this.Ar, I = this.Ai;
      if (a > 0) { R[a - 1][r] += 1; R[r][a - 1] += 1; }
      if (b > 0) { R[b - 1][r] -= 1; R[r][b - 1] -= 1; }
      R[r][r] -= zr; I[r][r] -= zi;
      this.br[r] += vr; this.bi[r] += vi;
    }
    addBranchTerm(k, node, gr, gi = 0) {
      if (node > 0) { this.Ar[this.nn + k][node - 1] += gr; this.Ai[this.nn + k][node - 1] += gi; }
    }
    addNodeBranchTerm(node, k, gr, gi = 0) {
      if (node > 0) { this.Ar[node - 1][this.nn + k] += gr; this.Ai[node - 1][this.nn + k] += gi; }
    }
    addBranchBranch(k1, k2, gr, gi = 0) {
      this.Ar[this.nn + k1][this.nn + k2] += gr; this.Ai[this.nn + k1][this.nn + k2] += gi;
    }
    /** Real-system compatibility (used by stamps shared with DC). */
    addG(a, b, g) { this.addY(a, b, g, 0); }
  }

  /** Complex Gaussian elimination with partial pivoting. Mutates its inputs. */
  function solveComplex(Ar, Ai, br, bi) {
    const n = br.length;
    for (let c = 0; c < n; c++) {
      let p = c, max = Ar[c][c] ** 2 + Ai[c][c] ** 2;
      for (let r = c + 1; r < n; r++) {
        const m = Ar[r][c] ** 2 + Ai[r][c] ** 2;
        if (m > max) { max = m; p = r; }
      }
      if (max < 1e-60) throw new CircuitError('singular');
      if (p !== c) {
        [Ar[p], Ar[c]] = [Ar[c], Ar[p]]; [Ai[p], Ai[c]] = [Ai[c], Ai[p]];
        [br[p], br[c]] = [br[c], br[p]]; [bi[p], bi[c]] = [bi[c], bi[p]];
      }
      const pr = Ar[c][c], pi = Ai[c][c], pd = pr * pr + pi * pi;
      for (let r = c + 1; r < n; r++) {
        const xr = Ar[r][c], xi = Ai[r][c];
        if (xr === 0 && xi === 0) continue;
        const fr = (xr * pr + xi * pi) / pd, fi = (xi * pr - xr * pi) / pd; // f = x / pivot
        const Rr = Ar[r], Ri = Ai[r], Cr = Ar[c], Ci = Ai[c];
        for (let k = c; k < n; k++) {
          Rr[k] -= fr * Cr[k] - fi * Ci[k];
          Ri[k] -= fr * Ci[k] + fi * Cr[k];
        }
        br[r] -= fr * br[c] - fi * bi[c];
        bi[r] -= fr * bi[c] + fi * br[c];
      }
    }
    const xr = new Float64Array(n), xi = new Float64Array(n);
    for (let r = n - 1; r >= 0; r--) {
      let sr = br[r], si = bi[r];
      for (let k = r + 1; k < n; k++) {
        sr -= Ar[r][k] * xr[k] - Ai[r][k] * xi[k];
        si -= Ar[r][k] * xi[k] + Ai[r][k] * xr[k];
      }
      const dr = Ar[r][r], di = Ai[r][r], dd = dr * dr + di * di;
      xr[r] = (sr * dr + si * di) / dd;
      xi[r] = (si * dr - sr * di) / dd;
      if (!isFinite(xr[r]) || !isFinite(xi[r])) throw new CircuitError('singular');
    }
    return [xr, xi];
  }

  function sweepFrequencies({ fStart, fStop, sweep = 'dec', points = 50 }) {
    if (!(fStart > 0) || !(fStop > 0)) throw new CircuitError('Start and stop frequencies must be positive.');
    if (!(fStop > fStart)) throw new CircuitError('The stop frequency must be above the start frequency.');
    if (!(points >= 1)) throw new CircuitError('Points must be at least 1.');
    const fs = [];
    if (sweep === 'lin') {
      const n = Math.max(2, Math.round(points));
      for (let k = 0; k < n; k++) fs.push(fStart + ((fStop - fStart) * k) / (n - 1));
    } else {
      const decades = Math.log10(fStop / fStart);
      const n = Math.max(2, Math.ceil(decades * points) + 1);
      for (let k = 0; k < n; k++) fs.push(fStart * Math.pow(10, Math.min(decades, k / points)));
    }
    if (fs.length > 20000) throw new CircuitError(`That is ${fs.length.toLocaleString()} frequency points (max 20,000). Use fewer points.`);
    return Float64Array.from(fs);
  }

  /**
   * AC sweep. Solves the DC operating point, linearises every nonlinear part around it, then
   * solves the complex small-signal circuit at each frequency. Every VAC source drives with
   * its amplitude at 0° (its own frequency setting is ignored — the sweep sets the frequency);
   * DC voltage sources are AC shorts and DC current sources AC opens.
   * Returns complex node voltages V[k·nn+n] (Vre/Vim), main part currents (Ire/Iim) and the
   * middle-terminal currents of transistors (IBre/IBim: base / gate).
   */
  function acSweep(netlist, opts) {
    const freqs = sweepFrequencies(opts);
    const acOpenDC = acSourcesToOpen(netlist);             // for the DC operating point
    const acOpen = acSourcesToOpen(netlist, { ac: true }); // sine sources that cannot drive in AC
    const drivers = netlist.elements.filter((el) => el.comp.type === 'acsource' && !acOpen.has(el));
    if (!drivers.length) {
      throw new CircuitError(acOpen.size
        ? 'Every VAC source is in parallel with a DC voltage source (an AC short), so none can drive the circuit.'
        : 'AC analysis needs at least one VAC source (shortcut VAC) to drive the circuit.');
    }
    const state = freshState(netlist);
    solveOP(netlist, acOpenDC, state); // operating point for linearising transistors and diodes

    const els = netlist.elements;
    const an = { kind: 'ac', acOpen };
    let nb = 0;
    for (const el of els) {
      const c = el.def.branchCount(el, an);
      el.branch = c ? nb : -1;
      nb += c;
    }
    const nn = netlist.numNodes, ne = els.length, nf = freqs.length;
    const Vre = new Float64Array(nf * nn), Vim = new Float64Array(nf * nn);
    const Ire = new Float64Array(nf * ne), Iim = new Float64Array(nf * ne);
    const IBre = new Float64Array(nf * ne), IBim = new Float64Array(nf * ne);

    for (let k = 0; k < nf; k++) {
      const w = 2 * Math.PI * freqs[k];
      const sys = new ComplexMNA(nn, nb);
      for (const el of els) el.def.stampAC(sys, el, w, state);
      for (let i = 0; i < nn - 1; i++) sys.Ar[i][i] += GMIN;
      let xr, xi;
      try {
        [xr, xi] = solveComplex(sys.Ar, sys.Ai, sys.br, sys.bi);
      } catch (e) {
        if (e instanceof CircuitError) throw new CircuitError(SINGULAR_MSG);
        throw e;
      }
      const sol = {
        v: (n) => (n === 0 ? [0, 0] : [xr[n - 1], xi[n - 1]]),
        i: (b) => [xr[nn - 1 + b], xi[nn - 1 + b]],
      };
      for (let n = 1; n < nn; n++) { Vre[k * nn + n] = xr[n - 1]; Vim[k * nn + n] = xi[n - 1]; }
      for (const el of els) {
        const [main, mid] = el.def.currentsAC(el, sol, w, state);
        Ire[k * ne + el.index] = main[0]; Iim[k * ne + el.index] = main[1];
        IBre[k * ne + el.index] = mid[0]; IBim[k * ne + el.index] = mid[1];
      }
    }
    return {
      kind: 'ac', freqs, Vre, Vim, Ire, Iim, IBre, IBim, nn, ne,
      drivers: drivers.map((el) => el.comp.name), ignored: [...acOpen].map((el) => el.comp.name),
    };
  }

  function runAnalysis(netlist, opts) {
    switch (opts.kind) {
      case 'dc': return dcOperatingPoint(netlist);
      case 'tran': return transient(netlist, opts);
      case 'dcsweep': return dcSweep(netlist, opts);
      case 'ac': return acSweep(netlist, opts);
      default: throw new CircuitError('Unknown analysis: ' + opts.kind);
    }
  }

  // ---------------------------------------------------------------- input / output resistance
  /**
   * Small-signal impedance seen at a node (test-source method).
   *   node, ref       node indices: the test current (1 A) enters `node` and leaves `ref` (0 = ground)
   *   remove          Set of elements taken out of the circuit (the signal source for R_in, the
   *                   load for R_out)
   *   midband         true: capacitors shorted, inductors open, device capacitances ignored (the
   *                   textbook mid-band picture); false: real jωC / jωL at each frequency
   *   freqs           frequencies for the sweep (ignored in mid-band mode)
   * Transistors and diodes are linearised at the DC operating point of the full circuit. All
   * independent sources are zeroed: voltage sources (DC and VAC) become shorts, current sources
   * opens. Returns { z: [[re, im], …], freqs }.
   */
  function impedance(netlist, { node, ref = 0, remove = new Set(), midband = true, freqs = null }) {
    if (node === ref) throw new CircuitError('The measurement node and the reference node are the same.');
    const acOpenDC = acSourcesToOpen(netlist);
    const state = freshState(netlist);
    solveOP(netlist, acOpenDC, state); // bias point of the complete circuit
    const acOpen = acSourcesToOpen(netlist, { ac: true });

    // How each part enters the small-signal circuit.
    const els = netlist.elements;
    const role = new Map();
    for (const el of els) {
      const t = el.comp.type;
      let r = 'normal';
      if (remove.has(el)) r = 'skip';
      else if (t === 'isource') r = 'skip';                                  // zeroed current source = open
      else if (t === 'acsource') r = acOpen.has(el) ? 'skip' : 'short';     // zeroed voltage source = short
      else if (t === 'vsource') r = 'short';
      else if (midband && t === 'capacitor') r = 'short';
      else if (midband && t === 'inductor') r = 'skip';
      else if (midband && t === 'transformer') r = 'ideal-xfmr';           // L_m open at mid-band
      role.set(el, r);
    }
    let nb = 0;
    for (const el of els) {
      const r = role.get(el);
      const c = r === 'skip' ? 0 : r === 'short' || r === 'ideal-xfmr' ? 1 : el.def.branchCount(el, { kind: 'ac', acOpen });
      el.branch = c ? nb : -1;
      nb += c;
    }
    const fs = midband ? Float64Array.of(1) : freqs;
    const nn = netlist.numNodes;
    const z = [];
    for (let k = 0; k < fs.length; k++) {
      const w = midband ? 0 : 2 * Math.PI * fs[k]; // ω = 0 drops device capacitances at mid-band
      const sys = new ComplexMNA(nn, nb);
      for (const el of els) {
        const r = role.get(el);
        if (r === 'skip') continue;
        if (r === 'short') sys.addVBranch(el.branch, el.nodes[0], el.nodes[1], 0, 0);
        else if (r === 'ideal-xfmr') el.def.stampWinding(sys, el, true);
        else el.def.stampAC(sys, el, w, state);
      }
      for (let i = 0; i < nn - 1; i++) sys.Ar[i][i] += GMIN;
      if (node > 0) sys.br[node - 1] += 1; // 1 A test current into the node…
      if (ref > 0) sys.br[ref - 1] -= 1;   // …and out of the reference
      let xr, xi;
      try {
        [xr, xi] = solveComplex(sys.Ar, sys.Ai, sys.br, sys.bi);
      } catch (e) {
        if (e instanceof CircuitError) {
          throw new CircuitError('The small-signal circuit could not be solved — check for loops of sources and shorted capacitors, or a node left floating.');
        }
        throw e;
      }
      const v = (n) => (n === 0 ? [0, 0] : [xr[n - 1], xi[n - 1]]);
      const a = v(node), b = v(ref);
      z.push([a[0] - b[0], a[1] - b[1]]); // V / 1 A
    }
    return { z, freqs: fs, midband };
  }

  CS.solver = {
    CircuitError, solveLinear, MNASystem, solveFrame,
    dcOperatingPoint, transient, estimateTimeScale, acSweep, runAnalysis, acSourcesToOpen,
    ComplexMNA, solveComplex, sweepFrequencies, dcSweep, sweepValues, impedance,
    GMIN, MAX_STEPS,
  };
})(window.CS = window.CS || {});
