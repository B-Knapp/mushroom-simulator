// Shared constants used by both the main thread and the simulation worker.

// World size in world units. One unit is one screen pixel at zoom 1.
// The world is about 3-4 screens wide and starts zoomed to fit.
export const WORLD_W = 3200;
export const WORLD_H = 1000;

// Environment grid: one cell is CELL x CELL world units.
export const CELL = 4;
export const GW = WORLD_W / CELL; // 800 columns
export const GH = WORLD_H / CELL; // 250 rows

// Average soil line (top of mineral soil), in grid rows. Above it are
// leaf litter and air, with room for a fallen log and, later, mushrooms.
export const GROUND_ROW = 30;

// Fixed simulation step, in simulated minutes.
export const SIM_DT_MIN = 5;

// The environment (water, nutrients) updates every this many ticks.
export const ENV_EVERY_TICKS = 24; // 2 simulated hours

// At 1x, one real second is this many simulated minutes (1 sim hour).
export const SIM_MIN_PER_SEC_AT_1X = 60;

export const SPEEDS = [0, 1, 10, 100, 1000, 10000];

// Colony view: each colony (each individual, from its own spore) in one of
// these strongly different colours, by colony number; they repeat after 12.
export const COLONY_COLORS = [
  [255, 77, 77], [77, 210, 255], [255, 214, 51], [124, 255, 107],
  [199, 125, 255], [255, 140, 26], [255, 94, 196], [61, 123, 255],
  [235, 235, 235], [0, 224, 160], [190, 110, 50], [170, 170, 0],
];
// (Colony numbers start at 2 in the sim; the first colony is shown as #1.)
export const colonyNumber = (gen) => Math.max(1, gen - 1);
export const colonySlot = (gen) => (colonyNumber(gen) - 1) % COLONY_COLORS.length;
export const colonyColor = (gen) => COLONY_COLORS[colonySlot(gen)];

// Growth pace: how fast the fungi live relative to the calendar. Tip
// growth, eating, upkeep, thickening and thinning, die-back, sprouting,
// foraging and fights all run at this fraction of their base rates (and
// the times they wait are that much longer); weather, seasons, food fall,
// natural rot, water and the mushrooms' own development don't change.
// 1 is the original (a colony crosses the world in a season or two);
// real cords grow roughly a hundred times slower.
export const PACES = [
  { value: 1, label: 'Fast (original)' },
  { value: 0.1, label: '10× slower' },
  { value: 0.01, label: 'Real (100× slower)' },
];

// Simulation starts on day 1 at this time.
export const START_MINUTE = 6 * 60;
