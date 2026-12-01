// Mushrooms, drawn from the sim's fruiting state, in each species' style
// (species.js fruit.style):
//
// 'tuft' (sulphur tuft):
// Each cluster is a tuft of a few caps on curved stems, laid out from its
// seed. How far it has grown is what the colony has paid for (p): a pin,
// then a rounded yellow button, then a cap that flattens and spreads as it
// opens. Mature caps shed spores (their gills darken, and a dusting of
// purple-brown spores settles below); then they droop, brown and rot away.
// An aborted pin shrivels where it stands.
//
// 'single' (clouded agaric): one to three big caps standing apart on stout
// pale stems. A grey-brown dome that opens wide and flat, the middle
// slightly sunken, with crowded pale cream gills; its spores are pale.

import { SPECIES } from '../sim/species.js';

const STEM = [228, 214, 150], STEM_BASE = [150, 112, 60];
const CAP = [222, 190, 62], CAP_MID = [204, 138, 50];
const GILL_YOUNG = [196, 196, 110], GILL_RIPE = [70, 54, 52];
const ROT = [96, 72, 46];
const SPORE = [74, 52, 58];
// Spores in the air catch the light: a pale dusty brown, so a puff shows
// against the dark wood and night sky.
const SPORE_AIR = [196, 178, 160];
// Clouded agaric.
const C_CAP = [150, 144, 136], C_CAP_MID = [112, 104, 96];
const C_STEM = [226, 220, 204], C_GILL = [232, 224, 196], C_SPORE = [236, 228, 206];

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const rgb = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const smooth = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };

function rand(seed) {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

// The caps of a cluster: where each stands, how tall and wide it gets,
// which way it leans and how late it starts.
function layout(seed, style, size = 1) {
  const r = rand(seed);
  if (style === 'single') {
    // A loose group: a few big caps a hand's width apart.
    const n = Math.max(1, Math.round((1 + Math.floor(r() * 3)) * Math.sqrt(size)));
    const caps = [];
    for (let j = 0; j < n; j++) {
      caps.push({
        dx: j === 0 ? 0 : (r() < 0.5 ? -1 : 1) * (18 + r() * 26),
        size: (j === 0 ? 1.25 : 0.9) + r() * 0.3,
        lean: (r() - 0.5) * 0.12,
        delay: j === 0 ? 0 : r() * 0.3,
        bend: (r() - 0.5) * 0.3,
      });
    }
    return caps;
  }
  // (A bigger investment is a bigger cluster.)
  const n = Math.max(2, Math.round((3 + Math.floor(r() * 5)) * size));
  const caps = [];
  for (let j = 0; j < n; j++) {
    const dx = (r() - 0.5) * 34;
    caps.push({
      dx,
      size: 0.6 + r() * 0.5,
      lean: dx * 0.03 + (r() - 0.5) * 0.25,
      delay: j === 0 ? 0 : r() * 0.35,
      bend: (r() - 0.5) * 0.6,
    });
  }
  // Tallest in the middle, drawn back to front.
  caps.sort((a, b) => Math.abs(b.dx) - Math.abs(a.dx));
  return caps;
}

export class MushroomView {
  constructor() {
    this.items = new Map(); // id -> { f, caps, p (shown), t (shown) }
    this.puffs = [];        // spore puffs in the air
  }

  // Spore puffs from the sim: each drifts on the wind from its cap to where
  // it lands (taking or not is the sim's business: a colony that takes
  // starts growing there).
  addPuffs(evts, now) {
    for (const e of evts || []) {
      if (this.puffs.length > 40) break;
      const dist = Math.abs(e.tx - e.fx);
      this.puffs.push({ ...e, t0: now, dur: 1800 + Math.min(2600, dist * 3), seed: Math.random() * 1e6 });
    }
  }

  drawPuffs(ctx, now) {
    if (!this.puffs.length) return;
    this.puffs = this.puffs.filter((p) => now - p.t0 < p.dur);
    for (const p of this.puffs) {
      const u = (now - p.t0) / p.dur;
      const lift = 40 + Math.abs(p.tx - p.fx) * 0.25;
      const r = rand(Math.floor(p.seed));
      for (let k = 0; k < 26; k++) {
        // Each spore a little behind or ahead, spread around the puff.
        const uk = clamp01(u * 1.15 - r() * 0.15);
        const x = p.fx + (p.tx - p.fx) * uk + (r() - 0.5) * 14 * Math.sin(uk * Math.PI);
        const y = p.fy + (p.ty - p.fy) * uk * uk - lift * Math.sin(uk * Math.PI) + (r() - 0.5) * 10 * Math.sin(uk * Math.PI);
        const a = 0.55 * Math.sin(Math.min(1, uk * 1.3) * Math.PI) + (uk > 0.95 ? 0.2 : 0);
        if (a <= 0.02) continue;
        ctx.fillStyle = rgb(SPORE_AIR, a);
        ctx.fillRect(x - 1.1, y - 1.1, 2.2, 2.2);
      }
    }
  }

  set(fruits) {
    const seen = new Set();
    for (const f of fruits || []) {
      seen.add(f.id);
      let m = this.items.get(f.id);
      const style = (SPECIES[f.sp ?? 0] || SPECIES[0]).fruit.style;
      if (!m) this.items.set(f.id, (m = { caps: layout(f.seed, style, f.size || 1), style, p: 0, t: 0 }));
      m.f = f;
    }
    for (const id of this.items.keys()) if (!seen.has(id)) this.items.delete(id);
  }

  clear() { this.items.clear(); this.puffs = []; }

  // Ease shown growth toward the sim's, so it grows smoothly between
  // snapshots (a cluster takes days; a snapshot comes several times a
  // second of sim time).
  // topAt: the settling surface of food heaped above the ground (world y
  // at x, 0 where there's none), so stems stand on what's left of it.
  draw(ctx, cam, dtS, topAt) {
    if (!this.items.size) return;
    const x0 = cam.x - 60, x1 = cam.x + cam.vw / cam.zoom + 60;
    const k = Math.min(1, dtS * 1.5);
    for (const m of this.items.values()) {
      const f = m.f;
      m.p += (f.p - m.p) * k;
      m.t += (f.t - m.t) * k;
      if (f.x < x0 || f.x > x1) continue;
      this.drawCluster(ctx, m, f, topAt);
    }
  }

  drawCluster(ctx, m, f, topAt) {
    // The ground under a stem: the food's surface where there is one, else
    // the top of the soil (from the sim); set a little into it.
    const ground = (x) => { const t = topAt ? topAt(x) : 0; return (t > 0 ? t : f.y) + 1.5; };
    const ripe = f.phase === 'mature' ? m.t : f.phase === 'collapse' ? 1 : 0;
    const fall = f.phase === 'collapse' ? m.t : 0;
    const wither = f.phase === 'abort' ? m.t : 0;
    // Spores settled on the surface under the caps.
    const single = m.style === 'single';
    if (ripe > 0) {
      ctx.fillStyle = rgb(single ? C_SPORE : SPORE, (single ? 0.25 : 0.35) * ripe * (1 - fall));
      ctx.beginPath();
      ctx.ellipse(f.x, ground(f.x) - 0.5, single ? 34 : 26, 3, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    if (single) {
      for (const c of m.caps) {
        const g = clamp01((m.p - c.delay) / (1 - c.delay));
        if (g <= 0.01) continue;
        const bx = f.x + c.dx;
        this.drawSingle(ctx, bx, ground(bx), c, g, ripe, fall, wither);
      }
      return;
    }
    for (const c of m.caps) {
      // This cap's own growth: later caps start later and catch up.
      const g = clamp01((m.p - c.delay) / (1 - c.delay));
      if (g <= 0.01) continue;
      // (A tuft: the stems rise from nearly one point and lean apart.)
      const bx = f.x + c.dx * 0.25;
      this.drawCap(ctx, bx, ground(bx), c, g, ripe, fall, wither);
    }
  }

  drawCap(ctx, bx, by, c, g, ripe, fall, wither) {
    const s = c.size * (1 - 0.35 * wither);
    // Stem height and cap width grow with the cap; opening flattens it.
    const pin = smooth(0, 0.15, g);
    const open = smooth(0.5, 1, g);
    const h = s * (2 + 22 * smooth(0.08, 0.85, g)) * (1 - 0.55 * fall) * (1 - 0.5 * wither);
    const w = s * (1.5 + 5 * smooth(0.1, 0.5, g) + 5 * open) * (1 - 0.2 * fall);
    const capH = w * (0.85 - 0.4 * open);
    // Lean outward, and droop as it collapses.
    const ang = c.lean * (0.3 + 0.7 * g) + Math.sign(c.lean || 1) * 0.9 * fall;
    const tx = bx + Math.sin(ang) * h, ty = by - Math.cos(ang) * h;
    const mx = bx + Math.sin(ang * 0.5 + c.bend * 0.3) * h * 0.5, my = by - h * 0.55;
    const brown = Math.max(fall, wither);
    const alpha = 1 - smooth(0.6, 1, Math.max(fall, wither));
    if (alpha <= 0.02) return;
    // Stem: a tapered curve.
    const sw = Math.max(0.8, w * 0.16);
    ctx.strokeStyle = rgb(mix(mix(STEM, STEM_BASE, 0.25), ROT, brown), alpha);
    ctx.lineCap = 'round';
    ctx.lineWidth = sw;
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.quadraticCurveTo(mx, my, tx, ty);
    ctx.stroke();
    // Gills: a band under an opening cap.
    if (open > 0.05) {
      ctx.fillStyle = rgb(mix(mix(GILL_YOUNG, GILL_RIPE, ripe), ROT, brown), alpha);
      ctx.beginPath();
      ctx.ellipse(tx, ty, w * 0.92, Math.max(0.6, capH * 0.22), ang, 0, Math.PI);
      ctx.fill();
    }
    // Cap: a dome, sulphur yellow with a tawny centre.
    ctx.save();
    ctx.translate(tx, ty);
    ctx.rotate(ang);
    ctx.fillStyle = rgb(mix(CAP, ROT, brown), alpha);
    ctx.beginPath();
    ctx.ellipse(0, 0, w, Math.max(pin * 1.5, capH), 0, Math.PI, 0);
    ctx.fill();
    if (g > 0.2) {
      ctx.fillStyle = rgb(mix(CAP_MID, ROT, brown), alpha * smooth(0.2, 0.6, g));
      ctx.beginPath();
      ctx.ellipse(0, -capH * 0.55, w * 0.5, capH * 0.45, 0, Math.PI, 0);
      ctx.fill();
    }
    ctx.restore();
  }

  // A clouded agaric: stout pale stem, broad grey cap that opens flat with
  // a slightly sunken middle, pale gills running a little down the stem.
  drawSingle(ctx, bx, by, c, g, ripe, fall, wither) {
    const s = c.size * (1 - 0.35 * wither);
    const pin = smooth(0, 0.15, g);
    const open = smooth(0.45, 1, g);
    const h = s * (2 + 17 * smooth(0.08, 0.8, g)) * (1 - 0.5 * fall) * (1 - 0.5 * wither);
    const w = s * (1.8 + 6 * smooth(0.1, 0.5, g) + 6 * open) * (1 - 0.15 * fall);
    const capH = w * (0.8 - 0.45 * open);
    const ang = c.lean * (0.3 + 0.7 * g) + Math.sign(c.lean || 1) * 0.6 * fall;
    const tx = bx + Math.sin(ang) * h, ty = by - Math.cos(ang) * h;
    const mx = bx + Math.sin(ang * 0.5 + c.bend * 0.3) * h * 0.5, my = by - h * 0.5;
    const brown = Math.max(fall, wither);
    const alpha = 1 - smooth(0.6, 1, brown);
    if (alpha <= 0.02) return;
    // Stem: stout, a little swollen at the base.
    const sw = Math.max(1, w * 0.3);
    ctx.strokeStyle = rgb(mix(C_STEM, ROT, brown), alpha);
    ctx.lineCap = 'round';
    ctx.lineWidth = sw;
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.quadraticCurveTo(mx, my, tx, ty);
    ctx.stroke();
    ctx.fillStyle = rgb(mix(C_STEM, ROT, brown), alpha);
    ctx.beginPath();
    ctx.ellipse(bx, by - sw * 0.4, sw * 0.75, sw * 0.6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.save();
    ctx.translate(tx, ty);
    ctx.rotate(ang);
    // Gills: pale, crowded, running a little down onto the stem.
    if (open > 0.05) {
      ctx.fillStyle = rgb(mix(C_GILL, ROT, brown), alpha);
      ctx.beginPath();
      ctx.moveTo(-w * 0.95, 0);
      ctx.quadraticCurveTo(-sw * 1.2, w * 0.08, -sw * 0.5, w * 0.16);
      ctx.lineTo(sw * 0.5, w * 0.16);
      ctx.quadraticCurveTo(sw * 1.2, w * 0.08, w * 0.95, 0);
      ctx.closePath();
      ctx.fill();
    }
    // Cap: a grey dome that opens flat, its middle sinking slightly and
    // darker, the margin paler.
    const top = Math.max(pin * 1.6, capH);
    const dip = top * 0.35 * open;
    ctx.fillStyle = rgb(mix(C_CAP, ROT, brown), alpha);
    ctx.beginPath();
    // (The margin stays rolled under a little, even when open.)
    ctx.moveTo(-w * 0.94, 0.4);
    ctx.bezierCurveTo(-w * 1.04, -top * 0.9, -w * 0.45, -top * 1.3 + dip, 0, -top * 1.3 + dip);
    ctx.bezierCurveTo(w * 0.45, -top * 1.3 + dip, w * 1.04, -top * 0.9, w * 0.94, 0.4);
    ctx.closePath();
    ctx.fill();
    if (g > 0.2) {
      ctx.fillStyle = rgb(mix(C_CAP_MID, ROT, brown), alpha * smooth(0.2, 0.6, g) * 0.6);
      ctx.beginPath();
      ctx.ellipse(0, -top * 1.3 + dip + top * 0.15, w * 0.35, top * 0.22, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}
