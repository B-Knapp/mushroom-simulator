// Fruiting: mushrooms.
//
// When, where and how each species fruits comes from its settings in
// species.js (sulphur tuft: clusters on wood; clouded agaric: single caps
// from the leaf litter), in autumn after rain. A cluster starts as
// a pin where a well-stocked food base meets the surface; the colony then
// pays for it, drawing reserves to that node through the network like a
// large, hungry tip. Fully paid for, it opens, sheds spores for a few days,
// then collapses and rots back into the soil as nutrients. If supply
// fails before it's half built, the pin aborts and withers.

import { GW, GH, CELL } from '../config.js';
import { AIR, FC, WOOD } from '../soilTypes.js';
import { yearDay } from '../season.js';
import { soilTemp } from './environment.js';
import { seedColony } from './network.js';
import { SPECIES, foodKind, eatRate } from './species.js';

const WET = 0.5;             // moisture (relative to the soil's normal) needed at the base
const FULL = 0.5;            // how full of reserves the food base must be
const COST = 60;             // biomass to build a cluster (scaled per species by fruit.cost): a real investment
export const FRUIT_PULL = 0.25; // how hard a growing cluster draws on its node, per hour
const MAX_LIVE = 14;         // clusters up at once, world-wide
const SPACING = 12;          // cells between clusters
const TRY_CHANCE = 0.2;      // chance per slow step of looking for a place to fruit
const NEAR_SURFACE = 3;      // cells below the surface a base can be
const MATURE_H = 5 * 24;     // shedding spores
const COLLAPSE_H = 4 * 24;   // collapsing and rotting
const ABORT_H = 3 * 24;      // a failed pin withering away
const STALL_H = 72;          // no supply this long, before half built: abort
const BASE_STOCK = 0.3;      // food left in the base's cell (so it isn't about to crumble)
const RESERVE_NEEDED = 3 * COST;  // a struggling colony doesn't fruit
const ROT_BACK = 0.5;        // share of what it cost that returns to the soil

// Top of the ground (or of food heaped on it) in a column, in cells.
function surfaceRow(w, gx) {
  for (let gy = 0; gy < GH; gy++) {
    const c = gy * GW + gx;
    if (w.type[c] !== AIR && !w.gone[c]) return gy;
  }
  return GH;
}

// Now and then a well-stocked food base near the surface puts up a pin.
// Whether a cell is the kind of food a species fruits from, still there.
function fruitsOn(sp, w, c) {
  return w.cellStock[c] > BASE_STOCK && !w.gone[c] && foodKind(w, c) === SPECIES[sp].fruit.on;
}

export function startFruiting(net, rng, minute) {
  const yd = yearDay(minute);
  const T = soilTemp(minute, 0);
  const ready = SPECIES.map((S) => yd >= S.fruit.season[0] && yd <= S.fruit.season[1] && T >= S.fruit.temp[0] && T <= S.fruit.temp[1]);
  if (!ready.some(Boolean)) return;
  const live = net.fruits.filter((f) => f.phase !== 'gone');
  if (live.length >= MAX_LIVE || rng() > TRY_CHANCE) return;
  const w = net.world;
  let best = -1, bestF = FULL;
  for (let i = 0; i < net.nodeCount; i++) {
    if (!net.nAlive[i] || !ready[net.nSp[i]]) continue;
    const v = net.nV[i] + net.nBcap[i];
    if (!(v > 0)) continue;
    const full = (net.nS[i] + net.nB[i]) / v;
    if (full < bestF) continue;
    const gx = Math.floor(net.nx[i] / CELL), gy = Math.floor(net.ny[i] / CELL);
    const c = gy * GW + gx;
    // Each species fruits from its own food: sulphur tuft from wood, the
    // clouded agaric from the leaf litter.
    if (!fruitsOn(net.nSp[i], w, c)) continue;
    if (gy - surfaceRow(w, gx) > NEAR_SURFACE) continue;
    if (w.moisture[c] / Math.max(0.2, FC[w.type[c]]) < WET) continue;
    if ((net.pools[net.nComp[i]] || 0) < RESERVE_NEEDED) continue;
    if (live.some((f) => Math.abs(f.gx - gx) < SPACING)) continue;
    best = i; bestF = full;
  }
  if (best < 0) return;
  const gx = Math.floor(net.nx[best] / CELL);
  const sp = net.nSp[best];
  // The more the colony has saved, the bigger the cluster it puts up (and
  // the more spores it sheds).
  const size = Math.max(0.6, Math.min(2.5, (net.pools[net.nComp[best]] || 0) / (10 * COST)));
  const cost = COST * (SPECIES[sp].fruit.cost || 1) * size;
  net.fruitCount = (net.fruitCount || 0) + 1;
  net.fruits.push({
    id: net.nextFruitId++, node: best, gx, sp,
    x: net.nx[best], y: surfaceRow(w, gx) * CELL,
    phase: 'grow', stock: 0, cost, size, h: 0, stallH: 0, pull: FRUIT_PULL * size,
    seed: Math.floor(rng() * 1e9),
  });
}

// Where a spore of this species can start a colony: food it lives on (eats
// well), still there: for sulphur tuft any wood, from a log to a twig or a
// cone; for the clouded agaric the leaf litter.
const TAKES_ON = 0.3;
function sporeTakesOn(sp, w, c) {
  return w.food[c] !== -1 && w.cellStock[c] > 0.15 && !w.gone[c] && eatRate(sp, w, c) >= TAKES_ON;
}

// Spores. While a cluster sheds (its mature days), now and then a puff of
// spores is carried off on the wind: most of the way a short hop, now and
// then far. Where it lands decides everything. On fresh food of its kind (wood or litter) that no
// colony has claimed, it may take and start a colony of its own; anywhere
// else (soil, leaves, wood already taken) it comes to nothing, as nearly
// all spores do. Each puff is reported for the renderer to show.
const PUFF_CHANCE = 0.15;     // chance per slow step a shedding cluster sends a puff that matters
const DRIFT = 120;            // cells: the typical distance a puff is carried
const SPREAD = 15;            // cells: a puff's spores settle this far either side of where it comes down
const WASH_ROWS = 5;          // rows below the surface rain can carry spores to wood
const CLAIM_RADIUS = 6;       // cells: wood with a colony's node this close is taken
const TAKE_CHANCE = 0.6;      // chance a spore on free wood actually takes

function sporePuff(net, f, rng, minute) {
  const w = net.world;
  const dir = rng() < 0.5 ? -1 : 1;
  const dist = -Math.log(1 - rng() * 0.999) * DRIFT;
  const tx = Math.round(f.gx + dir * dist);
  const ev = { fx: f.x, fy: f.y - 20, tx: tx * CELL + CELL / 2, ty: 0, ok: false };
  net.sporeEvents.push(ev);
  if (tx < 1 || tx >= GW - 1) { ev.tx = Math.max(0, Math.min(GW - 1, tx)) * CELL; ev.ty = f.y - 200; return; }
  ev.ty = surfaceRow(w, tx) * CELL;
  // The puff's spores settle over a stretch either side: the first bit of
  // free food of its kind among them (nearest the middle) is where one may
  // take. (Most come down within a few metres; now and then much further.)
  for (let k = 0; k <= SPREAD; k++) {
    for (const x of k ? [tx - k, tx + k] : [tx]) {
      if (x < 1 || x >= GW - 1) continue;
      // Wood at the surface, or buried just under it (rain washes spores
      // down into the litter and topsoil).
      const top = surfaceRow(w, x);
      let wy = -1;
      for (let y = top; y < Math.min(GH, top + WASH_ROWS); y++) {
        const c = y * GW + x;
        if (sporeTakesOn(f.sp, w, c)) { wy = y; break; }
      }
      if (wy < 0) continue;
      if (nearestNode(net, x * CELL + CELL / 2, wy * CELL + CELL / 2, CLAIM_RADIUS * CELL) >= 0) continue;
      if (rng() > TAKE_CHANCE) return;
      ev.ok = true; ev.tx = x * CELL + CELL / 2; ev.ty = top * CELL;
      ev.gen = seedColony(net, ev.tx, wy * CELL + CELL / 2, rng, minute, f.sp);
      net.sporeTook = (net.sporeTook || 0) + 1;
      return;
    }
  }
}

// Each slow step: growth, opening, shedding, collapse.
export function stepFruits(net, dtH, rng, minute) {
  const w = net.world;
  for (const f of net.fruits) {
    if (f.phase === 'gone') continue;
    f.h += dtH;
    // The ground under it can sink as the food it stands on is eaten.
    f.y = surfaceRow(w, f.gx) * CELL;
    if (f.phase === 'grow') {
      const p = f.stock / f.cost;
      // If the node under it dies (its bit of food crumbled), the cluster
      // draws through the nearest one still there; with none close, it fails.
      if (f.node < 0 || !net.nAlive[f.node]) f.node = nearestNode(net, f.x, f.y + 2 * CELL, 4 * CELL);
      if (f.node < 0) { abort(f); continue; }
      f.stallH = f.stock > (f.lastStock || 0) + 0.01 ? 0 : f.stallH + dtH;
      f.lastStock = f.stock;
      if (f.stallH > STALL_H && p < 0.5) { abort(f); continue; }
      if (p >= 1) { f.phase = 'mature'; f.h = 0; f.pull = 0; }
    } else if (f.phase === 'mature') {
      if (rng && rng() < PUFF_CHANCE * (f.size || 1)) sporePuff(net, f, rng, minute);
      if (f.h >= MATURE_H) { f.phase = 'collapse'; f.h = 0; }
    } else if ((f.phase === 'collapse' && f.h >= COLLAPSE_H) || (f.phase === 'abort' && f.h >= ABORT_H)) {
      rot(w, f, (f.phase === 'collapse' ? ROT_BACK * f.cost : f.stock * ROT_BACK));
      f.phase = 'gone';
    }
  }
  net.fruits = net.fruits.filter((f) => f.phase !== 'gone');
}

function nearestNode(net, x, y, r) {
  let best = -1, bd = r * r;
  for (let i = 0; i < net.nodeCount; i++) {
    if (!net.nAlive[i]) continue;
    const d = (net.nx[i] - x) ** 2 + (net.ny[i] - y) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

function abort(f) {
  f.phase = 'abort'; f.h = 0; f.pull = 0;
}

// What's left rots into the top of the soil around the cluster.
function rot(w, f, amount) {
  const cells = [];
  for (let dx = -3; dx <= 3; dx++) {
    const gx = f.gx + dx;
    if (gx < 0 || gx >= GW) continue;
    const top = surfaceRow(w, gx);
    for (let dy = 0; dy < 3; dy++) if (top + dy < GH) cells.push((top + dy) * GW + gx);
  }
  if (!cells.length) return;
  const each = amount / cells.length / 6; // (biomass to nutrient: about what absorbing it gives back)
  for (const c of cells) w.nutrient[c] = Math.min(1, w.nutrient[c] + each);
}

// For the renderer: where each cluster is and how far along.
export function fruitSnapshot(net) {
  return net.fruits.map((f) => ({
    id: f.id, sp: f.sp, x: f.x, y: f.y, seed: f.seed, phase: f.phase, size: f.size || 1,
    p: Math.min(1, f.stock / f.cost),
    t: f.phase === 'mature' ? f.h / MATURE_H : f.phase === 'collapse' ? f.h / COLLAPSE_H : f.phase === 'abort' ? f.h / ABORT_H : 0,
  }));
}
