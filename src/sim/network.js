// The fungal network: a graph of nodes (junctions, tips, contact points)
// and edges (cords).
//
// Growth: a spore germinates; tips explore by sensing the soil just
// ahead (nutrients, food scent, moisture, resistance, crowding) and
// branch more where it's rich; tips that meet another thread can fuse
// with it, forming loops.
//
// Resources: every node holds its own reserves, filled where it digests
// food (and, weakly, absorbs from the soil) and spent where it's needed:
// growth at the tips, upkeep all along the cords. Reserves move through
// the cords from full to empty (turgor pressure tracks how full the
// cytoplasm is), splitting across parallel routes by how easily each
// carries it: a cord's conductance grows with its cross-section (the
// number of hyphae in it) and falls with length. Cords that carry a lot
// thicken; cords that carry nothing thin out and die back, and what's
// recovered from them flows back into the network from where they were.
// A tip at the end of a long, thin supply line is supplied slowly.
//
// Positions are in world units; one grid cell is CELL units.

import { GW, GH, CELL, WORLD_W, WORLD_H, SIM_DT_MIN, ENV_EVERY_TICKS } from '../config.js';
import { AIR, ROCK, WOOD, SOIL, FC } from '../soilTypes.js';
import { soilTemp } from './environment.js';
import { startFruiting, stepFruits, fruitSnapshot } from './fruiting.js';
import { SPECIES, eatRate, SEEKS, foodKind } from './species.js';
import { isLoose, ROT_PER_YEAR, FOOD_KINDS } from './foods.js';
import { yearDay } from '../season.js';

// --- Growth ------------------------------------------------------------------
const SEG = 6;               // world units per segment
// (Growth speed, branching, thickening, depth and diet differ by species:
// see species.js.)
const SEG_COST = 0.6;        // biomass per new segment
const SPORE_SEED = 6;        // what a wind-blown spore brings to a new colony (a planted one: SPORE_RESERVE)
const SPORE_RESERVE = 70;    // biomass a spore starts with
const SENSE_DIST = 14;       // how far ahead a tip samples, units
const TURN_STEPS = [-0.45, -0.22, 0, 0.22, 0.45];
const BRANCH_RICH = 0.5;     // extra branch chance per unit of local nutrient
const BRANCH_FOOD = 0.2;     // extra branch chance inside food
const MAX_TIPS = 500;
const CROWD_LIMIT = 5;       // nodes per cell above which tips won't branch
const FUSE_RADIUS = 4.5;
const FUSE_CHANCE = 0.4; 
const CROSS_FUSE_CHANCE = 0.3; // a tip meeting a cord across its path fuses (else grows past)
const FUSE_MIN_SEGS = 6;     // a new tip can't home in on a nearby thread until it has grown this far...
const CROSS_MIN_SEGS = 3;    // ...or fuse with a cord across its path until this far

// The slow step (feeding, transport, upkeep, adaptation) runs with the
// environment, every SLOW_H simulated hours; per-hour rates are scaled by it.
const SLOW_H = (ENV_EVERY_TICKS * SIM_DT_MIN) / 60;
// The fungi's own hours in a slow step, at the world's growth pace (config.js
// PACE): their rates are per fungal hour.
const fh = (net) => SLOW_H * (net.pace ?? 1);

// --- Feeding and upkeep (per hour) ----------------------------------------------
const ABSORB = 0.02;         // per node, scaled by nutrient^1.5 and wetness
const ABSORB_YIELD = 6;      // biomass per unit of soil nutrient
const FOOD_RATE = 0.0035;    // food stock digested per node in food
const FOOD_YIELD = 6;
const FULL_DIGEST = 0.1;     // digestion rate while the store is full (surplus respired)
const VOL_BASE = 0.05;       // reserves a node holds when full, plus...
const STORE_MIN = 0.3;    // a food is a base to store reserves in only if eaten at least this well
const VOL_FOOD = 1.0;        // a node in food it's colonized also keeps this much in store (the colony's food base)
const VOL_PER = 0.028;       // ...this much per unit of cord thickness x length (half of each cord)
const UPKEEP = 0.00025;      // biomass per unit thickness per segment length

// --- Transport and adaptation ------------------------------------------------
const CONDUCT = 600;         // flow per hour per unit fullness difference, for a cord of thickness 1, length 1
const TIP_DRAW = 3;          // how hard a growing tip pulls reserves from its node, per hour
const TIP_BUF = 2.5;         // reserves a tip carries for growth (4 segments)
const STARVE_DEBT = 240;     // a node this many steps of upkeep in debt starves its cords
const SOLVE_ITERS = 25;      // most solver steps per transport (warm-started; nothing is made or lost either way)
const TRANSPORT_EVERY = 3;   // slow steps per transport step
const TREE_EVERY = 6;        // slow steps between rebuilding the solver's spanning tree
const D_NEW = 0.55;          // thickness of a new cord
const D_MIN = 0.3;           // floor thickness with no use
const D_DIE = 0.4;          // a dead-end cord thinner than this (and old enough) dies
const D_DIE_INNER = 0.38;
const INNER_CUTS = 12;     // most wasted inner cords let go per step
const SPLIT_FED = 4;       // a part may split off only if it holds food at this many points (or its spore)
const DORMANT_ACT = 0.25;   // below this activity a cord lies dormant (won't waste away)   // a cord between two living parts dies only this thin
const RETRACT_PER_STEP = 8; // cords a dead branch loses per slow step
const SETTLE_SPAN = 2;       // columns either side a settling column moves with
const DORMANT_UPKEEP = 0.15;  // share of full upkeep a cord costs while dry or cold mycelium idles
const DORMANT_FLOOR = 0.05;  // least activity a cord keeps in dry or cold soil
const SPENT_THIN = 6;        // how much faster cords thin in used-up food
const RECYCLE = 0.2;        // share of a dying cord's biomass recovered
// (Target thickness = D_MIN + the species' dGain * sqrt(flow per hour above
// Q_IDLE), up to its dMax.)
const Q_MEMORY_H = 24;       // hours over which a cord's thickness averages its flow
const Q_IDLE = 0.06;         // flow a cord carries just to keep itself and its neighbours going
const THICKEN = 0.06;        // per hour, toward a thicker target
// (How fast a cord thins toward a thinner target: the species' thin.)
// Starvation: a piece whose reserves are below FLOOR_STEPS of its own
// upkeep is hungry. It only grows from what's above that floor, gives up
// tips stalled for GIVE_UP_H, branches HUNGRY_BRANCH as often, and breaks
// down its idle cords HUNGRY_THIN times faster, recovering HUNGRY_RECYCLE.
const FLOOR_STEPS = 24;      // slow steps (2 h each): two days of upkeep
const GIVE_UP_H = 72;
const TIP_WAIT_H = 200;      // how long a stalled tip keeps its cord from dying back (about 8 days)
const STARVE_GIVE_UP_H = 240; // a tip its colony is feeding, but that gets nothing through, gives up after this
const ADRIFT_EDGES = 12;     // a piece smaller than this, on no food, runs down...
const ADRIFT_COLONY = 2000;  // ...while the colony's main piece has at least this many cords
const FORAGE_SCENT = 0.85;   // scent of unreached food (about 35 cells away or closer) that sets cords foraging...
const FORAGE_CHANCE = 0.05;  // ...with this chance per slow step for a node that smells it
const SPROUT_FULL = 0.8;     // a node this full can put out a new tip...
const SPROUT_CHANCE = 0.01;  // ...with this chance per slow step
const WATER_K = 0.02;        // water a cord carries per hour, per unit thickness squared over length, per unit wetness difference
const SCOUT_SCENT = 0.6;      // food scent above which a hungry piece's tip keeps growing (close to food)
const HUNGRY_BRANCH = 0.2;
const HUNGRY_THIN = 4;
const HUNGRY_RECYCLE = 0.5;
const GRACE_H = 48;          // young cords can't die

// --- Food scent (coarse field) -------------------------------------------------------
const SC = 4;                // coarse cell = 4x4 grid cells (16 units)
const SW = Math.ceil(GW / SC), SH = Math.ceil(GH / SC);
const SCENT_RANGE = 900;     // units
const SCENT_FULL = 4;        // food (amount x appetite) in a coarse cell that smells at full strength
const SCENT_WEIGHT = 6;
const SCENT_EVERY_H = 12;
// Fights where rival colonies meet. A tip that runs into a rival's cord
// stops there and the two fight it out over the next days, each side
// paying from the reserves at its end. The stronger (species, how well
// stocked each end is, and the defender's edge on food it already holds)
// slowly wins: it kills the loser's cords around the contact, takes half
// of what they held and grows on through; or the attacker's tip dies. If
// neither gets anywhere, it's deadlock: both wall off, leaving a lasting
// line (in wood, a dark zone line).
const FIGHT_COST = 0.05;     // reserves per hour each side spends fighting
const FIGHT_RATE = 0.02;     // how fast the balance tips, per hour, at full advantage
const FIGHT_NOISE = 0.02;
const DEADLOCK_H = 240;      // undecided this long: deadlock
const WIN_R = 10;            // radius of mycelium the winner kills
const HOME_EDGE = 1.5;       // a defender on food it already holds
const MAX_FIGHTS = 300, MAX_LINES = 500;
const BARRAGE_D = 1.4, BARRAGE_H = 72; // how thick the walled-off cords get, and how soon
const LINE_LIFE_H = 24 * 360, SOIL_LINE_H = 24 * 60;

export function createNetwork(world) {
  const cap = 4096;
  // Cells of food that has rotted away into open air.
  if (!world.gone) world.gone = new Uint8Array(GW * GH);
  // Food cells that have crumbled away (gone above the soil; below it the
  // soil shows through).
  if (!world.crumbled) world.crumbled = new Uint8Array(GW * GH);
  return {
    world,
    // Nodes.
    nx: new Float32Array(cap), ny: new Float32Array(cap),
    nOwner: new Int32Array(cap), nSeq: new Int32Array(cap),
    nIn: new Int32Array(cap), // the cord that grew to this node (-1: none)
    nFuse: new Int32Array(cap), // a fusion cord that grew out of this node (-1: none)
    nComp: new Int32Array(cap), // which piece of the colony the node belongs to
    nBorn: new Float32Array(cap),
    nDeg: new Int16Array(cap), nAlive: new Uint8Array(cap),
    next: new Int32Array(cap),
    nodeCount: 0, deadNodes: 0,
    // Edges, in creation order.
    ea: new Int32Array(cap), eb: new Int32Array(cap),
    eLen: new Float32Array(cap), eD: new Float32Array(cap),
    eQ: new Float32Array(cap), eBorn: new Float32Array(cap),
    eGrey: new Float32Array(cap), // fungal hours a cord has lain idle and withering
    eU: new Float32Array(cap), // net flow averaged over the last day or so: what a cord's thickness follows
    // When each cord started and finished growing (sim minutes), and which tip grew it,
    // so the renderer can replay growth smoothly.
    eT0: new Float32Array(cap), eT1: new Float32Array(cap), eOwner: new Int32Array(cap),
    eId: new Int32Array(cap), // permanent id, increasing with creation
    nextEdgeId: 1,
    edgeCount: 0, deadEdges: 0,
    // Spatial hash by grid cell.
    head: new Int32Array(GW * GH).fill(-1),
    density: new Uint16Array(GW * GH),
    scents: SPECIES.map(() => new Float32Array(SW * SH)), // food scent, per species
    tips: [],
    nextTipId: 1,
    // Reserves per node, the volume each holds when full (from its cords;
    // nX: extra, the spore), and what it's left to hold after transport.
    nS: new Float32Array(cap), nX: new Float32Array(cap), nV: new Float32Array(cap),
    // Food-base store: what a node in food has digested beyond what it holds,
    // kept in the food and let out as the node empties. It's filled only by
    // digesting, never by the network, so new food doesn't soak up the
    // colony's reserves.
    nB: new Float32Array(cap), nBcap: new Float32Array(cap),
    // Which individual (genotype) each node belongs to: the planted spore's
    // colony is 1, each colony a spore starts gets its own. Rivals don't fuse.
    nGen: new Int32Array(cap),
    nSp: new Uint8Array(cap),   // species (index into SPECIES)
    nextGen: 2,
    nC: new Float32Array(cap), // fullness after the last transport (warm start)
    pool: 0,         // total reserves, for display
    pools: [0],      // reserves per piece (nodes plus tips)
    upkeep: [0],     // upkeep per slow step, per piece
    pieces: 1,       // pieces with at least one cord
    root: -1,
    planted: [],     // planted spores still waiting to germinate
    started: false,  // any colony yet
    fusions: 0,
    fruits: [],      // mushroom clusters (see fruiting.js)
    sporeEvents: [], // spore puffs since the last snapshot (for the renderer)
    fights: [],      // contacts between rival colonies: fighting, or deadlocked lines
    nextFightId: 1,
    fightLog: { won: 0, lost: 0, deadlock: 0 },
    nextFruitId: 1,
    // How tips have ended: fused, lost (their cord died under them), gave up, blocked.
    tipEnds: { fused: 0, lost: 0, gaveUp: 0, blocked: 0 },
    hours: 0,
    slowSteps: 0,
    version: 0,
    minute: 0,
    goneDirty: false,
    layout: 0,       // bumped when edges are renumbered
    tree: null,      // the transport solver's spanning tree
    // Cords that died since the last snapshot: attached end x, y, free end
    // x, y, and 1 if it was attached at neither end.
    dying: [],
    lysed: [],       // cords killed in fights since the last snapshot: x1,y1,x2,y2,species
  };
}

// --- Planting and germination ------------------------------------------------------

// Planting: a spore of the chosen species, waiting in the soil until it's
// moist and warm enough to germinate. Any number can be planted, of any
// species; each becomes a colony of its own.
export function plantSpore(net, x, y, minute, sp = 0) {
  const c = cellAt(x, y);
  if (c < 0) return false;
  const t = net.world.type[c];
  if (t === AIR || t === ROCK) return false;
  net.planted.push({ x, y, sp, wetHours: 0, planted: minute });
  net.version++;
  return true;
}

// A planted spore that germinates starts a colony with what a planted
// spore carries (SPORE_RESERVE).
function germinate(net, s, rng, minute) {
  net.minute = minute;
  const root = newColony(net, s.x, s.y, s.sp, SPORE_RESERVE, 4, rng, minute);
  if (net.root < 0) net.root = root;
  net.started = true;
  computeScent(net);
}

function newColony(net, x, y, sp, reserve, tips, rng, minute) {
  const gen = net.nextGen++;
  const root = addNode(net, x, y, 0, 0, minute);
  net.nGen[root] = gen; net.nSp[root] = sp;
  net.nS[root] = reserve; net.nX[root] = reserve;
  const a0 = rng() * Math.PI * 2;
  for (let k = 0; k < tips; k++) {
    const t = addTip(net, root, a0 + (k / tips) * Math.PI * 2 + rng.range(-0.3, 0.3));
    planSegment(net, t, x, y, rng);
  }
  net.version++;
  return root;
}

// A spore that landed on fresh food its species eats starts a colony of
// its own: a new individual, with the little a spore carries to start on.
export function seedColony(net, x, y, rng, minute, sp = 0) {
  const root = newColony(net, x, y, sp, SPORE_SEED, 3, rng, minute);
  return net.nGen[root];
}

// --- Per tick: growth ------------------------------------------------------------------

export function stepNetwork(net, rng, minute) {
  if (!net.started) return;
  // (Fungal hours this step: see PACE in config.js.)
  const P = net.pace ?? 1;
  const dtH = (SIM_DT_MIN / 60) * P;
  const w = net.world;
  net.minute = minute;
  const tips = net.tips;
  let active = 0;
  // Growing tips by node, so others can see the segments they're growing.
  net.tipAt = new Map();
  for (const t of tips) if (!t.dead) { active++; net.tipAt.set(t.node, t); }

  for (let k = 0; k < tips.length; k++) {
    const tip = tips[k];
    if (tip.dead) continue;
    if (!net.nAlive[tip.node]) { tip.dead = true; net.tipEnds.lost++; continue; }
    const x = net.nx[tip.node], y = net.ny[tip.node];
    const c = cellAt(x, y);
    const f = growthFactor(w, c, y, minute);
    tip.dormant = f < 0.05;
    // Growth spends what the tip carries, which flows to it through the
    // network: a tip at the end of a long, thin supply line, or one its
    // hungry colony has stopped feeding, slows and stalls.
    const supply = Math.min(1, tip.buf / SEG_COST);
    tip.starved = supply < 0.1;
    tip.rate = tip.dormant || tip.starved || tip.fight ? 0 : SPECIES[tip.sp].speed * f * supply; // units/hour
    // How long it's been stalled, so brief stalls don't make it flicker.
    tip.idleH = tip.rate === 0 ? (tip.idleH || 0) + dtH : 0;
    // A hungry piece gives up tips that have been stalled for days; their
    // cords, carrying nothing now, then die back and are recycled.
    // A tip that has had no supply for much longer, fed or not, gives up too.
    if (!tip.fight && tip.starved && !tip.dormant && tip.idleH > (tip.unfed ? GIVE_UP_H : STARVE_GIVE_UP_H)) { retireTip(net, tip); net.tipEnds.gaveUp++; continue; }
    if (tip.rate === 0) continue;

    tip.acc += tip.rate * dtH;
    const segLen = tip.segLen || SEG;
    if (tip.acc < segLen) continue;
    tip.acc -= segLen;
    // When, within this tick, the segment was actually finished.
    const t1 = minute - (tip.acc / tip.rate) * 60 / P;
    const t0 = tip.segStart ?? t1;
    tip.segStart = t1;

    // The direction was chosen when this segment started, so what's drawn
    // while it grows is where it ends up. (Re-choose if it's now blocked.)
    // Fusion with another thread (anastomosis), decided when the segment
    // started: the tip has been growing straight at the node it joins.
    const j = tip.fuseTo ?? -1;
    // (Only if that node is still where the tip has been heading.)
    if (j >= 0 && net.nAlive[j] && Math.hypot(net.nx[j] - x, net.ny[j] - y) <= segLen + 0.5) {
      const fe = addEdge(net, tip.node, j, Math.hypot(net.nx[j] - x, net.ny[j] - y), minute);
      net.nFuse[tip.node] = fe;
      setEdgeTiming(net, fe, t0, t1, tip.id);
      tip.dead = true;
      net.fusions++;
      net.tipEnds.fused++;
      net.version++;
      retireTip(net, tip);
      continue;
    }

    let px = x + Math.cos(tip.ang) * segLen, py = y + Math.sin(tip.ang) * segLen;
    if (!passable(w, px, py)) {
      tip.acc = 0;
      if (!chooseDirection(net, tip, x, y, rng) && ++tip.blocked > 6) { tip.dead = true; net.tipEnds.blocked++; }
      planSegment(net, tip, x, y, rng);
      continue;
    }

    // Extend. A new cord starts a little thinner than the one behind it.
    tip.segs++;
    const nd = addNode(net, px, py, tip.id, tip.segs, minute);
    net.nComp[nd] = net.nComp[tip.node];
    net.nGen[nd] = net.nGen[tip.node];
    net.nSp[nd] = net.nSp[tip.node];
    const ne = addEdge(net, tip.node, nd, segLen, minute);
    net.nIn[nd] = ne;
    setEdgeTiming(net, ne, t0, t1, tip.id);
    if (tip.lastEdge >= 0 && net.ea[tip.lastEdge] >= 0) net.eD[ne] = Math.max(D_NEW, net.eD[tip.lastEdge] * 0.85);
    tip.lastEdge = ne;
    tip.node = nd;
    tip.buf -= SEG_COST;
    net.version++;
    // Pick the direction of the next segment now, sensing ahead.
    if (!chooseDirection(net, tip, px, py, rng)) tip.blocked++;
    planSegment(net, tip, px, py, rng);

    // Branching: more where it's rich and the tip is well supplied.
    const pc = cellAt(px, py);
    if (active < MAX_TIPS && pc >= 0 && net.density[pc] < CROWD_LIMIT && tip.segs - tip.lastBranch > 2) {
      const inFood = w.food[pc] !== -1 && w.cellStock[pc] > 0;
      const pc2 = net.nComp[nd];
      const SPc = SPECIES[tip.sp];
      const fed = 1 + SPc.fedBranch * Math.min(1, Math.max(0, tip.buf) / TIP_BUF);
      const hungryHere = (net.pools[pc2] || 0) < pieceFloor(net, pc2);
      const p = (SPc.branch + BRANCH_RICH * w.nutrient[pc] + (inFood ? BRANCH_FOOD : 0)) * fed * (hungryHere ? HUNGRY_BRANCH : 1);
      if (rng() < p) {
        const side = rng() < 0.5 ? -1 : 1;
        const bt = addTip(net, nd, tip.ang + side * rng.range(0.5, 1.1));
        // The branch takes a share of what the tip carries.
        if (tip.buf > 0) { bt.buf = tip.buf / 2; tip.buf /= 2; }
        planSegment(net, bt, px, py, rng);
        tip.lastBranch = tip.segs;
        active++;
      }
    }
  }

  if (tips.length > 64 && tips.length > active * 2) net.tips = tips.filter((t) => !t.dead);
}

// Loose food on the floor (the leaf carpet, twigs, nuts, cones, dead roots)
// rots slowly on its own, fungus or not: bacteria, soil animals, weather.
// What it loses goes into the soil beneath it as nutrients. Once enough of
// a cell has gone, it crumbles away.
function rotLoose(net, minute) {
  const w = net.world;
  // Faster when it's warm, barely at all near freezing (a year's rate at
  // about 10°C).
  const T = soilTemp(minute, 0);
  const perH = (SLOW_H / (360 * 24)) * Math.max(0.05, Math.min(2, T / 10));
  const day = Math.floor(minute / 1440);
  const settle = day !== net.rotDay;
  net.rotDay = day;
  for (const f of w.foods) {
    const rate = ROT_PER_YEAR[f.kind];
    if (!rate || !(f.stock > 0)) continue;
    const loss = f.perCell * rate * perH;
    const heap = !isLoose(f.kind);
    for (const c of f.cells) {
      if (w.food[c] !== f.id || w.cellStock[c] <= 0) continue;
      const d = Math.min(w.cellStock[c], loss);
      w.cellStock[c] -= d;
      f.stock -= d;
      // Into the first soil cell beneath it.
      const x = c % GW;
      let y = Math.max((c / GW) | 0, w.ground[x]);
      while (y < GH - 1 && w.food[y * GW + x] !== -1) y++;
      const j = y * GW + x, t = w.type[j];
      if (t !== ROCK && t !== AIR && t !== WOOD) w.nutrient[j] = Math.min(1, w.nutrient[j] + d);
      // (A heap's cells above the ground sink from the top instead, below.)
      if (heap && ((c / GW) | 0) < w.ground[x]) continue;
      if (!w.crumbled[c] && 1 - w.cellStock[c] / f.perCell > w.crumble[c]) w.crumbled[c] = 1;
    }
    // Once a day, a rotting heap settles by what it has lost.
    if (heap && settle) for (const gx of aboveCols(net, f.id).keys()) settleColumn(net, gx, f.id);
  }
}

// --- Slow step: germination, feeding, transport, upkeep, adaptation ----------------------------

export function hourlyNetwork(net, rng, minute) {
  const w = net.world;
  rotLoose(net, minute);
  // Planted spores germinate once they've been moist and warm for a few hours.
  if (net.planted.length) {
    for (const s of net.planted) {
      const c = cellAt(s.x, s.y);
      const rel = w.moisture[c] / Math.max(0.2, FC[w.type[c]]);
      if (rel > 0.45 && soilTemp(minute, 0) > 4) s.wetHours += SLOW_H;
      if (s.wetHours >= 4) { germinate(net, s, rng, minute); s.done = true; }
    }
    net.planted = net.planted.filter((s) => !s.done);
  }
  if (!net.started) return;
  net.hours += SLOW_H;

  findPieces(net);
  volumes(net);
  feed(net);
  release(net);
  // A colony's origin left with no cords and no food under it slowly
  // respires what it holds, and dies when that's gone.
  for (let i = 0; i < net.nodeCount; i++) {
    if (!net.nAlive[i] || net.nDeg[i] > 0 || !(net.nX[i] > 0) || net.nBcap[i] > 0) continue;
    net.nS[i] *= 0.99;
    if (net.nS[i] + net.nB[i] < 0.5) { net.nX[i] = 0; killNode(net, i); }
  }
  upkeepAndAdapt(net, minute);
  if (net.slowSteps % TRANSPORT_EVERY === 0) transport(net);
  moveWater(net);
  sprout(net, rng, minute);
  fights(net, rng);
  startFruiting(net, rng, minute);
  stepFruits(net, SLOW_H, rng, minute);
  net.slowSteps++;
  if (net.hours % SCENT_EVERY_H < SLOW_H) computeScent(net);
  if (net.deadEdges > 256 && net.deadEdges > net.edgeCount * 0.2) compactEdges(net);
  if (net.deadNodes > 2048 && net.deadNodes > net.nodeCount * 0.35) compactNodes(net);
  net.pool = 0;
  for (let i = 0; i < net.nodeCount; i++) if (net.nAlive[i]) net.pool += Math.max(0, net.nS[i]) + net.nB[i];
  for (const t of net.tips) if (!t.dead) net.pool += Math.max(0, t.buf);
}

// Which separate piece each node belongs to (reserves are held by the
// nodes themselves, so a split or a fusion needs no bookkeeping), and what
// each piece holds in all.
function findPieces(net) {
  const N = net.nodeCount;
  const par = new Int32Array(N);
  for (let i = 0; i < N; i++) par[i] = i;
  const find = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
  for (let e = 0; e < net.edgeCount; e++) {
    if (net.ea[e] < 0) continue;
    const a = find(net.ea[e]), b = find(net.eb[e]);
    if (a !== b) par[a] = b;
  }
  const id = new Int32Array(N).fill(-1);
  let k = 0;
  for (let i = 0; i < N; i++) {
    if (!net.nAlive[i]) continue;
    const r = find(i);
    if (id[r] < 0) id[r] = k++;
    net.nComp[i] = id[r];
  }
  const edges = new Array(k).fill(0);
  for (let e = 0; e < net.edgeCount; e++) if (net.ea[e] >= 0) edges[net.nComp[net.ea[e]]]++;
  net.pieces = edges.filter((n) => n > 0).length;
  // A small piece that isn't on any food is adrift: cut off with only what
  // it holds, it doesn't grow or sprout, and runs down and is recycled.
  // (A big piece, or one with food, carries on as a colony of its own.)
  const fed = new Uint8Array(k);
  for (let i = 0; i < N; i++) if (net.nAlive[i] && (net.nBcap[i] > 0 || net.nX[i] > 0)) fed[net.nComp[i]] = 1; // (or the spore)
  // (Only while the colony's main piece is thriving: when the whole colony
  // is down to scraps, in a summer drought, the scraps are what it regrows
  // from, so they're spared.)
  let biggest = 0;
  for (let j = 0; j < k; j++) biggest = Math.max(biggest, edges[j]);
  const small = biggest >= ADRIFT_COLONY ? ADRIFT_EDGES : 0;
  net.adrift = new Uint8Array(k);
  for (let j = 0; j < k; j++) net.adrift[j] = edges[j] < small && !fed[j] ? 1 : 0;
  // Upkeep per piece carries over from the last step until it's recomputed.
  if (net.upkeep.length !== k) net.upkeep = new Array(k).fill(0);
  net.pools = new Array(k).fill(0);
  for (let i = 0; i < N; i++) if (net.nAlive[i]) net.pools[net.nComp[i]] += net.nS[i] + net.nB[i];
  for (const t of net.tips) if (!t.dead && net.nAlive[t.node]) net.pools[net.nComp[t.node]] += t.buf;
  // How much each piece could hold, and its species (for saving up to fruit).
  net.pieceCap = new Array(k).fill(0);
  net.pieceSp = new Array(k).fill(0);
  for (let i = 0; i < N; i++) if (net.nAlive[i]) { net.pieceCap[net.nComp[i]] += net.nV[i] + net.nBcap[i]; net.pieceSp[net.nComp[i]] = net.nSp[i]; }
}

// The reserve a piece keeps before it spends on growth (feeding its tips,
// branching, sprouting). Normally a couple of days' upkeep. From late
// summer, as the fruiting season comes, a piece big enough to fruit saves
// up instead: it holds back until its stores are SAVE_FULL full, so what
// it gathers goes into the flush rather than into new cords. After the
// season it spends freely again. (Fruiting draws on the savings whatever
// the floor: mushrooms come first.)
const SAVE_FULL = 0.5;
const SAVE_MIN_CAP = 150;  // a piece smaller than this doesn't save (too small to fruit)
function pieceFloor(net, k) {
  const base = (net.upkeep[k] || 0) * FLOOR_STEPS;
  const sp = net.pieceSp ? net.pieceSp[k] : 0;
  const F = SPECIES[sp] && SPECIES[sp].fruit;
  const cap = net.pieceCap ? net.pieceCap[k] || 0 : 0;
  if (!F || F.save == null || cap < SAVE_MIN_CAP) return base;
  const yd = yearDay(net.minute || 0);
  if (yd < F.save || yd > F.season[1]) return base;
  return Math.max(base, SAVE_FULL * cap);
}

// How much each node holds when full: a share of its cords' volume.
function volumes(net) {
  const N = net.nodeCount;
  if (net.nV.length < N) net.nV = new Float32Array(net.nx.length);
  const V = net.nV;
  const w = net.world;
  if (net.nBcap.length < N) net.nBcap = new Float32Array(net.nx.length);
  for (let i = 0; i < N; i++) {
    V[i] = VOL_BASE + net.nX[i];
    net.nBcap[i] = 0;
    if (!net.nAlive[i]) continue;
    const c = cellAt(net.nx[i], net.ny[i]);
    // A food base is food this species lives on: a log or branch, a leaf heap
    // or the leaf carpet if it eats leaves, not a twig, nut or cone it
    // picks at in passing, nor food it hardly touches. (Storing reserves
    // all over a colony on every scrap left nothing to haul and no cords
    // worth thickening.)
    if (c >= 0 && w.food[c] !== -1 && w.cellStock[c] > 0.02 && !(w.foods[w.food[c]].kind in FOOD_KINDS) &&
      eatRate(net.nSp[i], w, c) >= STORE_MIN) net.nBcap[i] = VOL_FOOD;
  }
  for (let e = 0; e < net.edgeCount; e++) {
    if (net.ea[e] < 0) continue;
    const v = 0.5 * VOL_PER * net.eD[e] * net.eLen[e];
    V[net.ea[e]] += v; V[net.eb[e]] += v;
  }
}

// Nodes absorb from their cell; inside wood or leaf litter they digest the
// food itself (this fungus is a decomposer). What they take is held where
// they are, until the network carries it away.
function feed(net) {
  const w = net.world;
  const n = w.nutrient, m = w.moisture, food = w.food, stock = w.cellStock;
  const S = net.nS, V = net.nV, B = net.nB, Bc = net.nBcap;
  for (let i = 0; i < net.nodeCount; i++) {
    if (!net.nAlive[i]) continue;
    // A full node stops uptake from the soil, but food keeps being broken
    // down (more slowly) by the enzymes already out there; the surplus is
    // respired away, not stored.
    const full = S[i] >= V[i] && B[i] >= Bc[i];
    const c = cellAt(net.nx[i], net.ny[i]);
    if (c < 0) continue;
    const wet = Math.min(1, m[c] / Math.max(0.2, FC[w.type[c]]));
    const fid = food[c];
    if (fid !== -1 && stock[c] > 0) {
      // (Wood is tough: it's digested more slowly than leaves, and lasts.)
      const tough = eatRate(net.nSp[i], w, c);
      if (!(tough > 0)) continue;
      const take = Math.min(stock[c], FOOD_RATE * fh(net) * wet * tough * (full ? FULL_DIGEST : 1));
      stock[c] -= take;
      w.foods[fid].stock -= take;
      // Into the node, then into its food-base store.
      let got = take * FOOD_YIELD;
      const into = Math.min(got, Math.max(0, V[i] - S[i]));
      S[i] += into; got -= into;
      B[i] = Math.min(Math.max(B[i], Bc[i]), B[i] + got);
      if (!w.crumbled[c]) crumbleCell(net, c);
    } else if (!full && n[c] > 0.002) {
      const take = Math.min(n[c], ABSORB * fh(net) * n[c] * Math.sqrt(n[c]) * wet);
      n[c] -= take;
      S[i] = Math.min(V[i], S[i] + take * ABSORB_YIELD);
    }
  }
}

// Water: cords carry water too, from wet ground to dry (as real cords do,
// keeping their tips and the wood they're rotting moist through a dry
// spell). Along each cord, water moves from the end whose soil is wetter
// (relative to what that soil holds when moist) toward the drier, faster
// through thicker, shorter cords. Each cord moves at most a share of
// what would even the two out, so nothing overshoots.
function moveWater(net) {
  const w = net.world, m = w.moisture, { ea, eb, eD, eLen } = net;
  const touched = net.env && net.env.rowTouched;
  let moved = 0;
  for (let e = 0; e < net.edgeCount; e++) {
    if (ea[e] < 0) continue;
    const ca = cellAt(net.nx[ea[e]], net.ny[ea[e]]), cb = cellAt(net.nx[eb[e]], net.ny[eb[e]]);
    if (ca < 0 || cb < 0 || ca === cb || w.gone[ca] || w.gone[cb]) continue;
    const fa = FC[w.type[ca]], fb = FC[w.type[cb]];
    if (!(fa > 0) || !(fb > 0)) continue;
    const d = m[ca] / fa - m[cb] / fb;
    if (d > -0.02 && d < 0.02) continue;
    const even = d / (1 / fa + 1 / fb);
    let q = WATER_K * eD[e] * eD[e] / Math.max(SEG, eLen[e]) * d * SLOW_H;
    const cap = 0.3 * Math.abs(even);
    if (q > cap) q = cap; else if (q < -cap) q = -cap;
    m[ca] -= q; m[cb] += q;
    moved += Math.abs(q);
    if (touched) { touched[(ca / GW) | 0] = 1; touched[(cb / GW) | 0] = 1; }
  }
  net.waterMoved = moved;
}

// Food-base stores let out what the node has room for (all of it, if the
// node is no longer in food), so the network carries it on from there.
function release(net) {
  const S = net.nS, V = net.nV, B = net.nB, Bc = net.nBcap;
  for (let i = 0; i < net.nodeCount; i++) {
    if (!(B[i] > 0) || !net.nAlive[i]) continue;
    const r = Bc[i] > 0 ? Math.min(B[i], Math.max(0, V[i] - S[i])) : B[i];
    S[i] += r; B[i] -= r;
  }
}

// The network's best-conducting spanning forest, ordered root-first, for
// the transport preconditioner.
function buildTree(net, G, N, E) {
  const { ea, eb } = net;
  const live = [];
  for (let e = 0; e < E; e++) if (G[e] > 0) live.push(e);
  const key = new Float32Array(E);
  for (const e of live) key[e] = G[e];
  live.sort((p, q) => key[q] - key[p]);
  const par = new Int32Array(N);
  for (let i = 0; i < N; i++) par[i] = i;
  const find = (v) => { while (par[v] !== v) { par[v] = par[par[v]]; v = par[v]; } return v; };
  const deg = new Int32Array(N + 1);
  const tree = [];
  for (const e of live) {
    const ra = find(ea[e]), rb = find(eb[e]);
    if (ra === rb) continue;
    par[ra] = rb;
    tree.push(e);
    deg[ea[e] + 1]++; deg[eb[e] + 1]++;
  }
  for (let i = 0; i < N; i++) deg[i + 1] += deg[i];
  const tadj = new Int32Array(deg[N]), fill = deg.slice(0, N);
  for (const e of tree) { tadj[fill[ea[e]]++] = e; tadj[fill[eb[e]]++] = e; }
  const order = new Int32Array(N), up = new Int32Array(N).fill(-1), upE = new Int32Array(N).fill(-1);
  const seen = new Uint8Array(N);
  let no = 0;
  for (let r0 = 0; r0 < N; r0++) {
    if (seen[r0]) continue;
    seen[r0] = 1; order[no++] = r0;
    for (let h = no - 1; h < no; h++) {
      const u = order[h];
      for (let k = deg[u]; k < deg[u + 1]; k++) {
        const e = tadj[k], v = ea[e] === u ? eb[e] : ea[e];
        if (seen[v]) continue;
        seen[v] = 1; up[v] = u; upE[v] = e; order[no++] = v;
      }
    }
  }
  return { order, up, upE, n: N, layout: net.layout, step: net.slowSteps };
}

// Transport: reserves flow from fuller nodes to emptier ones along the
// cords (a cord's conductance: thickness squared over length), and growing
// tips pull from the node they're on. Solved implicitly over the step (so
// it stays stable however thick and short the cords), by conjugate
// gradients warm-started from the last step. A hungry piece stops feeding
// its tips, except those close to food they can smell.
function transport(net) {
  const N = net.nodeCount, E = net.edgeCount, dt = SLOW_H * TRANSPORT_EVERY;
  const { ea, eb, eD, eLen, nS: S, nV: V, nAlive } = net;
  if (net.nC.length < N) { const c = new Float32Array(net.nx.length); c.set(net.nC.subarray(0, Math.min(net.nC.length, c.length))); net.nC = c; }
  const G = net.eG && net.eG.length >= E ? net.eG : (net.eG = new Float32Array(net.ea.length));
  const diag = new Float64Array(N), rhs = new Float64Array(N), x = new Float64Array(N);
  const gt = new Float64Array(N);
  // Tips' pull, by node.
  const floorOf = (k) => pieceFloor(net, k);
  for (const t of net.tips) {
    if (t.dead || !nAlive[t.node]) continue;
    const k = net.nComp[t.node];
    const hungry = (net.pools[k] || 0) < floorOf(k);
    t.unfed = net.adrift[k] || (hungry && scentAt(net, net.nx[t.node], net.ny[t.node], t.sp) <= SCOUT_SCENT);
    t.pull = t.unfed ? 0 : TIP_DRAW * Math.min(1, Math.max(0, 1 - t.buf / TIP_BUF));
    gt[t.node] += t.pull;
  }
  // Growing mushrooms pull on their food base too.
  for (const f of net.fruits) if (f.pull > 0 && f.node >= 0 && f.node < N && nAlive[f.node]) gt[f.node] += f.pull;
  for (let i = 0; i < N; i++) {
    if (!nAlive[i]) { diag[i] = 1; continue; }
    diag[i] = V[i] / dt + gt[i];
    rhs[i] = S[i] / dt;
    x[i] = S[i] / V[i];
  }
  for (let e = 0; e < E; e++) {
    if (ea[e] < 0) { G[e] = 0; continue; }
    const g = CONDUCT * eD[e] * eD[e] / Math.max(SEG, eLen[e]); // (short fusion cords: no shorter than a segment, the size of a node's compartment)
    G[e] = g;
    diag[ea[e]] += g; diag[eb[e]] += g;
  }
  // A x = rhs, A = diag - offdiag (symmetric, diagonally dominant).
  const mul = (v, out) => {
    for (let i = 0; i < N; i++) out[i] = diag[i] * v[i];
    for (let e = 0; e < E; e++) {
      const g = G[e]; if (g === 0) continue;
      const a = ea[e], b = eb[e];
      out[a] -= g * v[b]; out[b] -= g * v[a];
    }
  };
  // Preconditioner: the same system on the network's best-conducting
  // spanning tree (the cords that carry most), which solves exactly in two
  // sweeps. The network is mostly tree-like, so few iterations are needed.
  // (The tree is kept for a few steps: it changes slowly, and any tree
  // makes a valid preconditioner.)
  let T = net.tree;
  if (!T || T.layout !== net.layout || net.slowSteps - T.step >= TREE_EVERY) T = net.tree = buildTree(net, G, N, E);
  const order = T.order, up = T.up, upE = T.upE;
  const NT = T.n;
  const upG = new Float64Array(N);
  for (let v = 0; v < NT; v++) if (up[v] >= 0) upG[v] = G[upE[v]];
  const piv = Float64Array.from(diag);
  for (let k = NT - 1; k >= 0; k--) {
    const v = order[k], u = up[v];
    if (u >= 0 && upG[v] > 0) piv[u] -= upG[v] * upG[v] / piv[v];
  }
  const y = new Float64Array(N);
  const precond = (rr, out) => {
    y.set(rr);
    for (let k = NT - 1; k >= 0; k--) {
      const v = order[k], u = up[v];
      if (u >= 0) y[u] += upG[v] * y[v] / piv[v];
    }
    for (let k = 0; k < NT; k++) {
      const v = order[k], u = up[v];
      out[v] = (y[v] + (u >= 0 ? upG[v] * out[u] : 0)) / piv[v];
    }
    for (let v = NT; v < N; v++) out[v] = y[v] / piv[v];
  };
  const r = new Float64Array(N), z = new Float64Array(N), p = new Float64Array(N), Ap = new Float64Array(N);
  mul(x, Ap);
  let rz = 0;
  for (let i = 0; i < N; i++) r[i] = rhs[i] - Ap[i];
  precond(r, z);
  for (let i = 0; i < N; i++) { p[i] = z[i]; rz += r[i] * z[i]; }
  let bmax = 0;
  for (let i = 0; i < N; i++) bmax = Math.max(bmax, Math.abs(rhs[i]));
  const tol = 1e-5 * Math.max(1e-9, bmax);
  let it = 0;
  for (; it < SOLVE_ITERS; it++) {
    let rmax = 0;
    for (let i = 0; i < N; i++) rmax = Math.max(rmax, Math.abs(r[i]));
    if (rmax < tol) break;
    mul(p, Ap);
    let pAp = 0;
    for (let i = 0; i < N; i++) pAp += p[i] * Ap[i];
    if (!(pAp > 0)) break;
    const alpha = rz / pAp;
    for (let i = 0; i < N; i++) { x[i] += alpha * p[i]; r[i] -= alpha * Ap[i]; }
    precond(r, z);
    let rz2 = 0;
    for (let i = 0; i < N; i++) rz2 += r[i] * z[i];
    if (!(rz2 > 0)) { it++; break; }
    const beta = rz2 / rz; rz = rz2;
    for (let i = 0; i < N; i++) p[i] = z[i] + beta * p[i];
  }
  net.solveIters = it;
  // The new reserves are the solution; what the solver left over (a tiny
  // imbalance where it stopped short) is spread back over each piece, so
  // nothing is made or lost.
  const P = net.pools.length;
  const err = new Float64Array(P), vol = new Float64Array(P);
  for (let i = 0; i < N; i++) {
    if (!nAlive[i]) continue;
    const k = net.nComp[i], s1 = V[i] * x[i];
    err[k] += S[i] - s1; vol[k] += V[i];
    S[i] = s1;
  }
  for (const t of net.tips) {
    if (t.dead || !nAlive[t.node] || !t.pull) continue;
    const got = t.pull * x[t.node] * dt;
    err[net.nComp[t.node]] -= got;
    t.buf += got;
  }
  for (const f of net.fruits) {
    if (!(f.pull > 0) || f.node < 0 || f.node >= N || !nAlive[f.node]) continue;
    const got = f.pull * x[f.node] * dt;
    err[net.nComp[f.node]] -= got;
    f.stock += got;
  }
  for (let i = 0; i < N; i++) {
    if (!nAlive[i]) { net.nC[i] = 0; continue; }
    const k = net.nComp[i];
    if (vol[k] > 0) S[i] += err[k] * V[i] / vol[k];
    net.nC[i] = S[i] / V[i];
  }
  // Flow along each cord, per hour, a -> b, smoothed over a couple of steps
  // as cords respond.
  const Q = net.eQ;
  for (let e = 0; e < E; e++) {
    if (ea[e] < 0) { Q[e] = 0; continue; }
    Q[e] = 0.5 * Q[e] + 0.5 * G[e] * (x[ea[e]] - x[eb[e]]);
    net.eU[e] += (Q[e] - net.eU[e]) * Math.min(1, dt / Q_MEMORY_H);
  }
}

const eb0 = (net, e) => net.eb[e];

// Nodes of a front species with nothing left to eat around them (within
// two cells): the trailing edge, to be let go. null if no front species.
const SENESCE = 0.03, SENESCE_D = 0.2;
const GREY_D = 0.58;       // thinner than this and idle: withering (drawn greying)
const GIVEN_UP_H = 48;     // withering this long: given up on, broken down
const GIVEUP_THIN = 0.04;  // how fast a given-up cord thins away, per hour
function frontBehind(net) {
  if (!SPECIES.some((S) => S.front)) return null;
  const w = net.world;
  const out = new Uint8Array(net.nodeCount);
  for (let i = 0; i < net.nodeCount; i++) {
    if (!net.nAlive[i] || !SPECIES[net.nSp[i]].front) continue;
    const gx = (net.nx[i] / CELL) | 0, gy = (net.ny[i] / CELL) | 0, sp = net.nSp[i];
    let food = false;
    for (let y = Math.max(0, gy - 2); y <= Math.min(GH - 1, gy + 2) && !food; y++) {
      for (let x = Math.max(0, gx - 2); x <= Math.min(GW - 1, gx + 2); x++) {
        const c = y * GW + x, fid = w.food[c];
        if (fid === -1 || w.cellStock[c] < 0.15 * w.foods[fid].perCell) continue;
        if (eatRate(sp, w, c) >= SEEKS) { food = true; break; }
      }
    }
    out[i] = food ? 0 : 1;
  }
  return out;
}

function upkeepAndAdapt(net, minute) {
  const { ea, eD, eQ, eLen, eBorn } = net;
  const PACE = net.pace ?? 1, FH = fh(net);
  // Upkeep: living cords cost something to maintain, paid from the
  // reserves at their two ends. A node can run into debt (reserves flow in
  // to cover it); one deep in debt starves its cords, which wither.
  const P = net.pools.length;
  const S = net.nS, N = net.nodeCount;
  const owe = new Float64Array(N);
  const cost = new Float64Array(P);
  const w0 = net.world;
  // How active each cord can be where it lies (moisture, temperature): in
  // dry or cold soil a cord idles through it, costing less and wasting
  // away more slowly, instead of dying just because nothing grows.
  const act = net.act && net.act.length >= net.edgeCount ? net.act : (net.act = new Float32Array(net.ea.length));
  for (let e = 0; e < net.edgeCount; e++) {
    if (ea[e] < 0) continue;
    const my = (net.ny[ea[e]] + net.ny[eb0(net, e)]) / 2;
    const cm = cellAt((net.nx[ea[e]] + net.nx[eb0(net, e)]) / 2, my);
    act[e] = Math.max(DORMANT_FLOOR, activity(w0, cm, my, minute));
    const u = eD[e] * eLen[e] * (DORMANT_UPKEEP + (1 - DORMANT_UPKEEP) * act[e]) * (UPKEEP * fh(net)) / SEG;
    cost[net.nComp[ea[e]]] += u;
    owe[ea[e]] += u / 2; owe[eb0(net, e)] += u / 2;
  }
  const starving = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    if (!net.nAlive[i] || owe[i] === 0) continue;
    S[i] -= owe[i];
    if (S[i] < -STARVE_DEBT * owe[i]) starving[i] = 1;
  }
  const hungryPiece = new Uint8Array(P);
  net.upkeep = new Array(P).fill(0);
  for (let k = 0; k < P; k++) {
    net.upkeep[k] = cost[k];
    net.pools[k] -= cost[k];
    hungryPiece[k] = net.pools[k] < cost[k] * FLOOR_STEPS || (net.adrift && net.adrift[k]) ? 1 : 0;
  }

  const { eb, nDeg } = net;
  const w = net.world;
  // Cords whose footing has crumbled away (eaten food above the soil)
  // collapse.
  if (net.goneDirty) {
    net.goneDirty = false;
    for (let e = 0; e < net.edgeCount; e++) {
      if (ea[e] < 0) continue;
      const ca = cellAt(net.nx[ea[e]], net.ny[ea[e]]), cb = cellAt(net.nx[eb[e]], net.ny[eb[e]]);
      if ((ca >= 0 && w.gone[ca]) || (cb >= 0 && w.gone[cb])) killEdge(net, e);
    }
  }
  // A living tip keeps the cord it grew from while it waits out a cold or
  // dry spell; one stuck for weeks (waterlogged clay, say) is let go, and
  // its branch retracts with it.
  const tipAt = new Uint8Array(net.nodeCount);
  for (const t of net.tips) if (!t.dead && (t.idleH || 0) < TIP_WAIT_H) tipAt[t.node] = 1;
  const behind = frontBehind(net);
  const doomed = [];
  for (let e = 0; e < net.edgeCount; e++) {
    if (ea[e] < 0) continue;
    // Thickness follows use.
    const SPe = SPECIES[net.nSp[ea[e]]];
    let target = Math.min(SPe.dMax, D_MIN + SPe.dGain * Math.sqrt(Math.max(0, Math.abs(net.eU[e]) - Q_IDLE)));
    // A litter mat lies dormant through a cold or dry spell rather than
    // wasting away for want of use: an idle strand keeps just above the
    // point where it would die back, until the weather turns. (A cord-former
    // lets its thin scouting cords go and keeps its thick ones.)
    if (SPe.dormant && act[e] < DORMANT_ACT) target = Math.max(target, D_DIE + 0.03);
    // Hyphae in food that's used up are broken down quickly.
    const cm = cellAt((net.nx[ea[e]] + net.nx[eb[e]]) / 2, (net.ny[ea[e]] + net.ny[eb[e]]) / 2);
    const spent = cm >= 0 && w.food[cm] !== -1 && w.cellStock[cm] <= 0.02;
    const pk = net.nComp[ea[e]];
    const idleHungry = hungryPiece[pk] && (Math.abs(eQ[e]) < 0.02 || (net.adrift && net.adrift[pk]));
    // (Breaking down hyphae is living work too: slow in cold or dry spells.)
    const thin = SPe.thin * (spent ? SPENT_THIN : 1) * (idleHungry ? HUNGRY_THIN : 1) * act[e];
    eD[e] += (target - eD[e]) * Math.min(1, (target > eD[e] ? THICKEN : thin) * FH);
    // Given up: a cord that has lain idle and withering for a couple of
    // days, with no waiting tip on it, is broken down for good, and fast,
    // cold or not (only mycelium still alive is slowed by the cold; a
    // dormant litter mat sitting out a cold spell isn't given up on).
    const sittingOut = SPe.dormant && act[e] < DORMANT_ACT;
    if (Math.abs(eQ[e]) < 0.02 && eD[e] < GREY_D && !tipAt[ea[e]] && !tipAt[eb[e]] && !sittingOut) {
      net.eGrey[e] += FH;
      if (net.eGrey[e] > GIVEN_UP_H) eD[e] += (SENESCE_D - eD[e]) * Math.min(1, GIVEUP_THIN * Math.max(0.5, act[e]) * FH);
    } else net.eGrey[e] = 0;
    // A front species lets its old mycelium go once the food around it is
    // eaten: it withers whatever passes through it.
    if (behind && SPe.front && behind[ea[e]] && behind[eb[e]] && !tipAt[ea[e]] && !tipAt[eb[e]] &&
      minute - eBorn[e] > SPe.front.ageH * 60 / PACE) {
      // (Ageing is living work: it all but stops in cold or dry spells.)
      eD[e] += (SENESCE_D - eD[e]) * Math.min(1, SENESCE * act[e] * FH);
    }
    if (starving[ea[e]] || starving[eb[e]]) eD[e] *= 1 - 0.02 * FH;
    // Unused, thin, old cords die back from their free ends: one cord per
    // branch end per step, so a dead branch retracts tip-first. A thin cord
    // between two living parts only goes once it has wasted further.
    if (minute - eBorn[e] <= GRACE_H * 60 / PACE || tipAt[ea[e]] || tipAt[eb[e]]) continue;
    if (eD[e] < D_DIE) doomed.push(e);
  }
  // Retreat a few cords per step from each free end (a few units an hour).
  // A wasted cord in the middle of the network only goes if that doesn't
  // strand a part with nothing to eat: the fungus doesn't cut such a part
  // loose, it draws it back in, from its ends, its contents flowing home
  // through the link, which goes last. (A part on food may split off: it
  // can live on its own.)
  let strand = null, inner = 0;
  const cut = (e) => {
    // Retracting hyphae are broken down and part of them recycled, into
    // the node they retract toward (and from there back into the network).
    const k = net.nComp[ea[e]];
    const back = (hungryPiece[k] ? HUNGRY_RECYCLE : RECYCLE) * SEG_COST * eLen[e] / SEG;
    const a = ea[e], b = eb[e];
    if (nDeg[a] > 1 && nDeg[b] > 1) { S[a] += back / 2; S[b] += back / 2; }
    else S[nDeg[a] > 1 ? a : b] += back;
    killEdge(net, e);
  };
  // (Die-back runs at the growth pace: a few cords a step at full pace.)
  net.retractAcc = (net.retractAcc || 0) + RETRACT_PER_STEP * PACE;
  const rounds = Math.floor(net.retractAcc);
  net.retractAcc -= rounds;
  for (let round = 0; round < rounds && doomed.length; round++) {
    const keep = [];
    const ends = [];
    for (const e of doomed) {
      if (ea[e] < 0) continue;
      const deadEnd = nDeg[ea[e]] === 1 || nDeg[eb[e]] === 1;
      if (deadEnd) { ends.push(e); continue; }
      if (eD[e] >= D_DIE_INNER) { keep.push(e); continue; }
      // (Each cut changes which links are the last ones, so check afresh
      // after each, and only a few a step.)
      if (inner >= INNER_CUTS) { keep.push(e); continue; }
      if (!strand) strand = strandingLinks(net);
      if (strand[e]) { keep.push(e); continue; }
      cut(e);
      inner++;
      strand = null;
    }
    for (const e of ends) if (ea[e] >= 0) cut(e);
    doomed.length = 0;
    doomed.push(...keep);
  }
}

// The links whose loss would strand a part of the network with nothing to
// eat (no food it holds, no spore; a leaf or two is not enough to live on):
// bridges in the network whose far side,
// or near side, holds no food. (Tarjan's bridge-finding, iteratively, with
// a count of fed nodes under each node of the search tree.)
function strandingLinks(net) {
  const N = net.nodeCount, E = net.edgeCount, ea = net.ea, eb = net.eb;
  const out = new Uint8Array(E);
  const deg = new Int32Array(N + 1);
  for (let e = 0; e < E; e++) if (ea[e] >= 0) { deg[ea[e]]++; deg[eb[e]]++; }
  const off = new Int32Array(N + 1);
  for (let i = 0; i < N; i++) off[i + 1] = off[i] + deg[i];
  const fill = off.slice(0, N), adjN = new Int32Array(off[N]), adjE = new Int32Array(off[N]);
  for (let e = 0; e < E; e++) {
    if (ea[e] < 0) continue;
    const a = ea[e], b = eb[e];
    adjN[fill[a]] = b; adjE[fill[a]++] = e;
    adjN[fill[b]] = a; adjE[fill[b]++] = e;
  }
  const fed = (i) => (net.nX[i] > 0 ? SPLIT_FED : net.nBcap[i] > 0 ? 1 : 0);
  const disc = new Int32Array(N).fill(-1), low = new Int32Array(N), pe = new Int32Array(N).fill(-1);
  const sub = new Int32Array(N), it = new Int32Array(N), stack = new Int32Array(N);
  let time = 0;
  for (let r = 0; r < N; r++) {
    if (!net.nAlive[r] || disc[r] >= 0 || deg[r] === 0) continue;
    const bridges = [];
    let sp = 0;
    stack[sp++] = r; disc[r] = low[r] = time++; sub[r] = fed(r); it[r] = off[r];
    while (sp) {
      const v = stack[sp - 1];
      if (it[v] < off[v + 1]) {
        const k = it[v]++, u = adjN[k], e = adjE[k];
        if (e === pe[v]) continue;
        if (disc[u] < 0) {
          disc[u] = low[u] = time++; sub[u] = fed(u); it[u] = off[u]; pe[u] = e;
          stack[sp++] = u;
        } else if (disc[u] < low[v]) low[v] = disc[u];
      } else {
        sp--;
        if (sp) {
          const p = stack[sp - 1];
          if (low[v] < low[p]) low[p] = low[v];
          sub[p] += sub[v];
          if (low[v] > disc[p]) bridges.push(pe[v], v);
        }
      }
    }
    const total = sub[r];
    for (let k = 0; k < bridges.length; k += 2) {
      const below = sub[bridges[k + 1]];
      if (below < SPLIT_FED || total - below < SPLIT_FED) out[bridges[k]] = 1;
    }
  }
  return out;
}

// Well-stocked mycelium sends out new cords: a node that's nearly full,
// in food it has colonized or with no growing tip nearby, now and then
// puts out a fresh tip, paid for from what it holds. This is how a colony
// re-explores from a food base after its old front has stalled or died.
function sprout(net, rng, minute) {
  const w = net.world;
  let active = 0;
  for (const t of net.tips) if (!t.dead) active++;
  if (active >= MAX_TIPS) return;
  for (let i = 0; i < net.nodeCount && active < MAX_TIPS; i++) {
    if (!net.nAlive[i] || net.nDeg[i] > 3 || (net.adrift && net.adrift[net.nComp[i]])) continue;
    const have = net.nS[i] + net.nB[i];
    if (have < SPROUT_FULL * (net.nV[i] + net.nBcap[i]) || have < TIP_BUF) continue;
    const c = cellAt(net.nx[i], net.ny[i]);
    if (c < 0 || net.density[c] >= CROWD_LIMIT) continue;
    if (growthFactor(w, c, net.ny[i], minute) < 0.2 || rng() > SPROUT_CHANCE * (net.pace ?? 1)) continue;
    const x = net.nx[i], y = net.ny[i];
    const t = addTip(net, i, rng() * Math.PI * 2);
    t.buf = TIP_BUF;
    const fromB = Math.min(net.nB[i], TIP_BUF);
    net.nB[i] -= fromB; net.nS[i] -= TIP_BUF - fromB;
    chooseDirection(net, t, x, y, rng);
    planSegment(net, t, x, y, rng);
    active++;
  }
  forage(net, rng, minute, active);
}

// Foraging: fresh food close by that no colony has reached (a branch that
// has just come down, a new drift of leaves) makes the cords nearest it put
// out new tips toward it, as real cord systems do. A node smelling it
// strongly enough may sprout one, if its colony isn't going hungry, and not
// where a growing tip is already on its way.
function forage(net, rng, minute, active) {
  if (active >= MAX_TIPS) return;
  const w = net.world;
  const busy = new Set();
  const blk = (x, y) => ((y / (SC * CELL)) | 0) * SW + ((x / (SC * CELL)) | 0);
  for (const t of net.tips) {
    if (t.dead) continue;
    const b = blk(net.nx[t.node], net.ny[t.node]);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) busy.add(b + dy * SW + dx);
  }
  for (let i = 0; i < net.nodeCount && active < MAX_TIPS; i++) {
    if (!net.nAlive[i] || net.nDeg[i] > 3) continue;
    const k = net.nComp[i];
    if ((net.adrift && net.adrift[k]) || (net.pools[k] || 0) < pieceFloor(net, k)) continue;
    const x = net.nx[i], y = net.ny[i];
    if (scentAt(net, x, y, net.nSp[i]) < FORAGE_SCENT) continue;
    const b = blk(x, y);
    if (busy.has(b)) continue;
    const c = cellAt(x, y);
    if (c < 0 || (w.food[c] !== -1 && w.cellStock[c] > 0) || net.density[c] >= CROWD_LIMIT) continue;
    if (growthFactor(w, c, y, minute) < 0.2 || rng() > FORAGE_CHANCE * (net.pace ?? 1)) continue;
    const t = addTip(net, i, rng() * Math.PI * 2);
    const give = Math.min(TIP_BUF, Math.max(0, net.nS[i] + net.nB[i]));
    const fromB = Math.min(net.nB[i], give);
    net.nB[i] -= fromB; net.nS[i] -= give - fromB; t.buf = give;
    chooseDirection(net, t, x, y, rng);
    planSegment(net, t, x, y, rng);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) busy.add(b + dy * SW + dx);
    active++;
  }
}

// --- Food scent ---------------------------------------------------------------------

// Distance from each coarse cell to the nearest uneaten food, turned into a
// smell that fades out at SCENT_RANGE. Two-pass chamfer distance transform.
// Food scent, one field per species: distance from each coarse cell to the
// nearest food that species eats and that no colony has reached yet (what's
// already colonized is being eaten where it is and draws nothing new).
function computeScent(net) {
  for (let sp = 0; sp < SPECIES.length; sp++) scentFor(net, sp);
}

function scentFor(net, sp) {
  const w = net.world;
  const INF = 1e9;
  const d = new Float32Array(SW * SH).fill(INF);
  // Food this species hasn't reached yet (another species being there
  // doesn't stop it smelling it).
  const mine = new Uint8Array(GW * GH);
  for (let n = 0; n < net.nodeCount; n++) {
    if (!net.nAlive[n] || net.nSp[n] !== sp) continue;
    const c = cellAt(net.nx[n], net.ny[n]);
    if (c >= 0) mine[c] = 1;
  }
  // Bigger food smells stronger and further: each coarse cell's food (how
  // much there is, by how well this species eats it) sets how strong its
  // smell starts. A log or a leaf heap fills the scent range; a twig or a
  // nut is only noticed close by.
  const amt = new Float32Array(SW * SH);
  for (const f of w.foods) {
    if (f.stock <= 0) continue;
    for (const i of f.cells) {
      if (w.cellStock[i] <= 0.02 || mine[i] || w.food[i] !== f.id) continue;
      const r = eatRate(sp, w, i);
      if (r < SEEKS) continue;
      const x = ((i % GW) / SC) | 0, y = (((i / GW) | 0) / SC) | 0;
      amt[y * SW + x] += w.cellStock[i] * r;
    }
  }
  for (let k = 0; k < amt.length; k++) if (amt[k] > 0) d[k] = SCENT_RANGE * (1 - Math.min(1, amt[k] / SCENT_FULL));
  const o = SC * CELL, dg = o * Math.SQRT2;
  for (let y = 0; y < SH; y++) {
    for (let x = 0; x < SW; x++) {
      const i = y * SW + x;
      let v = d[i];
      if (x > 0) v = Math.min(v, d[i - 1] + o);
      if (y > 0) {
        v = Math.min(v, d[i - SW] + o);
        if (x > 0) v = Math.min(v, d[i - SW - 1] + dg);
        if (x < SW - 1) v = Math.min(v, d[i - SW + 1] + dg);
      }
      d[i] = v;
    }
  }
  for (let y = SH - 1; y >= 0; y--) {
    for (let x = SW - 1; x >= 0; x--) {
      const i = y * SW + x;
      let v = d[i];
      if (x < SW - 1) v = Math.min(v, d[i + 1] + o);
      if (y < SH - 1) {
        v = Math.min(v, d[i + SW] + o);
        if (x < SW - 1) v = Math.min(v, d[i + SW + 1] + dg);
        if (x > 0) v = Math.min(v, d[i + SW - 1] + dg);
      }
      d[i] = v;
    }
  }
  const out = net.scents[sp];
  for (let i = 0; i < d.length; i++) out[i] = Math.max(0, 1 - d[i] / SCENT_RANGE);
}

function scentAt(net, x, y, sp = 0) {
  const fx = Math.max(0, Math.min(SW - 1.001, x / (SC * CELL) - 0.5));
  const fy = Math.max(0, Math.min(SH - 1.001, y / (SC * CELL) - 0.5));
  const x0 = fx | 0, y0 = fy | 0, tx = fx - x0, ty = fy - y0;
  const s = net.scents[sp], i = y0 * SW + x0;
  return (s[i] * (1 - tx) + s[i + 1] * tx) * (1 - ty) + (s[i + SW] * (1 - tx) + s[i + SW + 1] * tx) * ty;
}

// --- Snapshots for the renderer ---------------------------------------------------------

export function networkSnapshot(net) {
  const live = [];
  for (let e = 0; e < net.edgeCount; e++) if (net.ea[e] >= 0) live.push(e);
  const m = live.length;
  const edgeA = new Int32Array(m), edgeB = new Int32Array(m);
  const edgeD = new Float32Array(m), edgeQ = new Float32Array(m);
  const edgeT0 = new Float32Array(m), edgeT1 = new Float32Array(m), edgeOwner = new Int32Array(m), edgeId = new Int32Array(m);
  for (let k = 0; k < m; k++) {
    const e = live[k];
    edgeA[k] = net.ea[e]; edgeB[k] = net.eb[e];
    edgeD[k] = net.eD[e]; edgeQ[k] = net.eQ[e];
    edgeT0[k] = net.eT0[e]; edgeT1[k] = net.eT1[e]; edgeOwner[k] = net.eOwner[e]; edgeId[k] = net.eId[e];
  }
  // Tips: x, y, angle, progress (units), rate (units/hour), idle flag, id,
  // segment start (minute), node, segment length.
  const tipsArr = [];
  for (const t of net.tips) {
    if (t.dead) continue;
    // Idle flag only for tips stalled for a while: 2 if it's for lack of
    // supply (starving), 1 for anything else (dry or cold soil).
    const idle = (t.idleH || 0) > 6 ? (t.starved && !t.dormant ? 2 : 1) : 0;
    tipsArr.push(net.nx[t.node], net.ny[t.node], t.ang, t.acc, t.rate || 0, idle, t.id, t.segStart ?? net.minute, t.node, t.segLen || SEG);
  }
  // How full each node's reserves are, 0..1.
  const nodeF = new Float32Array(net.nodeCount);
  for (let i = 0; i < net.nodeCount; i++) {
    const v = net.nV[i];
    nodeF[i] = net.nAlive[i] && v > 0 ? Math.max(0, Math.min(1, (net.nS[i] + net.nB[i]) / (v + net.nBcap[i]))) : 0;
  }
  return {
    nodeX: net.nx.slice(0, net.nodeCount),
    nodeF,
    fruits: fruitSnapshot(net),
    fights: net.fights.map((f) => ({ id: f.id, x: f.x, y: f.y, ang: f.ang, state: f.state, age: f.ageH, wood: f.wood, spA: f.spA, spB: f.spB,
      score: f.score, gens: f.genA < f.genB ? f.genA * 65536 + f.genB : f.genB * 65536 + f.genA })),
    spores: net.sporeEvents.splice(0),
    nodeY: net.ny.slice(0, net.nodeCount),
    nodeSp: net.nSp.slice(0, net.nodeCount),
    nodeGen: net.nGen.slice(0, net.nodeCount),
    edgeA, edgeB, edgeD, edgeQ, edgeT0, edgeT1, edgeOwner, edgeId,
    minute: net.minute,
    dying: takeDying(net),
    lysed: net.lysed.splice(0),
    tips: Float32Array.from(tipsArr),
    planted: net.planted.map((s) => ({ x: s.x, y: s.y, sp: s.sp })),
  };
}

// How many individual colonies are alive.
function countColonies(net) {
  const seen = new Set();
  for (let i = 0; i < net.nodeCount; i++) if (net.nAlive[i]) seen.add(net.nGen[i]);
  return seen.size;
}

// Colonies and cords per species.
function speciesCounts(net) {
  const out = SPECIES.map(() => ({ colonies: new Set(), edges: 0 }));
  for (let i = 0; i < net.nodeCount; i++) if (net.nAlive[i]) out[net.nSp[i]].colonies.add(net.nGen[i]);
  for (let e = 0; e < net.edgeCount; e++) if (net.ea[e] >= 0) out[net.nSp[net.ea[e]]].edges++;
  return out.map((o) => ({ colonies: o.colonies.size, edges: o.edges }));
}

// Each living colony: its number, species and how many cords it has,
// biggest first (for the Colony view's key).
function colonyCounts(net) {
  const m = new Map();
  for (let e = 0; e < net.edgeCount; e++) {
    const a = net.ea[e];
    if (a < 0) continue;
    const g = net.nGen[a];
    let c = m.get(g);
    if (!c) m.set(g, (c = { gen: g, sp: net.nSp[a], edges: 0 }));
    c.edges++;
  }
  return [...m.values()].sort((x, y) => y.edges - x.edges).slice(0, 12);
}

export function networkStats(net) {
  let active = 0, idle = 0;
  for (const t of net.tips) {
    if (t.dead) continue;
    if ((t.idleH || 0) > 6) idle++; else active++;
  }
  return {
    nodes: net.nodeCount - net.deadNodes, edges: net.edgeCount - net.deadEdges,
    tips: active, dormant: idle, pool: net.pools.reduce((a, b) => a + b, 0), fusions: net.fusions, pieces: net.pieces, mushrooms: net.fruits.length, mushroomsTotal: net.fruitCount || 0, sporeTook: net.sporeTook || 0, colonies: countColonies(net),
    spore: net.started ? 'germinated' : net.planted.length ? 'waiting' : 'none',
    waiting: net.planted.length,
    bySpecies: speciesCounts(net),
    byColony: colonyCounts(net),
    fights: net.fights.filter((f) => f.state === 'fight').length,
    fightLog: { ...net.fightLog },
  };
}

// Food decay: per grid cell, how much is eaten (0..255) and whether hyphae
// have colonized it.
export function decaySnapshot(net) {
  const w = net.world;
  const eaten = new Uint8Array(GW * GH);
  const colon = new Uint8Array(GW * GH);
  const crumbled = Uint8Array.from(w.crumbled);
  // Where the settling surface of food above the ground is, per column (world
  // y), so it can be drawn as a smooth line; -1 where there is none.
  const tops = new Float32Array(GW).fill(-1);
  for (let fid = 0; fid < w.foods.length; fid++) {
    if (isLoose(w.foods[fid].kind)) continue;
    for (const gx of aboveCols(net, fid).keys()) {
      const st = settleLevel(net, gx, fid);
      tops[gx] = (st.first + st.level) * CELL;
    }
  }
  for (const f of w.foods) {
    for (const i of f.cells) {
      eaten[i] = Math.round(255 * (1 - Math.max(0, w.cellStock[i]) / f.perCell));
      colon[i] = net.density[i] > 0 ? 255 : 0;
    }
  }
  return { eaten, colon, crumbled, tops };
}

// --- Helpers ---------------------------------------------------------------------------

// Food that has rotted past its crumbling point falls away. Below the soil
// it goes cell by cell (the soil shows through). Above it (a leaf pile, the
// log) the heap settles as it rots: it loses height from the top, never
// leaving anything floating. Wood is one piece, so a column settles with
// its neighbours: its level is the share eaten across nearby columns,
// times its height. What falls away is open air.
function crumbleCell(net, c) {
  const w = net.world;
  const fid = w.food[c];
  if (fid === -1 || w.crumbled[c]) return;
  const gx = c % GW, gy = (c / GW) | 0;
  if (gy >= w.ground[gx] || isLoose(w.foods[fid].kind)) {
    if (1 - w.cellStock[c] / w.foods[fid].perCell > w.crumble[c]) w.crumbled[c] = 1;
    return;
  }
  for (let x = gx - SETTLE_SPAN; x <= gx + SETTLE_SPAN; x++) settleColumn(net, x, fid);
}

// How far the above-ground part of food fid has settled in column gx, in
// cells from its top (fractional); first: its top row; n: its height.
function settleLevel(net, gx, fid) {
  const w = net.world;
  const col = aboveCols(net, fid).get(gx);
  if (!col) return null;
  // By mass: the share of these columns' food that's gone, so material
  // that settles downward still holds the surface up.
  let left = 0, cells = 0;
  for (let x = gx - SETTLE_SPAN; x <= gx + SETTLE_SPAN; x++) {
    const o = aboveCols(net, fid).get(x);
    if (!o) continue;
    for (const k of o.cells) { left += Math.max(0, w.cellStock[k]); cells++; }
  }
  const eaten = Math.max(0, 1 - left / (cells * w.foods[fid].perCell));
  return { first: col.first, n: col.cells.length, cells: col.cells, level: eaten * col.cells.length };
}

function settleColumn(net, gx, fid) {
  const s = settleLevel(net, gx, fid);
  if (!s) return;
  const w = net.world;
  // A cell is gone once the settling surface has passed its middle.
  for (let r = 0; r < s.n && r + 0.5 < s.level; r++) {
    const k = s.cells[r];
    if (w.crumbled[k]) continue;
    w.crumbled[k] = 1;
    w.gone[k] = 1;
    net.goneDirty = true;
    // What was left in it settles onto the wood below (the bottom cell's
    // remainder falls away with it).
    if (w.cellStock[k] > 0) {
      if (r + 1 < s.n) w.cellStock[s.cells[r + 1]] += w.cellStock[k];
      else w.foods[fid].stock -= w.cellStock[k];
      w.cellStock[k] = 0;
    }
  }
}

// Columns of food fid above the ground: gx -> { first row, cells top to bottom }.
function aboveCols(net, fid) {
  net.aboveCols = net.aboveCols || new Map();
  const w0 = net.world;
  if (w0.reshaped && w0.reshaped.size) {
    for (const id of w0.reshaped) net.aboveCols.delete(id);
    w0.reshaped.clear();
  }
  let m = net.aboveCols.get(fid);
  if (m) return m;
  const w = net.world;
  m = new Map();
  for (const c of w.foods[fid].cells) {
    const gx = c % GW, gy = (c / GW) | 0;
    if (gy >= w.ground[gx]) continue;
    if (!m.has(gx)) m.set(gx, { first: gy, cells: [] });
    const o = m.get(gx);
    o.cells.push(c);
    o.first = Math.min(o.first, gy);
  }
  for (const o of m.values()) o.cells.sort((a, b) => a - b);
  net.aboveCols.set(fid, m);
  return m;
}


function cellAt(x, y) {
  if (x < 0 || y < 0 || x >= WORLD_W || y >= WORLD_H) return -1;
  return ((y / CELL) | 0) * GW + ((x / CELL) | 0);
}

function passable(w, x, y) {
  const c = cellAt(x, y);
  if (c < 0) return false;
  const t = w.type[c];
  return t !== AIR && t !== ROCK && !w.gone[c];
}

// How fast a tip can grow here, 0..1: moisture, temperature, soil
// resistance and oxygen (scarce deep down).
// How active hyphae can be here: moisture and temperature only (what makes
// them go dormant), 0..1.
function activity(w, c, y, minute) {
  if (c < 0) return 0;
  const t = w.type[c];
  const sat = w.moisture[c];
  let fm = smooth(0.3, 0.75, sat / Math.max(0.2, FC[t]));
  if (sat > 0.95) fm *= 0.5;
  const fT = Math.max(0, Math.min(1, (soilTemp(minute, y / CELL - 30) - 3) / 17));
  return fm * fT;
}

function growthFactor(w, c, y, minute) {
  if (c < 0) return 0;
  const t = w.type[c];
  const sat = w.moisture[c];
  const rel = sat / Math.max(0.2, FC[t]);
  let fm = smooth(0.3, 0.75, rel);
  if (sat > 0.95) fm *= 0.5;
  const depth = y / CELL - 30;
  const T = soilTemp(minute, depth);
  const fT = Math.max(0, Math.min(1, (T - 3) / 17));
  const fR = 1 - SOIL[t].resist * 0.75;
  const fO = 1 - smooth(45, 140, depth) * 0.85;
  return fm * fT * fR * fO;
}

// Desirability of a point ahead of a tip.
function senseScore(net, x, y, sp = 0) {
  const SP = SPECIES[sp];
  const w = net.world;
  const c = cellAt(x, y);
  if (c < 0) return -3;
  const t = w.type[c];
  if (t === AIR || t === ROCK || w.gone[c]) return -2.5;
  const rel = w.moisture[c] / Math.max(0.2, FC[t]);
  let s = 3.0 * w.nutrient[c];
  if (w.food[c] !== -1 && w.cellStock[c] > 0 && eatRate(sp, w, c) >= SEEKS) s += 2.0;
  s += SCENT_WEIGHT * (SP.scent ?? 1) * scentAt(net, x, y, sp);
  s += 0.8 * Math.min(1, rel);
  s -= 1.1 * SOIL[t].resist;
  s -= 0.35 * Math.min(6, net.density[c]);
  // Each species keeps to its own layer: below its depth, every row deeper
  // counts against a direction.
  s -= SP.depthCost * Math.max(0, (c / GW | 0) - w.ground[c % GW] - SP.topsoil);
  // The very skin of the soil, right under open air, dries and gets light:
  // tips steer a little below it instead of riding along the surface (less
  // so for a species that lives in the litter).
  if (c >= GW && w.type[c - GW] === AIR) s -= 1.4 * SP.skin;
  else if (c >= 2 * GW && w.type[c - 2 * GW] === AIR) s -= 0.6 * SP.skin;
  return s;
}

function findFusion(net, tip, x, y) {
  const gx = (x / CELL) | 0, gy = (y / CELL) | 0;
  const r2 = FUSE_RADIUS * FUSE_RADIUS;
  let best = -1, bestD = r2;
  for (let dy = -1; dy <= 1; dy++) {
    const yy = gy + dy;
    if (yy < 0 || yy >= GH) continue;
    for (let dx = -1; dx <= 1; dx++) {
      const xx = gx + dx;
      if (xx < 0 || xx >= GW) continue;
      for (let j = net.head[yy * GW + xx]; j !== -1; j = net.next[j]) {
        if (j === tip.node || !net.nAlive[j] || net.nGen[j] !== net.nGen[tip.node]) continue;
        if (net.nOwner[j] === tip.id && tip.segs - net.nSeq[j] < 15) continue;
        if (net.nOwner[j] === tip.parentId && Math.abs(net.nSeq[j] - tip.branchSeq) < 6) continue;
        const ddx = net.nx[j] - x, ddy = net.ny[j] - y;
        const d = ddx * ddx + ddy * ddy;
        if (d < bestD) { bestD = d; best = j; }
      }
    }
  }
  return best;
}

// Choose a tip's heading by sensing ahead: toward food scent and richer,
// damper soil, mostly straight on. Returns false if every way is blocked.
function chooseDirection(net, tip, x, y, rng) {
  const w = net.world;
  let best = -Infinity, bestAng = tip.ang;
  for (const d of TURN_STEPS) {
    const a = tip.ang + d + rng.range(-0.08, 0.08);
    const px = x + Math.cos(a) * SEG, py = y + Math.sin(a) * SEG;
    if (!passable(w, px, py)) continue;
    const sx = x + Math.cos(a) * SENSE_DIST, sy = y + Math.sin(a) * SENSE_DIST;
    const score = senseScore(net, sx, sy, tip.sp) + Math.cos(d) * 1.2 + rng() * 0.3;
    if (score > best) { best = score; bestAng = a; }
  }
  if (best === -Infinity) {
    tip.ang += rng() < 0.5 ? 1.2 : -1.2;
    return false;
  }
  tip.blocked = 0;
  tip.ang = bestAng;
  return true;
}

// --- Fights between rival colonies -----------------------------------------

// A tip meeting a rival's cord: start a fight there, unless the front
// nearby is already fighting or settled (then the tip just turns aside).
function startFight(net, tip, x, y, j) {
  if (tip.fight) return true;
  const live = net.fights.filter((f) => f.state === 'fight').length;
  if (live >= MAX_FIGHTS) return false;
  for (const f of net.fights) if (Math.abs(f.x - x) < 8 && Math.abs(f.y - y) < 8) return false;
  const w = net.world, c = cellAt(net.nx[j], net.ny[j]);
  const f = {
    id: net.nextFightId++, a: tip.node, b: j, tip,
    x: (x + net.nx[j]) / 2, y: (y + net.ny[j]) / 2, ang: tip.ang,
    spA: net.nSp[tip.node], spB: net.nSp[j], genA: net.nGen[tip.node], genB: net.nGen[j],
    score: 0, ageH: 0, state: 'fight',
    wood: c >= 0 && w.type[c] === WOOD,
  };
  net.fights.push(f);
  tip.fight = f;
  return true;
}

// How hard one end of a fight pushes: its species, how well stocked it
// is, and (defending) whether it holds food there. It pays for it.
function fightPush(net, i, home) {
  const v = net.nV[i] + net.nBcap[i];
  const full = v > 0 ? Math.max(0, Math.min(1, (net.nS[i] + net.nB[i]) / v)) : 0;
  const pay = Math.min(FIGHT_COST * fh(net), Math.max(0, net.nS[i]));
  net.nS[i] -= pay;
  const paid = pay / (FIGHT_COST * fh(net));
  const c = cellAt(net.nx[i], net.ny[i]);
  const onFood = home && c >= 0 && net.world.food[c] !== -1 && net.world.cellStock[c] > 0;
  // A species fighting on its own ground (a litter fungus in the litter)
  // is the harder to shift: it's in its element, and it has made the
  // litter its own.
  const S = SPECIES[net.nSp[i]];
  const own = S.strongOn && c >= 0 && foodKind(net.world, c) === S.strongOn.food ? S.strongOn.x : 1;
  return S.combat * own * (0.25 + full) * paid * (onFood ? HOME_EDGE : 1);
}

function fights(net, rng) {
  if (!net.fights.length) return;
  const keep = [];
  for (const f of net.fights) {
    f.ageH += fh(net);
    const aOk = f.a >= 0 && net.nAlive[f.a], bOk = f.b >= 0 && net.nAlive[f.b];
    if (f.state !== 'fight') {
      // A settled line outlasts the mycelium that made it: in wood the
      // pigment stays for as long as the wood does (a year here); in soil
      // the matted band breaks up within a couple of months.
      if (f.ageH < (f.wood ? LINE_LIFE_H : SOIL_LINE_H)) keep.push(f);
      continue;
    }
    const tip = f.tip;
    if (!aOk || !tip || tip.dead) { endFight(f); continue; }
    if (!bOk) { endFight(f); continue; } // the rival withdrew: carry on
    const sA = fightPush(net, f.a, false), sB = fightPush(net, f.b, true);
    // What each side spends goes into walling off the contact: the cords
    // just behind it thicken into a barrage, more the longer it lasts.
    const wall = BARRAGE_D * Math.min(1, f.ageH / BARRAGE_H);
    barrage(net, f.a, wall); barrage(net, f.b, wall);
    const bias = sA + sB > 0 ? (sA - sB) / (sA + sB) : 0;
    f.score += (bias * FIGHT_RATE * fh(net) + (rng() - 0.5) * FIGHT_NOISE * Math.sqrt(fh(net) * SLOW_H));
    if (f.score >= 1) {
      // The attacker wins: it overruns the rival's mycelium around the
      // contact, feeds on it, and grows on through.
      capture(net, f.x, f.y, net.nGen[f.b], f.a);
      net.fightLog.won++;
      endFight(f);
    } else if (f.score <= -1) {
      // The defender wins: the attacking tip dies, with its last cords.
      capture(net, f.x, f.y, net.nGen[f.a], f.b, WIN_R / 2);
      retireTip(net, tip);
      net.fightLog.lost++;
      endFight(f);
    } else if (f.ageH > DEADLOCK_H) {
      // Deadlock: neither gains ground. Both wall off; the line stays.
      f.state = 'deadlock';
      f.ageH = 0;
      retireTip(net, tip);
      tip.fight = null;
      f.tip = null;
      net.fightLog.deadlock++;
      keep.push(f);
    } else keep.push(f);
  }
  // (Oldest lines go first if there are too many to keep.)
  net.fights = keep.length > MAX_LINES ? keep.slice(keep.length - MAX_LINES) : keep;
}

// Thicken the last few cords leading to node i (back along the way it grew).
function barrage(net, i, d) {
  for (let k = 0; k < 3 && i >= 0; k++) {
    const e = net.nIn[i];
    if (e < 0 || net.ea[e] < 0) break;
    if (net.eD[e] < d) net.eD[e] = d;
    i = net.ea[e] === i ? net.eb[e] : net.ea[e];
  }
}

function endFight(f) {
  if (f.tip) { f.tip.fight = null; f.tip.blocked = 0; }
  f.tip = null;
  f.state = 'done';
  f.ageH = LINE_LIFE_H; // not kept
}

// Kill the cords of colony gen within r of (x, y); the winner (node w)
// takes half of what they held.
function capture(net, x, y, gen, w, r = WIN_R) {
  const gx0 = Math.max(0, ((x - r) / CELL) | 0), gx1 = Math.min(GW - 1, ((x + r) / CELL) | 0);
  const gy0 = Math.max(0, ((y - r) / CELL) | 0), gy1 = Math.min(GH - 1, ((y + r) / CELL) | 0);
  const hit = [];
  for (let gy = gy0; gy <= gy1; gy++) for (let gx = gx0; gx <= gx1; gx++) {
    for (let n = net.head[gy * GW + gx]; n !== -1; n = net.next[n]) {
      if (!net.nAlive[n] || net.nGen[n] !== gen || net.nX[n] > 0) continue;
      if (Math.hypot(net.nx[n] - x, net.ny[n] - y) <= r) hit.push(n);
    }
  }
  let loot = 0;
  for (const n of hit) { loot += net.nS[n] + net.nB[n]; net.nS[n] = 0; net.nB[n] = 0; }
  if (net.nAlive[w]) net.nS[w] += loot * 0.5;
  const dead = new Set(hit);
  // (These die where they are, broken down by the winner: shown browning
  // and breaking up, not drawing back.)
  net.lysing = true;
  for (let e = 0; e < net.edgeCount; e++) {
    if (net.ea[e] >= 0 && (dead.has(net.ea[e]) || dead.has(net.eb[e]))) killEdge(net, e);
  }
  net.lysing = false;
  for (const t of net.tips) if (!t.dead && dead.has(t.node)) retireTip(net, t);
  for (const n of hit) if (net.nAlive[n] && net.nDeg[n] <= 0) killNode(net, n);
}

// Settle the coming segment, so what's drawn while it grows is exactly
// where it ends up:
// - Heading into food, it just grows: nothing stops a tip reaching food.
// - If it would cross another cord, it sometimes meets it: grows to the
//   cord's nearer point, fuses there (anastomosis) and stops. Otherwise it
//   grows past (hyphae aren't all in one plane), so cords never wall off
//   what lies beyond them.
// - If it would end right next to another thread, it may head for that
//   thread's node and fuse with it.
// - Otherwise it's a normal segment.
function planSegment(net, tip, x, y, rng) {
  tip.fuseTo = -1;
  tip.segLen = SEG;
  const w = net.world;
  const px = x + Math.cos(tip.ang) * SEG, py = y + Math.sin(tip.ang) * SEG;
  const pc = cellAt(px, py);
  if (pc >= 0 && w.food[pc] !== -1 && w.cellStock[pc] > 0) return;
  const hit = findCrossing(net, tip, x, y, px, py);
  // A rival colony's cord: they don't fuse. The tip turns away from it, so
  // the two hold a boundary between them.
  if (hit && net.nGen[hit.j] !== net.nGen[tip.node]) {
    if (startFight(net, tip, x, y, hit.j)) return;
    tip.ang += (rng() < 0.5 ? -1 : 1) * (1.6 + rng() * 0.8);
    tip.blocked++;
    return;
  }
  // (A young branch grows past: it's still leaving the cord it came from.)
  if (hit && tip.segs >= CROSS_MIN_SEGS && rng() < CROSS_FUSE_CHANCE) return fuseWith(net, tip, x, y, hit.j);
  return planNear(net, tip, x, y, px, py, rng);
}

function planNear(net, tip, x, y, px, py, rng) {
  if (tip.segs < FUSE_MIN_SEGS) return;
  const j = findFusion(net, tip, px, py);
  if (j >= 0 && rng() < FUSE_CHANCE) fuseWith(net, tip, x, y, j);
}

function fuseWith(net, tip, x, y, j) {
  // If the way to it crosses another cord first, meet that one instead.
  for (let k = 0; k < 3; k++) {
    const hit = findCrossing(net, tip, x, y, net.nx[j], net.ny[j], j);
    if (!hit || hit.j === j) break;
    if (net.nGen[hit.j] !== net.nGen[tip.node]) return; // a rival in the way: no fusion
    j = hit.j;
  }
  const dx = net.nx[j] - x, dy = net.ny[j] - y;
  const L = Math.hypot(dx, dy);
  if (L < 0.5) return;
  tip.fuseTo = j;
  tip.ang = Math.atan2(dy, dx);
  tip.segLen = L;
}

// The first cord the segment (x, y) -> (px, py) would cross, as the cord's
// end nearer the crossing ({ j }); null if none. Looks at the cords that
// grew to nearby nodes.
function findCrossing(net, tip, x, y, px, py, skip = -1) {
  const pad = SEG + 2;
  const gx0 = Math.max(0, ((Math.min(x, px) - pad) / CELL) | 0), gx1 = Math.min(GW - 1, ((Math.max(x, px) + pad) / CELL) | 0);
  const gy0 = Math.max(0, ((Math.min(y, py) - pad) / CELL) | 0), gy1 = Math.min(GH - 1, ((Math.max(y, py) + pad) / CELL) | 0);
  const rx = px - x, ry = py - y;
  let best = null, bestT = 1;
  for (let gy = gy0; gy <= gy1; gy++) {
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let n = net.head[gy * GW + gx]; n !== -1; n = net.next[n]) {
        if (!net.nAlive[n]) continue;
        // Another tip's segment, still growing from n.
        const ot = net.tipAt && net.tipAt.get(n);
        if (ot && ot !== tip && !ot.dead && n !== tip.node && n !== skip) {
          const L = ot.segLen || SEG, sx = Math.cos(ot.ang) * L, sy = Math.sin(ot.ang) * L;
          const den = rx * sy - ry * sx;
          if (Math.abs(den) > 1e-9) {
            const t = ((net.nx[n] - x) * sy - (net.ny[n] - y) * sx) / den;
            const u = ((net.nx[n] - x) * ry - (net.ny[n] - y) * rx) / den;
            if (t > 0 && t < bestT && u >= 0 && u <= 1) { bestT = t; best = { j: n }; }
          }
        }
        for (const e of [net.nIn[n], net.nFuse[n]]) {
          if (e < 0 || net.ea[e] < 0) continue;
          const a = net.ea[e], b = net.eb[e];
          if (a === tip.node || b === tip.node || a === skip || b === skip) continue;
          const ax = net.nx[a], ay = net.ny[a], sx = net.nx[b] - ax, sy = net.ny[b] - ay;
          const den = rx * sy - ry * sx;
          if (Math.abs(den) < 1e-9) continue;
          const t = ((ax - x) * sy - (ay - y) * sx) / den;
          const u = ((ax - x) * ry - (ay - y) * rx) / den;
          if (t <= 0 || t >= bestT || u < 0 || u > 1) continue;
          bestT = t;
          best = { j: u < 0.5 ? a : b };
        }
      }
    }
  }
  return best;
}

function setEdgeTiming(net, e, t0, t1, owner) {
  net.eT0[e] = t0; net.eT1[e] = t1; net.eOwner[e] = owner;
}

function addTip(net, node, ang) {
  net.tips.push({
    id: net.nextTipId++,
    parentId: net.nOwner[node],
    branchSeq: net.nSeq[node],
    node, ang, acc: 0, rate: 0, segStart: net.minute, segs: 0, lastBranch: 0, blocked: 0, lastEdge: -1,
    buf: 0, pull: 0, unfed: false,
    sp: net.nSp[node],
    dormant: false, starved: false, dead: false,
  });
  return net.tips[net.tips.length - 1];
}

function addNode(net, x, y, owner, seq, minute) {
  if (net.nodeCount === net.nx.length) growNodes(net);
  const i = net.nodeCount++;
  net.nx[i] = x; net.ny[i] = y;
  net.nOwner[i] = owner; net.nSeq[i] = seq; net.nBorn[i] = minute;
  net.nDeg[i] = 0; net.nAlive[i] = 1; net.nIn[i] = -1; net.nFuse[i] = -1; net.nComp[i] = 0;
  net.nS[i] = 0; net.nX[i] = 0; net.nC[i] = 0; net.nV[i] = VOL_BASE; net.nB[i] = 0; net.nBcap[i] = 0; net.nGen[i] = 1; net.nSp[i] = 0;
  const c = cellAt(x, y);
  net.next[i] = net.head[c];
  net.head[c] = i;
  if (net.density[c] < 65535) net.density[c]++;
  return i;
}

function addEdge(net, a, b, len, minute) {
  if (net.edgeCount === net.ea.length) growEdges(net);
  const e = net.edgeCount++;
  net.ea[e] = a; net.eb[e] = b; net.eLen[e] = Math.max(1, len);
  net.eD[e] = D_NEW; net.eQ[e] = 0; net.eU[e] = 0; net.eBorn[e] = minute; net.eGrey[e] = 0;
  net.eT0[e] = minute; net.eT1[e] = minute; net.eOwner[e] = -1;
  net.eId[e] = net.nextEdgeId++;
  net.nDeg[a]++; net.nDeg[b]++;
  return e;
}

function killEdge(net, e) {
  const a = net.ea[e], b = net.eb[e];
  net.ea[e] = -1;
  net.deadEdges++;
  net.version++;
  const da = --net.nDeg[a], db = --net.nDeg[b];
  // Report the death, the end still attached to the network first (it
  // retracts toward that end); free: 1 if it's attached at neither end.
  if (net.lysing) {
    if (net.lysed.length < 20000) net.lysed.push(net.nx[a], net.ny[a], net.nx[b], net.ny[b], net.nSp[a]);
  } else if (net.dying.length < 60000) {
    const [p, q] = da > 0 || db <= 0 ? [a, b] : [b, a];
    net.dying.push(net.nx[p], net.ny[p], net.nx[q], net.ny[q], da <= 0 && db <= 0 ? 1 : 0);
  }
  // A colony's origin (where its spore took) lives on with what it holds
  // even with no cords left, and can sprout again when things improve.
  const keepA = net.nX[a] > 0, keepB = net.nX[b] > 0;
  // What a node cut loose was holding goes back to the end that's left.
  if (da <= 0 && db > 0 && !keepA) { net.nS[b] += net.nS[a] + net.nB[a]; net.nS[a] = 0; net.nB[a] = 0; }
  if (db <= 0 && da > 0 && !keepB) { net.nS[a] += net.nS[b] + net.nB[b]; net.nS[b] = 0; net.nB[b] = 0; }
  if (da <= 0 && !keepA) killNode(net, a);
  if (db <= 0 && !keepB) killNode(net, b);
}

// A tip that stops (fused, given up) leaves what it carried at its node.
function retireTip(net, tip) {
  tip.dead = true;
  if (net.nAlive[tip.node]) net.nS[tip.node] += tip.buf;
  tip.buf = 0;
}

function killNode(net, i) {
  if (!net.nAlive[i]) return;
  net.nAlive[i] = 0;
  net.deadNodes++;
  const c = cellAt(net.nx[i], net.ny[i]);
  if (c >= 0 && net.density[c] > 0) net.density[c]--;
}

// Remove dead edges, keeping creation order.
function compactEdges(net) {
  const remapE = new Int32Array(net.edgeCount).fill(-1);
  let k = 0;
  for (let e = 0; e < net.edgeCount; e++) {
    if (net.ea[e] < 0) continue;
    remapE[e] = k;
    if (k !== e) {
      net.ea[k] = net.ea[e]; net.eb[k] = net.eb[e]; net.eLen[k] = net.eLen[e];
      net.eD[k] = net.eD[e]; net.eQ[k] = net.eQ[e]; net.eU[k] = net.eU[e]; net.eBorn[k] = net.eBorn[e]; net.eGrey[k] = net.eGrey[e];
      net.eT0[k] = net.eT0[e]; net.eT1[k] = net.eT1[e]; net.eOwner[k] = net.eOwner[e]; net.eId[k] = net.eId[e];
    }
    k++;
  }
  net.edgeCount = k;
  net.deadEdges = 0;
  net.layout = (net.layout || 0) + 1;
  for (const t of net.tips) t.lastEdge = t.lastEdge >= 0 ? remapE[t.lastEdge] : -1;
  for (let i = 0; i < net.nodeCount; i++) {
    net.nIn[i] = net.nIn[i] >= 0 ? remapE[net.nIn[i]] : -1;
    net.nFuse[i] = net.nFuse[i] >= 0 ? remapE[net.nFuse[i]] : -1;
  }
}

// Remove dead nodes, remapping edges and tips, and rebuild the hash.
function compactNodes(net) {
  compactEdges(net);
  const remap = new Int32Array(net.nodeCount).fill(-1);
  let k = 0;
  for (let i = 0; i < net.nodeCount; i++) {
    if (!net.nAlive[i]) continue;
    remap[i] = k;
    if (k !== i) {
      net.nx[k] = net.nx[i]; net.ny[k] = net.ny[i];
      net.nOwner[k] = net.nOwner[i]; net.nSeq[k] = net.nSeq[i];
      net.nBorn[k] = net.nBorn[i]; net.nDeg[k] = net.nDeg[i]; net.nAlive[k] = 1; net.nIn[k] = net.nIn[i]; net.nFuse[k] = net.nFuse[i]; net.nComp[k] = net.nComp[i];
      net.nS[k] = net.nS[i]; net.nX[k] = net.nX[i]; net.nC[k] = net.nC[i]; net.nV[k] = net.nV[i]; net.nB[k] = net.nB[i]; net.nBcap[k] = net.nBcap[i]; net.nGen[k] = net.nGen[i]; net.nSp[k] = net.nSp[i];
    }
    k++;
  }
  net.nodeCount = k;
  net.deadNodes = 0;
  for (let e = 0; e < net.edgeCount; e++) {
    net.ea[e] = remap[net.ea[e]];
    net.eb[e] = remap[net.eb[e]];
  }
  for (const t of net.tips) {
    if (t.dead) continue;
    const r = remap[t.node];
    if (r < 0) t.dead = true; else t.node = r;
    // The node it's growing to join, if any (lost: just grow there instead).
    if (t.fuseTo >= 0) t.fuseTo = remap[t.fuseTo];
  }
  net.root = net.root >= 0 ? remap[net.root] : -1;
  for (const f of net.fruits) f.node = f.node >= 0 && f.node < remap.length ? remap[f.node] : -1;
  for (const f of net.fights) { f.a = f.a >= 0 ? remap[f.a] : -1; f.b = f.b >= 0 ? remap[f.b] : -1; }
  net.head.fill(-1);
  for (let i = 0; i < k; i++) {
    const c = cellAt(net.nx[i], net.ny[i]);
    net.next[i] = net.head[c];
    net.head[c] = i;
  }
  net.version++;
}

function growNodes(net) {
  for (const key of ['nx', 'ny', 'nOwner', 'nSeq', 'nBorn', 'nDeg', 'nAlive', 'next', 'nIn', 'nFuse', 'nComp', 'nS', 'nX', 'nV', 'nC', 'nB', 'nBcap', 'nGen', 'nSp']) net[key] = grow(net[key]);
}

function growEdges(net) {
  for (const key of ['ea', 'eb', 'eLen', 'eD', 'eQ', 'eU', 'eBorn', 'eGrey', 'eT0', 'eT1', 'eOwner', 'eId']) net[key] = grow(net[key]);
}

function grow(arr) {
  const out = new arr.constructor(arr.length * 2);
  out.set(arr);
  return out;
}

function smooth(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

// Binary min-heap of (node, priority) for the route search.

function takeDying(net) {
  const d = Float32Array.from(net.dying);
  net.dying.length = 0;
  return d;
}
