// Kinds of food that land on the forest floor through the year, besides
// the leaf fall and windfall wood. Shared by the simulation (what each
// holds, how fast it rots on its own) and the drawing (what it looks like).
//
//   cat        what it counts as for eating (each species has an appetite
//              for each: species.js eats)
//   perCell    food held per grid cell
//   leach      how fast it rots on its own into the soil around it (the
//              same measure as the leaves' 0.0004 and the log's 0.0004)
//
// They lie in the top of the litter and don't change the soil they sit on.

export const FOOD_KINDS = {
  // Bud scales, catkins and spent flowers in spring: light, rich, soft,
  // gone within weeks.
  catkin: { cat: 'flowers', perCell: 0.35, leach: 0.004 },
  // Twigs, all year and most in gales: thin wood.
  twig: { cat: 'twigs', perCell: 0.8, leach: 0.0003 },
  // Nuts and seeds (acorns, beech mast) from late summer: rich but
  // shelled, slow to break into.
  nut: { cat: 'seeds', perCell: 1.4, leach: 0.00012 },
  // Cones in autumn and winter: tough, woody, long-lasting.
  cone: { cat: 'cones', perCell: 1.0, leach: 0.0002 },
  // Dead fine roots in the topsoil, from spring into summer, when trees
  // shed the roots they grew the year before.
  root: { cat: 'roots', perCell: 0.6, leach: 0.0005 },
};

// How much of each loose food rots away on its own in a year (bacteria,
// soil animals, weather), turning into nutrients in the soil beneath:
// fallen leaves lose about 40% a year, the rest as their makeup suggests.
// Heaps rot too: leaf piles like fallen leaves, and logs and branches
// slowly (other fungi and bacteria at work), so wood the colony never
// reaches is gone in a few years and the floor has room for new falls.
export const ROT_PER_YEAR = { fallen: 0.4, catkin: 2.5, twig: 0.15, nut: 0.25, cone: 0.1, root: 0.5, leaves: 0.4, log: 0.25, branch: 0.35 };

// What each food on the map counts as.
const CAT = { log: 'wood', branch: 'wood', leaves: 'leaves', fallen: 'leaves' };
export function foodCat(kind) {
  return CAT[kind] || (FOOD_KINDS[kind] && FOOD_KINDS[kind].cat) || 'leaves';
}

// Small loose things that crumble cell by cell instead of settling as a heap.
export function isLoose(kind) {
  return kind === 'fallen' || kind in FOOD_KINDS;
}
