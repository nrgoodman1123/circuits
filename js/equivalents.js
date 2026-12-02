/*
 * Equivalent circuits: how every part looks in the DC equivalent and the AC (small-signal)
 * equivalent of the circuit, drawn in place of the normal symbol.
 *
 *   capacitor        DC: open            AC: short (mid-band)
 *   inductor         DC: short           AC: open (mid-band)
 *   DC V source      DC: itself          AC: short (AC ground)
 *   DC I source      DC: itself          AC: open
 *   VAC source       DC: its offset (0 V → short)   AC: itself (vs)
 *   resistor         unchanged
 *   BJT              DC: region model (V_BE battery + β·I_B source / V_CE(sat) / open)
 *                    AC: hybrid-π (rπ, gm·vπ, ro) or T model (re, α·ie, ro)
 *   MOSFET           DC: region model (I_D source / R_DS / open), gate open
 *                    AC: hybrid-π (gm·vgs, ro) or T model (1/gm, gm·vgs, ro)
 *   diode/LED/Zener  model "cvd": DC battery V_D (or V_Z) / open;  AC r_d / open
 *                    model "ideal": DC short / open;  AC short / open
 *
 * All values come from the DC operating point. API:
 *   info(el, v, ti, state)                 → numbers for one part (or null)
 *   draw(ctx, comp, mode, info, ctx2)      → true if the part was drawn as an equivalent
 *   labels(comp, mode, info, ctx2)         → [{ at, dir, text, kind }] in local coordinates
 *   describe(comp, mode, info, ctx2)       → lines of text (with formulas) for the side panel
 *   models(type) / modelOf(comp)           → selectable models for a part
 * ctx2 = { acOpen: boolean } (AC source left open in DC because it sits across a DC source).
 */
(function (CS) {
  'use strict';
  const { types, bjtEval, bjtRegion, mosEval, VT } = CS.components;
  const { formatSI } = CS.units;

  const fv = (v, unit, d = 3) => (v === Infinity || v === -Infinity || !isFinite(v) ? '∞' : formatSI(v, unit, d, 1e-15));

  // ---------------------------------------------------------------- drawing helpers (local coords)
  function line(ctx, x1, y1, x2, y2) { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); }
  function poly(ctx, pts) {
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
  }
  function unit(ax, ay, bx, by) {
    const L = Math.hypot(bx - ax, by - ay) || 1;
    return [L, (bx - ax) / L, (by - ay) / L];
  }
  function dot(ctx, x, y, r = 0.13) { ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI); ctx.fill(); }
  function openEnd(ctx, x, y) {
    ctx.save();
    ctx.lineWidth *= 0.8;
    ctx.beginPath(); ctx.arc(x, y, 0.13, 0, 2 * Math.PI); ctx.stroke();
    ctx.restore();
  }
  function arrow(ctx, tx, ty, ux, uy, s = 0.28) {
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(tx - ux * s - uy * s * 0.6, ty - uy * s + ux * s * 0.6);
    ctx.lineTo(tx - ux * s + uy * s * 0.6, ty - uy * s - ux * s * 0.6);
    ctx.closePath();
    ctx.fill();
  }

  /** Resistor zig-zag from a to b. */
  function resistor(ctx, ax, ay, bx, by) {
    const [L, ux, uy] = unit(ax, ay, bx, by);
    const body = Math.min(1.6, L * 0.7), lead = (L - body) / 2, nx = -uy, ny = ux;
    const pts = [[ax, ay], [ax + ux * lead, ay + uy * lead]];
    const n = 6;
    for (let i = 0; i < n; i++) {
      const d = lead + (body * (i + 0.5)) / n, s = i % 2 ? -0.3 : 0.3;
      pts.push([ax + ux * d + nx * s, ay + uy * d + ny * s]);
    }
    pts.push([ax + ux * (lead + body), ay + uy * (lead + body)], [bx, by]);
    poly(ctx, pts);
  }

  /** Battery (DC voltage) from a to b; the long (+) plate faces `plusAtA ? a : b`. */
  function battery(ctx, ax, ay, bx, by, plusAtA) {
    const [L, ux, uy] = unit(ax, ay, bx, by), nx = -uy, ny = ux;
    const mx = (ax + bx) / 2, my = (ay + by) / 2, g = 0.14;
    const p1 = [mx - ux * g, my - uy * g], p2 = [mx + ux * g, my + uy * g]; // plate near a, near b
    line(ctx, ax, ay, p1[0], p1[1]);
    line(ctx, p2[0], p2[1], bx, by);
    const long = 0.55, short = 0.3;
    const [la, lb] = plusAtA ? [long, short] : [short, long];
    line(ctx, p1[0] - nx * la, p1[1] - ny * la, p1[0] + nx * la, p1[1] + ny * la);
    line(ctx, p2[0] - nx * lb, p2[1] - ny * lb, p2[0] + nx * lb, p2[1] + ny * lb);
    // "+" next to the positive plate (a plus sign looks the same at any rotation)
    const pp = plusAtA ? p1 : p2, side = plusAtA ? -1 : 1;
    const cx = pp[0] + ux * side * 0.35 + nx * 0.55, cy = pp[1] + uy * side * 0.35 + ny * 0.55;
    ctx.save();
    ctx.lineWidth *= 0.7;
    line(ctx, cx - 0.14, cy, cx + 0.14, cy);
    line(ctx, cx, cy - 0.14, cx, cy + 0.14);
    ctx.restore();
    void L;
  }

  /** Dependent (diamond) or independent (circle) current source from a to b, arrow a → b. */
  function currentSource(ctx, ax, ay, bx, by, dependent = true) {
    const [L, ux, uy] = unit(ax, ay, bx, by), nx = -uy, ny = ux;
    const mx = (ax + bx) / 2, my = (ay + by) / 2, r = 0.5;
    line(ctx, ax, ay, mx - ux * r, my - uy * r);
    line(ctx, mx + ux * r, my + uy * r, bx, by);
    ctx.beginPath();
    if (dependent) {
      ctx.moveTo(mx - ux * r, my - uy * r);
      ctx.lineTo(mx + nx * r, my + ny * r);
      ctx.lineTo(mx + ux * r, my + uy * r);
      ctx.lineTo(mx - nx * r, my - ny * r);
      ctx.closePath();
    } else {
      ctx.arc(mx, my, r, 0, 2 * Math.PI);
    }
    ctx.stroke();
    line(ctx, mx - ux * 0.28, my - uy * 0.28, mx + ux * 0.15, my + uy * 0.15);
    arrow(ctx, mx + ux * 0.3, my + uy * 0.3, ux, uy, 0.2);
    void L;
  }

  // two-terminal footprints (terminals at (0,0) and (4,0))
  const short2 = (ctx) => line(ctx, 0, 0, 4, 0);
  function open2(ctx) {
    line(ctx, 0, 0, 1.4, 0); line(ctx, 2.6, 0, 4, 0);
    openEnd(ctx, 1.53, 0); openEnd(ctx, 2.47, 0);
  }

  // ---------------------------------------------------------------- models per part
  const MODELS = {
    bjt: [{ value: 'hybrid-pi', label: 'Hybrid-π (rπ, gm·vπ, ro)' }, { value: 't', label: 'T model (re, α·ie, ro)' }],
    mos: [{ value: 'hybrid-pi', label: 'Hybrid-π (gm·vgs, ro)' }, { value: 't', label: 'T model (1/gm, gm·vgs, ro)' }],
    diode: [{ value: 'cvd', label: 'Constant-voltage drop (DC) + r_d (AC)' }, { value: 'ideal', label: 'Ideal diode (short when on, open when off)' }],
  };
  const family = (type) => (type === 'npn' || type === 'pnp' ? 'bjt' : type === 'nmos' || type === 'pmos' ? 'mos'
    : type === 'diode' || type === 'zener' || type === 'led' ? 'diode' : null);
  const models = (type) => MODELS[family(type)] || null;
  function modelOf(comp) {
    const m = models(comp.type);
    if (!m) return null;
    return m.some((o) => o.value === comp.eq) ? comp.eq : m[0].value;
  }

  // ---------------------------------------------------------------- operating-point info
  function info(el, v, ti, state) {
    const c = el.comp, f = family(c.type), st = state && state[el.index];
    if (f === 'bjt' && st) {
      const s = c.type === 'npn' ? 1 : -1;
      const [nc, nb, ne] = el.nodes;
      const m = bjtEval(c, st.vbe, st.vbc);
      const ic = ti[0], ib = ti[1];
      const beta = Math.abs(ib) > 1e-15 ? ic / ib : c.value;
      const gm = m.dIc_dvbe, gpi = m.dIb_dvbe;
      const alpha = beta / (beta + 1);
      return {
        family: f, s, region: bjtRegion(st.vbe, st.vbc),
        vbe: v[nb] - v[ne], vce: v[nc] - v[ne], ic, ib, beta, alpha, gm,
        rpi: gpi > 1e-18 ? 1 / gpi : Infinity,
        re: gm > 1e-18 ? alpha / gm : Infinity,
        ro: c.vaf > 0 && Math.abs(ic) > 1e-15 ? c.vaf / Math.abs(ic) : Infinity,
      };
    }
    if (f === 'mos' && st) {
      const [nd, ng, ns] = el.nodes;
      const m = mosEval(c, st.vgs, st.vds);
      const vds = v[nd] - v[ns], id = ti[0];
      const gm = Math.abs(m.gm);
      return {
        family: f, region: m.region, vgs: v[ng] - v[ns], vds, id, gm, vov: st.vgs - c.value,
        ro: m.gds > 1e-15 ? 1 / m.gds : Infinity,
        rds: Math.abs(id) > 1e-15 ? vds / id : Infinity,
      };
    }
    if (f === 'diode' && st) {
      const def = types[c.type];
      const vd = v[el.nodes[0]] - v[el.nodes[1]], id = ti[0];
      const G = def.evalD(c, st.vd).G;
      let on = 'off';
      if (c.type === 'zener' && vd < -0.8 * c.value && id < -1e-6) on = 'breakdown';
      else if (c.type === 'led' ? id > c.ion : vd > 0.5 * c[def.vfKey] && id > 1e-6) on = 'on';
      return { family: f, vd, id, rd: G > 1e-18 ? 1 / G : Infinity, on };
    }
    return null;
  }

  // ---------------------------------------------------------------- what each simple part becomes
  /** 'same' | 'short' | 'open' for the linear parts and sources. */
  function simpleRole(type, mode, x) {
    switch (type) {
      case 'capacitor': return mode === 'dc' ? 'open' : 'short';
      case 'inductor': return mode === 'dc' ? 'short' : 'open';
      case 'vsource': return mode === 'dc' ? 'same' : 'short';
      case 'isource': return mode === 'dc' ? 'same' : 'open';
      case 'acsource': return mode === 'ac' ? 'same' : x && x.acOpen ? 'open' : x && x.offset ? 'same' : 'short';
      case 'switch': return x && x.closed ? 'short' : 'open';
      default: return 'same';
    }
  }
  const ROLE_TEXT = {
    capacitor: { dc: 'open', ac: 'short' },
    inductor: { dc: 'short', ac: 'open' },
    vsource: { ac: 'AC ground' },
    isource: { ac: 'open' },
    acsource: { dc: 'short (0 V DC)', dcOpen: 'open' }, // with an offset it is drawn as itself
    switch: { dc: 'switch', ac: 'switch' },
  };

  // ---------------------------------------------------------------- drawing
  function draw(ctx, comp, mode, inf, x) {
    const f = family(comp.type);
    if (!f) {
      const role = simpleRole(comp.type, mode, { ...x, closed: comp.closed, offset: comp.offset });
      if (role === 'short') { short2(ctx); return true; }
      if (role === 'open') { open2(ctx); return true; }
      return false; // draw the normal symbol
    }
    const model = modelOf(comp);
    if (f === 'diode') return drawDiode(ctx, comp, mode, inf, model);
    if (f === 'bjt') return drawBJT(ctx, comp, mode, inf, model);
    return drawMOS(ctx, comp, mode, inf, model);
  }

  function drawDiode(ctx, comp, mode, inf, model) {
    if (!inf) return false;
    if (inf.on === 'off') { open2(ctx); return true; }
    if (mode === 'dc') {
      if (inf.on === 'breakdown' || model === 'cvd') {
        line(ctx, 0, 0, 1.2, 0); line(ctx, 2.8, 0, 4, 0);
        battery(ctx, 1.2, 0, 2.8, 0, inf.on !== 'breakdown'); // + at the anode when forward, at the cathode in breakdown
      } else {
        short2(ctx);
      }
      return true;
    }
    if (model === 'ideal') { short2(ctx); return true; }
    line(ctx, 0, 0, 1, 0); line(ctx, 3, 0, 4, 0);
    resistor(ctx, 1, 0, 3, 0);
    return true;
  }

  function roParallel(ctx, y1, y2) {
    line(ctx, 2, y1, 2.9, y1);
    resistor(ctx, 2.9, y1, 2.9, y2);
    line(ctx, 2.9, y2, 2, y2);
    dot(ctx, 2, y1); dot(ctx, 2, y2);
  }

  function drawBJT(ctx, comp, mode, inf, model) {
    if (!inf) return false;
    const npn = comp.type === 'npn';
    if (mode === 'dc') {
      if (inf.region === 'Cutoff') {
        line(ctx, 0, 0, 0.6, 0); openEnd(ctx, 0.73, 0);
        line(ctx, 2, -2, 2, -1.4); openEnd(ctx, 2, -1.27);
        line(ctx, 2, 2, 2, 1.4); openEnd(ctx, 2, 1.27);
        return true;
      }
      line(ctx, 0, 0, 0.6, 0);
      battery(ctx, 0.6, 0, 0.6, 2, npn); // V_BE: + at the base for NPN
      line(ctx, 0.6, 2, 2, 2);
      dot(ctx, 2, 2);
      if (inf.region === 'Saturation') battery(ctx, 2, -2, 2, 2, npn); // V_CE(sat)
      else if (npn) currentSource(ctx, 2, -2, 2, 2);                   // β·I_B into the collector
      else currentSource(ctx, 2, 2, 2, -2);
      return true;
    }
    // AC small-signal (identical for NPN and PNP)
    const ro = isFinite(inf.ro);
    if (model === 't') {
      line(ctx, 0, 0, 2, 0); dot(ctx, 2, 0);
      currentSource(ctx, 2, -2, 2, 0); // α·ie
      resistor(ctx, 2, 0, 2, 2);       // re
      if (ro) roParallel(ctx, -1.7, 1.7);
      return true;
    }
    line(ctx, 0, 0, 0.6, 0);
    resistor(ctx, 0.6, 0, 0.6, 2); // rπ
    line(ctx, 0.6, 2, 2, 2);
    dot(ctx, 2, 2);
    currentSource(ctx, 2, -2, 2, 2); // gm·vπ
    if (ro) roParallel(ctx, -1.5, 1.5);
    return true;
  }

  function drawMOS(ctx, comp, mode, inf, model) {
    if (!inf) return false;
    const nmos = comp.type === 'nmos';
    const yD = nmos ? -2 : 2, yS = -yD;
    const gateOpen = () => { line(ctx, 0, 0, 0.6, 0); openEnd(ctx, 0.73, 0); };
    if (mode === 'dc') {
      if (inf.region === 'Cutoff') {
        gateOpen();
        line(ctx, 2, yD, 2, yD * 0.7); openEnd(ctx, 2, yD * 0.64);
        line(ctx, 2, yS, 2, yS * 0.7); openEnd(ctx, 2, yS * 0.64);
        return true;
      }
      gateOpen();
      if (inf.region.startsWith('Triode')) resistor(ctx, 2, -2, 2, 2);
      else currentSource(ctx, 2, -2, 2, 2); // I_D flows downwards for both (D on top for NMOS, S on top for PMOS)
      return true;
    }
    const ro = isFinite(inf.ro);
    if (model === 't') {
      line(ctx, 0, 0, 2, 0); dot(ctx, 2, 0);
      currentSource(ctx, 2, yD, 2, 0); // gm·vgs out of the drain node
      resistor(ctx, 2, 0, 2, yS);      // 1/gm
      if (ro) roParallel(ctx, -1.7, 1.7);
      return true;
    }
    gateOpen();
    currentSource(ctx, 2, yD, 2, yS); // gm·vgs from drain to source
    if (ro) roParallel(ctx, -1.5, 1.5);
    return true;
  }

  // ---------------------------------------------------------------- labels (local coords)
  function labels(comp, mode, inf, x) {
    const f = family(comp.type);
    const name = comp.name || '';
    if (!f) {
      const role = simpleRole(comp.type, mode, { ...x, closed: comp.closed, offset: comp.offset });
      if (role === 'same') return null; // normal labels
      let txt = (ROLE_TEXT[comp.type] || {})[comp.type === 'acsource' && x && x.acOpen && mode === 'dc' ? 'dcOpen' : mode] || role;
      if (comp.type === 'switch') txt = comp.closed ? 'closed → short' : 'open';
      return [{ at: [2, -0.95], dir: [0, -1], text: `${name} → ${txt}`, kind: 'name' }];
    }
    if (!inf) return [{ at: [2, -0.95], dir: [0, -1], text: `${name} (solve needed)`, kind: 'name' }];
    const model = modelOf(comp);
    if (f === 'diode') {
      let t;
      if (inf.on === 'off') t = mode === 'dc' ? 'off → open' : 'off → open (r_d → ∞)';
      else if (mode === 'dc') t = inf.on === 'breakdown' ? `V_Z ${fv(-inf.vd, 'V')}` : model === 'ideal' ? 'on → short' : `V_D ${fv(inf.vd, 'V')}`;
      else t = model === 'ideal' ? 'on → short' : `${inf.on === 'breakdown' ? 'r_z' : 'r_d'} ${fv(inf.rd, 'Ω')}`;
      return [{ at: [2, -0.95], dir: [0, -1], text: `${name}  ${t}`, kind: 'name' }];
    }
    const xr = mode === 'ac' && isFinite(inf.ro) ? 3.3 : 2.6;
    const out = [];
    if (f === 'bjt') {
      if (mode === 'dc') {
        out.push({ at: [xr, -1.5], dir: [1, 0], text: `${name}  ${inf.region.toLowerCase()}`, kind: 'name' });
        if (inf.region === 'Cutoff') { out.push({ at: [xr, 0], dir: [1, 0], text: 'all terminals open', kind: 'value' }); return out; }
        const pnp = inf.s < 0;
        out.push({ at: [0.2, 1.0], dir: [-1, 0], text: pnp ? `V_EB ${fv(-inf.vbe, 'V')}` : `V_BE ${fv(inf.vbe, 'V')}`, kind: 'value' });
        out.push({ at: [xr, 0.2], dir: [1, 0], text: inf.region === 'Saturation'
          ? (pnp ? `V_EC(sat) ${fv(-inf.vce, 'V')}` : `V_CE(sat) ${fv(inf.vce, 'V')}`)
          : `β·I_B ${fv(Math.abs(inf.ic), 'A')}`, kind: 'value' });
        return out;
      }
      out.push({ at: [xr, -1.6], dir: [1, 0], text: `${name}  ${model === 't' ? 'T model' : 'hybrid-π'}`, kind: 'name' });
      if (model === 't') {
        out.push({ at: [xr, -0.8], dir: [1, 0], text: `α·ie  (α ${inf.alpha.toFixed(3)})`, kind: 'value' });
        out.push({ at: [xr, 1.0], dir: [1, 0], text: `re ${fv(inf.re, 'Ω')}`, kind: 'value' });
      } else {
        out.push({ at: [0.2, 1.0], dir: [-1, 0], text: `rπ ${fv(inf.rpi, 'Ω')}`, kind: 'value' });
        out.push({ at: [xr, 0], dir: [1, 0], text: `gm·vπ  (gm ${fv(inf.gm, 'S')})`, kind: 'value' });
      }
      if (isFinite(inf.ro)) out.push({ at: [xr, 1.7], dir: [1, 0], text: `ro ${fv(inf.ro, 'Ω')}`, kind: 'value' });
      return out;
    }
    // MOSFET
    if (mode === 'dc') {
      out.push({ at: [xr, -1.5], dir: [1, 0], text: `${name}  ${inf.region.toLowerCase()}`, kind: 'name' });
      if (inf.region === 'Cutoff') { out.push({ at: [xr, 0], dir: [1, 0], text: 'all terminals open', kind: 'value' }); return out; }
      out.push({ at: [0.4, -0.45], dir: [0, -1], text: 'I_G = 0', kind: 'value' });
      out.push({ at: [xr, 0.2], dir: [1, 0], text: inf.region.startsWith('Triode') ? `R_DS ${fv(inf.rds, 'Ω')}` : `I_D ${fv(Math.abs(inf.id), 'A')}`, kind: 'value' });
      return out;
    }
    out.push({ at: [xr, -1.6], dir: [1, 0], text: `${name}  ${model === 't' ? 'T model' : 'hybrid-π'}`, kind: 'name' });
    if (model === 't') {
      const yS = comp.type === 'nmos' ? 2 : -2;
      out.push({ at: [xr, -yS * 0.45], dir: [1, 0], text: `gm·vgs  (gm ${fv(inf.gm, 'S')})`, kind: 'value' });
      out.push({ at: [xr, yS * 0.5], dir: [1, 0], text: `1/gm ${fv(inf.gm > 0 ? 1 / inf.gm : Infinity, 'Ω')}`, kind: 'value' });
    } else {
      out.push({ at: [0.4, -0.45], dir: [0, -1], text: 'gate open', kind: 'value' });
      out.push({ at: [xr, 0], dir: [1, 0], text: `gm·vgs  (gm ${fv(inf.gm, 'S')})`, kind: 'value' });
    }
    if (isFinite(inf.ro)) out.push({ at: [xr, 1.7], dir: [1, 0], text: `ro ${fv(inf.ro, 'Ω')}`, kind: 'value' });
    return out;
  }

  // ---------------------------------------------------------------- explanations for the side panel
  function describe(comp, mode, inf, x) {
    const f = family(comp.type);
    if (!f) {
      const t = {
        resistor: { dc: 'Unchanged — a resistor is the same in DC and AC.', ac: 'Unchanged — a resistor is the same in DC and AC.' },
        capacitor: { dc: 'Open circuit — no DC current flows through a capacitor.', ac: 'Short circuit — at mid-band frequencies 1/(ωC) ≈ 0.' },
        inductor: { dc: 'Short circuit — an inductor has no DC voltage drop.', ac: 'Open circuit — at mid-band frequencies ωL → ∞.' },
        vsource: { dc: `DC source of ${fv(comp.value, 'V')}.`, ac: 'Short circuit — a DC voltage source is an AC ground.' },
        isource: { dc: `DC source of ${fv(comp.value, 'A')}.`, ac: 'Open circuit — a DC current source has no AC current.' },
        acsource: {
          dc: x && x.acOpen ? 'Open — it sits across a DC source or inductor, so it is left out of the DC circuit.'
            : comp.offset ? `DC source equal to its offset, ${fv(comp.offset, 'V')}.` : 'Short circuit — a VAC with no offset has 0 V DC.',
          ac: `Small-signal source vs = ${fv(comp.value, 'V')} ∠ ${(comp.phase || 0)}° (its waveform only matters in transient).`,
        },
        switch: {
          dc: comp.closed ? `Closed → short (R_on = ${fv(comp.ron, 'Ω')}).` : 'Open → open circuit.',
          ac: comp.closed ? 'Closed → short.' : 'Open → open circuit.',
        },
        opamp: {
          dc: `Unchanged: V_out = A·(V+ − V−) with A = ${fv(comp.value, '')}${comp.vsat > 0 ? `, limited to ±${fv(comp.vsat, 'V')}` : ''}. With negative feedback, V+ ≈ V− (virtual short) and no input current.`,
          ac: `Unchanged: gain A/(1 + jf/f_p) with f_p = GBW/A${comp.gbw > 0 ? ` = ${fv(comp.gbw / comp.value, 'Hz')}` : ' (GBW = ∞: flat gain)'}. Ideal analysis: virtual short, no input current.`,
        },
        vcvs: { dc: 'Dependent sources stay in both equivalents: V_out = μ·v_x.', ac: 'Stays: v_out = μ·v_x (small-signal).' },
        vccs: { dc: 'Dependent sources stay in both equivalents: I_out = g·v_x.', ac: 'Stays: i_out = g·v_x (small-signal).' },
        ccvs: { dc: 'Dependent sources stay in both equivalents: V_out = r·i_x.', ac: 'Stays: v_out = r·i_x (small-signal).' },
        cccs: { dc: 'Dependent sources stay in both equivalents: I_out = β·i_x.', ac: 'Stays: i_out = β·i_x (small-signal).' },
        transformer: {
          dc: comp.lm > 0 ? 'The magnetizing inductance L_m shorts the primary — a real transformer does not pass DC.'
            : 'Ideal transformer (L_m = 0): v1 = n·v2 also at DC. Real transformers block DC — set L_m to model that.',
          ac: `Ideal: v1 = n·v2, i2 = −i1/n; a load Z on the secondary looks like n²·Z = ${fv(comp.value * comp.value, '')}·Z from the primary.`,
        },
      }[comp.type];
      return t ? [t[mode]] : [];
    }
    if (!inf) return ['Run needs a solvable circuit (with ground) to compute the operating point.'];
    const model = modelOf(comp);
    if (f === 'diode') {
      if (mode === 'dc') {
        if (inf.on === 'off') return ['Off (not conducting) → open circuit.', `V_D = ${fv(inf.vd, 'V', 4)}, I_D = ${fv(inf.id, 'A')}`];
        if (inf.on === 'breakdown') return ['Reverse breakdown → battery V_Z (positive at the cathode).', `V_Z = ${fv(-inf.vd, 'V', 4)}, I_Z = ${fv(-inf.id, 'A')}`];
        return model === 'ideal'
          ? ['On → short circuit (ideal diode).', `(actual V_D = ${fv(inf.vd, 'V', 4)}, I_D = ${fv(inf.id, 'A')})`]
          : ['On → constant voltage drop (battery).', `V_D = ${fv(inf.vd, 'V', 4)}, I_D = ${fv(inf.id, 'A')}`];
      }
      if (inf.on === 'off') return ['Off → open circuit (r_d → ∞).'];
      if (model === 'ideal') return [inf.on === 'breakdown' ? 'Breakdown → short circuit (ideal Zener, r_z = 0).' : 'On → short circuit (ideal diode, r_d = 0).'];
      if (inf.on === 'breakdown') return [`Zener resistance r_z = N_BV·V_T / I_Z = ${fv(inf.rd, 'Ω')}`, `(V_T = ${fv(VT, 'V')}, I_Z = ${fv(Math.abs(inf.id), 'A')})`];
      return [`Small-signal resistance r_d = N·V_T / I_D = ${fv(inf.rd, 'Ω')}`, `(V_T = ${fv(VT, 'V')}, I_D = ${fv(Math.abs(inf.id), 'A')})`,
        `In parallel at high frequency: C_d = C_j + τ_T / r_d = ${fv((comp.cj || 0) + (comp.tt || 0) / inf.rd, 'F')}`];
    }
    if (f === 'bjt') {
      if (mode === 'dc') {
        const lines = [`Region: ${inf.region.toLowerCase()}`];
        if (inf.region === 'Cutoff') return lines.concat(['All junctions off → collector, base and emitter open.']);
        const pnp = inf.s < 0;
        lines.push(pnp ? `Emitter–base: battery V_EB = ${fv(-inf.vbe, 'V', 4)} (+ at the emitter)` : `Base–emitter: battery V_BE = ${fv(inf.vbe, 'V', 4)}`);
        lines.push(inf.region === 'Saturation'
          ? (pnp ? `Emitter–collector: battery V_EC(sat) = ${fv(-inf.vce, 'V', 4)}` : `Collector–emitter: battery V_CE(sat) = ${fv(inf.vce, 'V', 4)}`)
          : `Collector: dependent source β·I_B = ${inf.beta.toFixed(1)} × ${fv(Math.abs(inf.ib), 'A')} = ${fv(Math.abs(inf.ic), 'A')}` +
            (pnp ? ' (flowing out of the collector)' : ' (into the collector)'));
        return lines;
      }
      const cpi = comp.cje + comp.tf * inf.gm, cmu = comp.cjc;
      const lines = [
        `gm = I_C / V_T = ${fv(inf.gm, 'S')}  (I_C = ${fv(Math.abs(inf.ic), 'A')})`,
        model === 't'
          ? `re = α / gm = ${fv(inf.re, 'Ω')}  (α = β/(β+1) = ${inf.alpha.toFixed(4)})`
          : `rπ = β / gm = ${fv(inf.rpi, 'Ω')}  (β = ${inf.beta.toFixed(1)})`,
        isFinite(inf.ro) ? `ro = V_A / I_C = ${fv(inf.ro, 'Ω')}` : 'ro = ∞ (no Early effect: VAF = 0)',
        `High-frequency model adds Cπ = C_je + τ_F·gm = ${fv(cpi, 'F')} (B–E) and Cμ = ${fv(cmu, 'F')} (B–C); f_T = gm / 2π(Cπ+Cμ) = ${fv(inf.gm / (2 * Math.PI * (cpi + cmu)), 'Hz')}. They are open at mid-band (drawn view).`,
      ];
      if (inf.region !== 'Forward active') lines.push(`Note: the transistor is in ${inf.region.toLowerCase()}, so the small-signal model is not an amplifier model here.`);
      return lines;
    }
    // MOSFET
    if (mode === 'dc') {
      const lines = [`Region: ${inf.region.toLowerCase()}`, 'Gate: open (I_G = 0)'];
      if (inf.region === 'Cutoff') return lines.concat(['V_GS below threshold → drain and source open.']);
      if (inf.region.startsWith('Triode')) return lines.concat([`Drain–source: resistor R_DS = V_DS / I_D = ${fv(inf.rds, 'Ω')}`]);
      return lines.concat([`Drain: current source I_D = ½·k·V_ov² = ${fv(Math.abs(inf.id), 'A')}  (V_ov = ${fv(inf.vov, 'V', 4)})`]);
    }
    const lines = [
      `gm = k·V_ov = ${fv(inf.gm, 'S')}  (V_ov = V_GS − V_th = ${fv(inf.vov, 'V', 4)})`,
      model === 't' ? `1/gm = ${fv(inf.gm > 0 ? 1 / inf.gm : Infinity, 'Ω')} between the gate node and the source` : 'Gate: open (no gate current)',
      inf.region.startsWith('Triode')
        ? `ro = 1 / g_ds = ${fv(inf.ro, 'Ω')} (channel resistance in triode)`
        : isFinite(inf.ro) ? `ro = 1 / (λ·I_D) = ${fv(inf.ro, 'Ω')}` : 'ro = ∞ (λ = 0)',
      `High-frequency model adds C_gs = ${fv(comp.cgs, 'F')} and C_gd = ${fv(comp.cgd, 'F')}; f_T = gm / 2π(C_gs+C_gd) = ${fv(inf.gm / (2 * Math.PI * (comp.cgs + comp.cgd)), 'Hz')}.`,
    ];
    if (inf.region !== 'Saturation') lines.push(`Note: the MOSFET is in ${inf.region.toLowerCase()}, not saturation, so it is not acting as an amplifier.`);
    return lines;
  }

  CS.equiv = { info, draw, labels, describe, models, modelOf, family };
})(window.CS = window.CS || {});
