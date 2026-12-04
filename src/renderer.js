// Draws the world under the camera. Rendering is decoupled from the
// simulation: it draws the latest snapshot at display rate.

import { sunHeight } from './season.js';
import { MushroomView } from './render/mushrooms.js';
import { WORLD_W, WORLD_H, CELL, GW } from './config.js';
import { Overlays } from './render/overlays.js';
import { NetworkView } from './render/network.js';
import { fallenLeaves, drawLeafP, surfaceLine, paintLog, smallPieces } from './render/soil.js';
import { makeRng } from './rng.js';
import { WOOD } from './soilTypes.js';
import { AIR } from './soilTypes.js';

export class Renderer {
  constructor(canvas, camera) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.cam = camera;
    this.dpr = 1;
    this.base = null;      // baked static world
    this.world = null;
    this.overlays = new Overlays();
    this.network = new NetworkView();
    this.mushrooms = new MushroomView();
    this.resourceView = false;
    this.flowView = false;
    this.speciesView = false;
    this.colonyView = false;
    this.falling = [];
    this.rainDrops = makeRain();
  }

  resize() {
    this.dpr = window.devicePixelRatio || 1;
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.cam.setViewport(w, h);
  }

  setWorld(world, baked) {
    this.world = world;
    this.base = baked.base;
    this.foodLayer = baked.food;
    this.foodLayer.world = world;
    this.overlays.setWorld(world, baked.food);
    this.network.setWorld(world);
    this.assets = baked.assets || {};
    this.fallingWood = [];
    this.buildSky();
  }

  // What's above the soil (the only part that night darkens).
  buildSky() {
    const world = this.world;
    const sky = new Path2D();
    sky.moveTo(0, 0);
    for (let gx = 0; gx < GW; gx++) {
      let gy = 0;
      // Down to the soil: open air, and food heaped above the ground (the
      // log, leaf piles), which also sits out in the night.
      const t = world.cellType, f = world.food;
      while (gy < t.length / GW && (t[gy * GW + gx] === AIR || (f[gy * GW + gx] !== -1 && gy < world.ground[gx]))) gy++;
      sky.lineTo(gx * CELL, gy * CELL);
      sky.lineTo((gx + 1) * CELL, gy * CELL);
    }
    sky.lineTo(WORLD_W, 0);
    sky.closePath();
    this.sky = sky;
  }

  clearWorld() {
    this.world = null;
    this.base = null;
    this.network.clear();
    this.mushrooms.clear();
  }

  setNetwork(snap) {
    this.network.set(snap, performance.now());
    this.mushrooms.set(snap.fruits);
    if (snap.spores && snap.spores.length) this.mushrooms.addPuffs(snap.spores, performance.now());
  }

  // Windfall: a branch or trunk drops onto the litter, then becomes part of
  // the food layer (where it's eaten away like the first log).
  addWoodFall(f, now) {
    const w = this.world;
    if (!w) return;
    w.foods[f.id] = f;
    for (const c of f.cells) { w.cellType[c] = WOOD; w.food[c] = f.id; }
    w.surface = null; // (worked out again where rain lands)
    this.buildSky();
    this.fallingWood.push({ f, t0: now, dur: 900, drop: (f.bottom - 2) * 4 + 60 });
  }

  drawFallingWood(ctx, now) {
    if (!this.fallingWood.length) return;
    this.fallingWood = this.fallingWood.filter((o) => {
      const u = Math.min(1, (now - o.t0) / o.dur);
      if (u >= 1) {
        const L = this.foodLayer;
        paintLog(L.wood.getContext('2d'), makeRng(o.f.id * 7919), o.f, this.assets);
        if (L.lastArgs) L.render(...L.lastArgs);
        return false;
      }
      ctx.save();
      ctx.translate(0, -o.drop * (1 - u * u)); // falls, speeding up
      paintLog(ctx, makeRng(o.f.id * 7919), o.f, this.assets);
      ctx.restore();
      return true;
    });
  }

  // Leaf fall: the new leaves drift down from above, then settle into the
  // leaf layer where they land.
  addLeafFall(foods, now) {
    if (!this.world) return;
    let seed = 1;
    for (const f of foods) {
      for (const c of f.cells) this.world.food[c] = f.id;
      this.world.foods[f.id] = { id: f.id, kind: 'fallen', carpet: f.carpet };
      // A carpet is a lot of leaves: only some are drawn falling (the
      // rest just land, unseen, at the same sort of time).
      const show = f.carpet ? 0.3 : 1;
      for (const L of fallenLeaves(this.world, f.cells, f.id * 7919 + seed++, 0.7, f.id)) {
        this.falling.push({ L, t0: now + Math.random() * 1500, dur: 1800 + Math.random() * 1600,
          drop: 120 + Math.random() * 140, sway: 6 + Math.random() * 10, ph: Math.random() * 6.3, hidden: Math.random() >= show });
      }
    }
  }

  // Catkins, twigs, nuts and cones drop in from above and land where they
  // lie. Light things drift; twigs and cones fall straighter. All the
  // pieces of one thing fall together.
  addSmallFall(foods, now) {
    if (!this.world) return;
    for (const f of foods) {
      for (const c of f.cells) this.world.food[c] = f.id;
      this.world.foods[f.id] = { id: f.id, kind: f.kind };
      if (f.kind === 'root') {
        // Dead roots don't fall: they're just there in the soil.
        this.foodLayer.addLeaves(smallPieces(f, f.id * 7919 + 3));
        continue;
      }
      const light = f.kind === 'catkin';
      const t0 = now + Math.random() * 1500, dur = (light ? 1800 : 900) + Math.random() * 600;
      const drop = 120 + Math.random() * 140, sway = light ? 6 + Math.random() * 10 : 1.5, ph = Math.random() * 6.3;
      for (const L of smallPieces(f, f.id * 7919 + 3)) {
        const o = light ? { L, t0: t0 + Math.random() * 500, dur, drop, sway: sway * (0.6 + Math.random() * 0.8), ph: ph + Math.random() * 3 }
          : { L, t0, dur, drop, sway, ph, still: true };
        this.falling.push(o);
      }
    }
  }

  drawFalling(ctx, now) {
    if (!this.falling.length) return;
    const landed = [];
    this.falling = this.falling.filter((f) => {
      const u = (now - f.t0) / f.dur;
      if (u >= 1) { landed.push(f.L); return false; }
      if (u < 0 || f.hidden) return true;
      const L = f.L;
      if (f.still) {
        // Heavier things: fall, speeding up, without spinning.
        drawLeafP(ctx, { ...L, x: L.x + Math.sin(f.ph + u * 3) * f.sway * (1 - u), y: L.y - f.drop * (1 - u * u) });
        return true;
      }
      const e = 1 - Math.pow(1 - u, 2); // eases out as it lands
      drawLeafP(ctx, { ...L, x: L.x + Math.sin(f.ph + u * 7) * f.sway * (1 - u),
        y: L.y - f.drop * (1 - e), rot: L.rot + Math.sin(f.ph + u * 5) * 1.2 * (1 - u) });
      return true;
    });
    if (landed.length) this.foodLayer.addLeaves(landed);
  }

  updateDecay(eaten, colon, crumbled, tops) {
    this.overlays.updateDecay(eaten, colon, crumbled, tops);
    // Where food heaped above the ground (the log, leaf piles) now tops out,
    // so mushrooms on it sink with it as it's eaten away.
    this.topAt = tops ? surfaceLine(tops) : null;
  }

  updateGrids(moisture, nutrient) {
    this.overlays.update(moisture, nutrient);
  }

  draw(state, now) {
    const { ctx, cam, dpr } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#17110c';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    const z = cam.zoom * dpr;
    ctx.setTransform(z, 0, 0, z, -cam.x * z, -cam.y * z);
    ctx.imageSmoothingEnabled = true;

    if (!this.base) return;
    ctx.drawImage(this.base, 0, 0, WORLD_W, WORLD_H);
    ctx.drawImage(this.foodLayer.canvas, 0, 0, WORLD_W, WORLD_H);
    this.drawFalling(ctx, now);
    this.drawFallingWood(ctx, now);
    const dtM = this.lastMush ? Math.min(0.1, (now - this.lastMush) / 1000) : 0;
    this.lastMush = now;
    this.mushrooms.draw(ctx, cam, dtM, this.topAt);
    this.mushrooms.drawPuffs(ctx, now);

    if ((this.flowView || this.speciesView || this.colonyView) && !this.resourceView) {
      // Flow and Species views: the world dimmed so the coloured cords read clearly.
      ctx.fillStyle = 'rgba(8,8,10,0.72)';
      ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    } else if (this.resourceView) {
      ctx.fillStyle = 'rgba(8,6,4,0.8)';
      ctx.fillRect(0, 0, WORLD_W, WORLD_H);
      // (Soil at half strength, so the cords' reserves read on top.)
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.5;
      ctx.drawImage(this.overlays.res.canvas, 0, 0, WORLD_W, WORLD_H);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    } else {
      ctx.drawImage(this.overlays.wet.canvas, 0, 0, WORLD_W, WORLD_H);
    }

    // Day and night: the sky and surface dim after dusk; the soil doesn't
    // see daylight, so it stays as it is. At high speed a day flashes by in
    // moments, so the cycle fades to a steady light (eased, so changing
    // speed doesn't jump).
    const speed = state ? state.speed : 0;
    const ampTarget = speed > 0 ? 1 / (1 + Math.pow(speed / 4, 2)) : (this.dayAmp ?? 1);
    const dtR = this.lastDraw ? Math.min(0.1, (now - this.lastDraw) / 1000) : 0;
    this.lastDraw = now;
    this.dayAmp = this.dayAmp === undefined ? ampTarget : this.dayAmp + (ampTarget - this.dayAmp) * Math.min(1, dtR * 2);
    const raw = state ? nightFactor(state.minute) : 0;
    const night = NIGHT_MEAN + (raw - NIGHT_MEAN) * this.dayAmp;
    if (!this.resourceView && !this.flowView && !this.speciesView && !this.colonyView && night > 0.01 && this.sky) {
      ctx.fillStyle = `rgba(6,9,18,${0.5 * night})`;
      ctx.fill(this.sky);
    }

    this.network.flowView = this.flowView;
    this.network.speciesView = this.speciesView;
    this.network.colonyView = this.colonyView;
    this.network.draw(ctx, cam, this.resourceView, now, dpr, state ? state.speed : 0, night, state);

    if (state && state.raining) this.drawRain(state, now);

    // Gentle vignette, in screen space.
    const W = this.canvas.width, H = this.canvas.height;
    if (!this.vignette || this.vigW !== W || this.vigH !== H) {
      const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) * 0.6);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, 'rgba(0,0,0,0.38)');
      this.vignette = g; this.vigW = W; this.vigH = H;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.vignette;
    ctx.fillRect(0, 0, W, H);
  }

  // Rain streaks falling through the air band to the litter.
  drawRain(state, now) {
    const { ctx, cam, world } = this;
    const fade = Math.min(1, state.rainLeft / 60);
    const x0 = Math.max(0, cam.x), x1 = Math.min(WORLD_W, cam.x + cam.vw / cam.zoom);
    ctx.strokeStyle = `rgba(190,205,220,${0.35 * fade})`;
    ctx.lineWidth = Math.max(0.6, 0.9 / cam.zoom);
    ctx.beginPath();
    const t = now / 1000;
    for (const d of this.rainDrops) {
      const x = (d.x * WORLD_W + t * 60) % WORLD_W;
      if (x < x0 || x > x1) continue;
      const gx = Math.min(GW - 1, Math.floor(x / CELL));
      const floor = (world ? surfaceAt(world, gx) : 30) * CELL;
      const y = ((d.y + t * d.v) % 1) * floor;
      ctx.moveTo(x, y);
      ctx.lineTo(x - 3, Math.min(floor, y + 14));
    }
    ctx.stroke();
  }
}

// Steady light used at high speed: a little brighter than the true daily
// average (about 0.53), which is easier to watch.
const NIGHT_MEAN = 0.35;

// 0 at midday, 1 through the night, with soft dawn and dusk.
function nightFactor(minute) {
  const sun = sunHeight(minute); // > 0 between sunrise and sunset (later and earlier in summer)
  const t = Math.max(0, Math.min(1, (sun + 0.15) / 0.5));
  return 1 - t * t * (3 - 2 * t);
}

function surfaceAt(w, gx) {
  if (!w.surface) {
    // Topmost non-air row per column.
    w.surface = new Int16Array(GW);
    for (let x = 0; x < GW; x++) {
      let y = 0;
      while (y < w.grid.GH && w.cellType[y * GW + x] === 0) y++;
      w.surface[x] = y;
    }
  }
  return w.surface[gx];
}

function makeRain() {
  const drops = [];
  for (let k = 0; k < 2500; k++) drops.push({ x: Math.random(), y: Math.random(), v: 0.9 + Math.random() * 0.6 });
  return drops;
}
