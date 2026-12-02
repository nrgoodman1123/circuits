/*
 * Op-amp, dependent (controlled) sources, switch and transformer.
 *
 *   opamp   terminals +in, −in, out (output referred to ground)
 *           y = A·(V+ − V−) through a single pole at GBW/A (if GBW > 0),
 *           Vout = Vsat·tanh(y / Vsat) when an output saturation level is set, otherwise y.
 *   vcvs    E: V(o+) − V(o−) = μ·(V(c+) − V(c−))
 *   vccs    G: current g·(V(c+) − V(c−)) flows o+ → through the source → o−
 *   ccvs    H: V(o+) − V(o−) = r·i_x,  i_x = current into c+ through the (0 V) sense port to c−
 *   cccs    F: current β·i_x flows o+ → through the source → o−
 *   switch  SPST: R_on when closed, open when open; click it to toggle. Optional transient flip time.
 *   transformer  ideal: v1 = n·v2, i2 = −i1/n (dots on the top terminals); optional magnetizing
 *           inductance L_m across the primary (then DC is blocked).
 *
 * Terminal order for the 4-terminal parts: [c+, c−, o+, o−] / [p1, p2, s1, s2].
 */
(function (CS) {
  'use strict';
  const C = CS.components;
  const { stepE12, stepLinear, formatSI } = CS.units;
  const { line, arrowHead } = C.draw;
  const { csub, ZERO } = C.complex;
  const PI = Math.PI;
  const fin = (what) => (v) => (isFinite(v) ? null : `${what} must be a number`);
  const nonneg = (what) => (v) => (v >= 0 && isFinite(v) ? null : `${what} must be 0 or positive`);
  const pos = (what) => (v) => (v > 0 && isFinite(v) ? null : `${what} must be greater than 0`);
  const fmt = (v, u, d = 3) => formatSI(v, u, d, 1e-15);

  function plus(ctx, x, y, s = 0.16) { line(ctx, x - s, y, x + s, y); line(ctx, x, y - s, x, y + s); }
  /** A "−" that stays horizontal on screen whatever the part rotation. */
  function minus(ctx, comp, x, y, s = 0.16) {
    ctx.save(); ctx.translate(x, y); ctx.rotate(-(comp ? comp.rot : 0) * PI / 2);
    line(ctx, -s, 0, s, 0); ctx.restore();
  }

  // ======================================================================== op-amp
  const opamp = {
    label: 'Op-Amp', prefix: 'U', shortcut: 'op', defaultRot: 0,
    terminals: [[0, 1], [0, -1], [4, 0]], // +in (bottom), −in (top), out
    terminalNames: ['non-inverting input (+)', 'inverting input (−)', 'output'],
    hitBox: { x0: -0.1, y0: -1.75, x1: 4.1, y1: 1.75 },
    center: [2, 0],
    nonlinear: true,
    params: [
      { key: 'value', label: 'Open-loop gain A', short: 'A', unit: 'V/V', default: 1e5, step: stepE12, validate: pos('A') },
      { key: 'vsat', label: 'Output saturation ±V (0 = no limit)', unit: 'V', default: 15, step: stepLinear, inline: false, validate: nonneg('Saturation') },
      { key: 'gbw', label: 'Gain-bandwidth product GBW (0 = infinite)', unit: 'Hz', default: 1e6, step: stepE12, inline: false, validate: nonneg('GBW') },
    ],
    summary: (c) => `A ${fmt(c.value, '')}${c.vsat > 0 ? `, ±${fmt(c.vsat, 'V')}` : ''}`,
    labelLayout: {
      name: [1.6, -1.9, 0, -1],
      currents: [{ at: [4.2, -0.35], dir: [0, -1], terminal: 2, prefix: 'Io ' }],
    },
    draw(ctx, comp) {
      line(ctx, 0, -1, 0.6, -1);
      line(ctx, 0, 1, 0.6, 1);
      line(ctx, 3.4, 0, 4, 0);
      ctx.beginPath();
      ctx.moveTo(0.6, -1.6); ctx.lineTo(0.6, 1.6); ctx.lineTo(3.4, 0); ctx.closePath();
      ctx.stroke();
      const lw = ctx.lineWidth;
      ctx.lineWidth = lw * 0.75;
      minus(ctx, comp, 1.05, -1);
      plus(ctx, 1.05, 1);
      ctx.lineWidth = lw;
    },
    branchCount: () => 1,
    initState: (el) => ({ yl: 0, yprev: 0, a: 0, b: el.comp.value }),
    /** y = a + b·vd: the (filtered) internal gain stage for this analysis. */
    gainStage(el, an, st) {
      const c = el.comp;
      if (an.kind === 'tran' && c.gbw > 0) {
        const wp = (2 * PI * c.gbw) / c.value, k = wp * an.dt;
        return [st.yprev / (1 + k), (k * c.value) / (1 + k)];
      }
      return [0, c.value];
    },
    sat(c, y) {
      if (!(c.vsat > 0)) return [y, 1];
      const t = Math.tanh(y / c.vsat);
      return [c.vsat * t, 1 - t * t];
    },
    stamp(sys, el, an, state) {
      const st = state[el.index];
      const [np, nm, no] = el.nodes;
      const [a, b] = this.gainStage(el, an, st);
      st.a = a; st.b = b;
      const [v0, d] = this.sat(el.comp, st.yl);
      // V(out) − d·b·(V+ − V−) = sat(y0) + d·(a − y0)
      sys.addVBranch(el.branch, no, 0, v0 + d * (a - st.yl));
      sys.addBranchTerm(el.branch, np, -d * b);
      sys.addBranchTerm(el.branch, nm, d * b);
    },
    update(el, sol, state) {
      const st = state[el.index], c = el.comp;
      const vd = sol.v(el.nodes[0]) - sol.v(el.nodes[1]);
      let y = st.a + st.b * vd;
      let limited = false;
      if (c.vsat > 0) { // keep Newton from jumping deep into saturation in one step
        const lim = 3.5 * c.vsat;
        if (Math.abs(y) > lim && !(Math.abs(st.yl) >= lim * 0.999 && Math.sign(st.yl) === Math.sign(y))) {
          y = Math.sign(y) * lim; limited = true;
        }
      }
      const converged = !limited && Math.abs(y - st.yl) < 1e-6 + 1e-6 * Math.abs(y);
      st.yl = y;
      return converged;
    },
    updateState(el, sol, an, state) {
      const st = state[el.index], c = el.comp;
      const vd = sol.v(el.nodes[0]) - sol.v(el.nodes[1]);
      const [a, b] = an.kind === 'tran' ? [st.a, st.b] : [0, c.value];
      let y = a + b * vd;
      if (c.vsat > 0) y = Math.max(-1.05 * c.vsat, Math.min(1.05 * c.vsat, y)); // no integrator wind-up
      st.yprev = y;
    },
    current: (el, sol) => -sol.i(el.branch), // current sourced out of the output pin
    terminalCurrents: (el, sol) => [0, 0, sol.i(el.branch)],
    stampAC(sys, el, w, state) {
      const st = state[el.index], c = el.comp;
      const d = this.sat(c, st.yl)[1];
      let gr = d * c.value, gi = 0;
      if (c.gbw > 0) { // A / (1 + jω/ωp)
        const x = (w * c.value) / (2 * PI * c.gbw), den = 1 + x * x;
        gr = (d * c.value) / den; gi = (-d * c.value * x) / den;
      }
      const [np, nm, no] = el.nodes;
      sys.addVBranch(el.branch, no, 0, 0, 0);
      sys.addBranchTerm(el.branch, np, -gr, -gi);
      sys.addBranchTerm(el.branch, nm, gr, gi);
    },
    currentsAC: (el, sol) => { const i = sol.i(el.branch); return [[-i[0], -i[1]], ZERO]; },
    readout(el, v, ti) {
      const [np, nm, no] = el.nodes, c = el.comp;
      const vd = v[np] - v[nm], vo = v[no];
      const saturated = c.vsat > 0 && Math.abs(vo) > 0.95 * c.vsat;
      return [
        ['State', saturated ? `Saturated at ${vo > 0 ? '+' : '−'} rail` : 'Linear (V+ ≈ V−)'],
        ['V+ / V−', `${fmt(v[np], 'V', 4)} / ${fmt(v[nm], 'V', 4)}`],
        ['V_d = V+ − V−', fmt(vd, 'V', 4)],
        ['V_out', fmt(vo, 'V', 4)],
        ['I_out (sourced)', fmt(-ti[2], 'A', 4)],
      ];
    },
    tableVI: (el, v, ti) => [v[el.nodes[2]], -ti[2]],
  };

  // ======================================================================== dependent sources
  const DEP = {
    vcvs: { label: 'VCVS', name: 'E', ctrl: 'v', out: 'v', sym: 'μ', unit: 'V/V', def: 10, what: 'Voltage gain μ' },
    vccs: { label: 'VCCS', name: 'G', ctrl: 'v', out: 'i', sym: 'g', unit: 'S', def: 1e-3, what: 'Transconductance g' },
    ccvs: { label: 'CCVS', name: 'H', ctrl: 'i', out: 'v', sym: 'r', unit: 'Ω', def: 1000, what: 'Transresistance r' },
    cccs: { label: 'CCCS', name: 'F', ctrl: 'i', out: 'i', sym: 'β', unit: 'A/A', def: 10, what: 'Current gain β' },
  };

  function makeDependent(type) {
    const d = DEP[type];
    const vc = d.ctrl === 'v', vo = d.out === 'v';
    // branch layout: CC types have a sense branch (el.branch); V outputs have an output branch after it.
    const nSense = vc ? 0 : 1;
    const outBranch = (el) => el.branch + nSense;
    const ctrlLabel = vc ? 'v_x' : 'i_x';
    return {
      label: d.label, prefix: d.name, shortcut: type, defaultRot: 0,
      terminals: [[0, -2], [0, 2], [4, -2], [4, 2]],
      terminalNames: vc ? ['control +', 'control −', 'output +', 'output −']
        : ['control in (i_x enters)', 'control out', 'output +', 'output −'],
      hitBox: { x0: -0.1, y0: -2.1, x1: 4.1, y1: 2.1 },
      center: [2, 0],
      params: [{ key: 'value', label: `${d.what} (${vo ? 'V' : 'I'}_out = ${d.sym}·${ctrlLabel})`, short: d.sym, unit: d.unit, default: d.def, step: stepE12, validate: fin(d.what) }],
      summary: (c) => `${vo ? 'v' : 'i'} = ${fmt(c.value, d.unit === 'V/V' || d.unit === 'A/A' ? '' : d.unit)}·${ctrlLabel}`,
      labelLayout: {
        name: [4.4, 0, 1, 0], currents: [],
        extras: [{ at: [vc ? 1.05 : 0.95, 0], dir: [1, 0], text: vc ? 'v_x' : 'i_x' }],
      },
      draw(ctx, comp) {
        // control port
        if (vc) {
          line(ctx, 0, -2, 0.7, -2); line(ctx, 0, 2, 0.7, 2);
          const lw = ctx.lineWidth; ctx.lineWidth = lw * 0.75;
          plus(ctx, 0.7, -1.35); minus(ctx, comp, 0.7, 1.35);
          ctx.lineWidth = lw;
        } else {
          ctx.beginPath(); ctx.moveTo(0, -2); ctx.lineTo(0.7, -2); ctx.lineTo(0.7, 2); ctx.lineTo(0, 2); ctx.stroke();
          // positive i_x: into c+ (top), down through the sense port, out of c− (bottom)
          arrowHead(ctx, 0.7, 0.55, 0, 1, 0.45);
          arrowHead(ctx, 0.45, -2, 1, 0, 0.3);
        }
        // output port with a diamond (dependent) source
        ctx.beginPath(); ctx.moveTo(4, -2); ctx.lineTo(3, -2); ctx.lineTo(3, -0.75); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(4, 2); ctx.lineTo(3, 2); ctx.lineTo(3, 0.75); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(3, -0.75); ctx.lineTo(3.75, 0); ctx.lineTo(3, 0.75); ctx.lineTo(2.25, 0); ctx.closePath();
        ctx.stroke();
        const lw = ctx.lineWidth; ctx.lineWidth = lw * 0.75;
        if (vo) { plus(ctx, 3, -0.33, 0.13); minus(ctx, comp, 3, 0.35, 0.13); }
        else { line(ctx, 3, -0.4, 3, 0.15); arrowHead(ctx, 3, 0.45, 0, 1, 0.22); }
        ctx.lineWidth = lw;
        // dashed link showing control → output
        ctx.save(); ctx.setLineDash([0.15, 0.15]); ctx.lineWidth = lw * 0.6;
        line(ctx, vc ? 1.1 : 0.9, 0, 2.15, 0);
        ctx.restore();
      },
      branchCount: () => nSense + (vo ? 1 : 0),
      stamp(sys, el) {
        const [cp, cm, op, om] = el.nodes, g = el.comp.value;
        if (!vc) sys.addVBranch(el.branch, cp, cm, 0); // 0 V sense port: i_x = I(branch)
        if (vo) {
          const k = outBranch(el);
          sys.addVBranch(k, op, om, 0);
          if (vc) { sys.addBranchTerm(k, cp, -g); sys.addBranchTerm(k, cm, g); }
          else sys.addBranchBranch(k, el.branch, -g);
        } else if (vc) {
          sys.addTerm(op, cp, g); sys.addTerm(op, cm, -g);
          sys.addTerm(om, cp, -g); sys.addTerm(om, cm, g);
        } else {
          sys.addNodeBranchTerm(op, el.branch, g);
          sys.addNodeBranchTerm(om, el.branch, -g);
        }
      },
      stampAC(sys, el) {
        const [cp, cm, op, om] = el.nodes, g = el.comp.value;
        if (!vc) sys.addVBranch(el.branch, cp, cm, 0, 0);
        if (vo) {
          const k = outBranch(el);
          sys.addVBranch(k, op, om, 0, 0);
          if (vc) { sys.addBranchTerm(k, cp, -g); sys.addBranchTerm(k, cm, g); }
          else sys.addBranchBranch(k, el.branch, -g);
        } else if (vc) {
          sys.addTerm(op, cp, g); sys.addTerm(op, cm, -g);
          sys.addTerm(om, cp, -g); sys.addTerm(om, cm, g);
        } else {
          sys.addNodeBranchTerm(op, el.branch, g);
          sys.addNodeBranchTerm(om, el.branch, -g);
        }
      },
      /** Output current, flowing o+ → through the source → o−. */
      current(el, sol) {
        if (vo) return sol.i(outBranch(el));
        const g = el.comp.value;
        return vc ? g * (sol.v(el.nodes[0]) - sol.v(el.nodes[1])) : g * sol.i(el.branch);
      },
      terminalCurrents(el, sol) {
        const io = this.current(el, sol);
        const ix = vc ? 0 : sol.i(el.branch);
        return [ix, -ix, io, -io];
      },
      currentsAC(el, sol) {
        const g = el.comp.value;
        if (vo) return [sol.i(outBranch(el)), ZERO];
        if (vc) { const v = csub(sol.v(el.nodes[0]), sol.v(el.nodes[1])); return [[g * v[0], g * v[1]], ZERO]; }
        const ix = sol.i(el.branch);
        return [[g * ix[0], g * ix[1]], ZERO];
      },
      readout(el, v, ti) {
        const [cp, cm, op, om] = el.nodes;
        return [
          [vc ? 'Control v_x = V(c+) − V(c−)' : 'Control i_x (sense port)', vc ? fmt(v[cp] - v[cm], 'V', 4) : fmt(ti[0], 'A', 4)],
          ['Output voltage', fmt(v[op] - v[om], 'V', 4)],
          ['Output current (o+ → o− through source)', fmt(ti[2], 'A', 4)],
        ];
      },
      tableVI: (el, v, ti) => [v[el.nodes[2]] - v[el.nodes[3]], ti[2]],
    };
  }

  // ======================================================================== switch
  /** Is the switch closed at this point of the analysis? (transient: optional flip time) */
  const switchClosed = (c, an) => {
    const base = !!c.closed;
    return an && an.kind === 'tran' && c.tsw > 0 && an.t >= c.tsw ? !base : base;
  };
  const sw = {
    label: 'Switch', prefix: 'SW', shortcut: 'sw', defaultRot: 0,
    terminals: [[0, 0], [4, 0]], hitBox: { x0: -0.1, y0: -1.1, x1: 4.1, y1: 0.6 }, center: [2, 0],
    params: [
      { key: 'ron', label: 'On resistance R_on', unit: 'Ω', default: 0.01, step: stepE12, inline: false, validate: pos('R_on') },
      { key: 'tsw', label: 'Transient: flip state at time t (0 = never)', unit: 's', default: 0, step: stepE12, inline: false, validate: nonneg('Flip time') },
    ],
    summary: (c) => (c.closed ? 'closed' : 'open') + (c.tsw > 0 ? `, flips at ${fmt(c.tsw, 's')}` : ''),
    draw(ctx, comp) {
      line(ctx, 0, 0, 1.2, 0);
      line(ctx, 2.8, 0, 4, 0);
      ctx.beginPath(); ctx.arc(1.2, 0, 0.13, 0, 2 * PI); ctx.fill();
      ctx.beginPath(); ctx.arc(2.8, 0, 0.13, 0, 2 * PI); ctx.fill();
      if (comp && comp.closed) line(ctx, 1.2, 0, 2.8, -0.12);
      else line(ctx, 1.2, 0, 2.55, -0.95);
    },
    branchCount: () => 0,
    stamp(sys, el, an) {
      if (switchClosed(el.comp, an)) sys.addG(el.nodes[0], el.nodes[1], 1 / el.comp.ron);
    },
    current(el, sol, an) {
      return switchClosed(el.comp, an) ? (sol.v(el.nodes[0]) - sol.v(el.nodes[1])) / el.comp.ron : 0;
    },
    stampAC(sys, el) {
      if (el.comp.closed) sys.addY(el.nodes[0], el.nodes[1], 1 / el.comp.ron, 0);
    },
    currentsAC(el, sol) {
      if (!el.comp.closed) return [ZERO, ZERO];
      const d = csub(sol.v(el.nodes[0]), sol.v(el.nodes[1]));
      return [[d[0] / el.comp.ron, d[1] / el.comp.ron], ZERO];
    },
    readout(el, v, ti) {
      return [
        ['State', el.comp.closed ? 'Closed (click to open)' : 'Open (click to close)'],
        ['Voltage across', fmt(v[el.nodes[0]] - v[el.nodes[1]], 'V', 4)],
        ['Current through', fmt(ti[0], 'A', 4)],
      ];
    },
  };

  // ======================================================================== transformer
  const transformer = {
    label: 'Transformer', prefix: 'T', shortcut: 'tr', defaultRot: 0,
    terminals: [[0, -2], [0, 2], [4, -2], [4, 2]], // p1 (dot), p2, s1 (dot), s2
    terminalNames: ['primary • (dot)', 'primary', 'secondary • (dot)', 'secondary'],
    hitBox: { x0: -0.1, y0: -2.1, x1: 4.1, y1: 2.1 },
    center: [2, 0],
    params: [
      { key: 'value', label: 'Turns ratio n = N1/N2 (v1 = n·v2)', short: 'n', unit: '', default: 2, step: stepE12, validate: pos('Turns ratio') },
      { key: 'lm', label: 'Magnetizing inductance L_m (0 = ideal, passes DC)', unit: 'H', default: 0, step: stepE12, inline: false, validate: nonneg('L_m') },
    ],
    summary: (c) => `${fmt(c.value, '', 3).trim()} : 1`,
    labelLayout: {
      name: [2, -2.3, 0, -1],
      currents: [
        { at: [-0.3, -2.3], dir: [0, -1], terminal: 0, prefix: 'I1 ' },
        { at: [4.3, -2.3], dir: [0, -1], terminal: 2, prefix: 'I2 ' },
      ],
    },
    draw(ctx) {
      ctx.beginPath(); ctx.moveTo(0, -2); ctx.lineTo(1.3, -2); ctx.lineTo(1.3, -1.2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, 2); ctx.lineTo(1.3, 2); ctx.lineTo(1.3, 1.2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(4, -2); ctx.lineTo(2.7, -2); ctx.lineTo(2.7, -1.2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(4, 2); ctx.lineTo(2.7, 2); ctx.lineTo(2.7, 1.2); ctx.stroke();
      // coils: four bumps each, facing the core
      ctx.beginPath(); ctx.moveTo(1.3, -1.2);
      for (let i = 0; i < 4; i++) ctx.arc(1.3, -0.9 + 0.6 * i, 0.3, -PI / 2, PI / 2, false);
      ctx.stroke();
      ctx.beginPath(); ctx.moveTo(2.7, -1.2);
      for (let i = 0; i < 4; i++) ctx.arc(2.7, -0.9 + 0.6 * i, 0.3, -PI / 2, PI / 2, true);
      ctx.stroke();
      line(ctx, 1.88, -1.3, 1.88, 1.3);
      line(ctx, 2.12, -1.3, 2.12, 1.3);
      ctx.beginPath(); ctx.arc(0.9, -1.45, 0.13, 0, 2 * PI); ctx.fill();
      ctx.beginPath(); ctx.arc(3.1, -1.45, 0.13, 0, 2 * PI); ctx.fill();
    },
    // branch 0: ideal winding (primary current i_a, p1 → p2); branch 1 (if L_m): magnetizing current
    branchCount: (el) => (el.comp.lm > 0 ? 2 : 1),
    initState: () => ({ im: 0 }),
    stampWinding(sys, el, ac) {
      const [p1, p2, s1, s2] = el.nodes, n = el.comp.value, k = el.branch;
      if (ac) sys.addVBranch(k, p1, p2, 0, 0); else sys.addVBranch(k, p1, p2, 0);
      sys.addBranchTerm(k, s1, -n);            // V(p1) − V(p2) − n·(V(s1) − V(s2)) = 0
      sys.addBranchTerm(k, s2, n);
      sys.addNodeBranchTerm(s1, k, -n);        // current into s1 = −n·i_a
      sys.addNodeBranchTerm(s2, k, n);
    },
    stamp(sys, el, an, state) {
      this.stampWinding(sys, el, false);
      if (el.comp.lm > 0) {
        const [p1, p2] = el.nodes, k = el.branch + 1;
        if (an.kind === 'tran') {
          const r = el.comp.lm / an.dt;
          sys.addVBranch(k, p1, p2, -r * state[el.index].im, r);
        } else {
          sys.addVBranch(k, p1, p2, 0); // DC: L_m shorts the primary
        }
      }
    },
    updateState(el, sol, an, state) {
      if (el.comp.lm > 0) state[el.index].im = sol.i(el.branch + 1);
    },
    stampAC(sys, el, w) {
      this.stampWinding(sys, el, true);
      if (el.comp.lm > 0) { const [p1, p2] = el.nodes; sys.addVBranch(el.branch + 1, p1, p2, 0, 0, 0, w * el.comp.lm); }
    },
    current(el, sol) { // total primary current
      return sol.i(el.branch) + (el.comp.lm > 0 ? sol.i(el.branch + 1) : 0);
    },
    terminalCurrents(el, sol) {
      const ia = sol.i(el.branch), n = el.comp.value;
      const ip = ia + (el.comp.lm > 0 ? sol.i(el.branch + 1) : 0);
      return [ip, -ip, -n * ia, n * ia];
    },
    currentsAC(el, sol) {
      const a = sol.i(el.branch), m = el.comp.lm > 0 ? sol.i(el.branch + 1) : ZERO;
      return [[a[0] + m[0], a[1] + m[1]], ZERO];
    },
    readout(el, v, ti) {
      const [p1, p2, s1, s2] = el.nodes;
      return [
        ['V1 (primary)', fmt(v[p1] - v[p2], 'V', 4)],
        ['V2 (secondary)', fmt(v[s1] - v[s2], 'V', 4)],
        ['I1 (into • primary)', fmt(ti[0], 'A', 4)],
        ['I2 (into • secondary)', fmt(ti[2], 'A', 4)],
      ];
    },
    tableVI: (el, v, ti) => [v[el.nodes[0]] - v[el.nodes[1]], ti[0]],
  };

  C.registerType('opamp', opamp);
  for (const t of Object.keys(DEP)) C.registerType(t, makeDependent(t));
  C.registerType('switch', sw);
  C.registerType('transformer', transformer);
})(window.CS = window.CS || {});
