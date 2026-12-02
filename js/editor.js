/*
 * Canvas schematic editor: placing, moving, rotating and wiring components on
 * a snap-to-grid canvas, plus drawing simulation results (voltage colors,
 * node voltage labels, current arrows).
 *
 * World coordinates are grid units; all geometry snaps to integer grid points.
 */
(function (CS) {
  'use strict';
  const Comp = CS.components;
  const types = Comp.types;
  const { formatSI } = CS.units;
  const NL = CS.netlist;

  const MIN_SCALE = 6, MAX_SCALE = 120, DEFAULT_SCALE = 26;
  const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const ptKey = (x, y) => x + ',' + y;
  const isHoriz = (w) => (w.y1 === w.y2 ? true : w.x1 === w.x2 ? false : Math.abs(w.x2 - w.x1) >= Math.abs(w.y2 - w.y1));

  function parseColor(str) {
    str = (str || '').trim();
    if (str.startsWith('#')) {
      let h = str.slice(1);
      if (h.length === 3) h = h.split('').map((c) => c + c).join('');
      const n = parseInt(h, 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
    const m = str.match(/[\d.]+/g);
    return m ? m.slice(0, 3).map(Number) : [128, 128, 128];
  }
  const mixRgb = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const rgba = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;

  function distToSeg(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const L2 = dx * dx + dy * dy;
    const t = L2 ? clamp(((px - x1) * dx + (py - y1) * dy) / L2, 0, 1) : 0;
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  class Editor {
    constructor(canvas, callbacks = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.cb = callbacks;
      this.circuit = { components: [], wires: [] };
      this.nextId = 1;
      this.view = { scale: DEFAULT_SCALE, ox: 40, oy: 40 };
      this.tool = 'select';
      this.placeRot = 0;
      this.selection = new Set();
      this.hover = null;
      this.highlight = null; // { node } or { compId }, set from the results table
      this.drag = null;
      this.wireDraw = null;
      this.mouse = { sx: 0, sy: 0, wx: 0, wy: 0, inside: false };
      this.results = null;
      this.display = { voltages: true, currents: true, labels: true };
      this.undoStack = [];
      this.redoStack = [];
      this.spaceDown = false;
      this.dirty = true;
      this.lastTime = 0;
      this.cssW = 1; this.cssH = 1; this.dpr = 1;
      this.netlist = NL.build(this.circuit);
      this.readTheme();
      this.bindEvents();
      this.resize();
      if (window.ResizeObserver) new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
      requestAnimationFrame((t) => this.loop(t));
    }

    // ------------------------------------------------------------------ theme / size
    readTheme() {
      const cs = getComputedStyle(document.documentElement);
      const g = (n) => cs.getPropertyValue(n).trim();
      this.pal = {
        bg: g('--c-bg'), grid: g('--c-grid'), gridMajor: g('--c-grid-major'), wire: g('--c-wire'), comp: g('--c-comp'),
        sel: g('--c-sel'), text: g('--c-text'), muted: g('--c-muted'), dot: g('--c-dot'),
        current: g('--c-current'), open: g('--c-open'), pill: g('--c-pill'),
        selRgb: parseColor(g('--c-sel')),
        pos: parseColor(g('--c-pos')), neg: parseColor(g('--c-neg')), neutral: parseColor(g('--c-neutral')),
      };
      this.dirty = true;
    }

    resize() {
      const parent = this.canvas.parentElement;
      this.dpr = window.devicePixelRatio || 1;
      this.cssW = Math.max(1, parent.clientWidth);
      this.cssH = Math.max(1, parent.clientHeight);
      this.canvas.width = Math.round(this.cssW * this.dpr);
      this.canvas.height = Math.round(this.cssH * this.dpr);
      this.canvas.style.width = this.cssW + 'px';
      this.canvas.style.height = this.cssH + 'px';
      this.dirty = true;
    }

    // ------------------------------------------------------------------ data
    newId(prefix) { return prefix + this.nextId++; }

    uniqueName(prefix) {
      let max = 0;
      const re = new RegExp('^' + prefix + '(\\d+)$');
      for (const c of this.circuit.components) {
        const m = (c.name || '').match(re);
        if (m) max = Math.max(max, +m[1]);
      }
      return prefix + (max + 1);
    }

    serialize() {
      return JSON.stringify({
        components: this.circuit.components.map((c) => {
          const o = { id: c.id, type: c.type, x: c.x, y: c.y, rot: c.rot };
          if (c.name) o.name = c.name;
          for (const p of types[c.type].params) if (c[p.key] !== undefined) o[p.key] = c[p.key];
          if (c.eq) o.eq = c.eq;
          if (c.type === 'switch') o.closed = !!c.closed;
          return o;
        }),
        wires: this.circuit.wires.map((w) => ({ id: w.id, x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2 })),
      });
    }

    /** Replace the circuit. `undoable` pushes the old circuit onto the undo stack. */
    loadCircuit(data, { undoable = false, keepHistory = false } = {}) {
      const snap = this.serialize();
      const used = new Set();
      let maxId = 0;
      const takeId = (id, prefix) => {
        id = id == null ? '' : String(id);
        if (!id || used.has(id)) id = null;
        if (id) {
          used.add(id);
          const n = parseInt(id.replace(/^\D+/, ''), 10);
          if (n > maxId) maxId = n;
        }
        return id;
      };
      const comps = [];
      for (const c of (data && data.components) || []) {
        if (!types[c.type]) continue;
        const def = types[c.type];
        const comp = {
          id: takeId(c.id), type: c.type,
          x: Math.round(+c.x || 0), y: Math.round(+c.y || 0),
          rot: ((Math.round(+c.rot || 0) % 4) + 4) % 4,
          name: c.name ? String(c.name) : '',
          ...(typeof c.eq === 'string' ? { eq: c.eq } : {}),
          ...(c.type === 'switch' ? { closed: !!c.closed } : {}),
        };
        for (const p of def.params) {
          const raw = c[p.key];
          if (p.options) { // choice parameter (e.g. VAC waveform)
            comp[p.key] = p.options.some((o) => o.value === raw) ? raw : p.default;
            continue;
          }
          const v = typeof raw === 'number' ? raw : raw == null ? NaN : CS.units.parseSI(raw);
          comp[p.key] = isFinite(v) ? v : p.default;
        }
        comps.push(comp);
      }
      const wires = [];
      for (const w of (data && data.wires) || []) {
        const wire = { id: takeId(w.id), x1: Math.round(+w.x1 || 0), y1: Math.round(+w.y1 || 0), x2: Math.round(+w.x2 || 0), y2: Math.round(+w.y2 || 0) };
        if (wire.x1 === wire.x2 && wire.y1 === wire.y2) continue;
        wires.push(wire);
      }
      this.nextId = maxId + 1;
      for (const c of comps) if (!c.id) c.id = this.newId('c');
      for (const w of wires) if (!w.id) w.id = this.newId('w');
      this.circuit = { components: comps, wires };
      for (const c of comps) {
        const d = types[c.type];
        if (!c.name && (!d.noValue || d.isLabel)) c.name = this.uniqueName(d.prefix);
      }
      this.selection.clear();
      this.wireDraw = null;
      this.drag = null;
      if (undoable) this.pushUndo(snap);
      else if (!keepHistory) { this.undoStack = []; this.redoStack = []; }
      this.changed();
      this.emitSelect();
    }

    pushUndo(snap) {
      this.undoStack.push(snap);
      if (this.undoStack.length > 200) this.undoStack.shift();
      this.redoStack = [];
    }

    /** Run a mutation as one undoable step. */
    mutate(fn) {
      const snap = this.serialize();
      const r = fn();
      this.pushUndo(snap);
      this.changed();
      return r;
    }

    changed() {
      this.rebuildNetlist();
      if (this.cb.onChange) this.cb.onChange();
    }

    rebuildNetlist() {
      this.netlist = NL.build(this.circuit);
      this.dirty = true;
    }

    undo() {
      if (!this.undoStack.length) return;
      this.redoStack.push(this.serialize());
      const redo = this.redoStack;
      this.loadCircuit(JSON.parse(this.undoStack.pop()), { keepHistory: true });
      this.redoStack = redo;
    }

    redo() {
      if (!this.redoStack.length) return;
      this.undoStack.push(this.serialize());
      const redo = this.redoStack;
      this.loadCircuit(JSON.parse(redo.pop()), { keepHistory: true });
      this.redoStack = redo;
    }

    getComp(id) { return this.circuit.components.find((c) => c.id === id); }

    updateComponent(id, props) {
      const c = this.getComp(id);
      if (!c) return;
      this.mutate(() => Object.assign(c, props));
    }

    getSelected() {
      return {
        comps: this.circuit.components.filter((c) => this.selection.has(c.id)),
        wires: this.circuit.wires.filter((w) => this.selection.has(w.id)),
      };
    }

    select(ids) {
      this.selection = new Set(ids);
      this.emitSelect();
      this.dirty = true;
    }

    emitSelect() {
      this.dirty = true;
      if (this.cb.onSelect) this.cb.onSelect();
    }

    clear() {
      this.mutate(() => { this.circuit.components = []; this.circuit.wires = []; });
      this.selection.clear();
      this.emitSelect();
    }

    /** Turn wires that became diagonal (after a move/rotate) back into an L-shaped pair. */
    elbowize(entries) {
      for (const { w, end, horiz } of entries) {
        if (w.x1 === w.x2 || w.y1 === w.y2) continue;
        const F = end === 1 ? { x: w.x2, y: w.y2 } : { x: w.x1, y: w.y1 };
        const M = end === 1 ? { x: w.x1, y: w.y1 } : { x: w.x2, y: w.y2 };
        const corner = horiz ? { x: M.x, y: F.y } : { x: F.x, y: M.y };
        w.x1 = F.x; w.y1 = F.y; w.x2 = corner.x; w.y2 = corner.y;
        this.circuit.wires.push({ id: this.newId('w'), x1: corner.x, y1: corner.y, x2: M.x, y2: M.y });
      }
    }

    cleanupWires() {
      const seen = new Set();
      this.circuit.wires = this.circuit.wires.filter((w) => {
        if (w.x1 === w.x2 && w.y1 === w.y2) return false;
        const k1 = `${w.x1},${w.y1},${w.x2},${w.y2}`, k2 = `${w.x2},${w.y2},${w.x1},${w.y1}`;
        if (seen.has(k1) || seen.has(k2)) return false;
        seen.add(k1);
        return true;
      });
    }

    // ------------------------------------------------------------------ results
    setResults(r) { this.results = r; this.dirty = true; }

    /**
     * Equivalent-circuit view: { mode: 'circuit'|'dc'|'ac', netlist, infos: Map(compId → info),
     * acOpen: Set(compId) }. In 'dc'/'ac' every part is drawn as its equivalent.
     */
    setEquivalent(eq) { this.eq = eq; this.dirty = true; }
    eqMode() { return this.eq && this.eq.mode !== 'circuit' ? this.eq.mode : null; }
    eqInfo(c) {
      const e = this.eq;
      if (!e || e.netlist !== this.netlist || !e.infos) return null;
      return e.infos.get(c.id) || null;
    }
    eqExtra(c) {
      const e = this.eq;
      return { acOpen: !!(e && e.netlist === this.netlist && e.acOpen && e.acOpen.has(c.id)) };
    }
    resultsValid() { return !!(this.results && this.results.netlist === this.netlist); }
    setHighlight(h) { this.highlight = h; this.dirty = true; }

    voltColor(v, alpha = 1) {
      const vmax = (this.results && this.results.vmax) || 1;
      const t = clamp(v / vmax, -1, 1);
      const p = this.pal;
      const c = t >= 0 ? mixRgb(p.neutral, p.pos, t) : mixRgb(p.neutral, p.neg, -t);
      return rgba(c, alpha);
    }

    // ------------------------------------------------------------------ tools
    setTool(tool) {
      this.wireDraw = null;
      // A drag left over from before (e.g. a lost mouse-up) would hide the placement outline.
      if (this.drag && this.drag.kind !== 'pan') this.drag = null;
      this.tool = tool;
      if (types[tool]) this.placeRot = types[tool].defaultRot || 0;
      this.updateCursor();
      this.dirty = true;
      if (this.cb.onToolChange) this.cb.onToolChange(tool);
    }

    updateCursor() {
      let c = 'default';
      if (this.drag && this.drag.kind === 'pan') c = 'grabbing';
      else if (this.spaceDown) c = 'grab';
      else if (this.tool !== 'select' || this.wireDraw) c = 'crosshair';
      else if (this.drag && (this.drag.kind === 'move' || this.drag.kind === 'junction')) c = 'move';
      else if (this.hover) c = this.hover.kind === 'terminal' ? 'crosshair' : this.hover.kind === 'wireEnd' ? 'move' : 'pointer';
      this.canvas.style.cursor = c;
    }

    originFor(type, rot, gx, gy) {
      const [cx, cy] = types[type].center;
      const [rx, ry] = Comp.rotatePt(cx, cy, rot);
      return [gx - rx, gy - ry];
    }

    placeComponent(g) {
      const def = types[this.tool];
      const [x, y] = this.originFor(this.tool, this.placeRot, g.x, g.y);
      const named = !def.noValue || def.isLabel;
      const comp = { id: this.newId('c'), type: this.tool, x, y, rot: this.placeRot, name: named ? this.uniqueName(def.prefix) : '' };
      for (const p of def.params) comp[p.key] = p.default;
      this.mutate(() => this.circuit.components.push(comp));
      this.selection = new Set([comp.id]);
      this.emitSelect();
      if (this.cb.onPlaced) this.cb.onPlaced(comp);
    }

    rotateSelection() {
      if (types[this.tool]) {
        this.placeRot = (this.placeRot + 1) % 4;
        this.dirty = true;
        return;
      }
      const comps = this.getSelected().comps;
      if (!comps.length) return;
      this.mutate(() => {
        for (const c of comps) {
          const def = types[c.type];
          const oldT = Comp.terminalPositions(c);
          const [cx, cy] = Comp.localToWorld(c, def.center[0], def.center[1]);
          c.rot = (c.rot + 1) % 4;
          const [rx, ry] = Comp.rotatePt(def.center[0], def.center[1], c.rot);
          c.x = cx - rx;
          c.y = cy - ry;
          const newT = Comp.terminalPositions(c);
          // Keep attached wires connected (then square them up with an elbow).
          const moved = [];
          for (const w of this.circuit.wires) {
            if (this.selection.has(w.id)) continue;
            const horiz = isHoriz(w);
            oldT.forEach(([ox, oy], i) => {
              if (w.x1 === ox && w.y1 === oy) { w.x1 = newT[i][0]; w.y1 = newT[i][1]; moved.push({ w, end: 1, horiz }); }
              else if (w.x2 === ox && w.y2 === oy) { w.x2 = newT[i][0]; w.y2 = newT[i][1]; moved.push({ w, end: 2, horiz }); }
            });
          }
          this.elbowize(moved);
        }
        this.cleanupWires();
      });
    }

    /** Flip a switch open/closed (undoable). */
    toggleSwitch(id) {
      const c = this.getComp(id);
      if (!c || c.type !== 'switch') return;
      this.mutate(() => { c.closed = !c.closed; });
    }

    deleteSelection() {
      if (!this.selection.size) return;
      this.mutate(() => {
        this.circuit.components = this.circuit.components.filter((c) => !this.selection.has(c.id));
        this.circuit.wires = this.circuit.wires.filter((w) => !this.selection.has(w.id));
      });
      this.selection.clear();
      this.emitSelect();
    }

    fitView() {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      const add = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
      for (const c of this.circuit.components) {
        const hb = Comp.hitBoxOf(c);
        for (const [lx, ly] of [[hb.x0, hb.y0], [hb.x1, hb.y0], [hb.x0, hb.y1], [hb.x1, hb.y1]]) add(...Comp.localToWorld(c, lx, ly));
      }
      for (const w of this.circuit.wires) { add(w.x1, w.y1); add(w.x2, w.y2); }
      if (!isFinite(x0)) {
        this.view.scale = DEFAULT_SCALE;
        this.view.ox = this.cssW / 2;
        this.view.oy = this.cssH / 2;
      } else {
        const pad = 3;
        const w = x1 - x0 + 2 * pad, h = y1 - y0 + 2 * pad;
        this.view.scale = clamp(Math.min(this.cssW / w, this.cssH / h), MIN_SCALE, 44);
        this.view.ox = this.cssW / 2 - ((x0 + x1) / 2) * this.view.scale;
        this.view.oy = this.cssH / 2 - ((y0 + y1) / 2) * this.view.scale;
      }
      this.dirty = true;
    }

    zoomBy(f, sx = this.cssW / 2, sy = this.cssH / 2) {
      const s0 = this.view.scale;
      const s1 = clamp(s0 * f, MIN_SCALE, MAX_SCALE);
      const wx = (sx - this.view.ox) / s0, wy = (sy - this.view.oy) / s0;
      this.view.scale = s1;
      this.view.ox = sx - wx * s1;
      this.view.oy = sy - wy * s1;
      this.dirty = true;
    }

    // ------------------------------------------------------------------ hit testing
    hitTest(wx, wy) {
      const tol = Math.max(0.28, 7 / this.view.scale);
      const comps = this.circuit.components;
      for (let i = comps.length - 1; i >= 0; i--) {
        const c = comps[i];
        const ts = Comp.terminalPositions(c);
        for (let t = 0; t < ts.length; t++) {
          if (Math.hypot(wx - ts[t][0], wy - ts[t][1]) < tol) return { kind: 'terminal', comp: c, index: t, x: ts[t][0], y: ts[t][1] };
        }
      }
      for (let i = comps.length - 1; i >= 0; i--) {
        const c = comps[i];
        const [lx, ly] = Comp.worldToLocal(c, wx, wy);
        const hb = Comp.hitBoxOf(c);
        if (lx >= hb.x0 && lx <= hb.x1 && ly >= hb.y0 && ly <= hb.y1) return { kind: 'comp', comp: c };
      }
      for (const w of this.circuit.wires) {
        for (const end of [1, 2]) {
          const x = w['x' + end], y = w['y' + end];
          if (Math.hypot(wx - x, wy - y) < tol) return { kind: 'wireEnd', wire: w, end, x, y };
        }
      }
      const segs = this.netlist.segs;
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        if (distToSeg(wx, wy, s.x1, s.y1, s.x2, s.y2) < tol) {
          return { kind: 'wire', wire: this.circuit.wires.find((w) => w.id === s.wireId), seg: i, node: s.node };
        }
      }
      return null;
    }

    isConnectionPoint(x, y) {
      const p = this.netlist.points.get(ptKey(x, y));
      if (p && p.degree > 0) return true;
      return this.circuit.wires.some((w) => NL.onSegmentInterior(x, y, w.x1, w.y1, w.x2, w.y2));
    }

    // ------------------------------------------------------------------ wires
    wirePath(s, e, dir) {
      if (s.x === e.x || s.y === e.y) return [[s, e]];
      const corner = dir === 'v' ? { x: s.x, y: e.y } : { x: e.x, y: s.y };
      return [[s, corner], [corner, e]];
    }

    commitWirePath(s, e, dir) {
      const segs = this.wirePath(s, e, dir).filter(([a, b]) => a.x !== b.x || a.y !== b.y);
      if (!segs.length) return;
      this.mutate(() => {
        for (const [a, b] of segs) this.circuit.wires.push({ id: this.newId('w'), x1: a.x, y1: a.y, x2: b.x, y2: b.y });
        this.cleanupWires();
      });
    }

    startWire(g) {
      this.wireDraw = { start: { x: g.x, y: g.y }, cur: { x: g.x, y: g.y }, dir: null, mode: 'pending' };
      this.dirty = true;
    }

    wireChainClick(g) {
      const wd = this.wireDraw;
      if (g.x === wd.start.x && g.y === wd.start.y) { this.wireDraw = null; this.dirty = true; return; }
      const endHere = this.isConnectionPoint(g.x, g.y);
      this.commitWirePath(wd.start, g, wd.dir);
      if (endHere) this.wireDraw = null;
      else { wd.start = { ...g }; wd.cur = { ...g }; wd.dir = null; }
      this.dirty = true;
    }

    // ------------------------------------------------------------------ events
    bindEvents() {
      const cv = this.canvas;
      cv.tabIndex = 0;
      cv.addEventListener('pointerdown', (e) => this.onPointerDown(e));
      cv.addEventListener('pointermove', (e) => this.onPointerMove(e));
      cv.addEventListener('pointerup', (e) => this.onPointerUp(e));
      cv.addEventListener('pointercancel', () => { this.drag = null; this.dirty = true; });
      cv.addEventListener('pointerleave', () => {
        this.mouse.inside = false;
        if (!this.drag) { this.hover = null; if (this.cb.onHover) this.cb.onHover(null); }
        this.dirty = true;
      });
      cv.addEventListener('pointerenter', () => { this.mouse.inside = true; });
      cv.addEventListener('wheel', (e) => {
        e.preventDefault();
        const r = cv.getBoundingClientRect();
        if (e.ctrlKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX) * 0.5) {
          this.zoomBy(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - r.left, e.clientY - r.top);
        }
      }, { passive: false });
      cv.addEventListener('dblclick', (e) => this.onDoubleClick(e));
      cv.addEventListener('contextmenu', (e) => e.preventDefault());
      window.addEventListener('keydown', (e) => this.onKeyDown(e));
      // Track the pointer at window level too, so the placement outline follows the mouse even
      // if the canvas itself misses move events (overlays, pointer capture, browser quirks).
      window.addEventListener('pointermove', (e) => this.trackPointer(e), { passive: true });
      window.addEventListener('keyup', (e) => {
        if (e.key === ' ') { this.spaceDown = false; this.updateCursor(); }
      });
    }

    trackPointer(e) {
      const r = this.canvas.getBoundingClientRect();
      const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (!inside) {
        if (this.mouse.inside && !this.drag) { this.mouse.inside = false; this.dirty = true; }
        return;
      }
      // over the canvas: keep the outline position current
      this.updateMouse(e);
      if (types[this.tool] || this.tool === 'wire' || this.wireDraw) this.dirty = true;
    }

    updateMouse(e) {
      const r = this.canvas.getBoundingClientRect();
      const sx = e.clientX - r.left, sy = e.clientY - r.top;
      const m = this.mouse;
      m.sx = sx; m.sy = sy;
      m.wx = (sx - this.view.ox) / this.view.scale;
      m.wy = (sy - this.view.oy) / this.view.scale;
      m.inside = true;
      return m;
    }

    onPointerDown(e) {
      // We manage focus ourselves; stopping the default keeps an inline editor opened by this
      // click (e.g. naming a new label) from losing focus straight away.
      e.preventDefault();
      this.canvas.focus({ preventScroll: true });
      const m = this.updateMouse(e);
      const g = { x: Math.round(m.wx), y: Math.round(m.wy) };
      if (e.button === 2 && this.wireDraw) { this.wireDraw = null; this.dirty = true; return; }
      if (e.button === 1 || e.button === 2 || this.spaceDown) {
        this.drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, ox: this.view.ox, oy: this.view.oy };
        this.canvas.setPointerCapture(e.pointerId);
        this.updateCursor();
        return;
      }
      if (e.button !== 0) return;
      this.canvas.setPointerCapture(e.pointerId);

      if (this.wireDraw && this.wireDraw.mode === 'chain') { this.wireChainClick(g); return; }
      if (this.tool === 'wire') { this.startWire(g); return; }
      if (types[this.tool]) { this.placeComponent(g); return; }

      const hit = this.hitTest(m.wx, m.wy);
      if (hit && hit.kind === 'terminal') { this.startWire({ x: hit.x, y: hit.y }); return; }
      if (hit && hit.kind === 'wireEnd') {
        const ends = [];
        for (const w of this.circuit.wires) {
          if (w.x1 === hit.x && w.y1 === hit.y) ends.push({ w, end: 1 });
          if (w.x2 === hit.x && w.y2 === hit.y) ends.push({ w, end: 2 });
        }
        this.drag = { kind: 'junction', ends, x0: hit.x, y0: hit.y, snap: this.serialize(), moved: false };
        this.select([hit.wire.id]);
        return;
      }
      if (hit && (hit.kind === 'comp' || hit.kind === 'wire')) {
        const id = hit.comp ? hit.comp.id : hit.wire.id;
        if (e.shiftKey) {
          const s = new Set(this.selection);
          if (s.has(id)) s.delete(id); else s.add(id);
          this.select(s);
        } else if (!this.selection.has(id)) {
          this.select([id]);
        }
        this.startMove(m.wx, m.wy);
        if (hit.comp && hit.comp.type === 'switch' && !e.shiftKey) this.drag.toggle = hit.comp.id;
        return;
      }
      if (!e.shiftKey && this.selection.size) this.select([]);
      this.drag = { kind: 'marquee', x0: m.wx, y0: m.wy, x1: m.wx, y1: m.wy, base: new Set(this.selection) };
    }

    startMove(wx, wy) {
      const comps = this.getSelected().comps.map((c) => ({ c, x: c.x, y: c.y }));
      const wires = this.getSelected().wires.map((w) => ({ w, x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2 }));
      const moving = new Set();
      for (const { c } of comps) for (const [x, y] of Comp.terminalPositions(c)) moving.add(ptKey(x, y));
      for (const { w } of wires) { moving.add(ptKey(w.x1, w.y1)); moving.add(ptKey(w.x2, w.y2)); }
      const ends = [];
      for (const w of this.circuit.wires) {
        if (this.selection.has(w.id)) continue;
        for (const end of [1, 2]) {
          const x = w['x' + end], y = w['y' + end];
          if (moving.has(ptKey(x, y))) ends.push({ w, end, x, y, horiz: isHoriz(w) });
        }
      }
      this.drag = { kind: 'move', x0: wx, y0: wy, comps, wires, ends, snap: this.serialize(), dx: 0, dy: 0 };
    }

    onPointerMove(e) {
      const m = this.updateMouse(e);
      const g = { x: Math.round(m.wx), y: Math.round(m.wy) };
      const d = this.drag;
      if (d && d.kind === 'pan') {
        this.view.ox = d.ox + (e.clientX - d.sx);
        this.view.oy = d.oy + (e.clientY - d.sy);
        this.dirty = true;
        return;
      }
      if (this.wireDraw) {
        const wd = this.wireDraw;
        wd.cur = g;
        if (g.x === wd.start.x && g.y === wd.start.y) wd.dir = null;
        else if (!wd.dir) wd.dir = Math.abs(g.x - wd.start.x) >= Math.abs(g.y - wd.start.y) ? 'h' : 'v';
        this.dirty = true;
      }
      if (d && d.kind === 'move') {
        const dx = Math.round(m.wx - d.x0), dy = Math.round(m.wy - d.y0);
        if (dx !== d.dx || dy !== d.dy) {
          d.dx = dx; d.dy = dy;
          for (const o of d.comps) { o.c.x = o.x + dx; o.c.y = o.y + dy; }
          for (const o of d.wires) { o.w.x1 = o.x1 + dx; o.w.y1 = o.y1 + dy; o.w.x2 = o.x2 + dx; o.w.y2 = o.y2 + dy; }
          for (const o of d.ends) { o.w['x' + o.end] = o.x + dx; o.w['y' + o.end] = o.y + dy; }
          this.rebuildNetlist();
        }
      } else if (d && d.kind === 'junction') {
        for (const o of d.ends) { o.w['x' + o.end] = g.x; o.w['y' + o.end] = g.y; }
        d.moved = g.x !== d.x0 || g.y !== d.y0;
        this.rebuildNetlist();
      } else if (d && d.kind === 'marquee') {
        d.x1 = m.wx; d.y1 = m.wy;
        this.dirty = true;
      }
      if (!d) {
        const hit = this.tool === 'select' || this.tool === 'wire' ? this.hitTest(m.wx, m.wy) : null;
        const same = JSON.stringify(this.hoverKey(hit)) === JSON.stringify(this.hoverKey(this.hover));
        this.hover = hit;
        if (!same) this.dirty = true;
        if (this.cb.onHover) this.cb.onHover(hit, m.sx, m.sy);
      }
      if (types[this.tool] || this.tool === 'wire') this.dirty = true;
      this.updateCursor();
    }

    hoverKey(h) {
      if (!h) return null;
      return [h.kind, h.comp && h.comp.id, h.wire && h.wire.id, h.index, h.end, h.seg];
    }

    onPointerUp(e) {
      const d = this.drag;
      this.drag = null;
      if (this.wireDraw && this.wireDraw.mode === 'pending') {
        const wd = this.wireDraw;
        if (wd.cur.x !== wd.start.x || wd.cur.y !== wd.start.y) {
          this.commitWirePath(wd.start, wd.cur, wd.dir);
          this.wireDraw = null;
        } else {
          wd.mode = 'chain';
        }
      }
      if (d && d.kind === 'move') {
        if (d.dx || d.dy) { this.pushUndo(d.snap); this.elbowize(d.ends); this.cleanupWires(); this.changed(); }
        else if (d.toggle) this.toggleSwitch(d.toggle);
      } else if (d && d.kind === 'junction') {
        if (d.moved) { this.pushUndo(d.snap); this.cleanupWires(); this.changed(); }
        else this.rebuildNetlist();
      } else if (d && d.kind === 'marquee') {
        const x0 = Math.min(d.x0, d.x1), x1 = Math.max(d.x0, d.x1), y0 = Math.min(d.y0, d.y1), y1 = Math.max(d.y0, d.y1);
        const inside = (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
        const s = new Set(d.base);
        if (x1 - x0 > 0.2 || y1 - y0 > 0.2) {
          for (const c of this.circuit.components) {
            const def = types[c.type];
            if (inside(...Comp.localToWorld(c, def.center[0], def.center[1]))) s.add(c.id);
          }
          for (const w of this.circuit.wires) if (inside(w.x1, w.y1) && inside(w.x2, w.y2)) s.add(w.id);
        }
        this.select(s);
      }
      this.dirty = true;
      this.updateCursor();
    }

    onDoubleClick(e) {
      if (this.wireDraw) { this.wireDraw = null; this.dirty = true; return; }
      const m = this.updateMouse(e);
      const hit = this.hitTest(m.wx, m.wy);
      if (hit && hit.comp && (!types[hit.comp.type].noValue || types[hit.comp.type].isLabel) && this.cb.onEditValue) {
        this.select([hit.comp.id]);
        this.cb.onEditValue(hit.comp);
      }
    }

    onKeyDown(e) {
      const tag = (e.target && e.target.tagName) || '';
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(tag)) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); return; }
      if (mod && k === 'y') { e.preventDefault(); this.redo(); return; }
      if (mod && k === 'a') {
        e.preventDefault();
        this.select([...this.circuit.components.map((c) => c.id), ...this.circuit.wires.map((w) => w.id)]);
        return;
      }
      if (mod && k === 'r') { e.preventDefault(); this.rotateSelection(); return; }
      if (mod || e.altKey) return;

      // Typing a number with one part selected edits its value in place.
      if (/^[0-9.\-]$/.test(e.key) && !this.wireDraw && this.cb.onTypeValue) {
        const { comps, wires } = this.getSelected();
        const def = comps.length === 1 && types[comps[0].type];
        if (def && !wires.length && (def.params.length || def.isLabel)) {
          e.preventDefault();
          if (this.tool !== 'select') this.setTool('select');
          this.cb.onTypeValue(comps[0], e.key);
          return;
        }
      }

      switch (k) {
        case 'escape':
          this.setKeyBuffer('');
          if (this.wireDraw) this.wireDraw = null;
          else if (this.tool !== 'select') this.setTool('select');
          else if (this.selection.size) this.select([]);
          this.dirty = true;
          return;
        case 'delete': case 'backspace':
          e.preventDefault(); this.deleteSelection(); return;
        case '=': case '+': this.zoomBy(1.2); return;
        case '-': this.zoomBy(1 / 1.2); return;
        case ' ':
          e.preventDefault();
          if (!this.spaceDown) { this.spaceDown = true; this.updateCursor(); }
          return;
        default:
          if (/^[a-z]$/.test(k) && this.handleShortcutKey(k)) e.preventDefault();
      }
    }

    /**
     * Keyboard shortcuts can be several letters long ("npn", "vdc"). Letters accumulate in a
     * short buffer; when it spells a shortcut the tool is picked. Stray letters are dropped
     * from the front, and the buffer clears after a pause.
     */
    shortcutMap() {
      const map = { s: () => this.setTool('select'), w: () => this.setTool('wire'), f: () => this.fitView() };
      for (const [type, def] of Object.entries(types)) if (def.shortcut) map[def.shortcut] = () => this.setTool(type);
      return map;
    }

    handleShortcutKey(k) {
      const now = performance.now();
      let buf = (now - (this.keyBufTime || 0) < 1500 ? this.keyBuf || '' : '') + k;
      this.keyBufTime = now;
      const map = this.shortcutMap();
      const keys = Object.keys(map);
      while (buf && !keys.some((s) => s.startsWith(buf))) buf = buf.slice(1);
      if (buf && map[buf]) {
        map[buf]();
        // "c" picks the capacitor straight away, but keep listening in case "ccvs" is being typed.
        const longer = keys.some((s) => s !== buf && s.startsWith(buf));
        this.setKeyBuffer(longer ? buf : '');
        return true;
      }
      this.setKeyBuffer(buf);
      return !!buf;
    }

    setKeyBuffer(buf) {
      this.keyBuf = buf;
      if (this.cb.onKeyBuffer) this.cb.onKeyBuffer(buf);
    }

    // ------------------------------------------------------------------ rendering
    loop() {
      // Schedule the next frame first, so one bad frame can never stop all future redraws.
      requestAnimationFrame(() => this.loop());
      if (!this.dirty) return;
      try {
        this.render();
      } catch (err) {
        this.dirty = false;
        if (!this.renderErrorShown) { this.renderErrorShown = true; console.error('Render error:', err); }
      }
    }

    /** Screen position (CSS px, relative to the canvas) of a part's center. */
    screenPosOf(comp) {
      const def = types[comp.type];
      const [x, y] = Comp.localToWorld(comp, def.center[0], def.center[1]);
      return [this.sx(x), this.sy(y)];
    }

    sx(wx) { return this.view.ox + wx * this.view.scale; }
    sy(wy) { return this.view.oy + wy * this.view.scale; }

    hoverNode() {
      if (this.highlight && this.highlight.node != null) return this.highlight.node;
      if (this.hover && this.hover.kind === 'wire') return this.hover.node;
      return null;
    }

    render(dt) {
      this.dirty = false;
      const ctx = this.ctx, dpr = this.dpr, pal = this.pal;
      const { scale, ox, oy } = this.view;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = pal.bg;
      ctx.fillRect(0, 0, this.cssW, this.cssH);
      this.drawGrid();

      const eqMode = this.eqMode();
      const R = this.resultsValid() && eqMode !== 'ac' ? this.results : null;
      const nl = this.netlist;
      const px = 1 / scale;
      ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * ox, dpr * oy);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // --- underlays: selection + highlighted node
      const hiNode = this.hoverNode();
      for (const s of nl.segs) {
        const sel = this.selection.has(s.wireId);
        const hi = hiNode !== null && s.node === hiNode;
        if (!sel && !hi) continue;
        ctx.strokeStyle = rgba(pal.selRgb, sel ? 0.35 : 0.22);
        ctx.lineWidth = (sel ? 9 : 8) * px;
        ctx.beginPath(); ctx.moveTo(s.x1, s.y1); ctx.lineTo(s.x2, s.y2); ctx.stroke();
      }

      // --- wires
      ctx.lineWidth = 2.5 * px;
      for (const s of nl.segs) {
        ctx.strokeStyle = R && this.display.voltages ? this.voltColor(R.v[s.node]) : pal.wire;
        ctx.beginPath(); ctx.moveTo(s.x1, s.y1); ctx.lineTo(s.x2, s.y2); ctx.stroke();
      }

      // --- components
      const hoverComp = this.hover && this.hover.comp ? this.hover.comp.id : null;
      const hiComp = this.highlight && this.highlight.compId;
      for (const c of this.circuit.components) {
        const def = types[c.type];
        ctx.save();
        ctx.translate(c.x, c.y);
        ctx.rotate((c.rot * Math.PI) / 2);
        const hb = Comp.hitBoxOf(c);
        const sel = this.selection.has(c.id);
        if (sel || c.id === hoverComp || c.id === hiComp) {
          roundRectPath(ctx, hb.x0, hb.y0, hb.x1 - hb.x0, hb.y1 - hb.y0, 0.25);
          ctx.fillStyle = rgba(pal.selRgb, sel ? 0.14 : 0.08);
          ctx.fill();
          if (sel) { ctx.strokeStyle = rgba(pal.selRgb, 0.9); ctx.lineWidth = 1.25 * px; ctx.stroke(); }
        }
        let stroke = pal.comp;
        if (R && this.display.voltages) {
          const el = R.netlist.elementByCompId.get(c.id);
          if (el && el.nodes.length === 2) {
            const g = ctx.createLinearGradient(0, 0, 4, 0);
            const c0 = this.voltColor(R.v[el.nodes[0]]), c1 = this.voltColor(R.v[el.nodes[1]]);
            g.addColorStop(0, c0); g.addColorStop(0.3, c0); g.addColorStop(0.7, c1); g.addColorStop(1, c1);
            stroke = g;
          } else if (c.type === 'ground') {
            stroke = this.voltColor(0);
          } else if (c.type === 'label') {
            const [tx, ty] = Comp.terminalPositions(c)[0];
            const node = R.netlist.pointNode.get(ptKey(tx, ty));
            if (node !== undefined) stroke = this.voltColor(R.v[node]);
          }
        }
        ctx.strokeStyle = stroke;
        ctx.fillStyle = stroke;
        ctx.lineWidth = 2.5 * px;
        // Parts can show their DC state (e.g. an LED lighting up when forward biased).
        const elR = R && def.drawState ? R.netlist.elementByCompId.get(c.id) : null;
        if (!(eqMode && CS.equiv.draw(ctx, c, eqMode, this.eqInfo(c), this.eqExtra(c)))) {
          def.draw(ctx, c, elR ? def.drawState(elR, R) : null);
        }
        ctx.restore();
      }

      // --- junction dots and unconnected terminals
      for (const p of nl.points.values()) {
        if (p.degree >= 3) {
          ctx.fillStyle = R && this.display.voltages ? this.voltColor(R.v[p.node]) : pal.wire;
          ctx.beginPath(); ctx.arc(p.x, p.y, 0.17, 0, Math.PI * 2); ctx.fill();
        } else if (p.degree === 1 && p.terms.length === 1) {
          ctx.strokeStyle = pal.open;
          ctx.lineWidth = 1.5 * px;
          ctx.beginPath(); ctx.arc(p.x, p.y, 0.16, 0, Math.PI * 2); ctx.stroke();
        }
      }

      // --- hover affordances
      const h = this.hover;
      if (!this.drag && h && (h.kind === 'terminal' || h.kind === 'wireEnd')) {
        ctx.strokeStyle = pal.sel;
        ctx.lineWidth = 2 * px;
        ctx.beginPath(); ctx.arc(h.x, h.y, 0.3, 0, Math.PI * 2); ctx.stroke();
      }
      if (this.mouse.inside && (this.tool === 'wire' || this.wireDraw) && !(this.drag && this.drag.kind === 'pan')) {
        const gx = Math.round(this.mouse.wx), gy = Math.round(this.mouse.wy);
        ctx.strokeStyle = pal.sel;
        ctx.lineWidth = 1.5 * px;
        ctx.beginPath(); ctx.arc(gx, gy, 0.22, 0, Math.PI * 2); ctx.stroke();
      }

      // --- wire preview
      if (this.wireDraw) {
        const wd = this.wireDraw;
        ctx.strokeStyle = pal.sel;
        ctx.lineWidth = 2.5 * px;
        ctx.setLineDash([0.3, 0.25]);
        for (const [a, b] of this.wirePath(wd.start, wd.cur, wd.dir)) {
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        }
        ctx.setLineDash([]);
        ctx.fillStyle = pal.sel;
        ctx.beginPath(); ctx.arc(wd.start.x, wd.start.y, 0.15, 0, Math.PI * 2); ctx.fill();
      }

      // --- ghost of the component being placed
      if (types[this.tool] && this.mouse.inside && !this.drag) {
        const gx = Math.round(this.mouse.wx), gy = Math.round(this.mouse.wy);
        const [x, y] = this.originFor(this.tool, this.placeRot, gx, gy);
        const ghost = { type: this.tool, x, y, rot: this.placeRot };
        ctx.save();
        ctx.globalAlpha = 0.55;
        ctx.translate(x, y);
        ctx.rotate((this.placeRot * Math.PI) / 2);
        ctx.strokeStyle = pal.sel; ctx.fillStyle = pal.sel;
        ctx.lineWidth = 2.5 * px;
        types[this.tool].draw(ctx, ghost);
        ctx.restore();
        ctx.fillStyle = pal.sel;
        for (const [tx, ty] of Comp.terminalPositions(ghost)) {
          ctx.beginPath(); ctx.arc(tx, ty, 0.12, 0, Math.PI * 2); ctx.fill();
        }
      }

      // --- screen-space overlays
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.drawLabels(R);
      const d = this.drag;
      if (d && d.kind === 'marquee') {
        const x = this.sx(Math.min(d.x0, d.x1)), y = this.sy(Math.min(d.y0, d.y1));
        const w = Math.abs(d.x1 - d.x0) * scale, hh = Math.abs(d.y1 - d.y0) * scale;
        ctx.fillStyle = rgba(pal.selRgb, 0.08);
        ctx.strokeStyle = rgba(pal.selRgb, 0.7);
        ctx.lineWidth = 1;
        ctx.fillRect(x, y, w, hh);
        ctx.strokeRect(x + 0.5, y + 0.5, w, hh);
      }
    }

    drawGrid() {
      const { scale, ox, oy } = this.view;
      if (scale < 7) return;
      const ctx = this.ctx;
      const x0 = Math.floor(-ox / scale), x1 = Math.ceil((this.cssW - ox) / scale);
      const y0 = Math.floor(-oy / scale), y1 = Math.ceil((this.cssH - oy) / scale);
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          const major = x % 5 === 0 && y % 5 === 0;
          const r = major ? 2 : 1.2;
          ctx.fillStyle = major ? this.pal.gridMajor : this.pal.grid;
          ctx.fillRect(ox + x * scale - r / 2, oy + y * scale - r / 2, r, r);
        }
      }
    }

    labelText(text, x, y, nx, ny, color) {
      const ctx = this.ctx;
      if (Math.abs(nx) > Math.abs(ny)) { ctx.textAlign = nx > 0 ? 'left' : 'right'; ctx.textBaseline = 'middle'; }
      else { ctx.textAlign = 'center'; ctx.textBaseline = ny > 0 ? 'top' : 'bottom'; }
      ctx.lineWidth = 3;
      ctx.strokeStyle = this.pal.bg;
      ctx.strokeText(text, x, y);
      ctx.fillStyle = color;
      ctx.fillText(text, x, y);
    }

    drawLabels(R) {
      const ctx = this.ctx, pal = this.pal, s = this.view.scale;
      const fs = Math.round(clamp(s * 0.46, 10, 14));
      ctx.font = `500 ${fs}px ${FONT}`;
      ctx.lineJoin = 'round';
      const showLabels = this.display.labels && s >= 12;
      const eqMode = this.eqMode();

      for (const c of this.circuit.components) {
        const def = types[c.type];
        if (def.noValue) continue;
        const [nx, ny] = Comp.rotatePt(0, 1, c.rot);
        if (eqMode) {
          // Equivalent-circuit view: what the part became, with its model values.
          const eqLabels = CS.equiv.labels(c, eqMode, this.eqInfo(c), this.eqExtra(c));
          if (eqLabels) {
            const flip = nx > 0.5 || ny < -0.5;
            for (const L of eqLabels) {
              let [lx, ly] = L.at, [dx, dy] = L.dir;
              if (def.terminals.length === 2 && flip) { ly = -ly; dy = -dy; } // keep 2-terminal labels right/above
              const [wx, wy] = Comp.localToWorld(c, lx, ly);
              const [ddx, ddy] = Comp.rotatePt(dx, dy, c.rot);
              this.labelText(L.text, this.sx(wx), this.sy(wy), ddx, ddy, L.kind === 'name' ? pal.text : pal.sel);
            }
            continue;
          }
        }
        const lay = def.labelLayout;
        if (lay) {
          // Parts with their own label layout (e.g. transistors: name/β plus Ic and Ib).
          if (showLabels) {
            const [lx, ly, dx, dy] = lay.name;
            const [wx, wy] = Comp.localToWorld(c, lx, ly);
            const [ddx, ddy] = Comp.rotatePt(dx, dy, c.rot);
            this.labelText(`${c.name}  ${def.summary(c)}`, this.sx(wx), this.sy(wy), ddx, ddy, pal.text);
          }
          for (const ex of lay.extras || []) { // fixed annotations (e.g. the controlling quantity)
            const [wx, wy] = Comp.localToWorld(c, ex.at[0], ex.at[1]);
            const [ddx, ddy] = Comp.rotatePt(ex.dir[0], ex.dir[1], c.rot);
            this.labelText(ex.text, this.sx(wx), this.sy(wy), ddx, ddy, pal.muted);
          }
          const el = R && this.display.currents && R.netlist.elementByCompId.get(c.id);
          if (el) {
            for (const spot of lay.currents) {
              const [wx, wy] = Comp.localToWorld(c, spot.at[0], spot.at[1]);
              const [ddx, ddy] = Comp.rotatePt(spot.dir[0], spot.dir[1], c.rot);
              const i = R.ti[el.index][spot.terminal];
              this.labelText(spot.prefix + formatSI(Math.abs(i), 'A', 3, 1e-12), this.sx(wx), this.sy(wy), ddx, ddy, pal.current);
            }
          }
          continue;
        }
        // Name/value goes right of vertical parts and above horizontal ones, whatever the
        // rotation; the current goes on the opposite side.
        const flip = nx > 0.5 || ny < -0.5;
        const sd = flip ? -1 : 1; // local-y sign of the current side
        const elS = R && def.stateText ? R.netlist.elementByCompId.get(c.id) : null;
        const stateTxt = elS ? def.stateText(elS, R) : '';
        if (showLabels || stateTxt) {
          const [wx, wy] = Comp.localToWorld(c, 2, -0.95 * sd);
          const txt = showLabels ? `${c.name}  ${def.summary(c)}${stateTxt ? '  · ' + stateTxt : ''}` : stateTxt;
          this.labelText(txt, this.sx(wx), this.sy(wy), -nx * sd, -ny * sd, pal.text);
        }
        if (R && this.display.currents) {
          const el = R.netlist.elementByCompId.get(c.id);
          if (!el) continue;
          const i = R.i[el.index];
          let [ax, ay] = Comp.localToWorld(c, 1.5, 0.95 * sd);
          let [bx, by] = Comp.localToWorld(c, 2.5, 0.95 * sd);
          if (Math.abs(i) > 1e-12 && Math.abs(i) > R.imax * 1e-6) {
            if (i < 0) { [ax, bx] = [bx, ax]; [ay, by] = [by, ay]; }
            this.drawArrow(this.sx(ax), this.sy(ay), this.sx(bx), this.sy(by), pal.current);
          }
          const [tx, ty] = Comp.localToWorld(c, 2, 1.3 * sd);
          this.labelText(formatSI(Math.abs(i), 'A', 3, 1e-12), this.sx(tx), this.sy(ty), nx * sd, ny * sd, pal.current);
        }
      }

      if (R && this.display.voltages) {
        ctx.font = `600 ${fs}px ${FONT}`;
        // Labelled nodes show their voltage at the end of every label tag instead of a pill.
        for (const c of this.circuit.components) {
          if (c.type !== 'label') continue;
          const [tx, ty] = Comp.terminalPositions(c)[0];
          const node = R.netlist.pointNode.get(ptKey(tx, ty));
          if (node === undefined) continue;
          const end = Comp.hitBoxOf(c).x1 + 0.15;
          const [wx, wy] = Comp.localToWorld(c, end, 0);
          const [dx, dy] = Comp.rotatePt(1, 0, c.rot);
          this.labelText(formatSI(R.v[node], 'V', 3, 1e-9), this.sx(wx), this.sy(wy), dx, dy, this.voltColor(R.v[node]));
        }
        for (const info of R.netlist.nodeInfo) {
          if (info.node === 0 || !info.point || info.label) continue;
          const v = R.v[info.node];
          const name = info.name;
          const val = formatSI(v, 'V', 3, 1e-9);
          const nameW = ctx.measureText(name + ' ').width;
          const w = nameW + ctx.measureText(val).width + 12, h = fs + 8;
          const x = this.sx(info.point.x) + 6, y = this.sy(info.point.y) - 6 - h;
          roundRectPath(ctx, x, y, w, h, h / 2);
          ctx.fillStyle = pal.pill;
          ctx.fill();
          ctx.strokeStyle = this.voltColor(v);
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = pal.muted;
          ctx.fillText(name, x + 6, y + h / 2 + 0.5);
          ctx.fillStyle = pal.text;
          ctx.fillText(val, x + 6 + nameW, y + h / 2 + 0.5);
        }
      }
    }

    drawArrow(x1, y1, x2, y2, color) {
      const ctx = this.ctx;
      const len = Math.hypot(x2 - x1, y2 - y1);
      if (len < 4) return;
      const ux = (x2 - x1) / len, uy = (y2 - y1) / len;
      const hs = 5;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2 - ux * hs, y2 - uy * hs); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - ux * hs * 1.6 - uy * hs, y2 - uy * hs * 1.6 + ux * hs);
      ctx.lineTo(x2 - ux * hs * 1.6 + uy * hs, y2 - uy * hs * 1.6 - ux * hs);
      ctx.closePath();
      ctx.fill();
    }
  }

  CS.Editor = Editor;
})(window.CS = window.CS || {});
