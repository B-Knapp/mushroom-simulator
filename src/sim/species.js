import { WOOD } from '../soilTypes.js';
import { foodCat } from './foods.js';

// Species: what differs from one fungus to another. Everything here is a
// setting the simulation reads per colony; what they share (the network,
// transport, seasons, the soil) lives in the sim itself.
//
//   speed        how fast tips grow in ideal conditions (units per hour)
//   branch       branch chance per segment in poor soil, and up to how many
//                times more when a tip is well fed (fedBranch)
//   dGain, dMax  how much a cord thickens with the flow it carries, and how
//                thick it can get (cord-formers build trunks; a litter mat
//                stays fine)
//   thin         how fast an unused cord fades (per hour)
//   topsoil      rows below the soil line a tip roams freely, and how much
//   depthCost    each row deeper counts against a direction; skin: how much
//                it shies from the dry, light top of the soil
//   eats         how fast it digests each kind of food (share of the base
//                rate); food it doesn't eat doesn't draw it either
//   fruit        when and where it fruits, and the mushrooms' look
//   look         how its cords are drawn (colour; mat: a felted mat of
//                fine threads, so even thin strands show)

export const SPECIES = [
  {
    key: 'sulphur',
    name: 'Sulphur tuft',
    latin: 'Hypholoma fasciculare',
    // A cord-former of dead wood: a few thick, long-lived cords linking the
    // pieces of wood it lives in, spreading through the litter and topsoil.
    speed: 3.4,
    branch: 0.1, fedBranch: 4,
    dGain: 3.4, dMax: 4.0,
    thin: 0.006,
    topsoil: 6, depthCost: 0.08, skin: 1,
    // A wood rotter: wood, twigs and cones. It passes through the leaf
    // litter but barely feeds on it (too little to seek out or store).
    eats: { wood: 0.35, leaves: 0.1, twigs: 0.5, cones: 0.45, flowers: 0.4, seeds: 0.15, roots: 0.4 },
    fruit: {
      on: 'wood',             // fruits from wood near the surface
      season: [170, 268],     // year days: late summer to the end of autumn
      save: 130,              // from this day it stops spending on growth and saves up for it
      temp: [5, 17],          // °C near the surface
      style: 'tuft',          // clusters of yellow caps on curved stems
    },
    // view: its colour in the Species view.
    // combat: how hard it fights where it meets another colony. Sulphur
    // tuft is a notably antagonistic cord-former.
    combat: 1.0,
    look: { cord: [238, 224, 186], view: [236, 196, 64] },
  },
  {
    key: 'clouded',
    name: 'Clouded agaric',
    latin: 'Clitocybe nebularis',
    // A leaf-litter decomposer: a dense mat of fine threads advancing through
    // the litter as a front, eating the leaves as it goes; the old middle
    // dies back behind it. Hardly touches wood. Fruits late, singly or in
    // loose groups along the front (the rings it's known for).
    speed: 1.2,
    // Branches hard where it's feeding: a dense mat just behind the front.
    branch: 0.12, fedBranch: 6,
    dGain: 1.0, dMax: 1.3,
    thin: 0.01,
    topsoil: 3, depthCost: 0.25, skin: 0.3,
    // Hardly follows the smell of food further off: it eats what the front
    // reaches.
    scent: 0.4,
    // A moving front: mycelium more than ageH hours old with nothing left
    // to eat around it dies back, its reserves going forward to the edge.
    // (Field colonies advance as a band 30-40 cm wide with a trailing edge
    // of grey, used mycelium: Dowson et al. 1989.)
    front: { ageH: 360 },
    // Its fine mat sits out cold and dry spells dormant in the litter.
    dormant: true,
    // Soft litter: leaves and spring flowers; barely touches wood.
    eats: { wood: 0.03, leaves: 0.8, twigs: 0.1, cones: 0.15, flowers: 1.0, seeds: 0.2, roots: 0.1 },
    fruit: {
      on: 'leaves',           // fruits from the leaf litter it's eating
      season: [215, 290],     // mid to late autumn, into the first frosts
      save: 180,
      temp: [2, 13],
      style: 'single',        // big grey caps on stout pale stems
      cost: 0.7,              // a few big caps rather than a crowded cluster
    },
    // Its threads run as a fine, felted mat through the litter rather than
    // as single cords: each strand is many hyphae side by side, so even a
    // thin one shows as a soft white line.
    // A litter fungus: no match for a wood cord-former head on (a guess:
    // this pairing hasn't been studied), but it holds its own litter.
    combat: 0.6,
    // ...but in the leaf litter, where it lives, it's much harder to shift.
    strongOn: { food: 'leaves', x: 1.8 },
    look: { cord: [224, 232, 242], mat: { alpha: 0.5, width: 0.6 }, view: [132, 168, 236] },
  },
];

// The food kind a cell's food counts as for eating: wood (the log, buried
// branches, windfall), leaves (piles, fallen leaves), or one of the small
// things that land through the year (foods.js). null if no food.
export function foodKind(world, c) {
  const fid = world.food[c];
  if (fid === -1) return null;
  const f = world.foods[fid];
  return f ? foodCat(f.kind) : world.type[c] === WOOD ? 'wood' : 'leaves';
}

// How fast a species digests the food in a cell (share of the base rate).
export function eatRate(sp, world, c) {
  const k = foodKind(world, c);
  return k ? SPECIES[sp].eats[k] || 0 : 0;
}

// Food a species eats well enough to go looking for.
export const SEEKS = 0.2;
