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

const SEG = 6;
const TIP_STRIDE = 10; // x, y, angle, progress, rate, idle, id, segment start, node, segment length
const PL = 12;        // placed tip: p0, c1, c2, end (x,y each), angle, show, idle, width bucket
const WOBBLE = 0.7;   // largest bend at a cord's end (radians, full range)
const BUCKETS = [
  // Young cords are barely more than a single hypha; only well-used ones
  // become bright, thick ropes.
  { maxD: 0.75, w: 0.2, a: 0.26 },
  { maxD: 0.95, w: 0.28, a: 0.34 },
  { maxD: 1.2, w: 0.45, a: 0.46 },
  { maxD: 1.5, w: 0.7, a: 0.6 },
  // Thick cords stay a little translucent (a bright core is added on top).
  { maxD: 1.9, w: 1.0, a: 0.66 },
  { maxD: 2.4, w: 1.3, a: 0.7 },
  { maxD: 3.0, w: 1.6, a: 0.73 },
  { maxD: 3.5, w: 1.95, a: 0.75 },
  { maxD: Infinity, w: 2.3, a: 0.77 },
];
const CACHE_MS = 66;

export class NetworkView {
  constructor() {
    this.cache = document.createElement('canvas');
    this.cctx = this.cache.getContext('2d');
    this.lastNow = 0;
    this.clear();
  }

  clear() {
    this.segs = null;
    this.edgeCount = 0;
    this.tips = null;
    this.spore = null;
    this.cacheKey = '';
    this.cacheCam = null;
    this.cacheSimT = -Infinity;
    this.simT = undefined;
    this.fronts = null;
    this.stemLen = null;
    this.dirty = true;
    this.withering = [];
    this.rateMin = 60;
  }

  setWorld(world) {
    this.world = world;
  }

  set(snap, now) {
    const { nodeX: x, nodeY: y, edgeA: a, edgeB: b, edgeD: D, edgeQ: Q } = snap;
    const n = a.length;
    const segs = new Float32Array(n * 4);
    const bucket = new Uint8Array(n);
    for (let e = 0; e < n; e++) {
      segs[e * 4] = x[a[e]]; segs[e * 4 + 1] = y[a[e]];
      segs[e * 4 + 2] = x[b[e]]; segs[e * 4 + 3] = y[b[e]];
      let k = 0;
      while (D[e] > BUCKETS[k].maxD) k++;
      bucket[e] = k;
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
    this.ea = a;
    this.tout = tout;
    // Which nodes are inside the log (wood above the ground).
    if (this.world) {
      const t = this.world.type, wn = new Uint8Array(x.length);
      for (let i = 0; i < x.length; i++) {
        const c = Math.floor(y[i] / CELL) * GW + Math.floor(x[i] / CELL);
        wn[i] = t[c] === WOOD ? 1 : 0;
      }
      this.woodNode = wn;
    }
    // How far each idle cord has withered (0 healthy .. 3 nearly dead):
    // it carries nothing, is past its first day, and has thinned.
    const wl = new Uint8Array(n);
    for (let e = 0; e < n; e++) {
      if (Math.abs(Q[e]) > 0.02 || snap.minute - snap.edgeT1[e] < 1440) continue;
      wl[e] = Math.max(0, Math.min(3, Math.ceil((0.56 - D[e]) / 0.16 * 3)));
    }
    this.wither = wl;
    if (snap.dying && snap.dying.length) this.addDying(snap.dying, segs, n, snap.minute);
    this.ctrl = ctrl;
    this.segs = segs;
    this.bucket = bucket;
    this.edgeCount = n;
    this.D = D;
    this.nodeX = x;
    this.nodeY = y;
    this.t0 = snap.edgeT0;
    this.t1 = snap.edgeT1;
    this.owner = snap.edgeOwner;
    this.snapMinute = snap.minute;
    this.tips = snap.tips;
    this.spore = snap.spore;
    this.dirty = true;
  }

  // night: 0 (midday) .. 1 (night). resourceView: the analytic glow view.
  draw(ctx, cam, resourceView, now, dpr, speed, night, state) {
    const dt = this.lastNow ? Math.min(0.1, (now - this.lastNow) / 1000) : 0;
    this.lastNow = now;
    this.tickClock(state, now, dt, speed);

    if (this.edgeCount > 0) {
      const W = ctx.canvas.width, H = ctx.canvas.height;
      const camKey = `${cam.x},${cam.y},${cam.zoom}`;
      if (camKey !== this.lastCamKey) { this.lastCamKey = camKey; this.camMovedT = now; }
      const moving = now - (this.camMovedT || 0) < 140;
      const key = `${camKey},${resourceView},${W},${H}`;
      // Big networks are re-cached less often; tips and glow stay live.
      const every = Math.min(1200, Math.max(CACHE_MS, this.edgeCount / 15));
      const stale = key !== this.cacheKey;
      const needs = !this.cacheCam || this.cacheView !== resourceView || this.cache.width !== W || this.cache.height !== H ||
        (stale && !moving) || (!stale && this.dirty && now - (this.cacheT || 0) > every) ||
        (!moving && this.liveCount > 2500 && now - (this.cacheT || 0) > CACHE_MS * 3);
      if (needs) {
        this.renderCache(cam, resourceView, dpr, W, H);
        this.cacheKey = key;
        this.cacheCam = { x: cam.x, y: cam.y, zoom: cam.zoom };
        this.cacheView = resourceView;
        this.cacheT = now;
      }
      // Draw the cache, shifted and scaled if the camera has moved since it
      // was made (while panning or zooming, before it's redrawn).
      const cc = this.cacheCam;
      const k = cam.zoom / cc.zoom;
      const ox = (cc.x - cam.x) * cam.zoom * dpr, oy = (cc.y - cam.y) * cam.zoom * dpr;
      ctx.save();
      ctx.setTransform(k, 0, 0, k, ox, oy);
      if (resourceView) ctx.globalCompositeOperation = 'lighter';
      ctx.drawImage(this.cache, 0, 0);
      this.cacheShift = { k, ox, oy };
      ctx.restore();
    }

    this.drawLive(ctx, cam, resourceView);
    if (!resourceView) this.drawWithering(ctx, cam);
    this.placeTips();
    if (!resourceView) this.drawFans(ctx, cam);
    else this.drawTipLines(ctx, cam);

    this.drawSpore(ctx, cam.zoom, now);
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
  drawLive(ctx, cam, glowView) {
    this.fronts = new Map();
    this.liveCount = 0;
    if (!this.edgeCount || this.simT === undefined) return;
    const T = this.simT, C = this.cacheSimT;
    const t0 = this.t0, t1 = this.t1, sg = this.segs, cp = this.ctrl, bk = this.bucket, own = this.owner;
    const z = cam.zoom;
    const x0 = cam.x - 16, y0 = cam.y - 16, x1 = cam.x + cam.vw / z + 16, y1 = cam.y + cam.vh / z + 16;
    let paths = null;
    const P = new Float32Array(8);
    for (let e = 0; e < this.edgeCount; e++) {
      if (t1[e] <= C || t0[e] >= T) continue;
      this.liveCount++;
      P[0] = sg[e * 4]; P[1] = sg[e * 4 + 1]; P[2] = cp[e * 4]; P[3] = cp[e * 4 + 1];
      P[4] = cp[e * 4 + 2]; P[5] = cp[e * 4 + 3]; P[6] = sg[e * 4 + 2]; P[7] = sg[e * 4 + 3];
      let q = P;
      if (t1[e] > T) {
        // Still growing on screen: the first part of its final curve.
        let u = t1[e] > t0[e] ? (T - t0[e]) / (t1[e] - t0[e]) : 1;
        // Never shorter than this tip's growing end was last drawn.
        const sl = this.stemLen && this.stemLen.get(own[e]);
        if (sl && Math.abs(sl[0] - t0[e]) < 0.01 && sl[2] > 0) u = Math.max(u, Math.min(1, sl[1] / sl[2]));
        q = splitCubic(P, u);
        if (own[e] > 0) this.fronts.set(own[e], [q[6], q[7], Math.atan2(q[7] - q[5], q[6] - q[4])]);
      }
      if ((q[0] < x0 && q[6] < x0) || (q[0] > x1 && q[6] > x1) || (q[1] < y0 && q[7] < y0) || (q[1] > y1 && q[7] > y1)) continue;
      if (!paths) paths = BUCKETS.map(() => null);
      const p = paths[bk[e]] || (paths[bk[e]] = new Path2D());
      p.moveTo(q[0], q[1]);
      p.bezierCurveTo(q[2], q[3], q[4], q[5], q[6], q[7]);
    }
    if (!paths) return;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let k = 0; k < BUCKETS.length; k++) {
      if (!paths[k]) continue;
      const b = BUCKETS[k];
      if (glowView) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = `rgba(150,255,225,${b.a})`;
        ctx.lineWidth = Math.max(b.w, (0.4 + 0.08 * k) / z);
        ctx.stroke(paths[k]);
        ctx.globalCompositeOperation = 'source-over';
        continue;
      }
      ctx.strokeStyle = `rgba(236,226,206,${b.a * 0.9})`;
      ctx.lineWidth = Math.max(b.w * 0.85, (0.3 + 0.07 * k) / z);
      ctx.stroke(paths[k]);
    }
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
      const d = p >= 0 ? Math.max(0.55, this.D[p] * 0.85) : 0.55;
      let bk = 0;
      while (d > BUCKETS[bk].maxD) bk++;
      out[k + 11] = bk;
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

    // Visible cords, by width bucket.
    const m = 16 / cam.zoom;
    const x0 = cam.x - m, y0 = cam.y - m;
    const x1 = cam.x + cam.vw / cam.zoom + m, y1 = cam.y + cam.vh / cam.zoom + m;
    const paths = BUCKETS.map(() => new Path2D());
    const sg = this.segs, bk = this.bucket;
    // Only cords finished by the display time; newer ones are drawn live.
    const T = this.simT === undefined ? Infinity : this.simT;
    this.cacheSimT = T;
    const t1 = this.t1;
    // Cords inside the log go in a separate, fainter set (they're inside the
    // wood); failing cords in their own duller sets.
    const cp = this.ctrl, wood = this.woodNode;
    const pathsIn = BUCKETS.map(() => new Path2D());
    const WL = this.wither;
    const pathsW = [null, new Path2D(), new Path2D(), new Path2D()];
    const done = (e) => !t1 || t1[e] <= T;
    for (let e = 0; e < this.edgeCount; e++) {
      if (!done(e)) continue;
      const ax = sg[e * 4], ay = sg[e * 4 + 1], bx = sg[e * 4 + 2], by = sg[e * 4 + 3];
      if ((ax < x0 && bx < x0) || (ax > x1 && bx > x1) || (ay < y0 && by < y0) || (ay > y1 && by > y1)) continue;
      const p = WL[e] ? pathsW[WL[e]] : (wood && wood[this.ea[e]] ? pathsIn : paths)[bk[e]];
      p.moveTo(ax, ay);
      p.bezierCurveTo(cp[e * 4], cp[e * 4 + 1], cp[e * 4 + 2], cp[e * 4 + 3], bx, by);
    }

    if (glowView) {
      c.setTransform(z, 0, 0, z, -cam.x * z, -cam.y * z);
      c.lineCap = 'round';
      c.globalCompositeOperation = 'lighter';
      for (let k = 0; k < BUCKETS.length; k++) {
        const b = BUCKETS[k];
        c.strokeStyle = 'rgba(90,255,200,0.07)';
        c.lineWidth = Math.max(b.w * 4, 3 / cam.zoom);
        c.stroke(paths[k]);
        c.strokeStyle = `rgba(150,255,225,${b.a})`;
        c.lineWidth = Math.max(b.w, (0.4 + 0.08 * k) / cam.zoom);
        c.stroke(paths[k]);
      }
      c.globalCompositeOperation = 'source-over';
      this.dirty = false;
      return;
    }

    // Plain cream cords: no haze, no glow.
    c.setTransform(z, 0, 0, z, -cam.x * z, -cam.y * z);
    c.lineCap = 'round';
    c.lineJoin = 'round';
    for (let k = 0; k < BUCKETS.length; k++) {
      const b = BUCKETS[k];
      const w = Math.max(b.w * 0.85, (0.3 + 0.07 * k) / cam.zoom);
      c.strokeStyle = `rgba(236,226,206,${b.a * 0.9})`;
      c.lineWidth = w;
      c.stroke(paths[k]);
      c.strokeStyle = `rgba(236,226,206,${b.a * 0.35})`;
      c.stroke(pathsIn[k]);
      if (k < 3) {
        // Withering cords: duller, browner and fainter as they fail.
        const lv = k + 1, f = lv / 3;
        c.strokeStyle = `rgba(${226 - 70 * f | 0},${214 - 66 * f | 0},${194 - 56 * f | 0},${0.3 - 0.08 * f})`;
        c.lineWidth = Math.max(0.2, 0.32 / cam.zoom);
        c.stroke(pathsW[lv]);
      }
      // Thick cords: a brighter strand down the middle gives them body.
      if (k >= 4) {
        c.strokeStyle = 'rgba(255,251,242,0.22)';
        c.lineWidth = w * 0.35;
        c.stroke(paths[k]);
      }
    }
    this.dirty = false;
  }

  // --- Growing tips -------------------------------------------------------------------

  // Each growing tip: the cord extends smoothly toward where it's heading.
  drawFans(ctx, cam) {
    const P = this.placed;
    if (!P) return;
    const z = cam.zoom;
    const vx0 = cam.x - 20, vy0 = cam.y - 20, vx1 = cam.x + cam.vw / z + 20, vy1 = cam.y + cam.vh / z + 20;
    const stems = BUCKETS.map(() => null);
    for (let k = 0; k < P.length; k += PL) {
      if (P[k + 9] !== 1) continue;
      const ex = P[k + 6], ey = P[k + 7];
      if (ex < vx0 || ex > vx1 || ey < vy0 || ey > vy1) continue;
      const b = P[k + 11];
      const stem = stems[b] || (stems[b] = new Path2D());
      stem.moveTo(P[k], P[k + 1]);
      stem.bezierCurveTo(P[k + 2], P[k + 3], P[k + 4], P[k + 5], ex, ey);
    }
    // Same style as the finished cord it becomes, so nothing changes when
    // it completes.
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let k = 0; k < BUCKETS.length; k++) {
      if (!stems[k]) continue;
      ctx.strokeStyle = `rgba(236,226,206,${BUCKETS[k].a * 0.9})`;
      ctx.lineWidth = Math.max(BUCKETS[k].w * 0.85, (0.3 + 0.07 * k) / z);
      ctx.stroke(stems[k]);
    }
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
    ctx.strokeStyle = 'rgba(150,255,225,0.6)';
    ctx.lineWidth = Math.max(0.35, 0.6 / cam.zoom);
    ctx.stroke(p);
  }

  // --- Spore -----------------------------------------------------------------

  // The spore, pulsing gently until it germinates.
  drawSpore(ctx, z, now) {
    const s = this.spore;
    if (!s || s.germinated) return;
    const pulse = (Math.sin(now / 400) + 1) / 2;
    ctx.fillStyle = 'rgba(255,248,230,0.95)';
    ctx.beginPath();
    ctx.arc(s.x, s.y, Math.max(1.6, 2.5 / z), 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = `rgba(255,248,230,${0.25 + 0.5 * pulse})`;
    ctx.lineWidth = Math.max(0.8, 1.2 / z);
    ctx.beginPath();
    ctx.arc(s.x, s.y, Math.max(6, 9 / z) * (1 + pulse * 0.4), 0, Math.PI * 2);
    ctx.stroke();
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
