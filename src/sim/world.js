// Procedural world generation: a cross-section of woodland soil.
// Everything is in grid cells (see config GW x GH). Shapes are kept as
// polygons too, so the renderer can draw them crisply.

import { GW, GH, GROUND_ROW } from '../config.js';
import { AIR, LITTER, LOAM, SAND, CLAY_LOAM, CLAY, ROCK, WOOD, FC } from '../soilTypes.js';
import { makeRng, subSeed } from '../rng.js';
import { wave1d, pointInPoly, rectPoly, blobPoly } from '../noise.js';
import { FOOD_KINDS, isLoose } from './foods.js';

export function generateWorld(seed) {
  const rng = makeRng(subSeed(seed, 'world'));
  const N = GW * GH;
  const type = new Uint8Array(N);
  const food = new Int16Array(N).fill(-1); // index into foods, or -1
  const moisture = new Float32Array(N);
  const nutrient = new Float32Array(N);

  const at = (x, y) => y * GW + x;

  // --- Ground line and leaf litter ---------------------------------------
  const groundWave = wave1d(rng, GW, 70, 1.6);
  const litterWave = wave1d(rng, GW, 45, 1.2);
  const ground = new Int16Array(GW);     // first mineral-soil row
  const litterTop = new Int16Array(GW);  // first litter row

  // Leaf piles: thicker litter, rich in nutrients. Placed first so litter
  // thickness can bulge under them.
  const foods = [];
  const piles = [];
  const nPiles = rng.int(3, 5);
  for (let k = 0; k < nPiles; k++) {
    piles.push({ cx: rng.range(40, GW - 40), half: rng.range(14, 30), h: rng.range(3, 6) });
  }

  for (let x = 0; x < GW; x++) {
    ground[x] = Math.round(GROUND_ROW + groundWave(x));
    let thick = 3.5 + litterWave(x);
    for (const p of piles) {
      const d = Math.abs(x - p.cx) / p.half;
      if (d < 1) thick += p.h * (1 - d * d);
    }
    litterTop[x] = ground[x] - Math.max(2, Math.round(thick));
  }

  // --- Mineral soil layers -------------------------------------------------
  const subWave = wave1d(rng, GW, 40, 9);
  const deepWave = wave1d(rng, GW, 55, 7);
  for (let x = 0; x < GW; x++) {
    const sub = Math.round(95 + subWave(x));
    const deep = Math.round(165 + deepWave(x));
    for (let y = 0; y < GH; y++) {
      let t;
      if (y < litterTop[x]) t = AIR;
      else if (y < ground[x]) t = LITTER;
      else if (y < sub) t = LOAM;
      else if (y < deep) t = CLAY_LOAM;
      else t = CLAY;
      type[at(x, y)] = t;
    }
  }

  // Sand pockets: fast-draining lenses in the upper soil.
  const sandPolys = [];
  for (let k = rng.int(4, 7); k > 0; k--) {
    const poly = blobPoly(rng, rng.range(20, GW - 20), rng.range(GROUND_ROW + 15, 140),
      rng.range(8, 22), rng.range(0.3, 0.55), rng.range(-0.3, 0.3));
    sandPolys.push(poly);
    fillPoly(poly, (i) => { if (type[i] !== AIR && type[i] !== LITTER) type[i] = SAND; });
  }

  // --- Rocks ---------------------------------------------------------------
  const rocks = [];
  const addRock = (cx, cy, r) => {
    const poly = blobPoly(rng, cx, cy, r, rng.range(0.55, 0.85), rng.range(0, Math.PI), 16);
    rocks.push(poly);
    fillPoly(poly, (i) => { if (type[i] !== AIR && type[i] !== LITTER) type[i] = ROCK; });
  };
  for (let k = rng.int(2, 3); k > 0; k--) addRock(rng.range(60, GW - 60), rng.range(120, 220), rng.range(10, 17));
  for (let k = rng.int(28, 40); k > 0; k--) {
    const r = rng.range(1.5, 6);
    addRock(rng.range(5, GW - 5), rng.range(GROUND_ROW + 8 + r, GH - 4), r);
  }

  // --- Food sources ----------------------------------------------------------
  // Leaf piles become food: their litter cells are marked.
  for (const p of piles) {
    const id = foods.length;
    const cells = [];
    for (let x = Math.max(0, Math.floor(p.cx - p.half)); x < Math.min(GW, Math.ceil(p.cx + p.half)); x++) {
      for (let y = litterTop[x]; y < ground[x]; y++) {
        const i = at(x, y);
        if (type[i] === LITTER) { food[i] = id; cells.push(i); }
      }
    }
    foods.push({ id, kind: 'leaves', cx: p.cx, half: p.half, h: p.h, cells, leach: 0.0009 });
  }

  // Buried branches: dead wood in the topsoil.
  for (let k = rng.int(1, 2); k > 0; k--) {
    const len = rng.range(40, 80);
    const thick = rng.range(3, 4.5);
    const cx = rng.range(len / 2 + 10, GW - len / 2 - 10);
    const cy = rng.range(GROUND_ROW + 14, 75);
    const poly = rectPoly(cx, cy, len, thick, rng.range(-0.35, 0.35));
    const id = foods.length;
    const cells = [];
    fillPoly(poly, (i) => { type[i] = WOOD; food[i] = id; cells.push(i); });
    foods.push({ id, kind: 'branch', poly, len, thick, cells, leach: 0.00035 });
  }

  // A fallen log lying on the litter, slightly sunk in.
  {
    const len = rng.range(120, 180);
    const diam = rng.range(12, 15);
    const x0 = Math.round(rng.range(30, GW - len - 30));
    const x1 = Math.round(x0 + len);
    let base = 0;
    for (let x = x0; x < x1; x++) base = Math.max(base, litterTop[x]);
    const bottom = base + 1;               // sunk one row into the litter
    const top = Math.round(bottom - diam);
    const id = foods.length;
    const cells = [];
    for (let x = x0; x < x1; x++) {
      // Rounded ends.
      const e = Math.min(x - x0, x1 - 1 - x);
      const inset = e < 3 ? 3 - e : 0;
      for (let y = top + inset; y <= bottom - Math.floor(inset / 2); y++) {
        const i = at(x, y);
        type[i] = WOOD; food[i] = id; cells.push(i);
      }
    }
    foods.push({ id, kind: 'log', x0, x1, top, bottom, diam, cells, leach: 0.0004 });
  }

  // --- Derived data ----------------------------------------------------------
  // Topmost non-air cell per column (where rain lands, where evaporation acts).
  const surface = new Int16Array(GW);
  for (let x = 0; x < GW; x++) {
    let y = 0;
    while (y < GH && type[at(x, y)] === AIR) y++;
    surface[x] = y;
  }

  // Per-cell food stock, so food can be eaten away piece by piece.
  const cellStock = new Float32Array(N);
  for (const f of foods) {
    const per = f.kind === 'leaves' ? 0.6 : 1.0;
    for (const i of f.cells) cellStock[i] = per;
    f.perCell = per;
  }

  // Halo: non-food, water-holding cells touching a food cell. Nutrients
  // leach from the touching food cell into these.
  for (const f of foods) buildHalo({ type, food }, f);

  // --- Initial moisture and nutrients -----------------------------------------
  for (let y = 0; y < GH; y++) {
    for (let x = 0; x < GW; x++) {
      const i = at(x, y);
      const t = type[i];
      const depth = Math.max(0, y - ground[x]);
      // Dead wood starts soaked: it's a water store for the soil beneath.
      moisture[i] = t === WOOD ? 0.85 : FC[t] * Math.min(1, 0.55 + depth / 200);
      let n = 0;
      if (t === LITTER) n = 0.22;
      else if (t === LOAM) n = 0.16 * Math.exp(-depth / 60);
      else if (t === SAND) n = 0.05;
      else if (t === CLAY_LOAM) n = 0.06;
      else if (t === CLAY) n = 0.03;
      if (food[i] !== -1) n = 0; // food stock is tracked on the food itself
      nutrient[i] = n;
    }
  }

  // Each food cell crumbles away at its own point (share eaten), so eaten
  // edges look ragged. Shared by the simulation and the drawing.
  const crumble = new Float32Array(food.length);
  let h = 2166136261;
  for (let i = 0; i < food.length; i++) {
    h = Math.imul(h ^ i, 16777619) >>> 0;
    crumble[i] = 0.4 + ((h >>> 8) & 1023) / 1023 * 0.45;
  }

  const w = {
    seed, type, food, cellStock, moisture, nutrient, ground, litterTop, surface,
    foods, rocks, sandPolys, crumble,
  };
  // Last year's leftovers lying in the litter: a thin, half-rotted carpet
  // of last autumn's leaves, twigs, a few cones and nuts.
  const lrng = makeRng(subSeed(seed, 'leftovers'));
  for (let k = 0; k < 4; k++) dropCarpet(w, lrng, 0.3, 0.45);
  dropSmall(w, lrng, 'twig', lrng.int(8, 14));
  dropSmall(w, lrng, 'cone', lrng.int(2, 5));
  dropSmall(w, lrng, 'nut', lrng.int(2, 4));
  for (const f of foods) if (f.kind in FOOD_KINDS || f.carpet) for (const i of f.cells) nutrient[i] = 0;
  return w;

  function fillPoly(poly, fn) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let k = 0; k < poly.length; k += 2) {
      minX = Math.min(minX, poly[k]); maxX = Math.max(maxX, poly[k]);
      minY = Math.min(minY, poly[k + 1]); maxY = Math.max(maxY, poly[k + 1]);
    }
    for (let y = Math.max(0, Math.floor(minY)); y <= Math.min(GH - 1, Math.ceil(maxY)); y++) {
      for (let x = Math.max(0, Math.floor(minX)); x <= Math.min(GW - 1, Math.ceil(maxX)); x++) {
        if (pointInPoly(x + 0.5, y + 0.5, poly)) fn(at(x, y));
      }
    }
  }
}

// Halo of a food source, stored as pairs: soil cell, the food cell next to it.
function buildHalo(w, f) {
  const seen = new Set();
  const halo = [], src = [];
  for (const i of f.cells) {
    const x = i % GW, y = (i / GW) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= GW || ny >= GH) continue;
      const j = ny * GW + nx;
      const t = w.type[j];
      if (w.food[j] === -1 && t !== AIR && t !== ROCK && !seen.has(j)) {
        seen.add(j);
        halo.push(j);
        src.push(i);
      }
    }
  }
  f.halo = Int32Array.from(halo);
  f.haloSrc = Int32Array.from(src);
  f.stock = f.cells.length * f.perCell;
  f.initialStock = f.stock;
}

// Leaf fall: a few patches of fresh leaves land on the litter. Each is a new
// food source in the litter's top three rows, where there's no food already.
// Returns the new foods.
export function dropLeaves(w, rng, patches = 3) {
  const added = [];
  for (let tries = 0; added.length < patches && tries < 40; tries++) {
    const cx = rng.int(10, GW - 10), half = rng.int(8, 18);
    const cells = [];
    for (let x = Math.max(0, cx - half); x < Math.min(GW, cx + half); x++) {
      for (let y = w.litterTop[x]; y < Math.min(w.ground[x], w.litterTop[x] + 3); y++) {
        const i = y * GW + x;
        // Free litter, or where earlier fallen leaves (or the last of a
        // rotted branch) have gone.
        const f0 = w.food[i] === -1 ? null : w.foods[w.food[i]];
        const spent = f0 && (isLoose(f0.kind) || f0.fell) && (w.cellStock[i] <= 0.02 || (w.crumbled && w.crumbled[i]));
        if ((w.type[i] === LITTER || (spent && f0.fell)) && (!f0 || spent)) cells.push(i);
      }
    }
    if (cells.length < half * 3) continue; // mostly taken (another pile, the log)
    const id = w.foods.length;
    const f = { id, kind: 'fallen', cx, half, cells, leach: 0.0004, perCell: 1.0 };
    for (const i of cells) {
      const old = w.food[i];
      if (old !== -1) { w.foods[old].stock -= Math.max(0, w.cellStock[i]); w.foods[old].cells = w.foods[old].cells.filter((c) => c !== i); }
      w.food[i] = id; w.cellStock[i] = f.perCell;
      if (w.crumbled) w.crumbled[i] = 0;
      if (w.gone) w.gone[i] = 0;
      if (w.type[i] !== LITTER) { w.type[i] = LITTER; (w.reshaped ||= new Set()).add(old); }
    }
    w.foods.push(f);
    buildHalo(w, f);
    added.push(f);
  }
  return added;
}

// Windfall: a dead branch or, now and then, a whole trunk comes down and
// lies on the litter, a new food base for the colony. Shaped like the
// starting log (rounded ends, sunk a row into the litter), at a free spot:
// no food heaped there already, except what's been eaten away. Returns the
// new food, or null if there was nowhere for it.
export function dropWood(w, rng) {
  let big = rng() < 0.15;
  let len = Math.round(big ? rng.range(100, 160) : rng.range(40, 90));
  // Where it can come down: not on solid wood that's still sound (a log
  // crushes leaves and litter under it, and lands across wood that's
  // rotted soft, but it won't balance on a sound log). The open stretches
  // of floor, with a little room either side:
  // (A piece of wood counts as sound until it has lost a third of what it
  // held, eaten or rotted.)
  const sound = (f) => {
    f.full ??= f.cells.length * f.perCell;
    return f.stock > (2 / 3) * f.full;
  };
  const blocked = new Uint8Array(GW);
  for (let x = 0; x < GW; x++) {
    for (let y = 0; y < w.ground[x]; y++) {
      const i = y * GW + x, fid = w.food[i];
      if (fid === -1 || (w.gone && w.gone[i])) continue;
      const f = w.foods[fid];
      if ((f.kind === 'log' || f.kind === 'branch') && sound(f)) { blocked[x] = 1; break; }
    }
  }
  const gaps = [];
  for (let x = 10; x < GW - 10;) {
    if (blocked[x]) { x++; continue; }
    const a = x;
    while (x < GW - 10 && !blocked[x]) x++;
    const g0 = a === 10 ? a : a + 4, g1 = x === GW - 10 ? x : x - 4; // (room beside wood)
    if (g1 - g0 >= 30) gaps.push([g0, g1]);
  }
  if (!gaps.length) return null;
  // If nothing this long fits, what comes down is a shorter branch that does.
  const widest = Math.max(...gaps.map(([a, b]) => b - a));
  if (len > widest) { len = widest; big = false; }
  const fits = gaps.filter(([a, b]) => b - a >= len);
  let pick = rng() * fits.reduce((s, [a, b]) => s + (b - a - len + 1), 0);
  let x0 = fits[0][0];
  for (const [a, b] of fits) {
    const n = b - a - len + 1;
    if (pick < n) { x0 = a + Math.floor(pick); break; }
    pick -= n;
  }
  const x1 = x0 + len;
  const diam = Math.round(big ? rng.range(10, 14) : len < 40 ? rng.range(4, 6) : rng.range(5, 8));
  {
    let base = 0;
    for (let x = x0; x < x1; x++) base = Math.max(base, w.litterTop[x]);
    const bottom = base + 1, top = bottom - diam;
    const id = w.foods.length;
    const f = { id, kind: 'log', x0, x1, top, bottom, diam, cells: [], leach: 0.0004, perCell: 1.0, fell: true };
    for (let x = x0; x < x1; x++) {
      const e = Math.min(x - x0, x1 - 1 - x);
      const inset = e < 3 ? 3 - e : 0;
      for (let y = top + inset; y <= bottom - Math.floor(inset / 2); y++) {
        const i = y * GW + x;
        const old = w.food[i];
        if (old !== -1) {
          w.foods[old].stock -= Math.max(0, w.cellStock[i]);
          w.foods[old].cells = w.foods[old].cells.filter((c) => c !== i);
          (w.reshaped ||= new Set()).add(old); // its columns need working out again
        }
        w.type[i] = WOOD; w.food[i] = id; w.cellStock[i] = f.perCell;
        if (w.gone) w.gone[i] = 0;
        if (w.crumbled) w.crumbled[i] = 0;
        f.cells.push(i);
      }
      if (w.surface) w.surface[x] = Math.min(w.surface[x], top + inset);
    }
    f.full = f.cells.length * f.perCell;
    w.foods.push(f);
    buildHalo(w, f);
    return f;
  }
}

// --- Small things that land through the year -------------------------------------
// (foods.js: catkins and bud scales, twigs, nuts, cones.) Each lies in the
// top two rows of the litter on cells that are free (no food, or food
// that's been eaten away), and is its own small food. Returns the new
// foods (none if there was no room).

// Is litter cell i free for something to land on? Free litter, anything
// small that's been eaten away, or (for something solid: a twig, cone or
// nut, which lands on top) fresh fallen leaves, which it then lies on.
function freeLitter(w, i, solid) {
  if (w.type[i] !== LITTER) return false;
  const fid = w.food[i];
  if (fid === -1) return true;
  const f0 = w.foods[fid];
  if (solid && f0.kind === 'fallen') return true;
  return isLoose(f0.kind) && (w.cellStock[i] <= 0.02 || (w.crumbled && w.crumbled[i]));
}

// Is soil cell i free for a dead root?
function freeSoil(w, i) {
  const t = w.type[i];
  if (t === AIR || t === ROCK || t === WOOD || t === LITTER) return false;
  const fid = w.food[i];
  if (fid === -1) return true;
  return isLoose(w.foods[fid].kind) && (w.cellStock[i] <= 0.02 || (w.crumbled && w.crumbled[i]));
}

function claimCells(w, f, cells) {
  for (const i of cells) {
    const old = w.food[i];
    if (old !== -1) { w.foods[old].stock -= Math.max(0, w.cellStock[i]); w.foods[old].cells = w.foods[old].cells.filter((c) => c !== i); }
    w.food[i] = f.id; w.cellStock[i] = f.perCell;
    if (w.crumbled) w.crumbled[i] = 0;
    if (w.gone) w.gone[i] = 0;
  }
  f.cells = cells;
  w.foods.push(f);
  buildHalo(w, f);
}

function newSmall(w, kind) {
  const K = FOOD_KINDS[kind];
  return { id: w.foods.length, kind, cells: [], leach: K.leach, perCell: K.perCell };
}

// One item: a twig (a run of cells along the litter), a cone (two cells
// wide), a scatter of nuts, or a scatter of catkins and bud scales.
function dropOne(w, rng, kind) {
  for (let tries = 0; tries < 20; tries++) {
    const cx = rng.int(6, GW - 6);
    const row = (x) => w.litterTop[x] + (rng() < 0.7 ? 0 : 1);
    let cells = [];
    if (kind === 'root') {
      // A short dead root a little way into the topsoil, angling down.
      const depth = rng.int(2, 14), n = rng.int(2, 5), dx = rng() < 0.5 ? -1 : 1;
      for (let k = 0; k < n; k++) {
        const x = cx + (rng() < 0.6 ? k * dx : 0), y = w.ground[Math.min(GW - 1, Math.max(0, x))] + depth + k;
        if (x < 1 || x >= GW - 1 || y >= GH) break;
        cells.push(y * GW + x);
      }
      if (cells.length < 2 || !cells.every((i) => freeSoil(w, i))) continue;
    } else if (kind === 'twig' || kind === 'cone') {
      const n = kind === 'twig' ? rng.int(3, 10) : 2;
      const r = rng() < 0.7 ? 0 : 1;
      for (let x = cx; x < Math.min(GW - 2, cx + n); x++) cells.push((w.litterTop[x] + r) * GW + x);
      if (!cells.every((i) => freeLitter(w, i, true))) continue;
    } else {
      // A scatter over a stretch of litter.
      const n = kind === 'nut' ? rng.int(2, 6) : rng.int(10, 24);
      const half = kind === 'nut' ? rng.int(4, 9) : rng.int(8, 16);
      const seen = new Set();
      for (let k = 0; k < n * 3 && cells.length < n; k++) {
        const x = Math.min(GW - 2, Math.max(1, cx + rng.int(-half, half)));
        const i = row(x) * GW + x;
        if (!seen.has(i) && freeLitter(w, i, kind === 'nut')) { seen.add(i); cells.push(i); }
      }
      if (cells.length < Math.min(2, n)) continue;
    }
    const f = newSmall(w, kind);
    claimCells(w, f, cells);
    return f;
  }
  return null;
}

export function dropSmall(w, rng, kind, count) {
  const added = [];
  for (let k = 0; k < count; k++) {
    const f = dropOne(w, rng, kind);
    if (f) added.push(f);
  }
  return added;
}

// --- The leaf carpet --------------------------------------------------------------
// Leaves cover the whole floor, not just heaps. Each autumn drop lands
// across a wide stretch of the world (share of its width) on the top rows
// of the litter: on bare litter, on what's left of last year's leaves
// (topping it up), on eaten-away twigs and the like. It doesn't bury the
// leaf heaps, the wood, or small things still there. Returns the new food,
// or null.
export const CARPET_ROWS = 2;
export function dropCarpet(w, rng, share, fresh = 1.0) {
  const span = Math.round(GW * share);
  const x0 = rng.int(0, GW - 1);
  const cells = [], stock = [];
  for (let k = 0; k < span; k++) {
    const x = (x0 + k) % GW;
    // Patchy edges and gaps: wind drops more in some places than others.
    if (rng() < 0.08) continue;
    const rows = CARPET_ROWS + (rng() < 0.3 ? 1 : 0);
    for (let y = w.litterTop[x]; y < Math.min(w.ground[x], w.litterTop[x] + rows); y++) {
      const i = y * GW + x;
      if (w.type[i] !== LITTER) continue;
      const fid = w.food[i];
      let left = 0;
      if (fid !== -1) {
        const f0 = w.foods[fid];
        const spent = w.cellStock[i] <= 0.02 || (w.crumbled && w.crumbled[i]);
        if (f0.kind === 'fallen') left = spent ? 0 : Math.max(0, w.cellStock[i]);
        else if (!(isLoose(f0.kind) && spent)) continue;
      }
      cells.push(i);
      stock.push(Math.min(1.0, left + fresh));
    }
  }
  if (!cells.length) return null;
  const f = { id: w.foods.length, kind: 'fallen', cx: x0 + span / 2, half: span / 2, cells: [], leach: 0.0004, perCell: 1.0, carpet: true };
  claimCells(w, f, cells);
  cells.forEach((i, k) => { w.cellStock[i] = stock[k]; });
  f.stock = stock.reduce((a, b) => a + b, 0);
  f.initialStock = f.stock;
  return f;
}
