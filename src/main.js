// Entry point: wires the simulation worker, camera, renderer and UI.

import { randomSeed } from './rng.js';
import { Camera, attachCameraInput } from './camera.js';
import { Renderer } from './renderer.js';
import { bakeWorld } from './render/soil.js';
import { loadAssets } from './render/assets.js';
import { SPECIES } from './sim/species.js';
import { PACES, colonyColor, colonyNumber } from './config.js';

const canvas = document.getElementById('view');
const clockEl = document.getElementById('clock');
const seedEl = document.getElementById('seed');
const debugEl = document.getElementById('debug');
const legendEl = document.getElementById('legend');
const resBtn = document.getElementById('resView');
const flowBtn = document.getElementById('flowView');
const flowLegendEl = document.getElementById('flowLegend');
const hintEl = document.getElementById('hint');
const speedButtons = [...document.querySelectorAll('#speeds button')];

const camera = new Camera();
const renderer = new Renderer(canvas, camera);
const worker = new Worker(new URL('./sim/worker.js', import.meta.url), { type: 'module' });

let state = null;
let speed = 1;
let seed = readSeed();

// ---- Seed handling (?seed=123 in the URL) ----

function readSeed() {
  const v = parseInt(new URLSearchParams(location.search).get('seed'), 10);
  return Number.isFinite(v) && v >= 0 ? v : randomSeed();
}

function writeSeed(s) {
  const url = new URL(location.href);
  url.searchParams.set('seed', s);
  history.replaceState(null, '', url);
}

// ---- Growth pace (?pace=0.1 in the URL; see PACES in config.js) ----

function readPace() {
  const v = parseFloat(new URLSearchParams(location.search).get('pace'));
  return PACES.some((p) => p.value === v) ? v : 1;
}
let pace = readPace();
const paceEl = document.getElementById('pace');
for (const p of PACES) {
  const o = document.createElement('option');
  o.value = p.value; o.textContent = `Growth: ${p.label}`;
  paceEl.appendChild(o);
}
paceEl.value = pace;
paceEl.addEventListener('change', () => {
  pace = parseFloat(paceEl.value);
  const url = new URL(location.href);
  if (pace === 1) url.searchParams.delete('pace'); else url.searchParams.set('pace', pace);
  history.replaceState(null, '', url);
  startWorld(seed, 'reset');
  paceEl.blur();
});

function startWorld(s, type) {
  seed = s;
  writeSeed(s);
  seedEl.textContent = s;
  state = null;
  renderer.clearWorld();
  showHint('Pick a species, then click the soil to plant a spore');
  worker.postMessage({ type, seed: s, pace });
}

// ---- Speed ----

function setSpeed(v) {
  speed = v;
  worker.postMessage({ type: 'speed', value: v });
  for (const b of speedButtons) b.classList.toggle('active', Number(b.dataset.speed) === v);
}

let lastNonZero = 1;
function togglePause() {
  if (speed === 0) setSpeed(lastNonZero);
  else { lastNonZero = speed; setSpeed(0); }
}

// ---- Views ----

function setResourceView(on) {
  if (on) { setFlowView(false); setSpeciesView(false); setColonyView(false); }
  renderer.resourceView = on;
  resBtn.classList.toggle('active', on);
  legendEl.classList.toggle('hidden', !on);
}

function setFlowView(on) {
  if (on) { setResourceView(false); setSpeciesView(false); setColonyView(false); }
  renderer.flowView = on;
  flowBtn.classList.toggle('active', on);
  flowLegendEl.classList.toggle('hidden', !on);
}

// Species view: each colony in its species' colour, the world dimmed.
const speciesBtn = document.getElementById('speciesView');
const speciesLegendEl = document.getElementById('speciesLegend');
speciesLegendEl.innerHTML = '<span>Species</span>' + SPECIES.map((S) =>
  `<span><i class="sw" style="background:rgb(${(S.look.view || S.look.cord).join(',')})"></i>${S.name}</span>`).join('');
function setSpeciesView(on) {
  if (on) { setResourceView(false); setFlowView(false); setColonyView(false); }
  renderer.speciesView = on;
  speciesBtn.classList.toggle('active', on);
  speciesLegendEl.classList.toggle('hidden', !on);
}
speciesBtn.addEventListener('click', () => setSpeciesView(!renderer.speciesView));

// Colony view: each colony (each individual, from its own spore) in its own
// strongly different colour; the key lists the biggest, with species and size.
const colonyBtn = document.getElementById('colonyView');
const colonyLegendEl = document.getElementById('colonyLegend');
function setColonyView(on) {
  if (on) { setResourceView(false); setFlowView(false); setSpeciesView(false); }
  renderer.colonyView = on;
  colonyBtn.classList.toggle('active', on);
  colonyLegendEl.classList.toggle('hidden', !on);
  updateColonyLegend();
}
let legendKey = '';
function updateColonyLegend() {
  if (!renderer.colonyView) return;
  const list = (state && state.net.byColony) || [];
  const key = list.map((c) => `${c.gen}:${c.sp}:${Math.round(c.edges / 50)}`).join(',');
  if (key === legendKey) return;
  legendKey = key;
  colonyLegendEl.innerHTML = '<span>Colonies</span>' + (list.length ? list.map((c) =>
    `<span><i class="sw" style="background:rgb(${colonyColor(c.gen).join(',')})"></i>${SPECIES[c.sp].name} #${colonyNumber(c.gen)} · ${c.edges.toLocaleString()} cords</span>`).join('') : '<span>none yet</span>');
}
colonyBtn.addEventListener('click', () => setColonyView(!renderer.colonyView));

// ---- Planting ----

let hintTimer = 0;
let lastPlant = null;
function showHint(text, warn = false) {
  hintEl.textContent = text;
  hintEl.classList.toggle('warn', warn);
  hintEl.classList.remove('hidden');
  clearTimeout(hintTimer);
}

// Any number of spores, of any species, can be planted at any time. The
// camera flies in only for the first, while there's nothing else to see.
let plantSp = 0;
function onTap(sx, sy) {
  if (!state) return;
  const [x, y] = camera.screenToWorld(sx, sy);
  lastPlant = state.net.spore === 'none' ? [x, y] : null;
  worker.postMessage({ type: 'plant', x, y, sp: plantSp });
}

const speciesGroup = document.getElementById('species');
const speciesButtons = SPECIES.map((S, i) => {
  const b = document.createElement('button');
  b.innerHTML = `<i style="background:rgb(${S.look.cord.join(',')})"></i>${S.name}`;
  b.title = `Plant ${S.name} (${S.latin})`;
  b.addEventListener('click', () => setPlantSpecies(i));
  speciesGroup.appendChild(b);
  return b;
});
function setPlantSpecies(i) {
  plantSp = i;
  speciesButtons.forEach((b, k) => b.classList.toggle('active', k === i));
}
setPlantSpecies(0);

// ---- UI ----

for (const b of speedButtons) {
  b.addEventListener('click', () => {
    const v = Number(b.dataset.speed);
    if (v > 0) lastNonZero = v;
    setSpeed(v);
  });
}
document.getElementById('fit').addEventListener('click', () => camera.fit());
document.getElementById('newWorld').addEventListener('click', () => startWorld(randomSeed(), 'reset'));
document.getElementById('rain').addEventListener('click', () => worker.postMessage({ type: 'rain', hours: 8 }));
resBtn.addEventListener('click', () => setResourceView(!renderer.resourceView));
flowBtn.addEventListener('click', () => setFlowView(!renderer.flowView));


window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' && e.target.type !== 'range') return;
  if (e.code === 'Space') { e.preventDefault(); togglePause(); }
  else if (e.key === '1') { lastNonZero = 1; setSpeed(1); }
  else if (e.key === '2') { lastNonZero = 10; setSpeed(10); }
  else if (e.key === '3') { lastNonZero = 100; setSpeed(100); }
  else if (e.key === '4') { lastNonZero = 1000; setSpeed(1000); }
  else if (e.key === '5') { lastNonZero = 10000; setSpeed(10000); }
  else if (e.key === 'f' || e.key === 'F') camera.fit();
  else if (e.key === 'r' || e.key === 'R') setResourceView(!renderer.resourceView);
  else if (e.key === 'v' || e.key === 'V') setFlowView(!renderer.flowView);
  else if (e.key === 's' || e.key === 'S') setSpeciesView(!renderer.speciesView);
  else if (e.key === 'c' || e.key === 'C') setColonyView(!renderer.colonyView);
  else if (e.key === '`') debugEl.classList.toggle('hidden');
});

function formatClock(s) {
  const day = Math.floor(s.minute / 1440) + 1;
  const m = Math.floor(s.minute % 1440);
  const hh = String(Math.floor(m / 60)).padStart(2, '0');
  const mm = String(m % 60).padStart(2, '0');
  const f = Math.round(s.airTemp * 9 / 5 + 32);
  const se = s.season;
  const when = se ? `<span class="season">${se.name}${se.year > 1 ? `, year ${se.year}` : ''}</span>` : '';
  return `Day ${day} · ${hh}:${mm}${when}<span class="wx">${f}°F${s.raining ? ' · Rain' : ''}</span>`;
}

// ---- Worker messages ----

worker.onmessage = (e) => {
  const d = e.data;
  if (d.seed !== seed) return; // stale message from a previous world
  if (d.type === 'state') { state = d; state.recvT = performance.now(); updateColonyLegend(); }
  else if (d.type === 'world') {
    loadAssets().then((assets) => {
      if (d.seed === seed) renderer.setWorld(d, bakeWorld(d, assets));
    });
  }
  else if (d.type === 'grids') renderer.updateGrids(d.moisture, d.nutrient);
  else if (d.type === 'network') renderer.setNetwork(d);
  else if (d.type === 'decay') renderer.updateDecay(d.eaten, d.colon, d.crumbled, d.tops);
  else if (d.type === 'leaffall' && d.seed === seed) renderer.addLeafFall(d.foods, performance.now());
  else if (d.type === 'woodfall' && d.seed === seed) renderer.addWoodFall(d.food, performance.now());
  else if (d.type === 'smallfall' && d.seed === seed) renderer.addSmallFall(d.foods, performance.now());
  else if (d.type === 'planted') {
    if (d.ok) {
      // Fly in close: the colony starts tiny.
      if (lastPlant) camera.flyTo(lastPlant[0], lastPlant[1], 3.5);
      showHint(`${SPECIES[d.sp ?? 0].name} planted. It will germinate once the soil is damp.`);
      hintTimer = setTimeout(() => hintEl.classList.add('hidden'), 4000);
    } else {
      showHint("Spores can't grow in rock or air. Try the soil.", true);
    }
  }
};
worker.onerror = (e) => console.error('Simulation worker error:', e.message);

// ---- Frame loop ----

let frames = 0;
let fps = 0;
let fpsT = performance.now();
let uiT = 0;

function frame(now) {
  camera.update(now);
  renderer.draw(state, now);

  frames++;
  if (now - fpsT >= 500) {
    fps = (frames * 1000) / (now - fpsT);
    frames = 0;
    fpsT = now;
  }

  if (now - uiT > 100) {
    uiT = now;
    if (state) clockEl.innerHTML = formatClock(state);
    debugEl.textContent = [
      `fps        ${fps.toFixed(0)}`,
      `speed      ${speed}×  (actual ${state ? state.actualRate.toFixed(1) : '0.0'}×)`,
      `tick       ${state ? state.tickMs.toFixed(3) : '-'} ms`,
      `ticks      ${state ? state.ticks : 0}`,
      `spore      ${state ? state.net.spore : '-'}`,
      `edges      ${state ? state.net.edges : 0}  (fusions ${state ? state.net.fusions : 0})`,
      `pieces     ${state ? state.net.pieces ?? 1 : 0}`,
      `mushrooms  ${state ? state.net.mushrooms ?? 0 : 0} up now · ${state ? state.net.mushroomsTotal ?? 0 : 0} so far`,
      `from spores ${state ? state.net.sporeTook ?? 0 : 0} colonies started`,
      `colonies   ${state ? state.net.colonies ?? 0 : 0}`,
      ...(state && state.net.bySpecies ? state.net.bySpecies.map((c, i) => `  ${SPECIES[i].key.padEnd(9)}${c.colonies} (${c.edges} cords)`) : []),
      `fights     ${state && state.net.fightLog ? `${state.net.fights} now · won ${state.net.fightLog.won} · lost ${state.net.fightLog.lost} · deadlock ${state.net.fightLog.deadlock}` : 0}`,
      `tips       ${state ? state.net.tips : 0}  (dormant ${state ? state.net.dormant : 0})`,
      `biomass    ${state ? state.net.pool.toFixed(1) : 0}`,
      `zoom       ${camera.zoom.toFixed(2)}`,
    ].join('\n');
  }

  requestAnimationFrame(frame);
}

// ---- Boot ----

window.addEventListener('resize', () => renderer.resize());
renderer.resize();
camera.fit();
attachCameraInput(canvas, camera, onTap);
startWorld(seed, 'init');
setSpeed(1);
requestAnimationFrame(frame);

// Expose for debugging in the console.
window.mush = { camera, renderer, get state() { return state; }, setSpeed, worker };
