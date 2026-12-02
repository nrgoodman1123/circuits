/*
 * Turns the drawn circuit (components + wires on the grid) into a netlist:
 * electrical nodes, elements connected to them, and the split wire segments
 * used for drawing and for computing the current in every wire.
 *
 * Connectivity rules:
 *   - points at the same grid coordinate are connected
 *   - a wire endpoint or terminal lying on another wire's interior is connected (T-junction)
 *   - wires that merely cross are NOT connected
 *   - every ground symbol is node 0
 *   - labels with the same name (case-insensitive) are connected; a label named GND or 0 is ground
 */
(function (CS) {
  'use strict';
  const key = (x, y) => x + ',' + y;
  const isGroundName = (name) => /^(gnd|0)$/i.test((name || '').trim());

  class DSU {
    constructor() { this.parent = new Map(); }
    add(k) { if (!this.parent.has(k)) this.parent.set(k, k); }
    find(k) {
      let r = k;
      while (this.parent.get(r) !== r) r = this.parent.get(r);
      let c = k;
      while (c !== r) { const n = this.parent.get(c); this.parent.set(c, r); c = n; }
      return r;
    }
    union(a, b) {
      const ra = this.find(a), rb = this.find(b);
      if (ra !== rb) this.parent.set(ra, rb);
    }
  }

  function onSegmentInterior(px, py, x1, y1, x2, y2) {
    const cross = (x2 - x1) * (py - y1) - (y2 - y1) * (px - x1);
    if (cross !== 0) return false;
    const dot = (px - x1) * (x2 - x1) + (py - y1) * (y2 - y1);
    const len2 = (x2 - x1) ** 2 + (y2 - y1) ** 2;
    return dot > 0 && dot < len2;
  }

  function build(circuit) {
    const { types, terminalPositions } = CS.components;
    const dsu = new DSU();
    const points = new Map();
    const addPoint = (x, y) => {
      const k = key(x, y);
      if (!points.has(k)) points.set(k, { x, y, key: k, terms: [], ends: 0 });
      dsu.add(k);
      return k;
    };

    const compKeys = new Map();
    for (const c of circuit.components) {
      const ks = terminalPositions(c).map(([x, y]) => addPoint(x, y));
      ks.forEach((k, i) => points.get(k).terms.push({ comp: c, index: i }));
      compKeys.set(c.id, ks);
    }
    const wires = circuit.wires.filter((w) => !(w.x1 === w.x2 && w.y1 === w.y2));
    for (const w of wires) { addPoint(w.x1, w.y1); addPoint(w.x2, w.y2); }

    // Split wires at every point lying on them.
    const segs = [];
    const pointList = [...points.values()];
    for (const w of wires) {
      const inner = pointList.filter((p) => onSegmentInterior(p.x, p.y, w.x1, w.y1, w.x2, w.y2));
      const d = (p) => (p.x - w.x1) * (w.x2 - w.x1) + (p.y - w.y1) * (w.y2 - w.y1);
      inner.sort((p, q) => d(p) - d(q));
      const chain = [{ x: w.x1, y: w.y1 }, ...inner, { x: w.x2, y: w.y2 }];
      for (let j = 0; j < chain.length - 1; j++) {
        const p = chain[j], q = chain[j + 1];
        const a = key(p.x, p.y), b = key(q.x, q.y);
        dsu.union(a, b);
        points.get(a).ends++;
        points.get(b).ends++;
        segs.push({ id: w.id + ':' + j, wireId: w.id, x1: p.x, y1: p.y, x2: q.x, y2: q.y, a, b, node: -1 });
      }
    }

    const GND = '__gnd__';
    dsu.add(GND);
    let hasGround = false;
    for (const c of circuit.components) {
      const k = compKeys.get(c.id)[0];
      if (c.type === 'ground') { dsu.union(k, GND); hasGround = true; }
      if (c.type === 'label') {
        const name = (c.name || '').trim();
        if (!name) continue;
        if (isGroundName(name)) { dsu.union(k, GND); hasGround = true; continue; }
        const lk = '__label__:' + name.toUpperCase();
        dsu.add(lk);
        dsu.union(k, lk);
      }
    }

    const rootToNode = new Map([[dsu.find(GND), 0]]);
    let n = 1;
    const pointNode = new Map();
    for (const k of points.keys()) {
      const r = dsu.find(k);
      if (!rootToNode.has(r)) rootToNode.set(r, n++);
      pointNode.set(k, rootToNode.get(r));
    }
    const numNodes = n;
    for (const s of segs) s.node = pointNode.get(s.a);
    for (const p of points.values()) { p.node = pointNode.get(p.key); p.degree = p.ends + p.terms.length; }

    const elements = [];
    const elementByCompId = new Map();
    for (const c of circuit.components) {
      if (c.type === 'ground' || c.type === 'label') continue;
      const keys = compKeys.get(c.id);
      const el = { comp: c, def: types[c.type], keys, nodes: keys.map((k) => pointNode.get(k)), index: elements.length, branch: -1 };
      elements.push(el);
      elementByCompId.set(c.id, el);
    }

    // Node info: display name (label name if labelled) and a good point for the voltage tag.
    const nodeInfo = [];
    for (let i = 0; i < numNodes; i++) nodeInfo.push({ node: i, name: i === 0 ? 'GND' : 'N' + i, label: null, point: null, score: -1 });
    for (const c of circuit.components) {
      if (c.type !== 'label' || !(c.name || '').trim()) continue;
      const info = nodeInfo[pointNode.get(compKeys.get(c.id)[0])];
      if (info.node !== 0 && !info.label) { info.label = c.name.trim(); info.name = info.label; }
    }
    for (const p of points.values()) {
      const info = nodeInfo[p.node];
      // Prefer wire corners/junctions away from terminals, then any wire point, then terminals.
      let score = p.ends > 0 ? (p.terms.length === 0 ? 2000 : 1000) : 0;
      score += p.degree * 100 - p.y - p.x * 0.01;
      if (score > info.score) { info.score = score; info.point = p; }
    }

    const errors = [];
    if (!elements.length) errors.push('The circuit is empty — add some components first.');
    else if (!hasGround) errors.push('No ground reference. Add a ground symbol (key G) to the circuit.');

    const nl = { points, segs, elements, elementByCompId, numNodes, pointNode, nodeInfo, errors, hasGround };
    prepareWireNets(nl);
    return nl;
  }

  /**
   * Precompute, per node, a little resistor network of its wires so wire currents can be found
   * for any solution. Points joined only through same-named labels get a virtual (undrawn) link.
   */
  function prepareWireNets(nl) {
    const segsByNode = new Map();
    nl.segs.forEach((s, idx) => {
      if (!segsByNode.has(s.node)) segsByNode.set(s.node, []);
      segsByNode.get(s.node).push(idx);
    });
    const pointsByNode = new Map();
    for (const p of nl.points.values()) {
      if (!pointsByNode.has(p.node)) pointsByNode.set(p.node, []);
      pointsByNode.get(p.node).push(p);
    }
    const nets = [];
    for (const [node, segIdx] of segsByNode) {
      const pts = pointsByNode.get(node);
      const verts = new Map();
      pts.forEach((p) => verts.set(p.key, verts.size));
      const isAnchor = (p, wantGround) => p.terms.some((t) =>
        wantGround ? t.comp.type === 'ground' || (t.comp.type === 'label' && isGroundName(t.comp.name))
          : t.comp.type === 'label');
      const links = [];
      const fixed = new Array(verts.size).fill(false);
      if (node === 0) {
        for (const p of pts) if (isAnchor(p, true)) fixed[verts.get(p.key)] = true;
      } else {
        const anchors = pts.filter((p) => isAnchor(p, false));
        for (let i = 1; i < anchors.length; i++) links.push([anchors[0].key, anchors[i].key]);
      }
      if (!fixed.some(Boolean)) fixed[0] = true;
      const freeIdx = new Array(verts.size).fill(-1);
      let nFree = 0;
      for (let i = 0; i < verts.size; i++) if (!fixed[i]) freeIdx[i] = nFree++;
      nets.push({ node, verts, segIdx, links, freeIdx, nFree });
    }
    nl.wireNets = nets;
  }

  /**
   * Current in every split wire segment (positive = from seg.a to seg.b).
   * Each node's wires are treated as equal tiny resistors; the currents entering/leaving
   * parts at their terminals are the sources. This also splits current around wire loops.
   */
  function computeWireCurrents(nl, termI) {
    const out = new Float64Array(nl.segs.length);
    const inj = new Map();
    for (const el of nl.elements) {
      const ti = termI[el.index];
      el.keys.forEach((k, t) => inj.set(k, (inj.get(k) || 0) - ti[t]));
    }
    for (const net of nl.wireNets) {
      const n = net.nFree;
      if (!n) continue;
      const A = new Array(n);
      for (let r = 0; r < n; r++) A[r] = new Float64Array(n);
      const b = new Float64Array(n);
      for (const [k, li] of net.verts) {
        const f = net.freeIdx[li];
        if (f >= 0) b[f] = inj.get(k) || 0;
      }
      const link = (ka, kb) => {
        const fa = net.freeIdx[net.verts.get(ka)], fb = net.freeIdx[net.verts.get(kb)];
        if (fa >= 0) { A[fa][fa] += 1; if (fb >= 0) A[fa][fb] -= 1; }
        if (fb >= 0) { A[fb][fb] += 1; if (fa >= 0) A[fb][fa] -= 1; }
      };
      for (const si of net.segIdx) link(nl.segs[si].a, nl.segs[si].b);
      for (const [ka, kb] of net.links) link(ka, kb);
      let phi;
      try { phi = CS.solver.solveLinear(A, b); } catch (e) { continue; }
      for (const si of net.segIdx) {
        const s = nl.segs[si];
        const fa = net.freeIdx[net.verts.get(s.a)], fb = net.freeIdx[net.verts.get(s.b)];
        out[si] = (fa >= 0 ? phi[fa] : 0) - (fb >= 0 ? phi[fb] : 0);
      }
    }
    return out;
  }

  CS.netlist = { build, computeWireCurrents, onSegmentInterior, key, isGroundName };
})(window.CS = window.CS || {});
