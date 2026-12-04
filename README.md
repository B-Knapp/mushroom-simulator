# Mushroom Simulator

A living fungal network growing through a cross-section of forest soil. You shape the conditions (water, food, terrain) and watch the network explore, build supply highways, and reorganize itself around what it finds.

Plain JavaScript, no build step. The simulation runs in a Web Worker, separate from rendering.

## Run locally

Any static server works (modules and workers don't load from `file://`):

```sh
python3 -m http.server 8000
```

Then open http://localhost:8000. Add `?seed=1234` to load a specific world.

## Controls

| Input | Action |
| --- | --- |
| Plant buttons | Choose which species the next spore is |
| Click the soil | Plant a spore of that species (as many as you like, any time) |
| Drag | Pan |
| Scroll / pinch | Zoom around the cursor |
| Space | Pause / resume |
| 1 / 2 / 3 / 4 / 5 | 1× / 10× / 100× / 1000× / 10000× speed (the top two run as fast as the computer allows) |
| Growth pace menu | How fast the fungi live relative to the calendar: original, 10× slower, or real (about 100× slower); starts a new world. Also `?pace=0.1` in the URL |
| F | Fit the world to the screen |
| R | Resource view (moisture in blue, nutrients in amber; cords gold where full of reserves, grey where empty) |
| C | Colony view (each colony in its own colour, with a key listing the biggest) |
| S | Species view (each colony coloured by its species, with a legend) |
| V | Flow view (how much each cord carries: blue little, green some, orange most; dashes run downstream) |
| ` | Toggle the debug overlay |

At 1×, one real second is one simulated hour. A year is 360 days, starting on the first day of spring: summers are warm and dry, winters near freezing, and the soil warms and cools later and less the deeper you go. Leaves carpet the floor: a world starts with last autumn's leaves, half rotted, and each autumn new ones come down over wide stretches, topping up what's left; a trickle falls the rest of the year. Fallen leaves and the other small foods also rot slowly on their own (about 40% of a year's leaves go that way), feeding the topsoil beneath. In spring and summer, dead fine roots turn up in the topsoil. Cords carry water as well as food, from wet ground toward dry. A few times a year, more in the stormy seasons, a dead branch (now and then a whole trunk) comes down onto the litter as new wood. Smaller things land through the year, each in its season and each its own kind of food: catkins and bud scales in spring (soft, rich, gone in weeks), twigs all year and most in the wet gusty months, nuts from late summer (rich but slow to break into), and cones in autumn and winter (tough and long-lasting). Each species has its own appetite for each kind. From late summer a colony big enough to fruit saves up: it stops spending on new growth until its stores are half full, then in the fruiting season, after rain, puts its savings into mushrooms. The more it has saved, the bigger each cluster (and the more spores it sheds). Clusters open, shed spores and rot back into the soil; afterwards the colony spends freely again, poorer for it. Spores drift off on the wind; the few that come down on food their species lives on (any wood for sulphur tuft, from a log to a twig or a cone; leaf litter for the clouded agaric) where no colony has claimed it may take and start a colony of their own, a rival that won't fuse with its parent.

When a colony lets go of cords it no longer uses, it draws them back in from their ends, breaking them down and taking their contents home; it never cuts loose a part of itself that has nothing to eat. Only a part with food of its own (at several points) may split off and live on as a separate network, and damage (a fight, crumbling wood) can still cut pieces off.

No colony is yours: any number of species can share the ground, each colony living or dying by its own settings. So far there are two:

- **Sulphur tuft** (*Hypholoma fasciculare*): a cord-former of dead wood. A few thick cream cords range through the litter and topsoil linking the pieces of wood it rots; tufts of yellow caps on the wood in late summer and autumn.
- **Clouded agaric** (*Clitocybe nebularis*): a leaf-litter decomposer. A fine white mat of threads that stays in the litter and top of the soil and hardly touches wood. It grows as a moving front: it branches densely where it's feeding, hardly follows food further off, and lets its old mycelium die back once the leaves around it are eaten, sending its reserves forward. Its mat lies dormant through cold and dry spells instead of wasting away, and in the leaf litter it's much harder to shift in a fight. Big grey caps from the litter in mid to late autumn.

Where rival colonies meet they fight. A tip that runs into a rival's cord stops, and over the next days the two sides spend reserves at the contact; the stronger (species, how well stocked each end is, and the defender's edge on food it already holds) wins. The winner kills the loser's mycelium around the contact, takes half of what it held and grows on; or the attacking tip dies. If neither gets anywhere it's deadlock: a lasting wall, a dark zone line in wood or a pale band of matted threads in soil. A fight shows as a barrage: both sides' cords at the contact thicken with what they spend, and a band of matted threads forms across it, sliding toward whichever side is losing and taking on the winner's colour. Cords killed in a fight brown and break up where they lie. Deadlocks in wood join into dark zone lines along the boundary between the two colonies. Fights are red in the Species view.

Species are defined as data in `src/sim/species.js`. Showers come on their own, more often in autumn and winter; the Rain button starts an 8-hour shower whenever you like.

## Layout

```
index.html          page and UI
css/style.css
src/config.js       shared constants (world size, tick length, speeds)
src/rng.js          seeded random numbers
src/camera.js       pan, zoom, fit
src/renderer.js     draws the world under the camera
src/soilTypes.js    soil materials: water holding, drainage, growth resistance
src/noise.js        1D noise and polygon helpers
src/render/soil.js  bakes the static world (layers, rocks, litter, wood)
src/render/overlays.js  wet-soil darkening and the resource view
src/sim/world.js    procedural world generation
src/sim/environment.js  water (moved between 4×4-cell blocks, blended back to cells), evaporation, rain, nutrient leaching
src/season.js       the calendar: seasons, day length, air and soil temperature, leaf fall, what lands when
src/sim/foods.js    the small foods (catkins, twigs, nuts, cones, dead roots): what each holds and how fast it rots
src/sim/fruiting.js mushrooms: when and where the colony fruits, and what it costs
src/render/mushrooms.js  drawing the mushroom clusters
src/sim/species.js  the species: growth, food, depth, fruiting and look settings for each
src/sim/network.js  the fungal network: growth, food scent, local reserves and transport through the cords, thickening, die-back
src/render/network.js   draws cords by thickness, flow pulses and smoothly growing tips
src/sim/worker.js   simulation loop and state
src/main.js         wiring, UI, frame loop
```

## Art credits

Textures and photos in `assets/` (resized for the web):

- Tree bark: CC0, [GenPBR](https://genpbr.com/materials/tree-bark)
- Wood end grain slice: CC0, [cc0materials.com](https://cc0materials.com/materials/wood-end-grain-slice)
- Soil textures (forest humus, red clay, gravel dirt, mossy ground): supplied by the project owner
- Forest backdrop photo: by haberdoedas on [Unsplash](https://unsplash.com)
