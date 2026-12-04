// Simulation worker. Owns all simulation state and advances it in fixed
// steps, independent of rendering. The main thread only sends commands
// (speed, reset, rain) and receives snapshots.

import { SIM_DT_MIN, SIM_MIN_PER_SEC_AT_1X, START_MINUTE, ENV_EVERY_TICKS, GW, GH } from '../config.js';
import { makeRng, subSeed } from '../rng.js';
import { generateWorld, dropLeaves, dropWood, dropSmall, dropCarpet } from './world.js';
import { FOOD_KINDS } from './foods.js';
import { createEnvironment, stepEnvironment, startRain, airTemp, refreshCells } from './environment.js';
import { leafFall, seasonOf, windfallChance, smallFalls, autumnDrop, CARPET_SHARE } from '../season.js';
import { createNetwork, plantSpore, stepNetwork, hourlyNetwork, networkSnapshot, networkStats, decaySnapshot } from './network.js';

const LOOP_MS = 8;             // pause between wake-ups at normal speeds
// Time spent ticking per wake-up. At the top speeds the worker spends most
// of its time simulating (it's its own thread, so drawing isn't held up);
// the short pause lets commands like "plant" through.
function budgetMs(speed) { return speed >= 1000 ? 40 : speed >= 100 ? 20 : 10; }
function pauseMs(speed) { return speed >= 1000 ? 2 : LOOP_MS; }
const SNAPSHOT_MS = 33;        // ~30 state snapshots per second
const GRIDS_MS = 120;          // moisture/nutrient grids ~8 per second
const NET_MS = 66;             // network geometry ~15 per second (when changed)
const MAX_BACKLOG_STEPS = 2000; // drop time rather than spiral if we fall behind
const WARMUP_DAYS = 3;         // settle the water profile before play

let sim = null;
let speed = 1;
let accMin = 0;
let lastNow = 0;
let lastSnapshot = 0;
let lastGrids = 0;
let lastNet = 0;

// Rolling performance stats.
let tickMsAvg = 0;
let rateWindowStart = 0;
let rateWindowMin = 0;
let actualRate = 0;

function createSim(seed, pace = 1) {
  const world = generateWorld(seed);
  const env = createEnvironment(world);
  const s = {
    seed,
    rng: makeRng(subSeed(seed, 'sim')),
    weatherRng: makeRng(subSeed(seed, 'weather')),
    minute: START_MINUTE - WARMUP_DAYS * 1440,
    ticks: 0,
    world,
    env,
    net: Object.assign(createNetwork(world), { pace }),
    netSent: -1,
    decayHour: -1,
    leafRng: makeRng(subSeed(seed, 'leaves')),
    woodRng: makeRng(subSeed(seed, 'wood')),
    smallRng: makeRng(subSeed(seed, 'small')),
  };
  s.net.env = env; // (so cords carrying water can wake the rows they change)
  // Warm up without counting toward the visible clock.
  while (s.minute < START_MINUTE) tick(s);
  s.ticks = 0;
  return s;
}

function tick(s) {
  s.minute += SIM_DT_MIN;
  s.ticks++;
  stepNetwork(s.net, s.rng, s.minute);
  if (s.ticks % ENV_EVERY_TICKS === 0) {
    stepEnvironment(s.env, s.minute, s.weatherRng);
    hourlyNetwork(s.net, s.rng, s.minute);
    // Autumn leaf fall: a few drops over the autumn weeks.
    const patches = leafFall(s.minute, s.lastLeafDay);
    if (patches) {
      s.lastLeafDay = Math.floor(s.minute / 1440);
      // In autumn the leaves come down as a carpet over a wide stretch of
      // the floor (two strips a drop); the rest of the year, a few patches.
      const added = autumnDrop(s.minute)
        ? [dropCarpet(s.world, s.leafRng, CARPET_SHARE / 2), dropCarpet(s.world, s.leafRng, CARPET_SHARE / 2)].filter(Boolean)
        : dropLeaves(s.world, s.leafRng, patches);
      for (const f of added) refreshCells(s.env, f.cells);
      if (added.length) postMessage({ type: 'leaffall', seed: s.seed, foods: added.map((f) => ({ id: f.id, cells: f.cells, carpet: !!f.carpet })) });
    }
    // Windfall: once a day, a chance that a dead branch or trunk comes down.
    const day = Math.floor(s.minute / 1440);
    if (s.minute >= START_MINUTE && day !== s.lastWoodDay) {
      s.lastWoodDay = day;
      // Catkins, twigs, nuts and cones, each in its season.
      const small = [];
      for (const fall of smallFalls(s.minute)) {
        if (s.smallRng() >= fall.chance) continue;
        small.push(...dropSmall(s.world, s.smallRng, fall.kind, s.smallRng.int(fall.count[0], fall.count[1])));
      }
      for (const f of small) refreshCells(s.env, f.cells);
      if (small.length) postMessage({ type: 'smallfall', seed: s.seed, foods: small.map((f) => ({ id: f.id, kind: f.kind, cells: f.cells })) });
      if (s.woodRng() < windfallChance(s.minute)) {
        const f = dropWood(s.world, s.woodRng);
        if (f) {
          refreshCells(s.env, f.cells);
          const { halo, haloSrc, ...rest } = f;
          postMessage({ type: 'woodfall', seed: s.seed, food: rest });
        }
      }
    }
  }
  // Later phases plug in here: organisms.
}

function sendWorld(s) {
  const w = s.world;
  postMessage({
    type: 'world',
    seed: s.seed,
    grid: { GW, GH },
    cellType: w.type,
    food: w.food,
    ground: w.ground,
    litterTop: w.litterTop,
    crumble: w.crumble,
    rocks: w.rocks,
    sandPolys: w.sandPolys,
    foods: w.foods.map(({ cells, halo, haloSrc, ...rest }) => (rest.kind in FOOD_KINDS || rest.carpet ? { ...rest, cells: cells.filter((c) => w.food[c] === rest.id) } : rest)),
  });
}

function toBytes(src, scale) {
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const v = src[i] * scale;
    out[i] = v > 255 ? 255 : v;
  }
  return out;
}

function sendGrids(s) {
  const moisture = toBytes(s.world.moisture, 255);
  const nutrient = toBytes(s.world.nutrient, 255);
  postMessage({ type: 'grids', seed: s.seed, moisture, nutrient }, [moisture.buffer, nutrient.buffer]);
}

function sendNetwork(s) {
  if (s.net.version === s.netSent) return;
  s.netSent = s.net.version;
  const snap = networkSnapshot(s.net);
  postMessage({ type: 'network', seed: s.seed, ...snap }, [
    snap.nodeX.buffer, snap.nodeY.buffer, snap.nodeF.buffer,
    snap.edgeA.buffer, snap.edgeB.buffer, snap.edgeD.buffer, snap.edgeQ.buffer,
    snap.edgeT0.buffer, snap.edgeT1.buffer, snap.edgeOwner.buffer, snap.edgeId.buffer, snap.dying.buffer, snap.tips.buffer,
  ]);
}

// Food decay (eaten, or rotting on its own) changes slowly; send it at most
// once per simulated hour, whether or not the network has changed.
function sendDecay(s) {
  const hour = Math.floor(s.minute / 60);
  if (hour !== s.decayHour) {
    s.decayHour = hour;
    const d = decaySnapshot(s.net);
    postMessage({ type: 'decay', seed: s.seed, ...d }, [d.eaten.buffer, d.colon.buffer, d.crumbled.buffer, d.tops.buffer]);
  }
}

function loop() {
  const now = performance.now();
  const realDt = Math.min(250, now - lastNow);
  lastNow = now;

  if (sim && speed > 0) {
    accMin += (realDt / 1000) * speed * SIM_MIN_PER_SEC_AT_1X;
    accMin = Math.min(accMin, SIM_DT_MIN * MAX_BACKLOG_STEPS);

    const deadline = now + budgetMs(speed);
    let steps = 0;
    const t0 = performance.now();
    while (accMin >= SIM_DT_MIN && performance.now() < deadline) {
      tick(sim);
      accMin -= SIM_DT_MIN;
      steps++;
    }
    if (steps > 0) {
      const per = (performance.now() - t0) / steps;
      tickMsAvg = tickMsAvg * 0.9 + per * 0.1;
      rateWindowMin += steps * SIM_DT_MIN;
    }
  }

  if (now - rateWindowStart >= 1000) {
    actualRate = rateWindowMin / SIM_MIN_PER_SEC_AT_1X / ((now - rateWindowStart) / 1000);
    rateWindowStart = now;
    rateWindowMin = 0;
  }

  if (sim && now - lastSnapshot >= SNAPSHOT_MS) {
    lastSnapshot = now;
    postMessage({
      type: 'state',
      seed: sim.seed,
      minute: sim.minute,
      ticks: sim.ticks,
      net: networkStats(sim.net),
      speed,
      actualRate: speed > 0 ? actualRate : 0,
      tickMs: tickMsAvg,
      raining: sim.env.rainLeft > 0,
      rainLeft: sim.env.rainLeft,
      airTemp: airTemp(sim.minute),
      season: seasonOf(sim.minute),
    });
  }

  if (sim && now - lastGrids >= GRIDS_MS) {
    lastGrids = now;
    sendGrids(sim);
  }
  if (sim && now - lastNet >= NET_MS) {
    lastNet = now;
    sendNetwork(sim);
    sendDecay(sim);
  }

  setTimeout(loop, pauseMs(speed));
}

onmessage = (e) => {
  const msg = e.data;
  switch (msg.type) {
    case 'init':
    case 'reset':
      sim = createSim(msg.seed, msg.pace || 1);
      accMin = 0;
      lastSnapshot = 0;
      lastGrids = 0;
      lastNet = 0;
      sendWorld(sim);
      break;
    case 'speed':
      speed = msg.value;
      accMin = 0;
      rateWindowMin = 0;
      rateWindowStart = performance.now();
      break;
    case 'plant':
      if (sim) {
        const ok = plantSpore(sim.net, msg.x, msg.y, sim.minute, msg.sp || 0);
        postMessage({ type: 'planted', seed: sim.seed, ok, sp: msg.sp || 0 });
        sendNetwork(sim);
      }
      break;
    case 'rain':
      if (sim) startRain(sim.env, msg.hours ?? 8);
      break;
  }
};

lastNow = performance.now();
rateWindowStart = lastNow;
loop();
