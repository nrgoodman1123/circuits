/*
 * Component registry.
 *
 * Every component type describes:
 *   - geometry: terminals (local grid coords), hitBox, center, how to draw itself
 *   - editing: `params` (value, unit, default, validation, stepping); `shortcut` key sequence
 *   - simulation: how it stamps itself into the Modified Nodal Analysis (MNA) matrix
 *
 * Analyses pass an `analysis` object to stamp()/current():
 *   { kind: 'dc', acOpen, srcScale }   DC operating point (C = open, L = short, sine sources = 0 V).
 *                                      srcScale (0..1) is used for source stepping when Newton fails.
 *   { kind: 'tran', dt, t }            one backward-Euler time step ending at time t.
 *   { kind: 'test', target, testI }    Thevenin probe (sources zeroed, testI amps injected into the
 *                                      target C/L) used to estimate time constants.
 *   { kind: 'ac', omega }              RESERVED for future AC analysis. Add a `stampAC(sys, el, omega)`
 *                                      per type that stamps complex admittances (R: 1/R, C: jωC,
 *                                      L: 1/(jωL), BJT: small-signal gm/rπ) into a complex MNA system.
 *
 * Current conventions:
 *   current(el, sol, an, state)          two-terminal: current through the part from terminal 0 to 1.
 *                                        BJT: collector current (into the collector).
 *   terminalCurrents(el, sol, an, state) current flowing INTO the part at each terminal.
 *                                        Defaults to [i, -i] for two-terminal parts.
 *
 * Nonlinear parts (`nonlinear: true`) are linearised around state[el.index] each Newton
 * iteration; update() moves the operating point and reports whether it has converged.
 */
(function (CS) {
  'use strict';
  const { stepE12, stepLinear, formatSI } = CS.units;
  const PI = Math.PI;
  const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

  function rotatePt(x, y, rot) {
    switch (((rot % 4) + 4) % 4) {
      case 0: return [x, y];
      case 1: return [-y, x];
      case 2: return [-x, -y];
      default: return [y, -x];
    }
  }
  function localToWorld(comp, x, y) {
    const [rx, ry] = rotatePt(x, y, comp.rot);
    return [comp.x + rx, comp.y + ry];
  }
  function worldToLocal(comp, x, y) {
    return rotatePt(x - comp.x, y - comp.y, 4 - (comp.rot % 4));
  }
  function terminalPositions(comp) {
    return types[comp.type].terminals.map(([x, y]) => localToWorld(comp, x, y));
  }
  function hitBoxOf(comp) {
    const hb = types[comp.type].hitBox;
    return typeof hb === 'function' ? hb(comp) : hb;
  }

  /*
   * The single place a source's value is evaluated. AC magnitude/phase (for a future AC
   * analysis) or time-varying waveforms plug in here.
   */
  function sourceValue(comp, analysis) {
    if (analysis.kind === 'test') return 0; // sources are zeroed for Thevenin tests
    const scale = analysis.srcScale == null ? 1 : analysis.srcScale;
    if (analysis.override && analysis.override.has(comp)) return analysis.override.get(comp) * scale; // DC sweep
    if (comp.type === 'acsource') {
      // VAC: DC offset + waveform. Its DC value (operating point) is just the offset.
      const off = comp.offset || 0;
      if (analysis.kind !== 'tran') return off * scale;
      return off + waveValue(comp, analysis.t);
    }
    return comp.value * scale;
  }

  /** VAC waveform (without offset) at time t: amplitude A, frequency f, phase (°), duty (%). */
  function waveValue(c, t) {
    const p0 = c.freq * t + (c.phase || 0) / 360;
    const p = p0 - Math.floor(p0); // position within the period, 0..1
    const A = c.value, duty = (c.duty == null ? 50 : c.duty) / 100;
    switch (c.wave) {
      case 'square': return p < duty ? A : -A;
      case 'triangle': return A * (p < 0.25 ? 4 * p : p < 0.75 ? 2 - 4 * p : 4 * p - 4);
      case 'sawtooth': return A * (p < 0.5 ? 2 * p : 2 * p - 2);
      case 'pulse': return p < duty ? A : 0;
      default: return A * Math.sin(2 * Math.PI * p);
    }
  }

  // Complex helpers for AC analysis: numbers are [re, im].
  const csub = (a, b) => [a[0] - b[0], a[1] - b[1]];
  const cadd = (a, b) => [a[0] + b[0], a[1] + b[1]];
  const cscale = (a, s) => [a[0] * s, a[1] * s];
  const cjw = (a, wc) => [-a[1] * wc, a[0] * wc]; // j·ωC·a
  const dv2 = (el, sol) => csub(sol.v(el.nodes[0]), sol.v(el.nodes[1]));
  const ZERO = [0, 0];

  function line(ctx, x1, y1, x2, y2) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }
  function arrowHead(ctx, tipX, tipY, dx, dy, size) {
    const L = Math.hypot(dx, dy), ux = dx / L, uy = dy / L;
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(tipX - ux * size - uy * size * 0.55, tipY - uy * size + ux * size * 0.55);
    ctx.lineTo(tipX - ux * size + uy * size * 0.55, tipY - uy * size - ux * size * 0.55);
    ctx.closePath();
    ctx.fill();
  }

  // ---------------------------------------------------------------- label text metrics
  const LABEL_TEXT_SCALE = 0.07; // world units per px of a 10px font
  let measureCtx = null;
  function labelTextWidth(text) {
    if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
    measureCtx.font = `600 10px ${FONT}`;
    return measureCtx.measureText(text || ' ').width * LABEL_TEXT_SCALE;
  }
  const labelTagLength = (c) => labelTextWidth(c.name || 'LABEL') + 0.5;

  /**
   * Backward-Euler companion of a (possibly nonlinear) charge Q(v) between nodes a and b, in device
   * polarity s: i = (Q(v) − Q_prev)/dt, linearised at v0 with C = dQ/dv.
   */
  function stampCharge(sys, a, b, s, Q0, Qprev, C, v0, dt) {
    sys.addG(a, b, C / dt);
    sys.addIsrc(a, b, s * ((Q0 - Qprev) / dt - (C * v0) / dt));
  }

  // ---------------------------------------------------------------- BJT model (Ebers–Moll, transport form)
  const VT = 0.025852; // thermal voltage at 300 K

  function bjtEval(c, vbe, vbc) {
    // vbe, vbc are in the "device" polarity (NPN sense). Returns currents into C and B.
    const IS = c.is, BF = c.value, BR = c.br, VAF = c.vaf;
    const ebe = Math.exp(Math.min(vbe / VT, 80)), ebc = Math.exp(Math.min(vbc / VT, 80));
    const If = IS * (ebe - 1), Ir = IS * (ebc - 1);
    const gif = (IS * ebe) / VT, gir = (IS * ebc) / VT;
    let k = 1, dk = 0;
    if (VAF > 0) {
      k = 1 - vbc / VAF; // Early effect: Ic grows with Vce (vbc more negative)
      dk = -1 / VAF;
      if (k < 0.05) { k = 0.05; dk = 0; }
    }
    const Ict = (If - Ir) * k;
    return {
      If, gif,
      Ic: Ict - Ir / BR,
      Ib: If / BF + Ir / BR,
      dIc_dvbe: gif * k,
      dIc_dvbc: -gir * k + (If - Ir) * dk - gir / BR,
      dIb_dvbe: gif / BF,
      dIb_dvbc: gir / BR,
    };
  }

  // SPICE-style junction voltage limiting keeps exp() from blowing up between iterations.
  function pnjlim(vnew, vold, vcrit) {
    if (vnew > vcrit && Math.abs(vnew - vold) > 2 * VT) {
      if (vold > 0) {
        const arg = 1 + (vnew - vold) / VT;
        vnew = arg > 0 ? vold + VT * Math.log(arg) : vcrit;
      } else {
        vnew = VT * Math.log(vnew / VT);
      }
    }
    return vnew;
  }

  function bjtRegion(vbe, vbc) {
    if (vbe < 0.5 && vbc < 0.5) return 'Cutoff';
    if (vbe >= 0.5 && vbc >= 0.45) return 'Saturation';
    if (vbe < 0.5) return 'Reverse active';
    return 'Forward active';
  }

  function makeBJT(s) {
    // s = +1 for NPN, -1 for PNP. Terminals: 0 = collector, 1 = base, 2 = emitter.
    const npn = s > 0;
    const devV = (el, v) => {
      const [nc, nb, ne] = el.nodes;
      return { vbe: s * (v(nb) - v(ne)), vbc: s * (v(nb) - v(nc)) };
    };
    return {
      label: npn ? 'NPN BJT' : 'PNP BJT', prefix: 'Q', shortcut: npn ? 'npn' : 'pnp', defaultRot: 0,
      terminals: [[2, -2], [0, 0], [2, 2]],
      terminalNames: ['collector', 'base', 'emitter'],
      hitBox: { x0: -0.1, y0: -2.1, x1: 2.75, y1: 2.1 },
      center: [1, 0],
      nonlinear: true,
      params: [
        { key: 'value', label: 'Current gain β (BF)', short: 'β', unit: '', default: 100, step: stepE12,
          validate: (v) => (v > 0 && isFinite(v) ? null : 'β must be greater than 0') },
        { key: 'br', label: 'Reverse gain βR (BR)', unit: '', default: 1, step: stepE12, inline: false,
          validate: (v) => (v > 0 && isFinite(v) ? null : 'βR must be greater than 0') },
        { key: 'is', label: 'Saturation current IS', unit: 'A', default: 1e-14, step: stepE12, inline: false,
          validate: (v) => (v > 0 && v < 1e-3 ? null : 'IS must be between 0 and 1 mA') },
        { key: 'vaf', label: 'Early voltage VAF (0 = off)', unit: 'V', default: 0, step: stepE12, inline: false,
          validate: (v) => (v >= 0 && isFinite(v) ? null : 'VAF must be 0 (off) or positive') },
        { key: 'cje', label: 'B–E junction capacitance C_je', unit: 'F', default: 5e-12, step: stepE12, inline: false,
          validate: (v) => (v >= 0 && isFinite(v) ? null : 'C_je must be 0 or positive') },
        { key: 'cjc', label: 'B–C junction capacitance C_jc (= Cμ)', unit: 'F', default: 2e-12, step: stepE12, inline: false,
          validate: (v) => (v >= 0 && isFinite(v) ? null : 'C_jc must be 0 or positive') },
        { key: 'tf', label: 'Forward transit time τ_F (Cπ = C_je + τ_F·gm)', unit: 's', default: 0.3e-9, step: stepE12, inline: false,
          validate: (v) => (v >= 0 && isFinite(v) ? null : 'τ_F must be 0 or positive') },
      ],
      summary: (c) => `β ${formatSI(c.value, '', 3).trim()}`,
      labelLayout: {
        name: [2.95, 0, 1, 0],
        currents: [
          { at: [1.75, -1.55], dir: [-1, 0], terminal: 0, prefix: 'Ic ' },
          { at: [-0.2, -0.45], dir: [-1, 0], terminal: 1, prefix: 'Ib ' },
        ],
      },
      draw(ctx) {
        ctx.beginPath();
        ctx.arc(1.45, 0, 1.15, 0, 2 * PI);
        ctx.stroke();
        line(ctx, 0, 0, 1.05, 0);
        const lw = ctx.lineWidth;
        ctx.lineWidth = lw * 1.8;
        line(ctx, 1.05, -0.7, 1.05, 0.7);
        ctx.lineWidth = lw;
        ctx.beginPath(); ctx.moveTo(1.05, -0.35); ctx.lineTo(2, -1.05); ctx.lineTo(2, -2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(1.05, 0.35); ctx.lineTo(2, 1.05); ctx.lineTo(2, 2); ctx.stroke();
        // emitter arrow: out of the base for NPN, into the base for PNP
        const dx = 0.95, dy = 0.7;
        if (npn) arrowHead(ctx, 1.88, 0.96, dx, dy, 0.32);
        else arrowHead(ctx, 1.2, 0.46, -dx, -dy, 0.32);
      },
      branchCount: () => 0,
      initState: () => ({ vbe: 0.6, vbc: 0, qbe: 0, qbc: 0 }),
      /** Junction charges (device polarity): Q_be = C_je·v + τ_F·I_F(v), Q_bc = C_jc·v. */
      charges(c, vbe, vbc, m) {
        return { qbe: c.cje * vbe + c.tf * m.If, cbe: c.cje + c.tf * m.gif, qbc: c.cjc * vbc, cbc: c.cjc };
      },
      /** Capacitive currents (node polarity) B→E and B→C during a transient step. */
      capCurrents(el, sol, an, state) {
        if (an.kind !== 'tran') return [0, 0];
        const st = state[el.index], c = el.comp;
        const { vbe, vbc } = devV(el, sol.v);
        const q = this.charges(c, vbe, vbc, bjtEval(c, vbe, vbc));
        return [s * (q.qbe - st.qbe) / an.dt, s * (q.qbc - st.qbc) / an.dt];
      },
      stamp(sys, el, an, state) {
        const st = state[el.index];
        const [nc, nb, ne] = el.nodes;
        const m = bjtEval(el.comp, st.vbe, st.vbc);
        if (an.kind === 'tran') {
          const q = this.charges(el.comp, st.vbe, st.vbc, m);
          stampCharge(sys, nb, ne, s, q.qbe, st.qbe, q.cbe, st.vbe, an.dt);
          stampCharge(sys, nb, nc, s, q.qbc, st.qbc, q.cbc, st.vbc, an.dt);
        }
        // Linearised current INTO each terminal (node polarity):
        //   I = s·I0 + a1·(Vbe − s·vbe0) + a2·(Vbc − s·vbc0)
        const rows = [
          [nc, s * m.Ic, m.dIc_dvbe, m.dIc_dvbc],
          [nb, s * m.Ib, m.dIb_dvbe, m.dIb_dvbc],
        ];
        rows.push([ne, -(rows[0][1] + rows[1][1]), -(m.dIc_dvbe + m.dIb_dvbe), -(m.dIc_dvbc + m.dIb_dvbc)]);
        for (const [n, I0, a1, a2] of rows) {
          sys.addTerm(n, nb, a1 + a2);
          sys.addTerm(n, ne, -a1);
          sys.addTerm(n, nc, -a2);
          sys.addRhs(n, -(I0 - a1 * s * st.vbe - a2 * s * st.vbc));
        }
        // small conductance across each junction helps convergence (as in SPICE)
        sys.addG(nb, ne, 1e-12);
        sys.addG(nb, nc, 1e-12);
      },
      update(el, sol, state) {
        const st = state[el.index];
        const c = el.comp;
        const { vbe, vbc } = devV(el, sol.v);
        const vcrit = VT * Math.log(VT / (Math.SQRT2 * c.is));
        const vbeL = pnjlim(vbe, st.vbe, vcrit);
        const vbcL = pnjlim(vbc, st.vbc, vcrit);
        const tol = (v) => 1e-9 + 1e-6 * Math.abs(v);
        const converged = vbeL === vbe && vbcL === vbc &&
          Math.abs(vbeL - st.vbe) < tol(vbeL) && Math.abs(vbcL - st.vbc) < tol(vbcL);
        st.vbe = vbeL;
        st.vbc = vbcL;
        return converged;
      },
      current(el, sol, an, state) {
        return this.terminalCurrents(el, sol, an, state)[0];
      },
      terminalCurrents(el, sol, an, state) {
        const { vbe, vbc } = devV(el, sol.v);
        const m = bjtEval(el.comp, vbe, vbc);
        const [ibe, ibc] = an && state ? this.capCurrents(el, sol, an, state) : [0, 0];
        const ic = s * m.Ic - ibc, ib = s * m.Ib + ibe + ibc;
        return [ic, ib, -(ic + ib)];
      },
      updateState(el, sol, an, state) {
        const st = state[el.index], c = el.comp;
        const { vbe, vbc } = devV(el, sol.v);
        const q = this.charges(c, vbe, vbc, bjtEval(c, vbe, vbc));
        st.qbe = q.qbe; st.qbc = q.qbc;
      },
      /** AC: small-signal model linearised at the DC operating point (gm, gπ, gμ…). */
      stampAC(sys, el, w, state) {
        const st = state[el.index];
        const [nc, nb, ne] = el.nodes;
        const m = bjtEval(el.comp, st.vbe, st.vbc);
        const rows = [[nc, m.dIc_dvbe, m.dIc_dvbc], [nb, m.dIb_dvbe, m.dIb_dvbc]];
        rows.push([ne, -(m.dIc_dvbe + m.dIb_dvbe), -(m.dIc_dvbc + m.dIb_dvbc)]);
        for (const [n, a1, a2] of rows) {
          sys.addTerm(n, nb, a1 + a2);
          sys.addTerm(n, ne, -a1);
          sys.addTerm(n, nc, -a2);
        }
        const q = this.charges(el.comp, st.vbe, st.vbc, m);
        sys.addY(nb, ne, 1e-12, w * q.cbe); // Cπ
        sys.addY(nb, nc, 1e-12, w * q.cbc); // Cμ
      },
      currentsAC(el, sol, w, state) {
        const st = state[el.index];
        const [nc, nb, ne] = el.nodes;
        const m = bjtEval(el.comp, st.vbe, st.vbc);
        const q = this.charges(el.comp, st.vbe, st.vbc, m);
        const vbe = csub(sol.v(nb), sol.v(ne)), vbc = csub(sol.v(nb), sol.v(nc));
        const ipi = cjw(vbe, w * q.cbe), imu = cjw(vbc, w * q.cbc);
        return [
          csub(cadd(cscale(vbe, m.dIc_dvbe), cscale(vbc, m.dIc_dvbc)), imu),
          cadd(cadd(cscale(vbe, m.dIb_dvbe), cscale(vbc, m.dIb_dvbc)), cadd(ipi, imu)),
        ];
      },
      /** Rows for the Properties panel. v = node voltages, ti = terminal currents. */
      readout(el, v, ti) {
        const [nc, nb, ne] = el.nodes;
        const vbe = v[nb] - v[ne], vce = v[nc] - v[ne];
        const dev = { vbe: s * vbe, vbc: s * (v[nb] - v[nc]) };
        const [ic, ib, ie] = ti;
        return [
          ['Region', bjtRegion(dev.vbe, dev.vbc)],
          ['V_BE', formatSI(vbe, 'V', 4, 1e-9)],
          ['V_CE', formatSI(vce, 'V', 4, 1e-9)],
          ['I_C (into C)', formatSI(ic, 'A', 4, 1e-12)],
          ['I_B (into B)', formatSI(ib, 'A', 4, 1e-12)],
          ['I_E (into E)', formatSI(ie, 'A', 4, 1e-12)],
          ['β actual = I_C / I_B', Math.abs(ib) > 1e-15 ? (ic / ib).toFixed(1) : '—'],
        ];
      },
      /** Voltage and current shown in the results table: V_CE and I_C. */
      tableVI(el, v, ti) {
        return [v[el.nodes[0]] - v[el.nodes[2]], ti[0]];
      },
    };
  }

  // ---------------------------------------------------------------- diodes (Shockley model)
  /** Junction limiting with a general thermal voltage nvt (n·VT). */
  function pnjlimN(vnew, vold, nvt, vcrit) {
    if (vnew > vcrit && Math.abs(vnew - vold) > 2 * nvt) {
      if (vold > 0) {
        const arg = 1 + (vnew - vold) / nvt;
        vnew = arg > 0 ? vold + nvt * Math.log(arg) : vcrit;
      } else {
        vnew = nvt * Math.log(vnew / nvt);
      }
    }
    return vnew;
  }

  /** Visible-light wavelength (nm) → CSS colour, for LEDs. */
  function wavelengthColor(nm, alpha = 1) {
    const w = Math.max(380, Math.min(750, nm || 630));
    let r = 0, g = 0, b = 0;
    if (w < 440) { r = -(w - 440) / 60; b = 1; }
    else if (w < 490) { g = (w - 440) / 50; b = 1; }
    else if (w < 510) { g = 1; b = -(w - 510) / 20; }
    else if (w < 580) { r = (w - 510) / 70; g = 1; }
    else if (w < 645) { r = 1; g = -(w - 645) / 65; }
    else { r = 1; }
    const k = (x) => Math.round(255 * Math.pow(Math.max(0, x), 0.8));
    return `rgba(${k(r)},${k(g)},${k(b)},${alpha})`;
  }

  const nonneg = (what) => (v) => (v >= 0 && isFinite(v) ? null : `${what} must be 0 or positive`);
  const posNum = (what, lo, hi) => (v) =>
    (v > lo && v < hi && isFinite(v) ? null : `${what} must be between ${lo} and ${hi}`);

  /*
   * kind: 'diode' | 'zener' | 'led'. Terminal 0 = anode, terminal 1 = cathode.
   * The forward drop is specified as "Vf at current If"; the saturation current follows:
   *   IS = If / (exp(Vf / (N·VT)) − 1)
   * Zener adds a reverse-breakdown branch that conducts Izt at −Vz:
   *   I_br = −Izt · exp(−(v + Vz) / (Nbv·VT))
   */
  function makeDiode(kind) {
    const zener = kind === 'zener', led = kind === 'led';
    const vfKey = zener ? 'vf' : 'value';
    const isat = (c) => c.ifr / (Math.exp(c[vfKey] / (c.n * VT)) - 1);
    const evalD = (c, v) => {
      const nvt = c.n * VT, IS = isat(c);
      const e = Math.exp(Math.min(v / nvt, 80));
      let I = IS * (e - 1), G = (IS * e) / nvt;
      if (zener) {
        const nb = c.nbv * VT;
        const eb = Math.exp(Math.min(-(v + c.value) / nb, 80));
        I -= c.izt * eb;
        G += (c.izt * eb) / nb;
      }
      return { I, G };
    };
    const vf = { key: 'vf', label: 'Forward voltage Vf', unit: 'V', default: 0.7, step: stepLinear, inline: false, validate: posNum('Vf', 0.05, 10) };
    const params = {
      diode: [
        { key: 'value', label: 'Forward voltage Vf', short: 'Vf', unit: 'V', default: 0.7, step: stepLinear, validate: posNum('Vf', 0.05, 10) },
        { key: 'ifr', label: '…measured at current If', unit: 'A', default: 1e-3, step: stepE12, inline: false, validate: posNum('If', 0, 100) },
        { key: 'n', label: 'Emission coefficient N', unit: '', default: 1, step: stepLinear, inline: false, validate: posNum('N', 0.2, 10) },
        { key: 'cj', label: 'Junction capacitance C_j', unit: 'F', default: 4e-12, step: stepE12, inline: false, validate: nonneg('C_j') },
        { key: 'tt', label: 'Transit time τ_T (diffusion capacitance τ_T/r_d)', unit: 's', default: 5e-9, step: stepE12, inline: false, validate: nonneg('τ_T') },
      ],
      zener: [
        { key: 'value', label: 'Zener voltage Vz', short: 'Vz', unit: 'V', default: 5.1, step: stepE12, validate: posNum('Vz', 0.5, 1000) },
        { key: 'izt', label: 'Zener test current Izt (current at Vz)', unit: 'A', default: 5e-3, step: stepE12, inline: false, validate: posNum('Izt', 0, 100) },
        { key: 'nbv', label: 'Breakdown sharpness Nbv (smaller = sharper)', unit: '', default: 1, step: stepLinear, inline: false, validate: posNum('Nbv', 0.1, 50) },
        vf,
        { key: 'ifr', label: '…Vf measured at current If', unit: 'A', default: 1e-3, step: stepE12, inline: false, validate: posNum('If', 0, 100) },
        { key: 'n', label: 'Emission coefficient N', unit: '', default: 1, step: stepLinear, inline: false, validate: posNum('N', 0.2, 10) },
        { key: 'cj', label: 'Junction capacitance C_j', unit: 'F', default: 50e-12, step: stepE12, inline: false, validate: nonneg('C_j') },
        { key: 'tt', label: 'Transit time τ_T (diffusion capacitance τ_T/r_d)', unit: 's', default: 20e-9, step: stepE12, inline: false, validate: nonneg('τ_T') },
      ],
      led: [
        { key: 'value', label: 'Forward voltage Vf', short: 'Vf', unit: 'V', default: 2, step: stepLinear, validate: posNum('Vf', 0.05, 10) },
        { key: 'ifr', label: '…measured at current If', unit: 'A', default: 10e-3, step: stepE12, inline: false, validate: posNum('If', 0, 100) },
        { key: 'ion', label: 'Lights up (ON) above current', unit: 'A', default: 1e-3, step: stepE12, inline: false, validate: posNum('ON current', 0, 100) },
        { key: 'wl', label: 'Colour — wavelength (470 blue, 525 green, 590 amber, 630 red)', unit: 'nm', default: 630, step: stepLinear, inline: false, validate: posNum('Wavelength', 300, 800) },
        { key: 'n', label: 'Emission coefficient N', unit: '', default: 2, step: stepLinear, inline: false, validate: posNum('N', 0.2, 10) },
        { key: 'cj', label: 'Junction capacitance C_j', unit: 'F', default: 30e-12, step: stepE12, inline: false, validate: nonneg('C_j') },
        { key: 'tt', label: 'Transit time τ_T (diffusion capacitance τ_T/r_d)', unit: 's', default: 10e-9, step: stepE12, inline: false, validate: nonneg('τ_T') },
      ],
    }[kind];

    return {
      label: zener ? 'Zener Diode' : led ? 'LED' : 'Diode',
      evalD, vfKey, diodeKind: kind,
      prefix: led ? 'LED' : 'D',
      shortcut: zener ? 'zd' : led ? 'e' : 'd',
      defaultRot: 0,
      terminals: TWO_TERMINALS, hitBox: TWO_HITBOX, center: [2, 0],
      terminalNames: ['anode', 'cathode'],
      nonlinear: true,
      params,
      summary: (c) => (zener ? `Vz ${formatSI(c.value, 'V', 3)}` : `Vf ${formatSI(c.value, 'V', 3)}`),
      draw(ctx, comp, st) {
        if (led && st && st.on) {
          // glow
          const g = ctx.createRadialGradient(2, 0, 0.1, 2, 0, 1.9);
          g.addColorStop(0, wavelengthColor(comp.wl, 0.75 * st.level));
          g.addColorStop(1, wavelengthColor(comp.wl, 0));
          ctx.save();
          ctx.fillStyle = g;
          ctx.beginPath(); ctx.arc(2, 0, 1.9, 0, 2 * PI); ctx.fill();
          ctx.restore();
        }
        line(ctx, 0, 0, 1.5, 0);
        line(ctx, 2.5, 0, 4, 0);
        ctx.beginPath();
        ctx.moveTo(1.5, -0.55); ctx.lineTo(1.5, 0.55); ctx.lineTo(2.5, 0); ctx.closePath();
        if (led && st) {
          ctx.save();
          ctx.fillStyle = st.on ? wavelengthColor(comp.wl, 1) : 'rgba(128,128,128,0.18)';
          ctx.fill();
          ctx.restore();
        }
        ctx.stroke();
        if (zener) {
          ctx.beginPath();
          ctx.moveTo(2.25, -0.7); ctx.lineTo(2.5, -0.55); ctx.lineTo(2.5, 0.55); ctx.lineTo(2.75, 0.7);
          ctx.stroke();
        } else {
          line(ctx, 2.5, -0.55, 2.5, 0.55);
        }
        if (led) {
          ctx.save();
          if (st && st.on) { ctx.strokeStyle = wavelengthColor(comp.wl, 1); ctx.fillStyle = ctx.strokeStyle; }
          for (const [x, y] of [[1.85, -0.75], [2.35, -0.6]]) {
            line(ctx, x, y, x + 0.4, y - 0.45);
            arrowHead(ctx, x + 0.5, y - 0.56, 0.4, -0.45, 0.2);
          }
          ctx.restore();
        }
      },
      /** Extra drawing state from the DC results (LED on/off). */
      drawState: led ? (el, R) => {
        const i = R.i[el.index];
        return { on: i > el.comp.ion, level: Math.max(0.35, Math.min(1, i / el.comp.ifr)) };
      } : null,
      stateText: led ? (el, R) => (R.i[el.index] > el.comp.ion ? 'ON' : 'OFF') : null,
      branchCount: () => 0,
      initState: () => ({ vd: 0.5, q: 0 }),
      /** Stored charge Q = C_j·v + τ_T·I_D(v) and its capacitance dQ/dv. */
      charge(c, v, d) { return { q: (c.cj || 0) * v + (c.tt || 0) * d.I, C: (c.cj || 0) + (c.tt || 0) * d.G }; },
      stamp(sys, el, an, state) {
        const [a, k] = el.nodes;
        const vd = state[el.index].vd;
        const { I, G } = evalD(el.comp, vd);
        sys.addG(a, k, G + 1e-12);
        sys.addIsrc(a, k, I - G * vd);
        if (an.kind === 'tran') {
          const st = state[el.index], q = this.charge(el.comp, vd, { I, G });
          stampCharge(sys, a, k, 1, q.q, st.q, q.C, vd, an.dt);
        }
      },
      update(el, sol, state) {
        const st = state[el.index], c = el.comp;
        const v = sol.v(el.nodes[0]) - sol.v(el.nodes[1]);
        const nvt = c.n * VT;
        let vl;
        if (zener && v < Math.min(0, -c.value + 10 * c.nbv * VT)) {
          // limit in breakdown, mirrored around −Vz
          const nb = c.nbv * VT;
          const vcritB = nb * Math.log(nb / (Math.SQRT2 * c.izt));
          vl = -(pnjlimN(-(v + c.value), -(st.vd + c.value), nb, vcritB) + c.value);
        } else {
          vl = pnjlimN(v, st.vd, nvt, nvt * Math.log(nvt / (Math.SQRT2 * isat(c))));
        }
        const converged = vl === v && Math.abs(vl - st.vd) < 1e-9 + 1e-6 * Math.abs(vl);
        st.vd = vl;
        return converged;
      },
      current(el, sol, an, state) {
        const v = sol.v(el.nodes[0]) - sol.v(el.nodes[1]);
        const d = evalD(el.comp, v);
        if (an && an.kind === 'tran' && state) return d.I + (this.charge(el.comp, v, d).q - state[el.index].q) / an.dt;
        return d.I;
      },
      updateState(el, sol, an, state) {
        const v = sol.v(el.nodes[0]) - sol.v(el.nodes[1]);
        state[el.index].q = this.charge(el.comp, v, evalD(el.comp, v)).q;
      },
      /** AC: small-signal conductance dI/dV at the DC operating point. */
      stampAC(sys, el, w, state) {
        const d = evalD(el.comp, state[el.index].vd);
        sys.addY(el.nodes[0], el.nodes[1], d.G + 1e-12, w * this.charge(el.comp, state[el.index].vd, d).C);
      },
      currentsAC(el, sol, w, state) {
        const d = evalD(el.comp, state[el.index].vd), v = dv2(el, sol);
        return [cadd(cscale(v, d.G), cjw(v, w * this.charge(el.comp, state[el.index].vd, d).C)), ZERO];
      },
      readout(el, v, ti) {
        const c = el.comp;
        const vd = v[el.nodes[0]] - v[el.nodes[1]], id = ti[0];
        let stateTxt;
        if (led) stateTxt = id > c.ion ? 'ON — forward biased, lit' : vd < 0 ? 'OFF — reverse biased' : 'OFF — below turn-on';
        else if (zener && vd < -0.8 * c.value && id < -1e-6) stateTxt = 'Reverse breakdown — regulating';
        else if (vd > 0.6 * c[vfKey]) stateTxt = 'Forward biased — conducting';
        else if (vd >= 0) stateTxt = 'Forward, below turn-on';
        else stateTxt = 'Reverse biased — blocking';
        return [
          ['State', stateTxt],
          ['V_D (anode → cathode)', formatSI(vd, 'V', 4, 1e-9)],
          ['I_D (anode → cathode)', formatSI(id, 'A', 4, 1e-12)],
        ];
      },
    };
  }

  // ---------------------------------------------------------------- MOSFETs (square law, level 1)
  /** Drain current and derivatives for vds ≥ 0 (device polarity). */
  function mosCore(K, Vt, lam, vgs, vds) {
    const vov = vgs - Vt;
    if (vov <= 0) return { Id: 0, gm: 0, gds: 0, region: 'Cutoff' };
    const cl = 1 + lam * vds;
    if (vds < vov) {
      const a = vov * vds - (vds * vds) / 2;
      return { Id: K * a * cl, gm: K * vds * cl, gds: K * (vov - vds) * cl + K * a * lam, region: 'Triode (linear)' };
    }
    return { Id: (K / 2) * vov * vov * cl, gm: K * vov * cl, gds: (K / 2) * vov * vov * lam, region: 'Saturation' };
  }
  /** Any vds: when vds < 0 the drain and source swap roles (the MOSFET is symmetric). */
  function mosEval(c, vgs, vds) {
    if (vds >= 0) return mosCore(c.k, c.value, c.lambda, vgs, vds);
    const r = mosCore(c.k, c.value, c.lambda, vgs - vds, -vds);
    return { Id: -r.Id, gm: -r.gm, gds: r.gm + r.gds, region: r.region + ', drain/source reversed' };
  }

  function makeMOS(s) {
    // s = +1 NMOS, −1 PMOS. Terminals: 0 = drain, 1 = gate, 2 = source.
    // NMOS is drawn with the drain on top; PMOS with the source on top (towards the supply).
    const nmos = s > 0;
    const yD = nmos ? -2 : 2, yS = -yD;
    const devV = (el, v) => {
      const [nd, ng, ns] = el.nodes;
      return { vgs: s * (v(ng) - v(ns)), vds: s * (v(nd) - v(ns)) };
    };
    const limit = (vnew, vold, max) => (Math.abs(vnew - vold) > max ? vold + Math.sign(vnew - vold) * max : vnew);
    return {
      label: nmos ? 'NMOS' : 'PMOS', prefix: 'M', shortcut: nmos ? 'nmos' : 'pmos', defaultRot: 0,
      terminals: [[2, yD], [0, 0], [2, yS]],
      terminalNames: ['drain', 'gate', 'source'],
      hitBox: { x0: -0.1, y0: -2.1, x1: 2.4, y1: 2.1 },
      center: [1, 0],
      nonlinear: true,
      params: [
        { key: 'value', label: nmos ? 'Threshold voltage Vth' : 'Threshold voltage |Vth| (PMOS turns on for V_GS < −|Vth|)', short: 'Vth', unit: 'V', default: 1, step: stepLinear,
          validate: (v) => (isFinite(v) && v > -20 && v < 20 ? null : 'Vth must be between −20 and 20 V') },
        { key: 'k', label: 'Transconductance k = µC_ox·W/L', short: 'k', unit: 'A/V²', default: 2e-3, step: stepE12,
          validate: posNum('k', 0, 100) },
        { key: 'lambda', label: 'Channel-length modulation λ (0 = off)', unit: '1/V', default: 0, step: stepLinear, inline: false,
          validate: (v) => (v >= 0 && v < 1 ? null : 'λ must be between 0 and 1') },
        { key: 'cgs', label: 'Gate–source capacitance C_gs', unit: 'F', default: 5e-12, step: stepE12, inline: false,
          validate: (v) => (v >= 0 && isFinite(v) ? null : 'C_gs must be 0 or positive') },
        { key: 'cgd', label: 'Gate–drain capacitance C_gd', unit: 'F', default: 1e-12, step: stepE12, inline: false,
          validate: (v) => (v >= 0 && isFinite(v) ? null : 'C_gd must be 0 or positive') },
      ],
      summary: (c) => `Vth ${formatSI(nmos ? c.value : -c.value, 'V', 3)}, k ${formatSI(c.k, 'A/V²', 3)}`,
      labelLayout: {
        name: [2.45, 0, 1, 0],
        currents: [{ at: [1.75, yD * 0.78], dir: [-1, 0], terminal: 0, prefix: 'Id ' }],
      },
      draw(ctx) {
        line(ctx, 0, 0, 0.85, 0);
        line(ctx, 0.85, -0.75, 0.85, 0.75);
        const lw = ctx.lineWidth;
        ctx.lineWidth = lw * 1.6;
        line(ctx, 1.2, -0.8, 1.2, -0.4);
        line(ctx, 1.2, -0.2, 1.2, 0.2);
        line(ctx, 1.2, 0.4, 1.2, 0.8);
        ctx.lineWidth = lw;
        ctx.beginPath(); ctx.moveTo(1.2, -0.6); ctx.lineTo(2, -0.6); ctx.lineTo(2, -2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(1.2, 0.6); ctx.lineTo(2, 0.6); ctx.lineTo(2, 2); ctx.stroke();
        line(ctx, 1.2, 0, 2, 0);
        line(ctx, 2, 0, 2, yS > 0 ? 0.6 : -0.6); // body tied to source
        if (nmos) arrowHead(ctx, 1.25, 0, -1, 0, 0.32);
        else arrowHead(ctx, 1.95, 0, 1, 0, 0.32);
      },
      branchCount: () => 0,
      initState: () => ({ vgs: 0, vds: 0, pgs: 0, pgd: 0 }),
      /** Capacitive currents G→S and G→D during a transient step (node polarity). */
      capCurrents(el, sol, an, state) {
        if (!an || an.kind !== 'tran' || !state) return [0, 0];
        const st = state[el.index], c = el.comp, [nd, ng, ns] = el.nodes;
        return [c.cgs / an.dt * (sol.v(ng) - sol.v(ns) - st.pgs), c.cgd / an.dt * (sol.v(ng) - sol.v(nd) - st.pgd)];
      },
      updateState(el, sol, an, state) {
        const st = state[el.index], [nd, ng, ns] = el.nodes;
        st.pgs = sol.v(ng) - sol.v(ns);
        st.pgd = sol.v(ng) - sol.v(nd);
      },
      stamp(sys, el, an, state) {
        const st = state[el.index];
        const [nd, ng, ns] = el.nodes;
        const m = mosEval(el.comp, st.vgs, st.vds);
        // Linearised drain current (node polarity): I_D = s·Id0 + gm·(Vgs − s·vgs0) + gds·(Vds − s·vds0)
        const rhs = -(s * m.Id - m.gm * s * st.vgs - m.gds * s * st.vds);
        for (const [row, sign] of [[nd, 1], [ns, -1]]) {
          sys.addTerm(row, ng, sign * m.gm);
          sys.addTerm(row, nd, sign * m.gds);
          sys.addTerm(row, ns, -sign * (m.gm + m.gds));
          sys.addRhs(row, sign * rhs);
        }
        sys.addG(nd, ns, 1e-12);
        if (an.kind === 'tran') { // linear C_gs, C_gd companions
          const c = el.comp;
          sys.addG(ng, ns, c.cgs / an.dt); sys.addIsrc(ng, ns, -(c.cgs / an.dt) * st.pgs);
          sys.addG(ng, nd, c.cgd / an.dt); sys.addIsrc(ng, nd, -(c.cgd / an.dt) * st.pgd);
        }
      },
      update(el, sol, state) {
        const st = state[el.index];
        const { vgs, vds } = devV(el, sol.v);
        const vgsL = limit(vgs, st.vgs, 1), vdsL = limit(vds, st.vds, 2);
        const tol = (v) => 1e-9 + 1e-6 * Math.abs(v);
        const converged = vgsL === vgs && vdsL === vds &&
          Math.abs(vgsL - st.vgs) < tol(vgsL) && Math.abs(vdsL - st.vds) < tol(vdsL);
        st.vgs = vgsL;
        st.vds = vdsL;
        return converged;
      },
      current(el, sol, an, state) {
        return this.terminalCurrents(el, sol, an, state)[0];
      },
      terminalCurrents(el, sol, an, state) {
        const { vgs, vds } = devV(el, sol.v);
        const id = s * mosEval(el.comp, vgs, vds).Id;
        const [igs, igd] = this.capCurrents(el, sol, an, state);
        return [id - igd, igs + igd, -id - igs];
      },
      /** AC: gm and gds at the DC operating point (no gate current, no capacitances). */
      stampAC(sys, el, w, state) {
        const st = state[el.index];
        const [nd, ng, ns] = el.nodes;
        const m = mosEval(el.comp, st.vgs, st.vds);
        for (const [row, sign] of [[nd, 1], [ns, -1]]) {
          sys.addTerm(row, ng, sign * m.gm);
          sys.addTerm(row, nd, sign * m.gds);
          sys.addTerm(row, ns, -sign * (m.gm + m.gds));
        }
        sys.addY(nd, ns, 1e-12, 0);
        sys.addY(ng, ns, 0, w * el.comp.cgs);
        sys.addY(ng, nd, 0, w * el.comp.cgd);
      },
      currentsAC(el, sol, w, state) {
        const st = state[el.index];
        const [nd, ng, ns] = el.nodes;
        const m = mosEval(el.comp, st.vgs, st.vds);
        const vgs = csub(sol.v(ng), sol.v(ns)), vds = csub(sol.v(nd), sol.v(ns));
        const vgd = csub(sol.v(ng), sol.v(nd));
        const igs = cjw(vgs, w * el.comp.cgs), igd = cjw(vgd, w * el.comp.cgd);
        return [csub(cadd(cscale(vgs, m.gm), cscale(vds, m.gds)), igd), cadd(igs, igd)];
      },
      readout(el, v, ti) {
        const [nd, ng, ns] = el.nodes;
        const vgs = v[ng] - v[ns], vds = v[nd] - v[ns];
        const m = mosEval(el.comp, s * vgs, s * vds);
        return [
          ['Region', m.region],
          ['V_GS', formatSI(vgs, 'V', 4, 1e-9)],
          ['V_DS', formatSI(vds, 'V', 4, 1e-9)],
          ['I_D (into drain)', formatSI(ti[0], 'A', 4, 1e-12)],
          ['g_m', formatSI(Math.abs(m.gm), 'S', 4, 1e-15)],
        ];
      },
      tableVI(el, v, ti) {
        return [v[el.nodes[0]] - v[el.nodes[2]], ti[0]];
      },
    };
  }

  const TWO_TERMINALS = [[0, 0], [4, 0]];
  const TWO_HITBOX = { x0: -0.1, y0: -0.75, x1: 4.1, y1: 0.75 };

  const types = {
    resistor: {
      label: 'Resistor', prefix: 'R', unit: 'Ω', valueLabel: 'Resistance',
      defaultValue: 1000, defaultRot: 0, shortcut: 'r',
      terminals: TWO_TERMINALS, hitBox: TWO_HITBOX, center: [2, 0],
      validate: (v) => (v > 0 && isFinite(v) ? null : 'resistance must be greater than 0'),
      step: stepE12,
      draw(ctx) {
        line(ctx, 0, 0, 1, 0);
        line(ctx, 3, 0, 4, 0);
        ctx.beginPath();
        ctx.moveTo(1, 0);
        const n = 6, w = 2 / n;
        for (let i = 0; i < n; i++) ctx.lineTo(1 + w * (i + 0.5), i % 2 === 0 ? -0.35 : 0.35);
        ctx.lineTo(3, 0);
        ctx.stroke();
      },
      branchCount: () => 0,
      stamp(sys, el) {
        sys.addG(el.nodes[0], el.nodes[1], 1 / el.comp.value);
      },
      current: (el, sol) => (sol.v(el.nodes[0]) - sol.v(el.nodes[1])) / el.comp.value,
    },

    capacitor: {
      label: 'Capacitor', prefix: 'C', unit: 'F', valueLabel: 'Capacitance',
      defaultValue: 1e-6, defaultRot: 0, shortcut: 'c',
      terminals: TWO_TERMINALS, hitBox: TWO_HITBOX, center: [2, 0],
      validate: (v) => (v > 0 && isFinite(v) ? null : 'capacitance must be greater than 0'),
      step: stepE12,
      draw(ctx) {
        line(ctx, 0, 0, 1.8, 0);
        line(ctx, 2.2, 0, 4, 0);
        line(ctx, 1.8, -0.6, 1.8, 0.6);
        line(ctx, 2.2, -0.6, 2.2, 0.6);
      },
      branchCount: () => 0,
      initState: () => ({ v: 0 }),
      stamp(sys, el, an, state) {
        const [a, b] = el.nodes;
        if (an.kind === 'tran') {
          // Backward-Euler companion model: conductance C/dt in parallel with a current source.
          const g = el.comp.value / an.dt;
          sys.addG(a, b, g);
          sys.addIsrc(a, b, -g * state[el.index].v);
        } else if (an.kind === 'test' && an.target === el) {
          sys.addIsrc(b, a, an.testI);
        }
        // dc: open circuit
      },
      current(el, sol, an, state) {
        if (an.kind !== 'tran') return 0;
        const g = el.comp.value / an.dt;
        return g * (sol.v(el.nodes[0]) - sol.v(el.nodes[1]) - state[el.index].v);
      },
      updateState(el, sol, an, state) {
        state[el.index].v = sol.v(el.nodes[0]) - sol.v(el.nodes[1]);
      },
    },

    inductor: {
      label: 'Inductor', prefix: 'L', unit: 'H', valueLabel: 'Inductance',
      defaultValue: 1e-3, defaultRot: 0, shortcut: 'l',
      terminals: TWO_TERMINALS, hitBox: TWO_HITBOX, center: [2, 0],
      validate: (v) => (v > 0 && isFinite(v) ? null : 'inductance must be greater than 0'),
      step: stepE12,
      draw(ctx) {
        line(ctx, 0, 0, 1, 0);
        line(ctx, 3, 0, 4, 0);
        ctx.beginPath();
        ctx.moveTo(1, 0);
        for (let i = 0; i < 4; i++) ctx.arc(1.25 + 0.5 * i, 0, 0.25, PI, 0, false);
        ctx.stroke();
      },
      branchCount: (el, an) => (an.kind === 'test' && an.target === el ? 0 : 1),
      initState: () => ({ i: 0 }),
      stamp(sys, el, an, state) {
        const [a, b] = el.nodes;
        if (an.kind === 'test' && an.target === el) {
          sys.addIsrc(b, a, an.testI);
        } else if (an.kind === 'tran') {
          // Backward Euler: V = L/dt · (i − i_prev)
          const r = el.comp.value / an.dt;
          sys.addVBranch(el.branch, a, b, -r * state[el.index].i, r);
        } else {
          sys.addVBranch(el.branch, a, b, 0); // DC: short circuit
        }
      },
      current: (el, sol) => (el.branch >= 0 ? sol.i(el.branch) : 0),
      updateState(el, sol, an, state) {
        if (el.branch >= 0) state[el.index].i = sol.i(el.branch);
      },
    },

    vsource: {
      label: 'DC Voltage', prefix: 'V', unit: 'V', valueLabel: 'Voltage',
      defaultValue: 5, defaultRot: 1, shortcut: 'vdc',
      terminals: TWO_TERMINALS, hitBox: TWO_HITBOX, center: [2, 0],
      terminalNames: ['+', '−'],
      validate: (v) => (isFinite(v) ? null : 'voltage must be a number'),
      step: stepLinear,
      draw(ctx, comp) {
        line(ctx, 0, 0, 1.2, 0);
        line(ctx, 2.8, 0, 4, 0);
        ctx.beginPath();
        ctx.arc(2, 0, 0.8, 0, 2 * PI);
        ctx.stroke();
        const rot = comp ? comp.rot : 0;
        ctx.save();
        ctx.translate(1.55, 0);
        ctx.rotate(-rot * PI / 2);
        line(ctx, -0.17, 0, 0.17, 0);
        line(ctx, 0, -0.17, 0, 0.17);
        ctx.restore();
        ctx.save();
        ctx.translate(2.45, 0);
        ctx.rotate(-rot * PI / 2);
        line(ctx, -0.17, 0, 0.17, 0);
        ctx.restore();
      },
      branchCount: () => 1,
      stamp(sys, el, an) {
        sys.addVBranch(el.branch, el.nodes[0], el.nodes[1], sourceValue(el.comp, an));
      },
      current: (el, sol) => sol.i(el.branch),
    },

    acsource: {
      label: 'VAC', prefix: 'V', unit: 'V', defaultValue: 5, defaultRot: 1, shortcut: 'vac',
      terminals: TWO_TERMINALS, hitBox: TWO_HITBOX, center: [2, 0],
      terminalNames: ['+', '−'],
      params: [
        { key: 'value', label: 'Amplitude (peak)', short: 'Amp', unit: 'V', default: 5, step: stepLinear,
          validate: (v) => (isFinite(v) ? null : 'amplitude must be a number') },
        { key: 'freq', label: 'Frequency', short: 'Freq', unit: 'Hz', default: 1000, step: stepE12,
          validate: (v) => (v > 0 && isFinite(v) ? null : 'frequency must be greater than 0') },
        { key: 'wave', label: 'Waveform (transient)', inline: false, default: 'sine', options: [
          { value: 'sine', label: 'Sine' }, { value: 'square', label: 'Square (±A)' },
          { value: 'triangle', label: 'Triangle' }, { value: 'sawtooth', label: 'Sawtooth' },
          { value: 'pulse', label: 'Pulse (0 → A)' }] },
        { key: 'offset', label: 'DC offset (also its DC value)', unit: 'V', default: 0, step: stepLinear, inline: false,
          validate: (v) => (isFinite(v) ? null : 'offset must be a number') },
        { key: 'phase', label: 'Phase', unit: '°', default: 0, step: stepLinear, inline: false,
          validate: (v) => (isFinite(v) ? null : 'phase must be a number') },
        { key: 'duty', label: 'Duty cycle (square / pulse)', unit: '%', default: 50, step: stepLinear, inline: false,
          validate: (v) => (v > 0 && v < 100 ? null : 'duty cycle must be between 0 and 100 %') },
      ],
      summary: (c) => `${formatSI(c.value, 'V', 3)}, ${formatSI(c.freq, 'Hz', 3)}` +
        (c.wave && c.wave !== 'sine' ? ` ${c.wave}` : '') + (c.offset ? `, ${formatSI(c.offset, 'V', 3)} DC` : ''),
      draw(ctx, comp) {
        line(ctx, 0, 0, 1.2, 0);
        line(ctx, 2.8, 0, 4, 0);
        ctx.beginPath();
        ctx.arc(2, 0, 0.8, 0, 2 * PI);
        ctx.stroke();
        const rot = comp ? comp.rot : 0;
        // waveform glyph, kept upright on screen
        ctx.save();
        ctx.translate(2, 0);
        ctx.rotate(-rot * PI / 2);
        ctx.beginPath();
        const w = (comp && comp.wave) || 'sine', h = 0.28;
        const pts = {
          square: [[-0.5, h], [-0.5, -h], [0, -h], [0, h], [0.5, h], [0.5, -h]],
          triangle: [[-0.5, 0], [-0.25, -h], [0.25, h], [0.5, 0]],
          sawtooth: [[-0.5, h], [0, -h], [0, h], [0.5, -h], [0.5, h]],
          pulse: [[-0.5, h], [-0.25, h], [-0.25, -h], [0.1, -h], [0.1, h], [0.5, h]],
        }[w];
        if (pts) pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        else for (let k = 0; k <= 24; k++) {
          const x = -0.5 + k / 24, y = -h * Math.sin(2 * PI * (k / 24));
          if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();
        ctx.save();
        ctx.translate(0.75, -0.42);
        ctx.rotate(-rot * PI / 2);
        line(ctx, -0.13, 0, 0.13, 0);
        line(ctx, 0, -0.13, 0, 0.13);
        ctx.restore();
      },
      // DC: the VAC is its DC offset (usually 0 V, a short) — unless it is in parallel with
      // something that already fixes the voltage (a DC source or an inductor), where it is left
      // open instead. The solver decides which via analysis.acOpen.
      branchCount: (el, an) => (an.acOpen && an.acOpen.has(el) ? 0 : 1),
      stamp(sys, el, an) {
        if (el.branch < 0) return;
        sys.addVBranch(el.branch, el.nodes[0], el.nodes[1], sourceValue(el.comp, an));
      },
      current: (el, sol) => (el.branch >= 0 ? sol.i(el.branch) : 0),
    },

    isource: {
      label: 'DC Current', prefix: 'I', unit: 'A', valueLabel: 'Current',
      defaultValue: 1e-3, defaultRot: 3, shortcut: 'i',
      terminals: TWO_TERMINALS, hitBox: TWO_HITBOX, center: [2, 0],
      validate: (v) => (isFinite(v) ? null : 'current must be a number'),
      step: stepE12,
      draw(ctx) {
        line(ctx, 0, 0, 1.2, 0);
        line(ctx, 2.8, 0, 4, 0);
        ctx.beginPath();
        ctx.arc(2, 0, 0.8, 0, 2 * PI);
        ctx.stroke();
        line(ctx, 1.45, 0, 2.4, 0);
        arrowHead(ctx, 2.6, 0, 1, 0, 0.3);
      },
      branchCount: () => 0,
      stamp(sys, el, an) {
        sys.addIsrc(el.nodes[0], el.nodes[1], sourceValue(el.comp, an));
      },
      current: (el, sol, an) => sourceValue(el.comp, an),
    },

    npn: makeBJT(1),
    pnp: makeBJT(-1),
    nmos: makeMOS(1),
    pmos: makeMOS(-1),
    diode: makeDiode('diode'),
    zener: makeDiode('zener'),
    led: makeDiode('led'),

    ground: {
      label: 'Ground', prefix: 'GND', noValue: true, defaultRot: 0, shortcut: 'g',
      terminals: [[0, 0]],
      hitBox: { x0: -0.7, y0: -0.2, x1: 0.7, y1: 1.5 },
      center: [0, 0],
      draw(ctx) {
        line(ctx, 0, 0, 0, 0.8);
        line(ctx, -0.6, 0.8, 0.6, 0.8);
        line(ctx, -0.38, 1.05, 0.38, 1.05);
        line(ctx, -0.16, 1.3, 0.16, 1.3);
      },
    },

    /*
     * Net label: every label with the same name (case-insensitive) is the same node, and the
     * node takes that name in the results. A label named GND (or 0) connects to ground.
     */
    label: {
      label: 'Label', prefix: 'NET', noValue: true, isLabel: true, defaultRot: 0, shortcut: 't',
      terminals: [[0, 0]],
      center: [0, 0],
      hitBox: (c) => ({ x0: -0.2, y0: -0.55, x1: 0.45 + labelTagLength(c) + 0.1, y1: 0.55 }),
      draw(ctx, comp) {
        const name = (comp && comp.name) || 'LABEL';
        const w = labelTagLength(comp || {});
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(0.45, -0.45);
        ctx.lineTo(0.45 + w, -0.45);
        ctx.lineTo(0.45 + w, 0.45);
        ctx.lineTo(0.45, 0.45);
        ctx.closePath();
        ctx.stroke();
        // text along the tag, always readable (never upside down)
        const rot = comp ? ((comp.rot % 4) + 4) % 4 : 0;
        ctx.save();
        ctx.translate(0.45 + w / 2, 0);
        if (rot === 1 || rot === 2) ctx.rotate(PI);
        ctx.scale(LABEL_TEXT_SCALE, LABEL_TEXT_SCALE);
        ctx.font = `600 10px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(name, 0, 0.5);
        ctx.restore();
      },
    },
  };

  /*
   * Editable parameters of each part. Most parts have one ("value"); the AC source has
   * amplitude + frequency; BJTs have β plus model parameters.
   * `inline: false` parameters are only editable in the side panel.
   */
  // ---------------------------------------------------------------- AC models of the linear parts
  const branchI = (el, sol) => (el.branch >= 0 ? sol.i(el.branch) : ZERO);
  const AC_MODELS = {
    resistor: {
      stampAC(sys, el) { sys.addY(el.nodes[0], el.nodes[1], 1 / el.comp.value, 0); },
      currentsAC: (el, sol) => [cscale(dv2(el, sol), 1 / el.comp.value), ZERO],
    },
    capacitor: { // admittance jωC
      stampAC(sys, el, w) { sys.addY(el.nodes[0], el.nodes[1], 0, w * el.comp.value); },
      currentsAC(el, sol, w) { const d = dv2(el, sol), y = w * el.comp.value; return [[-d[1] * y, d[0] * y], ZERO]; },
    },
    inductor: { // impedance jωL in a branch
      stampAC(sys, el, w) { sys.addVBranch(el.branch, el.nodes[0], el.nodes[1], 0, 0, 0, w * el.comp.value); },
      currentsAC: (el, sol) => [branchI(el, sol), ZERO],
    },
    vsource: { // DC source: AC short
      stampAC(sys, el) { sys.addVBranch(el.branch, el.nodes[0], el.nodes[1], 0, 0); },
      currentsAC: (el, sol) => [branchI(el, sol), ZERO],
    },
    acsource: { // drives with its amplitude at its phase (A∠φ)
      stampAC(sys, el) {
        if (el.branch < 0) return;
        const ph = ((el.comp.phase || 0) * PI) / 180;
        sys.addVBranch(el.branch, el.nodes[0], el.nodes[1], el.comp.value * Math.cos(ph), el.comp.value * Math.sin(ph));
      },
      currentsAC: (el, sol) => [branchI(el, sol), ZERO],
    },
    isource: { // DC source: AC open
      stampAC() {},
      currentsAC: () => [ZERO, ZERO],
    },
  };
  for (const [type, m] of Object.entries(AC_MODELS)) Object.assign(types[type], m);

  /** Fill in defaults for a part definition (also used by parts registered from other files). */
  function normalize(def) {
    if (!def.params) {
      def.params = def.noValue ? [] : [{
        key: 'value', label: def.valueLabel, unit: def.unit, default: def.defaultValue,
        step: def.step, validate: def.validate,
      }];
    }
    if (!def.summary) {
      def.summary = (c) => def.params.filter((p) => p.inline !== false)
        .map((p) => formatSI(c[p.key], p.unit, 4)).join(', ');
    }
    if (!def.terminalCurrents && def.terminals.length === 2) {
      def.terminalCurrents = (el, sol, an, state) => {
        const i = def.current(el, sol, an, state);
        return [i, -i];
      };
    }
    if (!def.tableVI) def.tableVI = (el, v, ti) => [v[el.nodes[0]] - v[el.nodes[1]], ti[0]];
    if (!def.currentsAC && def.terminals.length === 2 && !def.noValue) def.currentsAC = () => [ZERO, ZERO];
  }
  Object.values(types).forEach(normalize);

  function registerType(name, def) {
    types[name] = def;
    normalize(def);
  }

  CS.components = {
    types, rotatePt, localToWorld, worldToLocal, terminalPositions, hitBoxOf, sourceValue, waveValue,
    bjtEval, bjtRegion, VT, mosEval, wavelengthColor, registerType,
    draw: { line, arrowHead }, complex: { csub, cadd, cscale, ZERO },
  };
})(window.CS = window.CS || {});
