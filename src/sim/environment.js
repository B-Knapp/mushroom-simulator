// Environment update: water and dissolved nutrients in the soil grid.
//
// Moisture is stored per cell as saturation (0..1 of pore space), which is
// what the fungus and the moisture view read. The water itself is moved on
// a coarse grid of 4x4-cell blocks, which keeps it cheap:
//   1. each block adds up the water in its cells (so water the cords
//      carried between cells is counted)
//   2. rain soaks into the surface blocks; what doesn't fit goes a little
//      deeper, the rest runs off
//   3. gravity drains water above field capacity downward, faster in
//      permeable soil; water blocked below spills sideways
//   4. capillary wicking evens out relative wetness between neighbours
//   5. evaporation dries the surface, more when warm and by day
//   6. a water table keeps the bottom damp
//   7. the cells get their share back, smoothly blended between blocks
//   8. food sources leach nutrients into touching soil while it's moist,
//      and dissolved nutrients slowly diffuse (per cell)
//
// Inside a block, water is treated as evenly spread (relative to what each
// material holds). Deliberately simple: believable at game scale, not
// hydrology.

import { GW, GH, ENV_EVERY_TICKS, SIM_DT_MIN } from '../config.js';
import { AIR, ROCK, WOOD, FC, PERM } from '../soilTypes.js';
import { airTemp, soilTemp, sunHeight, wetness } from '../season.js';

export { airTemp, soilTemp };

const STEP_MIN = ENV_EVERY_TICKS * SIM_DT_MIN; // simulated minutes per env step

// Rates below are per 30 simulated minutes; S scales them to the step length.
const S = STEP_MIN / 30;
const B = 4;                        // block size in cells
const BW = GW / B;                  // blocks across
const BH = Math.ceil(GH / B);       // blocks down
const DRAIN_RATE = Math.min(0.9, 0.6 * S); // share of the excess (x permeability) draining per step
const SIDE_RATE = 0.2;              // sideways spill when blocked below
const WICK = Math.min(0.2, 0.22 * S / (B * B)); // capillary exchange between blocks
const EVAP_BASE = 0.0045 * S;       // fraction lost per step at the very top, at 15°C, midday
const EVAP_CELLS = 5;               // how many cells' worth of depth dry (tuned so summer topsoil dries out)
const WATER_TABLE = 0.92;           // bottom blocks kept at this fraction of field capacity
const WOOD_KEEP = 0.12;             // share of rain on a log the wood keeps
// Nutrients spread slowly, so they're diffused every few steps with the
// rate scaled to match.
const NUTRIENT_EVERY = Math.max(1, Math.round(24 / S)); // every ~12 sim hours
const NUTRIENT_DIFF = 0.04 * NUTRIENT_EVERY / Math.max(1, Math.round(4 / S));

// Where each column sits between block centres, for blending.
const X0 = new Uint16Array(GW), TX = new Float32Array(GW);
for (let x = 0; x < GW; x++) {
  const fx = Math.max(0, Math.min(BW - 1, (x + 0.5) / B - 0.5));
  X0[x] = Math.min(BW - 2, fx | 0); TX[x] = fx - X0[x];
}

const blockOf = (i) => (((i / GW) | 0) / B | 0) * BW + ((i % GW) / B | 0);

export function createEnvironment(world) {
  const N = GW * GH;
  const NB = BW * BH;
  const env = {
    world,
    fc: new Float32Array(N), perm: new Float32Array(N), wet: new Uint8Array(N),
    nRight: new Float32Array(N), nDown: new Float32Array(N),
    // Blocks: field capacity and pore space (sums over their cells), mean
    // permeability, links to the right and below, and the water held.
    bCap: new Float32Array(NB), bSat: new Float32Array(NB), bPerm: new Float32Array(NB),
    kR: new Float32Array(NB), kD: new Float32Array(NB), cR: new Float32Array(NB), cD: new Float32Array(NB),
    W: new Float32Array(NB),
    r: new Float32Array(NB),        // relative wetness, filled into dry blocks for blending
    rowTouched: new Uint8Array(GH), // (kept for callers; the block model doesn't need it)
    steps: 0,
    rain: 0,        // current rain intensity (saturation added per step at the surface)
    rainLeft: 0,    // simulated minutes of rain remaining
    nextShower: -1, // minute of the next automatic shower
  };
  const all = new Array(N);
  for (let i = 0; i < N; i++) all[i] = i;
  refreshCells(env, all);
  return env;
}

// When cells change what they are (a branch falls where there was air,
// leaves land where wood rotted away), work out their water and nutrient
// coefficients again, with their neighbours' and their blocks'.
export function refreshCells(env, cells) {
  const { world, fc, perm, wet, nRight, nDown } = env;
  const { type, food } = world;
  const set = new Set();
  const blocks = new Set();
  for (const i of cells) {
    fc[i] = FC[type[i]]; perm[i] = PERM[type[i]];
    wet[i] = type[i] !== AIR && type[i] !== ROCK ? 1 : 0;
    set.add(i); if (i % GW > 0) set.add(i - 1); if (i >= GW) set.add(i - GW);
    blocks.add(blockOf(i));
  }
  for (const i of set) {
    const x = i % GW, y = (i / GW) | 0;
    nRight[i] = nDown[i] = 0;
    if (!wet[i] || food[i] !== -1) continue;
    if (x < GW - 1 && wet[i + 1] && food[i + 1] === -1) nRight[i] = NUTRIENT_DIFF * (0.3 + Math.min(perm[i], perm[i + 1]));
    if (y < GH - 1 && wet[i + GW] && food[i + GW] === -1) nDown[i] = NUTRIENT_DIFF * (0.3 + Math.min(perm[i], perm[i + GW]));
  }
  // Blocks: sums over their cells, then the links of these blocks and the
  // ones to their left and above.
  const { bCap, bSat, bPerm, kR, kD, cR, cD } = env;
  const links = new Set();
  for (const b of blocks) {
    const bx = b % BW, by = (b / BW) | 0;
    let cap = 0, sat = 0, p = 0;
    for (let y = by * B; y < Math.min(GH, by * B + B); y++) {
      for (let x = bx * B; x < bx * B + B; x++) {
        const i = y * GW + x;
        if (!wet[i]) continue;
        cap += fc[i]; sat += 1; p += perm[i];
      }
    }
    bCap[b] = cap; bSat[b] = sat; bPerm[b] = sat > 0 ? p / sat : 0;
    links.add(b); if (bx > 0) links.add(b - 1); if (by > 0) links.add(b - BW);
  }
  const harm = (a, c) => (a * c) / (a + c);
  for (const b of links) {
    const bx = b % BW, by = (b / BW) | 0;
    kR[b] = kD[b] = cR[b] = cD[b] = 0;
    if (!(bCap[b] > 0)) continue;
    if (bx < BW - 1 && bCap[b + 1] > 0) {
      kR[b] = Math.min(bPerm[b], bPerm[b + 1]);
      cR[b] = harm(bCap[b], bCap[b + 1]) * kR[b] * WICK;
    }
    if (by < BH - 1 && bCap[b + BW] > 0) {
      kD[b] = Math.min(bPerm[b], bPerm[b + BW]);
      cD[b] = harm(bCap[b], bCap[b + BW]) * kD[b] * WICK;
    }
  }
}

export function startRain(env, hours = 8, intensity = 0.5 * S) {
  env.rain = intensity;
  env.rainLeft = hours * 60;
}

// Weather: a random shower every few days, more often and longer in the
// wet seasons (autumn, winter), with longer dry spells in summer.
function weather(env, minute, rng) {
  const wet = wetness(minute);
  if (env.nextShower < 0) env.nextShower = minute + rng.range(2, 6) * 1440 / wet;
  if (minute >= env.nextShower) {
    if (env.rainLeft <= 0) startRain(env, rng.range(3, 10) * wet, 0.5 * S * rng.range(0.6, 1.2));
    env.nextShower = minute + rng.range(3, 9) * 1440 / wet;
  }
}

export function stepEnvironment(env, minute, rng) {
  if (rng) weather(env, minute, rng);
  const { world, fc, wet, bCap, bSat, kR, kD, cR, cD, W } = env;
  const m = world.moisture;
  const surface = world.surface;
  const NB = BW * BH;

  // 1. Gather each block's water from its cells.
  W.fill(0);
  for (let y = 0; y < GH; y++) {
    let i = y * GW;
    const brow = ((y / B) | 0) * BW;
    for (let bx = 0; bx < BW; bx++, i += B) W[brow + bx] += m[i] + m[i + 1] + m[i + 2] + m[i + 3];
  }

  // 2. Rain.
  if (env.rainLeft > 0) {
    // Ease in and out so showers don't start and stop abruptly.
    const t = Math.min(1, env.rainLeft / 60);
    const amt = env.rain * t;
    for (let x = 0; x < GW; x++) {
      let y = surface[x];
      if (y >= GH) continue;
      let left = amt;
      // Rain on a log mostly runs off or drips through to the ground below;
      // the wood keeps a share.
      if (world.type[y * GW + x] === WOOD) {
        const b = ((y / B) | 0) * BW + ((x / B) | 0);
        const put = Math.min(left * WOOD_KEEP, bSat[b] - W[b]);
        if (put > 0) { W[b] += put; left -= put; }
        while (y < GH && world.type[y * GW + x] === WOOD) y++;
        if (y >= GH) continue;
      }
      // Into the surface block, then up to two blocks deeper; the rest
      // runs off.
      for (let by = (y / B) | 0, d = 0; by < BH && d < 3 && left > 0; by++, d++) {
        const b = by * BW + ((x / B) | 0);
        const put = Math.min(left, bSat[b] - W[b]);
        if (put > 0) { W[b] += put; left -= put; }
      }
    }
    env.rainLeft -= STEP_MIN;
    if (env.rainLeft <= 0) { env.rainLeft = 0; env.rain = 0; }
  }

  // 3. Gravity drainage, top-down so a wetting front can move several
  //    blocks a step in permeable soil.
  for (let b = 0; b < NB; b++) {
    let ex = W[b] - bCap[b];
    if (ex <= 0) continue;
    const k = kD[b];
    const j = b + BW;
    if (k > 0) {
      const f = Math.min(ex * k * DRAIN_RATE, bSat[j] - W[j]);
      if (f > 0) { W[b] -= f; W[j] += f; ex -= f; }
    }
    // Blocked or slow below: spill sideways toward the drier neighbour.
    if (ex > 0.02 && (k === 0 || W[j] > 0.98 * bSat[j])) {
      const bx = b % BW;
      const l = bx > 0 && kR[b - 1] > 0 ? b - 1 : -1;
      const rr = bx < BW - 1 && kR[b] > 0 ? b + 1 : -1;
      const rel = (c) => W[c] / bCap[c];
      const tgt = l < 0 ? rr : rr < 0 ? l : (rel(l) < rel(rr) ? l : rr);
      if (tgt >= 0 && rel(tgt) < rel(b)) {
        const even = (rel(b) - rel(tgt)) / (1 / bCap[b] + 1 / bCap[tgt]);
        const f = Math.min(ex * SIDE_RATE, even / 2);
        W[b] -= f; W[tgt] += f;
      }
    }
  }
  // Deep drainage out of the bottom.
  for (let b = (BH - 1) * BW; b < NB; b++) {
    if (bCap[b] > 0 && W[b] > bCap[b]) W[b] -= (W[b] - bCap[b]) * env.bPerm[b] * 0.5;
  }

  // 4. Capillary wicking toward equal relative wetness (W / capacity).
  //    Applied pair by pair in place, which conserves water.
  for (let b = 0; b < NB; b++) {
    const cr = cR[b], cd = cD[b];
    if (cr === 0 && cd === 0) continue;
    const inv = 1 / bCap[b];
    if (cr !== 0) {
      const e = (W[b] * inv - W[b + 1] / bCap[b + 1]) * cr;
      W[b] -= e; W[b + 1] += e;
    }
    if (cd !== 0) {
      const j = b + BW;
      const e = (W[b] * inv - W[j] / bCap[j]) * cd;
      W[b] -= e; W[j] += e;
    }
  }

  // 5. Evaporation from the surface, stronger when warm and in daylight.
  {
    const T = airTemp(minute);
    const daylight = Math.max(0.15, sunHeight(minute));
    const rate = env.rainLeft > 0 ? 0 : EVAP_BASE * Math.max(0.2, 1 + (T - 15) / 12) * daylight;
    if (rate > 0) {
      for (let x = 0; x < GW; x++) {
        const y = surface[x];
        if (y >= GH) continue;
        const b = ((y / B) | 0) * BW + ((x / B) | 0);
        if (!(bSat[b] > 0)) continue;
        W[b] -= Math.min(W[b], (W[b] / bSat[b]) * rate * EVAP_CELLS);
      }
    }
  }

  // 6. The water table keeps the bottom blocks damp.
  for (let b = (BH - 1) * BW; b < NB; b++) {
    if (bCap[b] > 0 && W[b] < bCap[b] * WATER_TABLE) W[b] = bCap[b] * WATER_TABLE;
  }

  // 7. Back to the cells: each cell's wetness, relative to what its
  //    material holds, blended between block centres so there are no
  //    block edges. Blocks with nothing to hold water (air, rock) take the
  //    wetness of the block below, so the blend doesn't dry the surface.
  {
    const r = env.r;
    for (let b = 0; b < NB; b++) r[b] = bCap[b] > 0 ? W[b] / bCap[b] : -1;
    for (let by = BH - 2; by >= 0; by--) {
      for (let bx = 0; bx < BW; bx++) { const b = by * BW + bx; if (r[b] < 0) r[b] = r[b + BW]; }
    }
    for (let bx = 0; bx < BW; bx++) {
      for (let by = 1; by < BH; by++) { const b = by * BW + bx; if (r[b] < 0) r[b] = r[b - BW]; }
      for (let by = 0; by < BH; by++) { const b = by * BW + bx; if (r[b] < 0) r[b] = 0; }
    }
    const row = env.rowBlend || (env.rowBlend = new Float32Array(BW));
    const slope = env.rowSlope || (env.rowSlope = new Float32Array(BW));
    for (let y = 0; y < GH; y++) {
      // Blend vertically into one value per block column for this row...
      const fy = Math.max(0, Math.min(BH - 1, (y + 0.5) / B - 0.5));
      const y0 = Math.min(BH - 2, fy | 0), ty = fy - y0;
      const o0 = y0 * BW, o1 = o0 + BW;
      for (let bx = 0; bx < BW; bx++) row[bx] = r[o0 + bx] + (r[o1 + bx] - r[o0 + bx]) * ty;
      for (let bx = 0; bx < BW - 1; bx++) slope[bx] = row[bx + 1] - row[bx];
      // ...then across. (Air and rock hold nothing: fc is 0 there.)
      const base = y * GW;
      for (let x = 0; x < GW; x++) {
        const k = X0[x];
        const v = (row[k] + slope[k] * TX[x]) * fc[base + x];
        m[base + x] = v > 1 ? 1 : v;
      }
    }
  }

  // 8. Leaching from food sources into touching soil, and slow diffusion.
  const n = world.nutrient;
  const stock = world.cellStock;
  for (const f of world.foods) {
    if (f.stock <= 0) continue;
    for (let h = 0; h < f.halo.length; h++) {
      const i = f.halo[h], src = f.haloSrc[h];
      if (stock[src] <= 0) continue;
      const add = Math.min(stock[src], f.leach * S * (m[i] / Math.max(0.05, fc[i])) * (1 - n[i]));
      if (add <= 0) continue;
      n[i] += add;
      stock[src] -= add;
      f.stock -= add;
    }
  }
  env.steps++;
  if (env.steps % NUTRIENT_EVERY === 0) diffuseNutrients(env);
  env.rowTouched.fill(0);
}

function diffuseNutrients(env) {
  const { world, nRight, nDown } = env;
  const n = world.nutrient;
  for (let i = 0; i < n.length; i++) {
    const cr = nRight[i], cd = nDown[i];
    if (cr === 0 && cd === 0) continue;
    if (cr !== 0) { const e = (n[i] - n[i + 1]) * cr; n[i] -= e; n[i + 1] += e; }
    if (cd !== 0) { const e = (n[i] - n[i + GW]) * cd; n[i] -= e; n[i + GW] += e; }
  }
}
