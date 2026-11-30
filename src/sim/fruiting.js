// Fruiting: mushrooms.
//
// The species is modelled on sulphur tuft (Hypholoma fasciculare), a
// cord-forming wood decomposer that fruits in clusters on the wood and
// leaf litter it has colonized, in autumn after rain. A cluster starts as
// a pin where a well-stocked food base meets the surface; the colony then
// pays for it, drawing reserves to that node through the network like a
// large, hungry tip. Fully paid for, it opens, sheds spores for a few days,
// then collapses and rots back into the soil as nutrients. If supply
// fails before it's half built, the pin aborts and withers.

import { GW, GH, CELL } from '../config.js';
import { AIR, FC, WOOD } from '../soilTypes.js';
import { yearDay } from '../season.js';
import { soilTemp } from './environment.js';

const SEASON = [170, 268];   // year days when it can fruit (late summer to the end of autumn)
const TEMP = [5, 17];        // °C near the surface
const WET = 0.5;             // moisture (relative to the soil's normal) needed at the base
const FULL = 0.5;            // how full of reserves the food base must be
const COST = 24;             // biomass to build a cluster
export const FRUIT_PULL = 0.25; // how hard a growing cluster draws on its node, per hour
const MAX_LIVE = 6;
const SPACING = 30;          // cells between clusters
const TRY_CHANCE = 0.2;      // chance per slow step of looking for a place to fruit
const NEAR_SURFACE = 3;      // cells below the surface a base can be
const MATURE_H = 5 * 24;     // shedding spores
const COLLAPSE_H = 4 * 24;   // collapsing and rotting
const ABORT_H = 3 * 24;      // a failed pin withering away
const STALL_H = 72;          // no supply this long, before half built: abort
const BASE_STOCK = 0.3;      // food left in the base's cell (so it isn't about to crumble)
const RESERVE_NEEDED = 6 * COST;  // a struggling colony doesn't fruit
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
export function startFruiting(net, rng, minute) {
  const yd = yearDay(minute);
  if (yd < SEASON[0] || yd > SEASON[1]) return;
  const T = soilTemp(minute, 0);
  if (T < TEMP[0] || T > TEMP[1]) return;
  const live = net.fruits.filter((f) => f.phase !== 'gone');
  if (live.length >= MAX_LIVE || rng() > TRY_CHANCE) return;
  const w = net.world;
  let best = -1, bestF = FULL;
  for (let i = 0; i < net.nodeCount; i++) {
    if (!net.nAlive[i]) continue;
    const v = net.nV[i] + net.nBcap[i];
    if (!(v > 0)) continue;
    const full = (net.nS[i] + net.nB[i]) / v;
    if (full < bestF) continue;
    const gx = Math.floor(net.nx[i] / CELL), gy = Math.floor(net.ny[i] / CELL);
    const c = gy * GW + gx;
    // Sulphur tuft fruits from wood (the first log, buried branches, windfall).
    if (w.food[c] === -1 || w.type[c] !== WOOD || w.cellStock[c] <= BASE_STOCK) continue;
    if (gy - surfaceRow(w, gx) > NEAR_SURFACE) continue;
    if (w.moisture[c] / Math.max(0.2, FC[w.type[c]]) < WET) continue;
    if ((net.pools[net.nComp[i]] || 0) < RESERVE_NEEDED) continue;
    if (live.some((f) => Math.abs(f.gx - gx) < SPACING)) continue;
    best = i; bestF = full;
  }
  if (best < 0) return;
  const gx = Math.floor(net.nx[best] / CELL);
  net.fruits.push({
    id: net.nextFruitId++, node: best, gx,
    x: net.nx[best], y: surfaceRow(w, gx) * CELL,
    phase: 'grow', stock: 0, cost: COST, h: 0, stallH: 0, pull: FRUIT_PULL,
    seed: Math.floor(rng() * 1e9),
  });
}

// Each slow step: growth, opening, shedding, collapse.
export function stepFruits(net, dtH) {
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
    } else if (f.phase === 'mature' && f.h >= MATURE_H) {
      f.phase = 'collapse'; f.h = 0;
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
    id: f.id, x: f.x, y: f.y, seed: f.seed, phase: f.phase,
    p: Math.min(1, f.stock / f.cost),
    t: f.phase === 'mature' ? f.h / MATURE_H : f.phase === 'collapse' ? f.h / COLLAPSE_H : f.phase === 'abort' ? f.h / ABORT_H : 0,
  }));
}
