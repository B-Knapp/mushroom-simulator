// Draws the fungal network.
//
// Look: plain, smooth cream lines. Every line is a real cord in the
// simulation; thickness and brightness follow its thickness there.
//
// Shape: each cord is a curve that leaves its start node in the direction
// its parent cord arrived, and arrives at its end with a small fixed bend
// of its own. Everything that decides the curve is known the moment the
// cord starts growing, so a growing tip traces exactly the line it leaves
// behind: nothing shifts when it finishes.
//
// Cords are cached in a screen-sized image (redrawn when the camera moves
// or, at a limited rate, when the network changes). Growing tips are drawn
// live every frame.
//
// Smooth growth: every cord carries the sim time it started and finished
// growing. The view runs its own display clock a moment behind the
// simulation and replays growth against it, so cords extend continuously
// instead of appearing a segment at a time. Cords finished since the last
// cache are drawn live until the next one.

import { CELL, GW } from '../config.js';
import { WOOD } from '../soilTypes.js';
import { SPECIES } from '../sim/species.js';
import { COLONY_COLORS, colonySlot } from '../config.js';

const SEG = 6;
const TIP_STRIDE = 10; // x, y, angle, progress, rate, idle, id, segment start, node, segment length
const PL = 12;        // placed tip: p0, c1, c2, end (x,y each), angle, show, idle, thickness level
const WOBBLE = 0.7;   // largest bend at a cord's end (radians, full range)
// Width and brightness by thickness, drawn in fine steps of 0.025 (levels
// 0..160), too small to see a cord step from one to the next. Young cords are barely more than a single hypha; only well-used
// ones become bright, thick, slightly translucent ropes.
const NL = 161, PER = 40; // levels, levels per unit of thickness
const LW = new Float32Array(NL), LA = new Float32Array(NL);
{
  const pts = [[0.55, 0.2, 0.26], [0.85, 0.28, 0.34], [1.07, 0.45, 0.46], [1.35, 0.7, 0.6], [1.7, 1.0, 0.66],
    [2.15, 1.3, 0.7], [2.7, 1.6, 0.73], [3.25, 1.95, 0.75], [3.8, 2.3, 0.77]];
  for (let l = 0; l < NL; l++) {
    const d = l / PER;
    let i = 0;
    while (i < pts.length - 2 && d > pts[i + 1][0]) i++;
    const [d0, w0, a0] = pts[i], [d1, w1, a1] = pts[i + 1];
    const f = Math.max(0, Math.min(1, (d - d0) / (d1 - d0)));
    LW[l] = w0 + (w1 - w0) * f;
    LA[l] = a0 + (a1 - a0) * f;
  }
}
const lvOf = (d) => Math.max(0, Math.min(NL - 1, Math.round(d * PER)));
// Drawing style of a cord: thickness level (0..160), plus WSTEP * how far
// it has withered (0..6), plus WOODK if it's inside the log (fainter).
// NONE: not drawn in the cache.
const WSTEP = 200, WSTEPS = 6, WOODK = 2000, NONE = 65535;
const WITHER_RATE = 1 / 8; // withering shown per sim hour (0..1)
const GREY = [156, 148, 138];
// Drawn thickness eases toward the real one (thickness units per sim
// hour): slowly, so cords build up over hours and short swings in flow
// don't make routes pulse.
const RATE_UP = 0.1, RATE_DOWN = 0.06;
// A cord waits to thicken until the one behind it is within this much of
// its own target, so thickening travels outward from the base.
const WAVE_LAG = 0.15;
// Cords are drawn opaque, in colours pre-mixed with a typical soil tone
// (as if see-through). A cord whose look changes is drawn again on top of
// its cached self; opaque strokes cover it exactly instead of adding up and
// flashing brighter.
const SOIL_TONE = [58, 41, 31];
// Each species' own cord colour (species.js); a cord's style key carries
// SPK * its species on top of the rest.
const CORD = SPECIES.map((S) => S.look.cord);
const MAT = SPECIES.map((S) => S.look.mat || null);
const VIEW = SPECIES.map((S) => S.look.view || S.look.cord);
const SPK = 4000;
// Resource view: cords by how full of reserves they are.
const RES_EMPTY = [150, 152, 160], RES_FULL = [255, 205, 85];
// How faded the cord under a starving tip is drawn (0..1, as withering).
const STARVE_FADE = 0.8;
// Flow below this (biomass per hour) isn't shown as moving.
const FLOW_MIN = 0.03;
// Flow view dashes: how many speed bands, and their speeds on screen
// (pixels per second) from the least flow shown to the most.
const FLOW_BANDS = 12, DASH_SLOW = 2, DASH_FAST = 28;
const mixed = (rgb, a) => `rgb(${SOIL_TONE.map((s, i) => Math.round(s + (rgb[i] - s) * a)).join(',')})`;
// Most the drawn thickness may change in one frame, so it stays smooth at
// high speed.
const MAX_STEP = 0.01;
const CACHE_MS = 66;

export class NetworkView {
  constructor() {
    this.cache = document.createElement('canvas');
    this.cctx = this.cache.getContext('2d');
    this.lastNow = 0;
    this.flowView = false;
    this.speciesView = false; // each colony coloured by its species
    this.colonyView = false;  // each colony in its own colour
    this.flowClock = 0;
    this.clear();
  }

  clear() {
    this.segs = null;
    this.edgeCount = 0;
    this.tips = null;
    this.planted = [];
    this.lysed = [];
    this.cacheKey = '';
    this.cacheCam = null;
    this.cacheSimT = -Infinity;
    this.simT = undefined;
    this.fronts = null;
    this.stemLen = null;
    this.dirty = true;
    this.withering = [];
    this.rateMin = 60;
    this.ids = null;
    this.disp = null;      // drawn thickness per cord
    this.cachedKey = null; // style each cord was drawn with in the cache
    this.dispW = null;     // drawn withering per cord, 0..1
    this.lastSimT = undefined;
  }

  setWorld(world) {
    this.world = world;
  }

  set(snap, now) {
    const { nodeX: x, nodeY: y, edgeA: a, edgeB: b, edgeD: D, edgeQ: Q } = snap;
    const n = a.length;
    const segs = new Float32Array(n * 4);
    for (let e = 0; e < n; e++) {
      segs[e * 4] = x[a[e]]; segs[e * 4 + 1] = y[a[e]];
      segs[e * 4 + 2] = x[b[e]]; segs[e * 4 + 3] = y[b[e]];
    }

    // Curves. Each cord's end direction is its own direction bent by a
    // fixed amount (from its start point); its start direction is the end
    // direction of the cord that grew into its start node.
    const inEdge = new Int32Array(x.length).fill(-1);
    for (let e = 0; e < n; e++) if (inEdge[b[e]] < 0) inEdge[b[e]] = e;
    const tout = new Float32Array(n * 2);
    for (let e = 0; e < n; e++) {
      const [ox, oy] = endDir(segs[e * 4], segs[e * 4 + 1], segs[e * 4 + 2] - segs[e * 4], segs[e * 4 + 3] - segs[e * 4 + 1]);
      tout[e * 2] = ox; tout[e * 2 + 1] = oy;
    }
    const ctrl = new Float32Array(n * 4);
    for (let e = 0; e < n; e++) {
      const ax = segs[e * 4], ay = segs[e * 4 + 1], bx = segs[e * 4 + 2], by = segs[e * 4 + 3];
      const L = Math.hypot(bx - ax, by - ay) || 1;
      const p = inEdge[a[e]];
      const ix = p >= 0 && p !== e ? tout[p * 2] : (bx - ax) / L;
      const iy = p >= 0 && p !== e ? tout[p * 2 + 1] : (by - ay) / L;
      ctrl[e * 4] = ax + ix * L / 3; ctrl[e * 4 + 1] = ay + iy * L / 3;
      ctrl[e * 4 + 2] = bx - tout[e * 2] * L / 3; ctrl[e * 4 + 3] = by - tout[e * 2 + 1] * L / 3;
    }
    this.inEdge = inEdge;
    const parentE = new Int32Array(n);
    for (let e = 0; e < n; e++) { const p = inEdge[a[e]]; parentE[e] = p !== e ? p : -1; }
    this.parentE = parentE;
    // Carry each cord's drawn thickness and cache state over by its id.
    const ids = snap.edgeId, disp = new Float32Array(n), dispW = new Float32Array(n);
    const cachedKey = new Uint16Array(n).fill(NONE);
    const oIds = this.ids, oDisp = this.disp, oW = this.dispW, oKey = this.cachedKey;
    for (let e = 0, o = 0; e < n; e++) {
      while (oIds && o < oIds.length && oIds[o] < ids[e]) o++;
      if (oIds && o < oIds.length && oIds[o] === ids[e]) { disp[e] = oDisp[o]; dispW[e] = oW[o]; cachedKey[e] = oKey[o]; }
      else disp[e] = D[e];
    }
    this.ids = ids;
    this.disp = disp;
    this.dispW = dispW;
    this.cachedKey = cachedKey;
    this.ea = a;
    this.tout = tout;
    // Which nodes are inside the log (wood above the ground).
    if (this.world) {
      const t = this.world.cellType, wn = new Uint8Array(x.length);
      for (let i = 0; i < x.length; i++) {
        const c = Math.floor(y[i] / CELL) * GW + Math.floor(x[i] / CELL);
        wn[i] = t[c] === WOOD ? 1 : 0;
      }
      this.woodNode = wn;
    }
    // How far each idle cord has withered (0 healthy .. 3 nearly dead):
    // it carries nothing, is past its first day, and has thinned.
    const wl = new Float32Array(n);
    for (let e = 0; e < n; e++) {
      if (Math.abs(Q[e]) > 0.02 || snap.minute - snap.edgeT1[e] < 1440) continue;
      wl[e] = Math.max(0, Math.min(1, (0.58 - D[e]) / 0.18));
    }
    // A tip that has stalled for lack of supply: the cords it's on fade as
    // withering ones do, and recover if supply gets through again.
    const tp = snap.tips;
    if (tp) for (let i = 0; i < tp.length; i += TIP_STRIDE) {
      if (tp[i + 5] !== 2) continue;
      // (The last two cords behind it, the nearest more.)
      const e = inEdge[tp[i + 8]];
      if (e < 0) continue;
      wl[e] = Math.max(wl[e], STARVE_FADE);
      const e2 = inEdge[a[e]];
      if (e2 >= 0 && e2 !== e) wl[e2] = Math.max(wl[e2], STARVE_FADE * 0.6);
    }
    this.wither = wl;
    // How full of reserves each cord is (the mean of its two ends), in
    // steps for the Resource view.
    const F = snap.nodeF, fb = new Uint8Array(n);
    if (F) for (let e = 0; e < n; e++) fb[e] = Math.round(Math.sqrt((F[a[e]] + F[b[e]]) / 2) * WSTEPS);
    this.fullBin = fb;
    if (snap.dying && snap.dying.length) this.addDying(snap.dying, segs, n, snap.minute);
    this.ctrl = ctrl;
    this.segs = segs;
    this.edgeCount = n;
    this.D = D;
    this.Q = Q;
    let qTop = 0;
    for (let e = 0; e < n; e++) qTop = Math.max(qTop, Math.abs(Q[e]));
    this.qTop = qTop;
    this.nodeX = x;
    this.nodeY = y;
    this.t0 = snap.edgeT0;
    this.t1 = snap.edgeT1;
    this.owner = snap.edgeOwner;
    this.snapMinute = snap.minute;
    this.tips = snap.tips;
    this.planted = snap.planted || [];
    this.fights = snap.fights || [];
    if (snap.lysed && snap.lysed.length) {
      for (let i = 0; i < snap.lysed.length; i += 5) {
        this.lysed.push({ x1: snap.lysed[i], y1: snap.lysed[i + 1], x2: snap.lysed[i + 2], y2: snap.lysed[i + 3], sp: snap.lysed[i + 4], t0: snap.minute });
      }
      if (this.lysed.length > 6000) this.lysed.splice(0, this.lysed.length - 6000);
    }
    this.nodeSp = snap.nodeSp;
    this.nodeGen = snap.nodeGen;
    this.recolor();
    this.dirty = true;
  }

  // Each cord's colour slot, as a key offset: its species, or in the Colony
  // view its colony's colour (by the node it starts from).
  recolor() {
    const n = this.edgeCount, a = this.ea, spk = new Uint16Array(n);
    for (let e = 0; e < n; e++) spk[e] = SPK * this.slotOf(a[e]);
    this.spk = spk;
    this.spkMode = this.colonyView;
  }
  slotOf(node) {
    if (this.colonyView) {
      const G = this.nodeGen;
      return G && node < G.length ? colonySlot(G[node]) : 0;
    }
    const S = this.nodeSp;
    return S && node < S.length ? S[node] : 0;
  }

  // night: 0 (midday) .. 1 (night). resourceView: the analytic glow view.
  draw(ctx, cam, resourceView, now, dpr, speed, night, state) {
    const dt = this.lastNow ? Math.min(0.1, (now - this.lastNow) / 1000) : 0;
    this.lastNow = now;
    this.tickClock(state, now, dt, speed);
    this.resMode = !!resourceView;
    this.easeThickness();
    if (speed > 0) this.flowClock += dt;
    const flow = this.flowView && !resourceView;
    if (this.spkMode !== this.colonyView && this.ea) this.recolor();
    const mapView = this.speciesView || this.colonyView;

    if (this.edgeCount > 0) {
      const W = ctx.canvas.width, H = ctx.canvas.height;
      const camKey = `${cam.x},${cam.y},${cam.zoom}`;
      if (camKey !== this.lastCamKey) { this.lastCamKey = camKey; this.camMovedT = now; }
      const moving = now - (this.camMovedT || 0) < 140;
      const key = `${camKey},${resourceView},${flow},${this.speciesView},${this.colonyView},${W},${H}`;
      // Big networks are re-cached less often; tips and glow stay live.
      const every = Math.min(1200, Math.max(CACHE_MS, this.edgeCount / 15));
      const stale = key !== this.cacheKey;
      const view = resourceView ? 'res' : flow ? 'flow' : this.colonyView ? 'colony' : this.speciesView ? 'species' : 'normal';
      const needs = !this.cacheCam || this.cacheView !== view || this.cache.width !== W || this.cache.height !== H ||
        (stale && !moving) || (!stale && this.dirty && now - (this.cacheT || 0) > every) ||
        (!moving && this.liveCount > 2500 && now - (this.cacheT || 0) > CACHE_MS * 3) ||
        (!moving && this.thinPending && now - (this.cacheT || 0) > 120);
      if (needs) {
        if (flow) this.renderFlowCache(cam, dpr, W, H);
        else this.renderCache(cam, resourceView, dpr, W, H);
        this.cacheKey = key;
        this.cacheCam = { x: cam.x, y: cam.y, zoom: cam.zoom };
        this.cacheView = view;
        this.cacheT = now;
      }
      // Draw the cache, shifted and scaled if the camera has moved since it
      // was made (while panning or zooming, before it's redrawn).
      const cc = this.cacheCam;
      const k = cam.zoom / cc.zoom;
      const ox = (cc.x - cam.x) * cam.zoom * dpr, oy = (cc.y - cam.y) * cam.zoom * dpr;
      ctx.save();
      ctx.setTransform(k, 0, 0, k, ox, oy);
      ctx.drawImage(this.cache, 0, 0);
      this.cacheShift = { k, ox, oy };
      ctx.restore();
    }

    this.drawLive(ctx, cam, resourceView, flow);
    if (flow) this.drawFlowDashes(ctx, cam);
    else if (!resourceView) { this.drawWithering(ctx, cam); this.drawStreaming(ctx, cam); }
    this.placeTips();
    if (!resourceView) this.drawFans(ctx, cam);
    else this.drawTipLines(ctx, cam);

    if (!flow && !resourceView) { this.drawLysed(ctx, cam); this.drawFights(ctx, cam); }
    this.drawSpore(ctx, cam.zoom, now);
  }

  // --- Fights -------------------------------------------------------------------

  // Where rival colonies meet (from the sim's fights).
  //
  // An active fight is a barrage: a band of dense, matted threads of both
  // colonies across the contact, longer the longer it has lasted (the sim
  // thickens each side's cords there with what they spend). It slides
  // toward whichever side is losing ground and takes on more of the
  // winner's colour as the fight tips.
  //
  // A deadlock leaves a lasting wall. In wood it's a dark zone line, and
  // neighbouring deadlocks between the same two colonies join into one
  // line along their boundary, as in a cut log. In soil it's a pale band
  // that breaks up over the two months it lasts.
  drawFights(ctx, cam) {
    const F = this.fights;
    if (!F || !F.length) return;
    const z = cam.zoom;
    const x0 = cam.x - 40, y0 = cam.y - 40, x1 = cam.x + cam.vw / z + 40, y1 = cam.y + cam.vh / z + 40;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const lines = [];
    for (const f of F) {
      if (f.x < x0 || f.x > x1 || f.y < y0 || f.y > y1) continue;
      const fight = f.state === 'fight';
      const tx = Math.cos(f.ang), ty = Math.sin(f.ang), nx = -ty, ny = tx;
      if (fight) {
        const grow = Math.min(1, 0.25 + f.age / 96);
        const sc = Math.max(-1, Math.min(1, f.score || 0));
        // Slides back toward the attacker if the defender is winning, on
        // into the defender's ground if the attacker is.
        const cx = f.x + tx * sc * 5, cy = f.y + ty * sc * 5;
        const half = 2 + 3.5 * grow;
        const A = CORD[f.spA] || CORD[0], B = CORD[f.spB] || CORD[0];
        const wA = 0.5 + sc * 0.5;
        const col = this.colonyView ? [250, 250, 250] : this.speciesView ? [240, 110, 80] : A.map((v, i) => Math.round(v * wA + B[i] * (1 - wA)));
        ctx.strokeStyle = `rgba(${col.join(',')},${this.speciesView || this.colonyView ? 0.75 : 0.4})`;
        ctx.lineWidth = Math.max(0.4, 0.6 / z);
        ctx.beginPath();
        const rows = 2 + Math.round(grow * 2);
        for (let k = 0; k < rows; k++) {
          const off = (k - (rows - 1) / 2) * 0.7, h = half * (1 - 0.12 * Math.abs(k - (rows - 1) / 2));
          const ox = cx + tx * off, oy = cy + ty * off;
          ctx.moveTo(ox - nx * h, oy - ny * h);
          // Each strand a little wavy: matted hyphae, not a ruled line.
          const w1 = Math.sin(f.id * 3.1 + k) * 0.9, w2 = Math.cos(f.id * 1.7 + k * 2) * 0.9;
          ctx.bezierCurveTo(ox - nx * h * 0.35 + tx * w1, oy - ny * h * 0.35 + ty * w1, ox + nx * h * 0.35 + tx * w2, oy + ny * h * 0.35 + ty * w2, ox + nx * h, oy + ny * h);
        }
        ctx.stroke();
        continue;
      }
      if (f.wood) { lines.push(f); continue; }
      const fade = Math.max(0, 1 - f.age / 1440);
      if (fade <= 0.02) continue;
      const A = CORD[f.spA] || CORD[0], B = CORD[f.spB] || CORD[0];
      const col = this.colonyView ? [250, 250, 250] : this.speciesView ? [200, 60, 50] : A.map((v, i) => (v + B[i]) / 2);
      ctx.strokeStyle = `rgba(${col.join(',')},${(this.speciesView || this.colonyView ? 0.85 : 0.5) * fade})`;
      ctx.lineWidth = Math.max(1.4, 1.2 / z);
      ctx.beginPath();
      ctx.moveTo(f.x - nx * 6, f.y - ny * 6);
      ctx.quadraticCurveTo(f.x + tx, f.y + ty, f.x + nx * 6, f.y + ny * 6);
      ctx.stroke();
    }
    // Zone lines in wood: each deadlock, joined to its nearest neighbours
    // between the same two colonies.
    if (!lines.length) return;
    ctx.strokeStyle = this.colonyView ? 'rgba(250,250,250,0.9)' : this.speciesView ? 'rgba(200,60,50,0.9)' : 'rgba(30,19,11,0.85)';
    ctx.lineWidth = Math.max(1.1, 0.9 / z);
    ctx.beginPath();
    const JOIN = 34;
    for (let i = 0; i < lines.length; i++) {
      const f = lines[i];
      const nx = -Math.sin(f.ang), ny = Math.cos(f.ang);
      ctx.moveTo(f.x - nx * 4, f.y - ny * 4);
      ctx.lineTo(f.x + nx * 4, f.y + ny * 4);
      // Join to up to two nearest, a little wavy.
      const near = [];
      for (let j = 0; j < lines.length; j++) {
        if (j === i || lines[j].gens !== f.gens) continue;
        const d = Math.hypot(lines[j].x - f.x, lines[j].y - f.y);
        if (d < JOIN) near.push([d, j]);
      }
      near.sort((a, b) => a[0] - b[0]);
      for (const [, j] of near.slice(0, 2)) {
        if (j < i && near.length) { /* drawn from the other end too; harmless */ }
        const g = lines[j];
        const mx = (f.x + g.x) / 2 + Math.sin(f.id + g.id) * 2, my = (f.y + g.y) / 2 + Math.cos(f.id * 2 + g.id) * 2;
        ctx.moveTo(f.x, f.y);
        ctx.quadraticCurveTo(mx, my, g.x, g.y);
      }
    }
    ctx.stroke();
  }

  // Cords killed in a fight: the winner breaks them down where they lie.
  // They brown, break up into pieces and fade over a couple of days.
  drawLysed(ctx, cam) {
    const L = this.lysed, T = this.simT;
    if (!L.length || T === undefined) return;
    const LIFE = 48 * 60;
    const z = cam.zoom;
    let keep = 0;
    ctx.lineCap = 'butt';
    for (const l of L) {
      const u = (T - l.t0) / LIFE;
      if (u >= 1) continue;
      L[keep++] = l;
      if (u < 0) continue;
      const base = this.colonyView ? [200, 200, 200] : this.speciesView ? (VIEW[l.sp] || VIEW[0]) : (CORD[l.sp] || CORD[0]);
      const brown = [122, 78, 44];
      const m = Math.min(1, u * 2.5);
      const col = base.map((v, i) => Math.round(v + (brown[i] - v) * m));
      ctx.strokeStyle = `rgba(${col.join(',')},${0.75 * (1 - u)})`;
      ctx.lineWidth = Math.max(0.5, 0.9 / z) * (1 - 0.4 * u);
      // Breaking up: gaps open along it as it goes.
      const len = Math.hypot(l.x2 - l.x1, l.y2 - l.y1);
      ctx.setLineDash([Math.max(0.6, len * (0.5 - 0.4 * u)), len * 0.08 + u * 3]);
      ctx.beginPath();
      ctx.moveTo(l.x1, l.y1);
      ctx.lineTo(l.x2, l.y2);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    L.length = keep;
  }

  // --- Withering --------------------------------------------------------------------

  // Dead cords are what the simulation removed: it retracts a dead branch a
  // few cords at a time from its free end, recycling part of them. Each
  // removed cord is shown shrinking back along its own curve toward the end
  // still attached, thinning and greying as it goes; within one step the
  // outermost cord goes first.
  addDying(d, segs, n, minute) {
    const key = (x, y) => Math.round(x * 4) * 100000 + Math.round(y * 4);
    // Find each dead cord's curve in the previous snapshot.
    const prevSegs = this.segs, prevCtrl = this.ctrl, byStart = new Map();
    if (prevSegs) {
      for (let e = 0; e < this.edgeCount; e++) {
        const k = key(prevSegs[e * 4], prevSegs[e * 4 + 1]);
        if (!byStart.has(k)) byStart.set(k, []);
        byStart.get(k).push(e);
      }
    }
    const m = d.length / 5;
    const ends = new Map();
    const kA = new Float64Array(m), kB = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      kA[i] = key(d[i * 5], d[i * 5 + 1]); kB[i] = key(d[i * 5 + 2], d[i * 5 + 3]);
      for (const k of [kA[i], kB[i]]) { if (!ends.has(k)) ends.set(k, []); ends.get(k).push(i); }
    }
    // Order: count outward from where the dead cords meet the living network.
    const alive = new Set();
    for (let e = 0; e < n; e++) {
      alive.add(key(segs[e * 4], segs[e * 4 + 1]));
      alive.add(key(segs[e * 4 + 2], segs[e * 4 + 3]));
    }
    const depth = new Int32Array(m).fill(-1);
    let queue = [];
    for (let i = 0; i < m; i++) if (alive.has(kA[i])) { depth[i] = 0; queue.push(i); }
    while (queue.length) {
      const next = [];
      for (const i of queue) {
        for (const j of ends.get(kB[i])) {
          if (depth[j] >= 0) continue;
          depth[j] = depth[i] + 1;
          next.push(j);
        }
      }
      queue = next;
    }
    let maxDepth = 0;
    for (let i = 0; i < m; i++) maxDepth = Math.max(maxDepth, depth[i]);
    // A step's retreat is spread over the time until the next one (2 sim
    // hours), stretched so it stays visible at high speed.
    const span = Math.max(120, this.rateMin * 0.6);
    const each = span / (maxDepth + 1);
    for (let i = 0; i < m; i++) {
      const o = i * 5;
      // Curve, oriented from the attached end (P0) to the free end (P3).
      let P = [d[o], d[o + 1], 0, 0, 0, 0, d[o + 2], d[o + 3]];
      P[2] = P[0] + (P[6] - P[0]) / 3; P[3] = P[1] + (P[7] - P[1]) / 3;
      P[4] = P[0] + (P[6] - P[0]) * 2 / 3; P[5] = P[1] + (P[7] - P[1]) * 2 / 3;
      for (const k of [kA[i], kB[i]]) {
        const cands = byStart.get(k);
        if (!cands) continue;
        for (const e of cands) {
          const ek = key(prevSegs[e * 4 + 2], prevSegs[e * 4 + 3]);
          if (ek !== (k === kA[i] ? kB[i] : kA[i])) continue;
          const c = [prevSegs[e * 4], prevSegs[e * 4 + 1], prevCtrl[e * 4], prevCtrl[e * 4 + 1],
            prevCtrl[e * 4 + 2], prevCtrl[e * 4 + 3], prevSegs[e * 4 + 2], prevSegs[e * 4 + 3]];
          P = k === kA[i] ? c : [c[6], c[7], c[4], c[5], c[2], c[3], c[0], c[1]];
        }
      }
      const order = depth[i] < 0 ? 0 : maxDepth - depth[i];
      this.withering.push({ P, start: minute + order * each, dur: each * 1.2, free: d[o + 4] === 1 });
    }
    if (this.withering.length > 20000) this.withering.splice(0, this.withering.length - 20000);
  }

  drawWithering(ctx, cam) {
    const W = this.withering;
    if (!W.length || this.simT === undefined) return;
    const T = this.simT, z = cam.zoom;
    const LEVELS = 4;
    const paths = Array.from({ length: LEVELS }, () => new Path2D());
    let keep = 0;
    for (let i = 0; i < W.length; i++) {
      const w = W[i];
      const u = (T - w.start) / w.dur;
      if (u >= 1) continue;
      W[keep++] = w;
      const uu = Math.max(0, u);
      // Shrink back along the curve toward the attached end; a piece cut off
      // from both ends just fades where it is.
      const f = w.free ? 1 : 1 - uu;
      if (f <= 0.01) continue;
      const q = splitCubic(w.P, f);
      const p = paths[Math.min(LEVELS - 1, Math.floor(uu * LEVELS))];
      p.moveTo(q[0], q[1]);
      p.bezierCurveTo(q[2], q[3], q[4], q[5], q[6], q[7]);
    }
    W.length = keep;
    for (let k = 0; k < LEVELS; k++) {
      const u = (k + 0.5) / LEVELS;
      // Starts as the dull grey of a dying cord, then thins and fades out.
      ctx.strokeStyle = `rgba(${156 - 20 * u | 0},${148 - 20 * u | 0},${138 - 18 * u | 0},${0.24 * (1 - 0.7 * u)})`;
      ctx.lineWidth = Math.max(0.15, 0.3 * (1 - 0.5 * u) / z);
      ctx.stroke(paths[k]);
    }
  }

  // --- Thickness ----------------------------------------------------------------------

  // Drawn thickness follows the simulation's smoothly. Thickening waits for
  // the cord behind (toward the base) to catch up, so it runs out along a
  // route from base to tip.
  easeThickness() {
    const T = this.simT;
    if (T === undefined || !this.disp) { this.lastSimT = T; return; }
    const dtH = this.lastSimT === undefined ? 0 : Math.max(0, Math.min(240, T - this.lastSimT)) / 60;
    this.lastSimT = T;
    if (dtH <= 0) return;
    const disp = this.disp, D = this.D, par = this.parentE;
    const up = Math.min(MAX_STEP, RATE_UP * dtH), down = Math.min(MAX_STEP, RATE_DOWN * dtH);
    for (let e = 0; e < this.edgeCount; e++) {
      const cur = disp[e], target = D[e];
      if (cur < target) {
        let lim = target;
        const p = par[e];
        if (p >= 0 && D[p] - disp[p] > WAVE_LAG * 0.5) lim = Math.min(lim, Math.max(cur, disp[p] - WAVE_LAG));
        disp[e] = Math.min(lim, cur + up);
      } else if (cur > target) {
        disp[e] = Math.max(target, cur - down);
      }
    }
    const dw = this.dispW, wt = this.wither, step = Math.min(MAX_STEP, WITHER_RATE * dtH);
    for (let e = 0; e < this.edgeCount; e++) {
      const c = dw[e], t = wt[e];
      if (c < t) dw[e] = Math.min(t, c + step);
      else if (c > t) dw[e] = Math.max(t, c - step);
    }
  }

  // Style a cord is drawn with right now (see the keys above).
  keyOf(e) {
    // Resource view: thickness and how full of reserves the cord is.
    if (this.resMode) return lvOf(this.disp[e]) + WSTEP * (this.fullBin ? this.fullBin[e] : 0);
    const k = lvOf(this.disp[e]) + WSTEP * Math.round(this.dispW[e] * WSTEPS) + (this.spk ? this.spk[e] : 0);
    return this.woodNode && this.woodNode[this.ea[e]] ? WOODK + k : k;
  }

  strokeKey(c, key, path, z, glowView) {
    const sp = Math.floor(key / SPK);
    key %= SPK;
    const wood = key >= WOODK, k = wood ? key - WOODK : key;
    const lv = k % WSTEP, wf = Math.floor(k / WSTEP) / WSTEPS;
    const w = Math.max(LW[lv] * 0.85, (0.3 + 0.0045 * lv) / z, MAT[sp] ? MAT[sp].width : 0);
    if (glowView) {
      // Resource view: grey where empty, warm gold where full (wf here is
      // fullness).
      const col = RES_EMPTY.map((v, i) => Math.round(v + (RES_FULL[i] - v) * wf));
      c.strokeStyle = `rgba(${col[0]},${col[1]},${col[2]},${Math.min(1, 0.45 + 0.55 * wf)})`;
      c.lineWidth = Math.max(LW[lv], (0.8 + 0.01 * lv) / z);
      c.stroke(path);
      return;
    }
    if (this.speciesView || this.colonyView) {
      // Species view: each species in its own strong colour (Colony view:
      // each colony); failing cords fade toward grey.
      const pal = this.colonyView ? COLONY_COLORS : VIEW;
      const col = (pal[sp] || pal[0]).map((v, i) => Math.round(v + ([120, 120, 120][i] - v) * wf));
      c.strokeStyle = `rgba(${col.join(',')},${(wood ? 0.6 : 0.95) * (1 - 0.4 * wf)})`;
      c.lineWidth = Math.max(LW[lv], (0.8 + 0.01 * lv) / z);
      c.stroke(path);
      return;
    }
    // Failing cords go a duller grey and fainter. A species that grows as
    // a felted mat shows even its thinnest strands.
    const mat = MAT[sp];
    const a = Math.max(LA[lv], mat ? mat.alpha : 0) * (wood ? 0.35 : 0.9) * (1 - 0.35 * wf);
    const col = (CORD[sp] || CORD[0]).map((v, i) => v + (GREY[i] - v) * wf);
    c.strokeStyle = mixed(col, a);
    c.lineWidth = w;
    c.stroke(path);
    // Thick cords: a brighter strand down the middle gives them body,
    // fading in as they thicken.
    if (!wood && lv >= 60 && wf < 0.5) {
      const k = 0.22 * Math.min(1, (lv - 60) / 20) * (1 - 2 * wf);
      c.strokeStyle = mixed(col.map((v, i) => v + ([255, 251, 242][i] - v) * k), a + (1 - a) * k);
      c.lineWidth = w * 0.35;
      c.stroke(path);
    }
  }

  // --- Display clock ----------------------------------------------------------------

  // Follows the simulation clock smoothly, a little behind it (so the
  // geometry it shows has always arrived), never running backwards.
  tickClock(state, now, dt, speed) {
    if (!state) return;
    const rate = speed > 0 ? (state.actualRate > 0 ? state.actualRate : speed) : 0;
    const r = rate * 60; // sim minutes per real second
    if (r > 0) this.rateMin = r;
    const recv = state.recvT || now;
    const est = state.minute + Math.min(0.4, (now - recv) / 1000) * r;
    const target = speed > 0 ? est - 0.15 * r : state.minute;
    if (this.simT === undefined || Math.abs(target - this.simT) > Math.max(240, 2 * r)) {
      this.simT = target;
      return;
    }
    const next = this.simT + r * dt + (target - this.simT) * Math.min(1, 1.5 * dt);
    this.simT = Math.max(this.simT, next);
  }

  // Cords not yet in the cache: grown since, or still growing (drawn part
  // way along). Also records where each tip's growing cord has reached.
  drawLive(ctx, cam, glowView, flow = false) {
    this.fronts = new Map();
    this.liveCount = 0;
    if (!this.edgeCount || this.simT === undefined) return;
    const T = this.simT;
    const t0 = this.t0, t1 = this.t1, sg = this.segs, cp = this.ctrl, own = this.owner, ck = this.cachedKey;
    const z = cam.zoom;
    const x0 = cam.x - 16, y0 = cam.y - 16, x1 = cam.x + cam.vw / z + 16, y1 = cam.y + cam.vh / z + 16;
    const paths = new Map();
    const P = new Float32Array(8);
    for (let e = 0; e < this.edgeCount; e++) {
      if (t0[e] >= T) continue;
      const growing = t1[e] > T;
      const key = this.keyOf(e);
      // Already in the cache as it looks now: nothing to do. (The flow view
      // caches every finished cord.)
      if (!growing && (flow || ck[e] === key)) continue;
      // Thinner or duller than its cached self: the old stroke would hide
      // the change, so redraw the cache soon (without it: cords that are
      // fading are drawn live until they settle).
      if (!flow && !growing && ck[e] !== NONE && ((key % WSTEP) < (ck[e] % WSTEP) || Math.floor((key % WOODK) / WSTEP) > Math.floor((ck[e] % WOODK) / WSTEP))) this.thinPending = true;
      this.liveCount++;
      P[0] = sg[e * 4]; P[1] = sg[e * 4 + 1]; P[2] = cp[e * 4]; P[3] = cp[e * 4 + 1];
      P[4] = cp[e * 4 + 2]; P[5] = cp[e * 4 + 3]; P[6] = sg[e * 4 + 2]; P[7] = sg[e * 4 + 3];
      let q = P;
      if (growing) {
        // Still growing on screen: the first part of its final curve.
        let u = t1[e] > t0[e] ? (T - t0[e]) / (t1[e] - t0[e]) : 1;
        // Never shorter than this tip's growing end was last drawn.
        const sl = this.stemLen && this.stemLen.get(own[e]);
        if (sl && Math.abs(sl[0] - t0[e]) < 0.01 && sl[2] > 0) u = Math.max(u, Math.min(1, sl[1] / sl[2]));
        q = splitCubic(P, u);
        if (own[e] > 0) this.fronts.set(own[e], [q[6], q[7], Math.atan2(q[7] - q[5], q[6] - q[4])]);
      }
      if ((q[0] < x0 && q[6] < x0) || (q[0] > x1 && q[6] > x1) || (q[1] < y0 && q[7] < y0) || (q[1] > y1 && q[7] > y1)) continue;
      let p = paths.get(key);
      if (!p) paths.set(key, (p = new Path2D()));
      p.moveTo(q[0], q[1]);
      p.bezierCurveTo(q[2], q[3], q[4], q[5], q[6], q[7]);
    }
    if (!paths.size) return;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const key of [...paths.keys()].sort((a, b) => a - b)) this.strokeKey(ctx, key, paths.get(key), z, glowView);
    ctx.globalCompositeOperation = 'source-over';
  }

  // Where each tip is at the display time. Its current segment is drawn as
  // the first part of the curve it will become (known from where it's
  // heading and the cord it grows from). Stride PL: p0, c1, c2, end (x, y
  // each), angle, show (0 none, 1 growing, 2 front is on a cord still being
  // drawn), idle.
  placeTips() {
    const t = this.tips;
    if (!t || !t.length || this.simT === undefined) { this.placed = null; return; }
    const n = t.length / TIP_STRIDE;
    const out = this.placed && this.placed.length === n * PL ? this.placed : new Float32Array(n * PL);
    const T = this.simT, M = this.snapMinute;
    // Last drawn length per tip, so a stem never shrinks within a segment
    // when a tip slows down between snapshots.
    const prev = this.stemLen || new Map(), cur = new Map();
    const P = new Float32Array(8);
    for (let k = 0, i = 0; i < t.length; i += TIP_STRIDE, k += PL) {
      const x = t[i], y = t[i + 1], ang = t[i + 2], acc = t[i + 3], rate = t[i + 4], s = t[i + 7], node = t[i + 8];
      const L = t[i + 9] || SEG;
      out[k + 10] = t[i + 5];
      if (T < s) {
        const f = this.fronts.get(t[i + 6]);
        if (f) { out[k + 6] = f[0]; out[k + 7] = f[1]; out[k + 8] = f[2]; out[k + 9] = 2; }
        else out[k + 9] = 0;
        continue;
      }
      let ext = T <= M ? (M > s ? acc * (T - s) / (M - s) : 0) : acc + rate * (T - M) / 60;
      ext = Math.max(0, Math.min(L, ext));
      const pv = prev.get(t[i + 6]);
      if (pv && pv[0] === s && pv[1] > ext) ext = pv[1];
      cur.set(t[i + 6], [s, ext, L]);
      // The segment's final curve, exactly as set() will build it.
      const dx = Math.cos(ang), dy = Math.sin(ang);
      const bx = x + dx * L, by = y + dy * L;
      const p = this.inEdge && node < this.inEdge.length ? this.inEdge[node] : -1;
      const ix = p >= 0 ? this.tout[p * 2] : dx, iy = p >= 0 ? this.tout[p * 2 + 1] : dy;
      const [ox, oy] = endDir(x, y, bx - x, by - y);
      P[0] = x; P[1] = y; P[2] = x + ix * L / 3; P[3] = y + iy * L / 3;
      P[4] = bx - ox * L / 3; P[5] = by - oy * L / 3; P[6] = bx; P[7] = by;
      const q = splitCubic(P, ext / L);
      for (let c = 0; c < 8; c++) out[k + c] = q[c];
      out[k + 8] = ang; out[k + 9] = 1;
      // Drawn at the thickness the finished cord will have: a new cord
      // starts a little thinner than the one it grows from.
      out[k + 11] = lvOf(p >= 0 ? Math.max(0.55, this.D[p] * 0.85) : 0.55) + SPK * this.slotOf(node);
    }
    this.placed = out;
    this.stemLen = cur;
  }

  // --- Cached cords ---------------------------------------------------------------

  renderCache(cam, glowView, dpr, W, H) {
    if (this.cache.width !== W || this.cache.height !== H) {
      this.cache.width = W;
      this.cache.height = H;
    }
    const c = this.cctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, W, H);
    const z = cam.zoom * dpr;

    // Visible cords finished by the display time, by drawing style. Each
    // cord remembers the style it was cached with; when its look changes
    // (it thickens), it's drawn live on top until the next cache.
    const m = 16 / cam.zoom;
    const x0 = cam.x - m, y0 = cam.y - m;
    const x1 = cam.x + cam.vw / cam.zoom + m, y1 = cam.y + cam.vh / cam.zoom + m;
    const sg = this.segs, cp = this.ctrl, ck = this.cachedKey;
    const T = this.simT === undefined ? Infinity : this.simT;
    this.cacheSimT = T;
    this.thinPending = false;
    const t1 = this.t1;
    const paths = new Map();
    const disp = this.disp, D = this.D, dw = this.dispW, wt = this.wither;
    for (let e = 0; e < this.edgeCount; e++) {
      if (t1 && t1[e] > T) { ck[e] = NONE; continue; }
      // Cords still thinning or fading stay out of the cache: an old, wider
      // stroke underneath would hide the change until the next cache.
      if (disp[e] > D[e] + 0.005 || dw[e] < wt[e] - 0.005) { ck[e] = NONE; continue; }
      const key = this.keyOf(e);
      ck[e] = key;
      const ax = sg[e * 4], ay = sg[e * 4 + 1], bx = sg[e * 4 + 2], by = sg[e * 4 + 3];
      if ((ax < x0 && bx < x0) || (ax > x1 && bx > x1) || (ay < y0 && by < y0) || (ay > y1 && by > y1)) continue;
      let p = paths.get(key);
      if (!p) paths.set(key, (p = new Path2D()));
      p.moveTo(ax, ay);
      p.bezierCurveTo(cp[e * 4], cp[e * 4 + 1], cp[e * 4 + 2], cp[e * 4 + 3], bx, by);
    }
    c.setTransform(z, 0, 0, z, -cam.x * z, -cam.y * z);
    c.lineCap = 'round';
    c.lineJoin = 'round';
    for (const key of [...paths.keys()].sort((a, b) => a - b)) this.strokeKey(c, key, paths.get(key), cam.zoom, glowView);
    c.globalCompositeOperation = 'source-over';
    this.dirty = false;
  }

  // --- Flow --------------------------------------------------------------------------

  // How much a cord carries, 0..1 of the busiest (square root, so smaller
  // flows still show).
  // How much a cord carries, 0..1 of the busiest; trickles below FLOW_MIN
  // (a cord keeping itself and its neighbours going) count as none.
  flowOf(e) {
    const q = Math.abs(this.Q[e]);
    return this.qTop > 0 && q >= FLOW_MIN ? Math.sqrt(q / this.qTop) : 0;
  }

  // Normal view: faint specks streaming inside busy cords, downstream, faster
  // where more flows (like cytoplasm streaming in real cords). Only on cords
  // wide enough on screen to hold them.
  drawStreaming(ctx, cam) {
    if (!this.edgeCount || !this.Q) return;
    const z = cam.zoom, sg = this.segs, cp = this.ctrl, T = this.flowClock;
    const x0 = cam.x - 8, y0 = cam.y - 8, x1 = cam.x + cam.vw / z + 8, y1 = cam.y + cam.vh / z + 8;
    const specks = new Path2D();
    let count = 0;
    for (let e = 0; e < this.edgeCount && count < 6000; e++) {
      const f = this.flowOf(e);
      if (f < 0.12 || this.t1[e] > this.simT) continue;
      const lv = lvOf(this.disp[e]);
      const w = LW[lv] * 0.85;
      if (w * z < 1.6) continue; // too thin on screen to see inside
      const ax = sg[e * 4], ay = sg[e * 4 + 1], bx = sg[e * 4 + 2], by = sg[e * 4 + 3];
      if ((ax < x0 && bx < x0) || (ax > x1 && bx > x1) || (ay < y0 && by < y0) || (ay > y1 && by > y1)) continue;
      const len = Math.hypot(bx - ax, by - ay) || 1;
      const fwd = this.Q[e] > 0; // positive flow runs from a to b
      const n = Math.max(1, Math.round(len / 4 * f));
      const v = (0.6 + 5 * f * f) / len; // cord lengths per real second
      const ph = hash01(this.ids[e] * 2654435761);
      const r = Math.max(0.12, w * 0.28);
      for (let k = 0; k < n; k++) {
        let u = (ph + k / n + T * v) % 1;
        if (!fwd) u = 1 - u;
        const [px, py] = cubicAt(ax, ay, cp[e * 4], cp[e * 4 + 1], cp[e * 4 + 2], cp[e * 4 + 3], bx, by, u);
        specks.moveTo(px + r, py);
        specks.arc(px, py, r, 0, Math.PI * 2);
        count++;
      }
    }
    if (!count) return;
    ctx.fillStyle = 'rgba(255,252,244,0.38)';
    ctx.fill(specks);
  }

  // Flow view: every cord coloured by how much it carries.
  renderFlowCache(cam, dpr, W, H) {
    if (this.cache.width !== W || this.cache.height !== H) { this.cache.width = W; this.cache.height = H; }
    const c = this.cctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, W, H);
    const z = cam.zoom * dpr, m = 16 / cam.zoom;
    const x0 = cam.x - m, y0 = cam.y - m, x1 = cam.x + cam.vw / cam.zoom + m, y1 = cam.y + cam.vh / cam.zoom + m;
    const sg = this.segs, cp = this.ctrl, T = this.simT === undefined ? Infinity : this.simT;
    this.cacheSimT = T;
    const paths = new Map();
    for (let e = 0; e < this.edgeCount; e++) {
      if (this.t1[e] > T) continue;
      const ax = sg[e * 4], ay = sg[e * 4 + 1], bx = sg[e * 4 + 2], by = sg[e * 4 + 3];
      if ((ax < x0 && bx < x0) || (ax > x1 && bx > x1) || (ay < y0 && by < y0) || (ay > y1 && by > y1)) continue;
      const key = Math.round(this.flowOf(e) * 10) * 100 + Math.min(99, lvOf(this.disp[e]) >> 2);
      let p = paths.get(key);
      if (!p) paths.set(key, (p = new Path2D()));
      p.moveTo(ax, ay);
      p.bezierCurveTo(cp[e * 4], cp[e * 4 + 1], cp[e * 4 + 2], cp[e * 4 + 3], bx, by);
    }
    c.setTransform(z, 0, 0, z, -cam.x * z, -cam.y * z);
    c.lineCap = 'round';
    for (const key of [...paths.keys()].sort((a, b) => a - b)) {
      const f = Math.floor(key / 100) / 10, lv = (key % 100) << 2;
      c.strokeStyle = f < 0.05 ? 'rgba(150,150,160,0.35)' : `rgba(${flowColour(f)},0.55)`;
      c.lineWidth = Math.max(LW[lv] * 1.1, 0.9 / cam.zoom);
      c.stroke(paths.get(key));
    }
    this.dirty = false;
  }

  // Flow view: moving dashes show direction, faster where more flows.
  drawFlowDashes(ctx, cam) {
    if (!this.edgeCount || !this.Q) return;
    const z = cam.zoom, sg = this.segs, cp = this.ctrl;
    const x0 = cam.x - 8, y0 = cam.y - 8, x1 = cam.x + cam.vw / z + 8, y1 = cam.y + cam.vh / z + 8;
    const G = FLOW_BANDS, groups = Array.from({ length: G }, () => new Path2D());
    for (let e = 0; e < this.edgeCount; e++) {
      const f = this.flowOf(e);
      if (f < 0.05 || this.t1[e] > this.simT) continue;
      const ax = sg[e * 4], ay = sg[e * 4 + 1], bx = sg[e * 4 + 2], by = sg[e * 4 + 3];
      if ((ax < x0 && bx < x0) || (ax > x1 && bx > x1) || (ay < y0 && by < y0) || (ay > y1 && by > y1)) continue;
      const p = groups[Math.min(G - 1, Math.floor(f * G))];
      // Drawn from upstream to downstream so the dashes run with the flow.
      if (this.Q[e] > 0) { p.moveTo(ax, ay); p.bezierCurveTo(cp[e * 4], cp[e * 4 + 1], cp[e * 4 + 2], cp[e * 4 + 3], bx, by); }
      else { p.moveTo(bx, by); p.bezierCurveTo(cp[e * 4 + 2], cp[e * 4 + 3], cp[e * 4], cp[e * 4 + 1], ax, ay); }
    }
    ctx.lineCap = 'butt';
    for (let g = 0; g < G; g++) {
      const f = (g + 0.5) / G;
      ctx.strokeStyle = `rgba(${flowColour(f)},0.95)`;
      ctx.lineWidth = Math.max(0.5, (0.8 + 1.4 * f) / z);
      ctx.setLineDash([4 / z, 7 / z]);
      // Speed on screen: a crawl for a trickle, quick in the busiest trunks.
      ctx.lineDashOffset = -this.flowClock * (DASH_SLOW + (DASH_FAST - DASH_SLOW) * f * f) / z;
      ctx.stroke(groups[g]);
    }
    ctx.setLineDash([]);
    ctx.lineCap = 'round';
  }

  // --- Growing tips -------------------------------------------------------------------

  // Each growing tip: the cord extends smoothly toward where it's heading.
  drawFans(ctx, cam) {
    const P = this.placed;
    if (!P) return;
    const z = cam.zoom;
    const vx0 = cam.x - 20, vy0 = cam.y - 20, vx1 = cam.x + cam.vw / z + 20, vy1 = cam.y + cam.vh / z + 20;
    const stems = new Map();
    for (let k = 0; k < P.length; k += PL) {
      if (P[k + 9] !== 1) continue;
      const ex = P[k + 6], ey = P[k + 7];
      if (ex < vx0 || ex > vx1 || ey < vy0 || ey > vy1) continue;
      // A starving tip is drawn faded, like the cord it's on.
      const b = P[k + 11] + (P[k + 10] === 2 ? WSTEP * Math.round(STARVE_FADE * WSTEPS) : 0);
      let stem = stems.get(b);
      if (!stem) stems.set(b, (stem = new Path2D()));
      stem.moveTo(P[k], P[k + 1]);
      stem.bezierCurveTo(P[k + 2], P[k + 3], P[k + 4], P[k + 5], ex, ey);
    }
    // Same style as the finished cord it becomes, so nothing changes when
    // it completes.
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const k of [...stems.keys()].sort((a, b) => a - b)) this.strokeKey(ctx, k, stems.get(k), z, false);
  }

  // Resource view: tips simply extend as thin lines.
  drawTipLines(ctx, cam) {
    const P = this.placed;
    if (!P) return;
    const p = new Path2D();
    for (let k = 0; k < P.length; k += PL) {
      if (P[k + 9] !== 1) continue;
      p.moveTo(P[k], P[k + 1]);
      p.bezierCurveTo(P[k + 2], P[k + 3], P[k + 4], P[k + 5], P[k + 6], P[k + 7]);
    }
    ctx.strokeStyle = `rgba(${RES_EMPTY.join(',')},0.8)`;
    ctx.lineWidth = Math.max(0.35, 0.6 / cam.zoom);
    ctx.stroke(p);
  }

  // --- Spore -----------------------------------------------------------------

  // Planted spores, pulsing gently in their species' colour until they
  // germinate.
  drawSpore(ctx, z, now) {
    const pulse = (Math.sin(now / 400) + 1) / 2;
    for (const s of this.planted) {
      const c = ((this.speciesView ? VIEW : CORD)[s.sp] || CORD[0]).join(',');
      ctx.fillStyle = `rgba(${c},0.95)`;
      ctx.beginPath();
      ctx.arc(s.x, s.y, Math.max(1.6, 2.5 / z), 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(${c},${0.25 + 0.5 * pulse})`;
      ctx.lineWidth = Math.max(0.8, 1.2 / z);
      ctx.beginPath();
      ctx.arc(s.x, s.y, Math.max(6, 9 / z) * (1 + pulse * 0.4), 0, Math.PI * 2);
      ctx.stroke();
    }
  }
}

function hash01(n) {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// A cord's direction where it arrives: its own direction, bent by a fixed
// amount that depends only on where it starts (so it's known as soon as the
// cord starts growing).
function endDir(ax, ay, dx, dy) {
  const L = Math.hypot(dx, dy) || 1;
  const h = hash01(Math.imul((ax * 16) | 0, 73856093) ^ Math.imul((ay * 16) | 0, 19349663));
  const w = (h - 0.5) * WOBBLE;
  const c = Math.cos(w), s = Math.sin(w);
  return [(dx * c - dy * s) / L, (dx * s + dy * c) / L];
}

// Flow colour: blue (little) through green to orange (most).
function flowColour(f) {
  const stops = [[80, 140, 235], [110, 220, 170], [255, 170, 60]];
  const t = Math.max(0, Math.min(1, f)) * 2, i = Math.min(1, Math.floor(t)), u = t - i;
  return stops[i].map((v, k) => Math.round(v + (stops[i + 1][k] - v) * u)).join(',');
}

function cubicAt(ax, ay, c1x, c1y, c2x, c2y, bx, by, t) {
  const m = 1 - t, a = m * m * m, b = 3 * m * m * t, c = 3 * m * t * t, d = t * t * t;
  return [a * ax + b * c1x + c * c2x + d * bx, a * ay + b * c1y + c * c2y + d * by];
}

// The part of a cubic curve (P: p0, c1, c2, p3) from its start to t.
function splitCubic(P, t) {
  if (t >= 1) return P;
  const l = (a, b) => a + (b - a) * t;
  const x01 = l(P[0], P[2]), y01 = l(P[1], P[3]);
  const x12 = l(P[2], P[4]), y12 = l(P[3], P[5]);
  const x23 = l(P[4], P[6]), y23 = l(P[5], P[7]);
  const x012 = l(x01, x12), y012 = l(y01, y12);
  const x123 = l(x12, x23), y123 = l(y12, y23);
  return [P[0], P[1], x01, y01, x012, y012, l(x012, x123), l(y012, y123)];
}
