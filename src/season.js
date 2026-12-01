// The calendar: a year of four seasons, day length and temperature.
// Shared by the simulation and the renderer, so both agree on the sun.
//
// The simulation starts on the first day of spring. Temperatures are for a
// temperate forest: air around 0°C in midwinter and 20°C in midsummer, the
// coldest time a month after the winter solstice (the ground is slow to
// cool) and the warmest a month after midsummer. In the soil both the daily
// and the yearly swings fade with depth and arrive late: a few cells down
// the day hardly shows, and deep down even winter is mild.

export const YEAR_DAYS = 360;
const SEASON_DAYS = YEAR_DAYS / 4;
export const SEASONS = ['Spring', 'Summer', 'Autumn', 'Winter'];

const MEAN_T = 10;        // °C, the year's average
const YEAR_SWING = 10;    // ± around the mean, through the year
const WARMEST_DAY = 120;  // day of the year (0 = first day of spring)
const DAY_SWING = [2, 6]; // ± through the day, midwinter .. midsummer
const DAY_DEPTH = 10;     // cells over which the daily swing fades
const YEAR_DEPTH = 50;    // cells over which the yearly swing fades

const TAU = Math.PI * 2;

// Day of the year, 0 .. YEAR_DAYS (fractional), for a sim minute.
export function yearDay(minute) {
  const d = minute / 1440;
  return ((d % YEAR_DAYS) + YEAR_DAYS) % YEAR_DAYS;
}

// Which season, which day of it (from 1) and which year (from 1).
export function seasonOf(minute) {
  const yd = yearDay(minute);
  const k = Math.floor(yd / SEASON_DAYS);
  return {
    name: SEASONS[k],
    index: k,
    day: Math.floor(yd - k * SEASON_DAYS) + 1,
    year: Math.floor(minute / 1440 / YEAR_DAYS) + 1,
  };
}

// Hours of daylight: 12 at the equinoxes, about 15.5 at midsummer.
export function dayLength(minute) {
  return 12 + 3.5 * Math.sin((yearDay(minute) / YEAR_DAYS) * TAU);
}

// The sun's height, -1 .. 1: above 0 between sunrise and sunset, which
// come earlier and later with the season.
export function sunHeight(minute) {
  const hour = (((minute % 1440) + 1440) % 1440) / 60;
  const half = dayLength(minute) / 2;
  const fromNoon = hour - 12;
  // Day: 0 at sunrise, 1 at noon; night: down to -1 at midnight.
  if (Math.abs(fromNoon) <= half) return Math.cos((fromNoon / half) * Math.PI / 2);
  const night = 12 - half;
  return -Math.sin(((12 - Math.abs(fromNoon)) / night) * Math.PI / 2);
}

// How warm the year is here, -1 (midwinter) .. 1 (midsummer).
function yearWave(minute, lagDays = 0) {
  return Math.cos(((yearDay(minute) - WARMEST_DAY - lagDays) / YEAR_DAYS) * TAU);
}

// Air temperature at the surface, °C.
export function airTemp(minute) {
  const w = yearWave(minute);
  const swing = DAY_SWING[0] + (DAY_SWING[1] - DAY_SWING[0]) * (w + 1) / 2;
  const hour = (((minute % 1440) + 1440) % 1440) / 60;
  return MEAN_T + YEAR_SWING * w + swing * Math.sin(((hour - 9) / 24) * TAU);
}

// Soil temperature at a given depth below the soil line (in cells).
export function soilTemp(minute, depthCells) {
  const d = Math.max(0, depthCells);
  const w = yearWave(minute);
  const swing = DAY_SWING[0] + (DAY_SWING[1] - DAY_SWING[0]) * (w + 1) / 2;
  const hour = (((minute % 1440) + 1440) % 1440) / 60;
  const daily = swing * Math.exp(-d / DAY_DEPTH) * Math.sin(((hour - 9) / 24) * TAU - d / DAY_DEPTH);
  // The yearly wave arrives later the deeper it goes (d / YEAR_DEPTH of a
  // radian: about two months at YEAR_DEPTH).
  const yearly = YEAR_SWING * Math.exp(-d / YEAR_DEPTH) * yearWave(minute, (d / YEAR_DEPTH) * YEAR_DAYS / TAU);
  return MEAN_T + yearly + daily;
}

// How wet the season is: rain comes more often and lasts longer in
// autumn and winter, less in summer. 0.6 .. 1.3.
export function wetness(minute) {
  return 0.95 + 0.35 * Math.cos(((yearDay(minute) - 270) / YEAR_DAYS) * TAU);
}

// Leaf fall. Most comes in autumn: LEAF_DROPS drops a week apart from
// early autumn, LEAF_PATCHES patches each. The rest of the year a little
// keeps falling (the odd leaf, blown in from elsewhere): TRICKLE_PATCHES
// every TRICKLE_EVERY days. Returns how many patches fall now (once per
// day; lastDay is the day of the last fall), or 0.
const LEAF_FIRST = 190, LEAF_EVERY = 7, LEAF_DROPS = 6, LEAF_PATCHES = 7;
const TRICKLE_EVERY = 10, TRICKLE_PATCHES = 2;
// Whether today's leaf fall is one of the autumn drops (a carpet over a
// wide stretch of the floor) rather than the trickle (a few patches).
export function autumnDrop(minute) {
  const k = yearDay(minute) - LEAF_FIRST;
  return k >= 0 && k < LEAF_EVERY * LEAF_DROPS;
}
export const CARPET_SHARE = 0.35; // of the world's width, per autumn drop

export function leafFall(minute, lastDay) {
  if (minute < 0) return 0;
  const day = Math.floor(minute / 1440);
  if (day === lastDay) return 0;
  const yd = day % YEAR_DAYS;
  const k = yd - LEAF_FIRST;
  if (k >= 0 && k < LEAF_EVERY * LEAF_DROPS) return k % LEAF_EVERY === 0 ? LEAF_PATCHES : 0;
  return yd > 0 && yd % TRICKLE_EVERY === 0 ? TRICKLE_PATCHES : 0;
}

// Windfall: dead branches (and now and then a trunk) come down about four
// times a year, more in the stormy wet seasons. Chance on a given day.
export function windfallChance(minute) {
  return wetness(minute) / 90;
}

// The rest of what lands through the year (foods.js), as a chance on a
// given day and how many if it happens:
//   catkins and bud scales: spring, peaking in early spring
//   twigs: all year, more in the wet, gusty seasons
//   nuts and seeds: late summer to mid autumn
//   cones: autumn into winter
// The year starts in spring: day 0 spring, 90 summer, 180 autumn, 270 winter.
function hump(yd, start, end) {
  if (yd < start || yd > end) return 0;
  return Math.sin(((yd - start) / (end - start)) * Math.PI);
}
export function smallFalls(minute) {
  const yd = yearDay(minute);
  return [
    { kind: 'catkin', chance: 0.35 * hump(yd, 5, 75), count: [1, 3] },
    { kind: 'twig', chance: 0.12 * wetness(minute), count: [1, 3] },
    { kind: 'nut', chance: 0.4 * hump(yd, 150, 250), count: [1, 3] },
    { kind: 'cone', chance: 0.2 * hump(yd, 200, 320), count: [1, 2] },
    { kind: 'root', chance: 0.35 * hump(yd, 20, 170), count: [1, 3] },
  ];
}
