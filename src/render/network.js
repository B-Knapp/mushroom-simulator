// Draws the fungal network.
//
// Look: plain, smooth cream lines. Every line is a real cord in the
// simulation; thickness and brightness follow its thickness there. Cords
// meander a little and bend smoothly through their joints.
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
const TIP_STRIDE = 8; // x, y, angle, progress, rate, idle, id, segment start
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

    // Each cord meanders: its middle is pushed sideways by a fixed amount
    // (from its position, so it stays put between updates).
    const mid = new Float32Array(n * 2);
    for (let e = 0; e < n; e++) {
      const ax = segs[e * 4], ay = segs[e * 4 + 1], bx = segs[e * 4 + 2], by = segs[e * 4 + 3];
      const len = Math.hypot(bx - ax, by - ay) || 1;
      const off = (hash01(((ax * 7) | 0) * 92821 + ((ay * 7) | 0) * 68917 + ((bx * 7) | 0)) - 0.5) * Math.min(3.2, len * 0.55);
      mid[e * 2] = (ax + bx) / 2 - (by - ay) / len * off;
      mid[e * 2 + 1] = (ay + by) / 2 + (bx - ax) / len * off;
    }
    this.mid = mid;
    this.ea = a;
    this.eb = b;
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
    this.segs = segs;
    this.bucket = bucket;
    this.joints = buildJoints(x.length, a, b, n);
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

  // Cords that just died don't vanish: they shrink back toward the living
  // network, breaking up and browning as they go. Within a dead branch the
  // far end goes first, so the whole branch visibly retracts.
  addDying(d, segs, n, minute) {
    const key = (x, y) => Math.round(x * 4) * 100000 + Math.round(y * 4);
    const alive = new Set();
    for (let e = 0; e < n; e++) {
      alive.add(key(segs[e * 4], segs[e * 4 + 1]));
      alive.add(key(segs[e * 4 + 2], segs[e * 4 + 3]));
    }
    const m = d.length / 5;
    const ends = new Map(); // endpoint key -> dying cords touching it
    const kA = new Float64Array(m), kB = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      kA[i] = key(d[i * 5], d[i * 5 + 1]); kB[i] = key(d[i * 5 + 2], d[i * 5 + 3]);
      for (const k of [kA[i], kB[i]]) { if (!ends.has(k)) ends.set(k, []); ends.get(k).push(i); }
    }
    // Walk outward from where dead cords meet the living network.
    const depth = new Int32Array(m).fill(-1), anchorA = new Uint8Array(m);
    let queue = [];
    for (let i = 0; i < m; i++) {
      if (alive.has(kA[i])) { depth[i] = 0; anchorA[i] = 1; queue.push(i); }
      else if (alive.has(kB[i])) { depth[i] = 0; queue.push(i); }
    }
    while (queue.length) {
      const next = [];
      for (const i of queue) {
        const far = anchorA[i] ? kB[i] : kA[i];
        for (const j of ends.get(far)) {
          if (depth[j] >= 0) continue;
          depth[j] = depth[i] + 1;
          anchorA[j] = kA[j] === far ? 1 : 0;
          next.push(j);
        }
      }
      queue = next;
    }
    let maxDepth = 0;
    for (let i = 0; i < m; i++) maxDepth = Math.max(maxDepth, depth[i]);
    // Timing in sim minutes, stretched so it stays visible at high speed.
    const dur = Math.max(8 * 60, this.rateMin * 1.4);
    const step = Math.min(dur * 0.5, (this.rateMin * 4) / Math.max(1, maxDepth));
    for (let i = 0; i < m; i++) {
      // Store with the anchored end first; free-floating pieces just crumble.
      const a = anchorA[i] || depth[i] < 0;
      const o = i * 5;
      const [ax, ay, bx, by] = a ? [d[o], d[o + 1], d[o + 2], d[o + 3]] : [d[o + 2], d[o + 3], d[o], d[o + 1]];
      const delay = depth[i] < 0 ? 0 : (maxDepth - depth[i]) * step;
      this.withering.push({ ax, ay, bx, by, start: minute + delay, dur, free: depth[i] < 0 });
    }
    if (this.withering.length > 20000) this.withering.splice(0, this.withering.length - 20000);
  }

  drawWithering(ctx, cam) {
    const W = this.withering;
    if (!W.length || this.simT === undefined) return;
    const T = this.simT, z = cam.zoom;
    const LEVELS = 5;
    const paths = Array.from({ length: LEVELS }, () => new Path2D());
    let keep = 0;
    for (let i = 0; i < W.length; i++) {
      const w = W[i];
      const u = (T - w.start) / w.dur;
      if (u >= 1) continue;
      W[keep++] = w;
      const uu = Math.max(0, u);
      // Shrink from the free end back toward the anchored end.
      const f = w.free ? 1 : 1 - uu;
      paths[Math.min(LEVELS - 1, Math.floor(uu * LEVELS))].moveTo(w.ax, w.ay);
      paths[Math.min(LEVELS - 1, Math.floor(uu * LEVELS))].lineTo(w.ax + (w.bx - w.ax) * f, w.ay + (w.by - w.ay) * f);
    }
    W.length = keep;
    ctx.lineCap = 'butt';
    for (let k = 0; k < LEVELS; k++) {
      const u = (k + 0.5) / LEVELS;
      // Browner, fainter and more broken up as it goes.
      ctx.strokeStyle = `rgba(${200 - 50 * u | 0},${190 - 52 * u | 0},${172 - 46 * u | 0},${0.55 * (1 - u * 0.75)})`;
      ctx.lineWidth = Math.max(0.3, 0.45 / z);
      ctx.setLineDash([2.2 * (1 - u) + 0.4, 0.4 + 2.4 * u]);
      ctx.stroke(paths[k]);
    }
    ctx.setLineDash([]);
    ctx.lineCap = 'round';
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
    const t0 = this.t0, t1 = this.t1, sg = this.segs, bk = this.bucket, own = this.owner;
    const z = cam.zoom;
    const x0 = cam.x - 16, y0 = cam.y - 16, x1 = cam.x + cam.vw / z + 16, y1 = cam.y + cam.vh / z + 16;
    let paths = null;
    for (let e = 0; e < this.edgeCount; e++) {
      if (t1[e] <= C || t0[e] >= T) continue;
      this.liveCount++;
      const ax = sg[e * 4], ay = sg[e * 4 + 1];
      let bx = sg[e * 4 + 2], by = sg[e * 4 + 3];
      let through = true;
      if (t1[e] > T) {
        through = false;
        const u = t1[e] > t0[e] ? (T - t0[e]) / (t1[e] - t0[e]) : 1;
        bx = ax + (bx - ax) * u; by = ay + (by - ay) * u;
        if (own[e] > 0) this.fronts.set(own[e], [bx, by, Math.atan2(sg[e * 4 + 3] - ay, sg[e * 4 + 2] - ax)]);
      }
      if ((ax < x0 && bx < x0) || (ax > x1 && bx > x1) || (ay < y0 && by < y0) || (ay > y1 && by > y1)) continue;
      if (!paths) paths = BUCKETS.map(() => null);
      const p = paths[bk[e]] || (paths[bk[e]] = new Path2D());
      p.moveTo(ax, ay);
      if (through) p.lineTo(this.mid[e * 2], this.mid[e * 2 + 1]);
      p.lineTo(bx, by);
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

  // Where each tip is at the display time: stem start and end, heading,
  // and whether to draw it. Stride 7: sx, sy, ex, ey, ang, show (0 none,
  // 1 stem + fan, 2 fan only), idle.
  placeTips() {
    const t = this.tips;
    if (!t || !t.length || this.simT === undefined) { this.placed = null; return; }
    const n = t.length / TIP_STRIDE;
    const out = this.placed && this.placed.length === n * 7 ? this.placed : new Float32Array(n * 7);
    const T = this.simT, M = this.snapMinute;
    // Last drawn length per tip, so a stem never shrinks within a segment
    // when a tip slows down between snapshots.
    const prev = this.stemLen || new Map(), cur = new Map();
    for (let k = 0, i = 0; i < t.length; i += TIP_STRIDE, k += 7) {
      const x = t[i], y = t[i + 1], ang = t[i + 2], acc = t[i + 3], rate = t[i + 4], s = t[i + 7];
      out[k + 6] = t[i + 5];
      if (T < s) {
        // This tip's newest segment hasn't started yet on screen: its front is
        // still on a cord that's being drawn.
        const f = this.fronts.get(t[i + 6]);
        if (f) { out[k] = out[k + 2] = f[0]; out[k + 1] = out[k + 3] = f[1]; out[k + 4] = f[2]; out[k + 5] = 2; }
        else out[k + 5] = 0;
        continue;
      }
      let ext = T <= M ? (M > s ? acc * (T - s) / (M - s) : 0) : acc + rate * (T - M) / 60;
      ext = Math.max(0, Math.min(SEG, ext));
      const pv = prev.get(t[i + 6]);
      if (pv && pv[0] === s && pv[1] > ext) ext = pv[1];
      cur.set(t[i + 6], [s, ext]);
      out[k] = x; out[k + 1] = y;
      out[k + 2] = x + Math.cos(ang) * ext; out[k + 3] = y + Math.sin(ang) * ext;
      out[k + 4] = ang; out[k + 5] = 1;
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
    // Each cord is drawn as two halves meeting at its middle. Where exactly
    // two cords meet at a node, the two halves become one smooth curve
    // through the node, so cords bend instead of zigzagging.
    const J = this.joints;
    const done = (e) => !t1 || t1[e] <= T;
    // Curves leave each cord's middle along the cord's own direction, so
    // neighbouring pieces meet without a kink. Cords inside the log go in a
    // separate, fainter set: they're inside the wood.
    const MID = this.mid, EA = this.ea;
    const wood = this.woodNode;
    const pathsIn = BUCKETS.map(() => new Path2D());
    this.pathsIn = pathsIn;
    const WL = this.wither;
    const pathsW = [null, new Path2D(), new Path2D(), new Path2D()];
    // Unit direction along cord e, pointing from its middle toward node v,
    // scaled by a third of that half's length.
    const handle = (e, v) => {
      const dx = sg[e * 4 + 2] - sg[e * 4], dy = sg[e * 4 + 3] - sg[e * 4 + 1];
      const len = Math.hypot(dx, dy) || 1;
      const s = (EA[e] === v ? -1 : 1) * 0.35 * 0.5;
      return [dx * s, dy * s, len];
    };
    for (let j = 0; j < J.length; j += 3) {
      const v = J[j], e1 = J[j + 1], e2 = J[j + 2];
      const vx = this.nodeX[v], vy = this.nodeY[v];
      if (vx < x0 || vx > x1 || vy < y0 || vy > y1) continue;
      const set = wood && wood[v] ? pathsIn : paths;
      const lv1 = WL[e1], lv2 = e2 >= 0 ? WL[e2] : 0;
      if (e2 >= 0 && done(e1) && done(e2)) {
        const lv = Math.min(lv1, lv2);
        const p = lv ? pathsW[lv] : set[Math.max(bk[e1], bk[e2])];
        const m1x = MID[e1 * 2], m1y = MID[e1 * 2 + 1], m2x = MID[e2 * 2], m2y = MID[e2 * 2 + 1];
        const [h1x, h1y] = handle(e1, v), [h2x, h2y] = handle(e2, v);
        p.moveTo(m1x, m1y);
        p.bezierCurveTo(m1x + h1x, m1y + h1y, m2x + h2x, m2y + h2y, m2x, m2y);
        continue;
      }
      for (const e of e2 >= 0 ? [e1, e2] : [e1]) {
        if (!done(e)) continue;
        const p = WL[e] ? pathsW[WL[e]] : set[bk[e]];
        const mx = MID[e * 2], my = MID[e * 2 + 1];
        const [hx, hy] = handle(e, v);
        p.moveTo(vx, vy);
        p.bezierCurveTo(vx + (mx - vx) * 0.35, vy + (my - vy) * 0.35, mx + hx, my + hy, mx, my);
      }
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
    const stem = new Path2D();
    for (let k = 0; k < P.length; k += 7) {
      const show = P[k + 5];
      if (!show) continue;
      const ex = P[k + 2], ey = P[k + 3];
      if (ex < vx0 || ex > vx1 || ey < vy0 || ey > vy1) continue;
      if (show === 1) { stem.moveTo(P[k], P[k + 1]); stem.lineTo(ex, ey); }
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(236,226,206,0.3)';
    ctx.lineWidth = Math.max(0.3, 0.3 / z);
    ctx.stroke(stem);
  }

  // Resource view: tips simply extend as thin lines.
  drawTipLines(ctx, cam) {
    const P = this.placed;
    if (!P) return;
    const p = new Path2D();
    for (let k = 0; k < P.length; k += 7) {
      if (P[k + 5] !== 1) continue;
      p.moveTo(P[k], P[k + 1]);
      p.lineTo(P[k + 2], P[k + 3]);
    }
    ctx.strokeStyle = 'rgba(150,255,225,0.6)';
    ctx.lineWidth = Math.max(0.35, 0.6 / cam.zoom);
    ctx.stroke(p);
  }

  // --- Foxfire glow -----------------------------------------------------------------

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

// Joints for drawing: for each node, either one smooth pair (node, e1, e2)
// when exactly two cords meet there, or one entry per cord (node, e, -1).
function buildJoints(nNodes, ea, eb, n) {
  const deg = new Uint16Array(nNodes);
  for (let e = 0; e < n; e++) { deg[ea[e]]++; deg[eb[e]]++; }
  const first = new Int32Array(nNodes).fill(-1), second = new Int32Array(nNodes).fill(-1);
  for (let e = 0; e < n; e++) {
    for (const v of [ea[e], eb[e]]) {
      if (deg[v] !== 2) continue;
      if (first[v] < 0) first[v] = e; else second[v] = e;
    }
  }
  const out = [];
  for (let e = 0; e < n; e++) {
    for (const v of [ea[e], eb[e]]) {
      if (deg[v] === 2) { if (first[v] === e && second[v] >= 0) out.push(v, e, second[v]); }
      else out.push(v, e, -1);
    }
  }
  return Int32Array.from(out);
}
