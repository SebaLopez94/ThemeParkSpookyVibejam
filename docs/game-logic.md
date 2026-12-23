# Theme Park Vibes - Game Logic

This document describes the gameplay rules and simulation behavior implemented in the current codebase.

Balance numbers live in `src/data` (`simulation.ts`, `rides.ts`, `buildings.ts`, `buildingEconomy.ts`, `progression.ts`). When one changes, this document changes with it.

## 1. Grid, Entrance, and Navigation

- The game uses a `25x25` build grid.
- Each cell is `2x2` world units.
- The starting entrance is a double path on `x = 12-13`, from `z = 18` to `z = 24` (`ENTRANCE_AVENUE`).
- Visitors spawn and leave at the gate cell, `x = 12, z = 24` (`ENTRANCE_GATE`).
- The gate cell's path cannot be deleted: without it nobody could enter or leave.
- Visitors move only through connected path cells using A* pathfinding.
- Local visitor density influences destination scoring and can create small happiness penalties in crowded areas.

## 2. Time, Pause, and Speed

- The park runs on **park time**, not wall-clock time. `ParkSimulation.advance(seconds)` is the only clock; every cooldown, queue, research timer and streak counts park seconds.
- Speeds: paused, `1x`, `2x`, `3x` (`GAME_SPEEDS`). HUD buttons, or `Space` to pause and `1` / `2` / `3` to pick a speed.
- While paused the player can still build, move, sell, change prices and read panels.
- A frame's park time is split into steps of at most `0.1 s`, so `3x` plays out the same as `1x`, only faster.
- Camera, weather, ambient audio, construction dust and UI animation stay on real time.

## 3. Economy and Park State

- Starting money: `$3,500`
- Default ticket price: `$5` (maximum `$50`)
- Buildings have an upfront construction cost.
- Rides, shops and services charge a configurable price. The restroom starts free.
- Decorations have no price; they contribute through local appeal and park rating.

### Money flows

| Flow | Counts toward profit / min | Notes |
|---|---|---|
| Tickets, ride admissions, shop sales | income | Paid by guests out of their own wallet |
| Upkeep | expense | Charged every `20 s`; can push money below zero |
| Ride repairs | expense | `6%` of the ride's build cost per breakdown |
| Construction, research | no | A purchase; refused if it cannot be afforded |
| Sale refunds, challenge rewards | no | `50%` of build cost on sale |

- **Profit / min** in the HUD is the real rate over the last `60` park seconds: income minus upkeep and repairs. One-off purchases and rewards do not distort it.
- The park panel shows income and upkeep per minute separately.

### Upkeep per minute

| Building | Upkeep |
|---|---|
| Rides | see the ride table |
| Graveyard Burger | $12 |
| Potion Drink | $9 |
| Voodoo Shop | $15 |
| Haunted WC | $12 |
| Lantern, Trash Cube | $3 |
| Other decorations, paths | $0 |

### Entry ticket and demand

Guests decide whether to come based on what the park offers and what it charges.

```
pull          = Σ funFactor of rides that are not broken down + shops × 4 + services × 2
fairTicket    = 5 + Min(pull, 320) × 0.04 + (rating / 100) × 5
demandFactor  = ticket <= fairTicket ? 1 + 0.1 × (1 - ticket / fairTicket)
                                     : (fairTicket / ticket) ^ 2.2
arrivals/min  = (1.5 + pull × 0.045) × (0.35 + rating / 100 × 1.3) × demandFactor
```

- The next guest arrives after `60 / arrivals` seconds, ±25%, never sooner than `1.2 s`.
- The fair ticket price is shown in the park panel.
- The ticket comes out of the guest's own wallet, so an expensive ticket leaves less to spend inside.
- A ticket above the fair price also costs the guest happiness at the gate: `(ticket / fair - 1) × 14`, at most `22`.
- An empty park earns almost nothing: with no pull, arrivals are a trickle and a high ticket turns them away.

### Price pressure and satisfaction

- The price guests consider fair for a ride or shop is `Max(1, Round(1.5 + valueScore × 0.75 + quality × 0.045))`. New rides start at that price.
- Overpriced content is more likely to be rejected.
- Riding at a rip-off price costs `6` happiness; a fairly priced ride gives `2 + funBoost × 0.08`.

## 4. Building Categories

### Paths

- Size: `1x1`
- Cost: `$0`
- Can be placed on any empty valid cell.
- Drag-to-build is supported.

### Rides

- Must have all footprint cells free.
- At least one adjacent path cell is required.
- Editable property: admission price.

| Ride | Size | Cost | Start price | Capacity | Cycle | Fun | Intensity | Reliability | Upkeep / min | Unlock |
|---|---|---|---|---|---|---|---|---|---|---|
| `Cursed Carousel` | 2x2 | $450 | $6 | 6 | 14s | 16 | 30 | 93 | $21 | start |
| `Pirate` | 3x3 | $900 | $9 | 8 | 16s | 26 | 62 | 86 | $42 | start |
| `Eye of Doom` | 3x3 | $1400 | $9 | 8 | 22s | 28 | 34 | 90 | $54 | research |
| `Kraken Ride` | 3x3 | $2200 | $11 | 10 | 18s | 36 | 76 | 80 | $84 | research |
| `Haunted House` | 3x3 | $3000 | $12 | 6 | 24s | 40 | 55 | 88 | $105 | research |
| `Infernal Tower` | 3x3 | $4000 | $14 | 8 | 14s | 48 | 90 | 76 | $135 | research |
| `Terror Coaster` | 4x4 | $6500 | $17 | 12 | 20s | 62 | 96 | 70 | $210 | research |

Each ride has a role: the Carousel and Eye of Doom are gentle and dependable, the Kraken moves the most guests per cycle of the mid-tier, the Infernal Tower and Terror Coaster give the most fun but break down most and cost the most to run.

### Ride cycles, queues, and breakdowns

A ride serves guests in batches (`RideOperationsSystem`):

1. **Waiting for guests** - nobody in line.
2. **Boarding** - opens when someone queues. Lasts `3.5 s`, or `1 s` once the line can fill the ride.
3. **Running** - up to `capacity` guests from the front of the line ride for the cycle time. They pay when they board.
4. After the cycle the ride may **break down**: chance `(100 - reliability) / 100 × 0.11` per finished cycle. Repairs take `18-32 s` and are billed automatically. A broken ride takes no guests and adds no pull.

Queues:

- Guests line up at the ride's access cell in rows of three.
- A line holds at most `Max(8, capacity × 2.5)` guests; a full line turns newcomers away.
- Each guest has a patience of `50-85 s` (relaxers ×1.3, thrill seekers ×0.85). When it runs out they leave the line, lose `9` happiness and avoid that ride for a while.
- Guests see the expected wait before choosing: the longer the wait, the lower the ride scores (up to `-45%` at `110 s`).
- Fun does not decay while a guest is on a ride.

The building panel shows a ride's status, riders per cycle and queue length.

### Shops

- Size: `1x1`
- Must be adjacent to a path.
- Editable property: product price.
- A shop serves a limited number of guests at once; each takes `8 s`. A guest who finds the counter full walks away.

| Shop | Cost | Start price | Effect | Serves at once | Unlock |
|---|---|---|---|---|---|
| `Graveyard Burger` | $240 | $7 | hunger +28 | 6 | start |
| `Potion Drink` | $180 | $5 | thirst +34 | 6 | start |
| `Voodoo Shop` | $360 | $11 | fun +8 | 4 | research |

### Services

- Size: `1x1`
- Must be adjacent to a path.
- `Haunted WC` - build cost `$180`, starts free (price `$0`, editable), hygiene `+40`, serves `5` guests at once, `7 s` each.

### Decorations

- Size: `1x1`
- Can be placed on empty valid cells without path adjacency.

| Decoration | Cost | Appeal radius | Appeal bonus | Unlock |
|---|---|---|---|---|
| `Pumpkin` | $30 | 3 cells | 4 | start |
| `Spooky Tree` | $35 | 4 cells | 5 | start |
| `Lantern` | $45 | 3 cells | 3 | start |
| `Trash Cube` | $70 | 2 cells | 1 | start |
| `Skeleton` | $65 | 3 cells | 5 | research |
| `Frankenstein` | $80 | 3 cells | 6 | research |

- Decorations increase local destination appeal and add up to `+20` fun to rides next to them.
- The Trash Cube also supports hygiene for guests within `4` cells.
- Total decoration appeal feeds the scenery part of park rating (section 10).

## 5. Visitor Simulation

### Visitor limits

- Maximum concurrent visitors: `200` on desktop, `80` on mobile.
- Starting money per visitor: `$45-$120`, before the ticket.
- How fast guests arrive is described in section 3.

### Personality archetypes

Each visitor is assigned a personality at spawn that modifies their behaviour:

| Personality | Effect |
|---|---|
| `thrill_seeker` | Ride score ×1.4, shop score ×0.85, fun decay ×1.25, queue patience ×0.85 |
| `foodie` | Food/drink shop score ×1.4, ride score ×0.85, hunger/thirst decay ×1.15-1.20 |
| `relaxer` | Density penalty ×0.5, fun decay ×0.80, hunger/thirst decay ×0.85, gift shop score ×1.2, queue patience ×1.3 |

Ride intensity matters by personality. With `level = intensity / 100`:

| Personality | Intensity fit |
|---|---|
| `thrill_seeker` | `0.8 + level × 0.55` (loves the wild rides) |
| `relaxer` | `1.3 - level × 0.55` (prefers the gentle ones) |
| `foodie` | `0.9` |

The fit scales both how attractive the ride looks and how much fun it gives.

### Mood momentum

- Each visitor tracks a `moodMomentum` value in `[-1, +1]`.
- Positive events (fair ride price, fun boost) push it toward `+1`.
- Negative events (price rejection, crowd frustration) push it toward `-1`.
- It decays toward `0` naturally over time.
- A positive momentum raises price tolerance; a negative one lowers it.

### Natural leave arc

- Each visitor has a natural stay of `240-420 s`, randomised at spawn.
- After that time, the leave threshold rises from `15` toward `40`, so long-staying visitors gradually become harder to retain.

### Needs

Visitors track:

- `fun` - starts at `30` (excited to be at the park)
- `hunger` - starts at `70`
- `thirst` - starts at `70`
- `hygiene` - starts at `90`
- `money` - starts between `$45` and `$120`, minus the ticket
- `happiness`

### Happiness

Happiness is the weighted needs plus a lasting modifier for what happened to the guest:

```
happiness = fun × 0.46 + hunger × 0.18 + thirst × 0.18 + hygiene × 0.18 + happinessModifier
```

- `happinessModifier` is where events land: a good ride, a rip-off price, an abandoned queue, a crowd, an overpriced ticket. It is limited to `±30` and fades with a half-life of `35 s`.
- Because the modifier persists, a penalty is felt for a while instead of being erased on the next frame.

### Need decay (per second, base rates modified by personality)

| Need | Base rate |
|---|---|
| `fun` | 0.32 |
| `hunger` | 0.26 |
| `thirst` | 0.30 |
| `hygiene` | 0.18 |

- Fun decays fastest: a park needs enough ride capacity to keep refilling it.
- Hygiene decays slowest: restrooms are a comfort upgrade, not an emergency.

### Leaving the park

A visitor leaves when:

- `money <= 0`, or they can no longer afford the cheapest thing on sale (a guest who spent everything while happy leaves pleased)
- `happiness < leaveThreshold` (starts at 15; rises after the natural stay)
- the park is closed and they reach the entrance

### Activity choice

Visitors score reachable targets using:

- dominant need (amplified by personality multiplier)
- ride intensity fit and expected queue wait
- ride variety penalty (each repeated ride scores lower)
- affordability
- price fairness (adjusted by moodMomentum)
- travel distance (Manhattan heuristic for scoring; A* only for the winner)
- local crowd density (relaxers less sensitive; thrill-seekers slightly more)
- nearby decoration appeal

Gift shop desire scales with happiness: happy visitors with spare cash (> $20) treat themselves proportionally more.

If no strong target exists, they wander to another path tile. If the park is closed, they head to the entrance instead.

### Ride fun boost

Fun gained from a ride is based on the ride's intrinsic `funFactor` and `quality` and on how well its intensity suits the guest, **not** the admission price set by the player. Price affects only whether the visitor accepts the cost, not how much fun they get.

```
funBoost = Min(100, funFactor × (quality / 60) × (0.5 + 0.5 × intensityFit) + decorationBonus)
```

### Ride cooldown and variety penalty

- `60 seconds` before a visitor will re-enter the same ride.
- Repeated use of the same ride applies a cumulative variety penalty (`-12%` per extra use, max `-40%`).
- Multiple different rides are required to keep fun levels high throughout a visit.

### Visitor mood emojis

- Visitors can occasionally show a small emoji above their head as an in-world mood signal.
- Emojis are contextual and temporary, not permanent status markers.
- Only one emoji is shown per visitor at a time.
- The system is intentionally throttled with cooldowns and random chance so the park does not become visually noisy.

Current mood mapping:

- low `hunger` -> food emoji
- low `thirst` -> drink emoji
- low `fun` -> bored emoji
- very high `happiness` (> 88) -> excited emoji (🤩)
- high `happiness` (> 78) -> happy emoji (😊)
- low `happiness` -> sad emoji
- very low `hygiene` -> sick / disgust emoji
- crowd frustration -> annoyed emoji
- price rejection -> money / frustration emoji
- giving up on a queue -> waiting / annoyed emoji
- very low `money` (< 12) -> broke emoji (😔)
- spawn -> excitement burst (🎉, suppressed during ride entry animation)

Priority order:

1. price rejection and crowd frustration
2. hygiene / sick reaction
3. hunger and thirst
4. boredom
5. sadness
6. happiness

Notes:

- Happy emojis are intentionally rarer than negative need feedback.
- Visitors do not keep an emoji visible all the time even if the same need remains low.
- Ride invisibility suppresses the emoji while the visitor is hidden inside the attraction.

## 6. Building Effects on Visitors

### Rides

- Increase `fun`
- Serve guests in batches; a short line means more guests per minute
- Higher-tier rides offer stronger fun gains, at a higher upkeep and breakdown risk

### Food shop

- Restores `hunger`

### Drink shop

- Restores `thirst`

### Gift shop

- Boosts `fun` by `8`
- Only becomes a meaningful choice when the visitor still has spare money and decent happiness

### Restroom

- Restores `hygiene`

## 7. Building Management

- Clicking an existing ride, shop, service, or decoration opens the building panel.
- Supported actions:
  - `Move` - removes the building from the map, enters relocation mode, and restores the original building if relocation is canceled
  - `Sell` - removes the building and refunds `50%` of build cost
- Price editing is shown only for rides, shops, and services.
- For a ride the panel also shows its status, riders per cycle and queue; it refreshes while the ride is selected.
- Decorations have no editable usage price.

## 8. Research and Unlocks

- The game includes a timed research system.
- Only one research can run at a time.

### Starting unlocked content

- path
- Cursed Carousel
- Pirate
- Graveyard Burger
- Potion Drink
- Haunted WC
- Spooky Tree
- Pumpkin
- Lantern
- Trash Cube

### Research rules

- Starting a research spends money immediately.
- Research progresses automatically in park time.
- Completing a research unlocks new buildable content.

### Current research unlocks

| Research | Cost | Duration | Unlocks | Requires |
|---|---|---|---|---|
| `Macabre Props` | $350 | 35s | Skeleton, Frankenstein | - |
| `Voodoo Trinkets` | $450 | 40s | Voodoo Shop | - |
| `Eye of Doom Blueprints` | $700 | 50s | Eye of Doom | - |
| `Kraken Summoning` | $1300 | 70s | Kraken Ride | - |
| `House of Screams` | $2200 | 90s | Haunted House | Eye of Doom Blueprints |
| `Infernal Engineering` | $3400 | 110s | Infernal Tower | Kraken Summoning |
| `Terror Coaster Engineering` | $5500 | 150s | Terror Coaster | House of Screams **or** Infernal Engineering |

There are two routes to the coaster: the gentle one (Eye of Doom, Haunted House) and the wild one (Kraken, Infernal Tower). Research and rides together cost far more than the starting money, so the park has to pay for its own growth.

## 9. Sandbox Challenges

- Challenges update automatically during play.
- Rewards are granted once, auto-claimed, and then marked as completed.
- Challenges are grouped into 5 tiers visible in the panel.
- All challenges are always visible - no artificial gating.
- A challenge's reward stars become permanent **prestige** for the park rating (section 10).

### Challenge types

- `visitor_count` - total visitors who have entered the park
- `active_visitors` - concurrent visitors present at the same time
- `ride_count` - number of rides built
- `shop_count` - number of shops built
- `service_count` - number of services (restrooms) built
- `decoration_count` - number of decorations placed
- `build_count` - combined services + decorations count
- `happiness_streak` - average happiness above `target` sustained for `duration` seconds **while at least `minVisitors` guests are inside**
- `profit_streak` - profit per minute at or above `target` dollars, sustained for `duration` seconds
- `rating_threshold` - park rating reaches `target`

Streaks count park time and reset when the condition breaks. Requiring a profit rate and a guest count is what stops an empty or idle park from completing them.

### Challenge set

**Tier I**
- Build 1 ride → $200 + 2★
- Build 1 shop → $150 + 1★
- Attract 20 visitors → $250 + 2★

**Tier II**
- Place 6 decorations → $200 + 2★
- Attract 60 visitors → $350 + 2★
- Build 1 service → $150 + 1★
- Happiness above 66 for 40s with 30+ guests → $400 + 3★
- Earn $350/min profit for 45s → $400 + 2★

**Tier III**
- Build 3 shops → $350 + 2★
- Attract 150 visitors → $500 + 3★
- Build 3 rides → $600 + 3★
- Reach park rating 65 → $600

**Tier IV**
- Attract 300 visitors → $800 + 4★
- 45 visitors at once → $700 + 3★
- Happiness above 70 for 60s with 60+ guests → $900 + 4★
- Reach park rating 78 → $1000
- Earn $500/min profit for 2 minutes → $1000 + 4★

**Tier V**
- Attract 600 visitors → $1500 + 5★
- Happiness above 73 for 90s with 70+ guests → $1500 + 5★
- Reach park rating 88 → $2000

Total reward pool: $13,550 and 48★ across 20 challenges. Every target is reachable under the mobile visitor cap of 80.

## 10. Park Rating

- Park rating updates once per second.
- Rating formula:

```
happiness = averageHappiness × 0.6                                    (max 60)
variety   = Min(25, rideTypes × 2.5 + shopTypes × 1.5 + serviceTypes × 3)
scenery   = Min(15, decorationAppeal / (6 + 2.5 × facilities) × 15)
prestige  = Min(10, claimed challenge stars × 0.2)

rating = Min(visitorCap, 100, happiness + variety + scenery + prestige)
```

- **Variety** counts different types, not copies: a second carousel adds nothing. Paths do not count.
- **Scenery** scales with the park: `facilities` is rides + shops + services, so a bigger park needs more decoration to look finished. `decorationAppeal` is half the sum of all decorations' appeal bonuses.
- **Prestige** is earned once and kept.
- With no guests inside, happiness and prestige do not count and the rest is worth 40%.

### Rating caps

Rating is capped by current active visitors:

| Active visitors | Max rating |
|---|---|
| 0 | 15 |
| 1-4 | 30 |
| 5-9 | 45 |
| 10-14 | 65 |
| 15+ | 100 |

Rating feeds back into demand (section 3): a better park draws more guests and supports a higher ticket.

## 11. Save Files

- A save is a JSON file with the economy, research, challenges and every building. The player exports and loads it from the park panel or the main menu. There is no autosave.
- `validateSaveData` (`src/save/SaveValidator.ts`) checks everything before the game changes any state: version, numbers, known building types, map bounds, overlaps, and path access for rides, shops and services.
- Saves from older versions still load:
  - research ids, challenge ids and unlocks this version no longer has are dropped;
  - a decoration this version retired is left out; a retired ride or shop is rejected, because dropping it would silently change the park's income;
  - everything a new park starts with is unlocked, and a research whose buildings are already owned counts as completed;
  - challenges are matched by id to the current list, keeping what was claimed; one completed under an older target stays completed.
- If the saved park has no path at the gate, the entrance avenue's free cells are paved again so guests can still arrive.
- Restored guests re-enter over the first seconds and do not pay the ticket again.

## 12. Architecture & Utilities

### Simulation and presentation

- `ParkSimulation` (`src/systems/ParkSimulation.ts`) owns pathfinding, buildings, economy, visitors (with ride operations), research and challenges, and is the only clock. It reports through hooks (feed messages, research complete, challenge completed, ride breakdown) and has no knowledge of rendering or React.
- `Game` renders the park, forwards player actions to it and scales time. Its other jobs live in their own modules: `GameAudio` (`src/audio`), `ConstructionEffects` (`src/effects`), `SaveValidator` (`src/save`).
- `ParkDemand` holds the demand formulas as pure functions; `RideOperationsSystem` holds the ride cycle and talks to visitors through the `RideOperationsHost` interface.

### Tests

- `npm test` runs the Vitest suite in `tests/` against the real simulation, with a seeded random and no rendering.
- `rideOperations`, `economy`, `demand`, `progression` and `save` test the rules; `balance` plays whole parks in fast-forward (empty, starter, full, mobile cap, and a greedy player buying everything) and checks the outcomes this document promises.
- A balance change should be made in `src/data` and confirmed by `tests/balance.test.ts`.

### Event Communication (EventBus)

`Game` exposes a typed `events: EventBus<GameEvents>` instead of nullable public callbacks.
React UI subscribes via `game.events.on('economyUpdate', handler)`.

Typed events:
- `economyUpdate` - EconomyState snapshot
- `buildingSelected` - SelectedBuildingInfo | null (re-emitted while a selected ride's status changes)
- `buildCancel` - void
- `buildingPlaced` - BuildingType
- `rotationChange` - degrees (number)
- `researchUpdate` - ResearchState
- `challengesUpdate` - ChallengeState[]
- `challengeCompleted` - ChallengeState
- `buildingHovered` - SelectedBuildingInfo | null (only when the hovered building changes)
- `newThought` - FeedMessage
- `speedChange` - GameSpeed (0 = paused)
- `assetsProgress` / `assetsLoaded` - startup loading

### Pathfinding (PathfindingSystem)

- A* uses a **min-heap** instead of array sort for O(log n) open-list operations.
- Path results are **cached by (start, goal) pair**; cache is invalidated whenever the walkable grid changes (path placed or removed).

### Visitor Activity Scoring

Activity targets are selected in two phases to minimize A* calls:

1. **Phase 1** - All candidates are scored using **Manhattan distance** (no pathfinding).
2. **Phase 2** - A* is run **only for the winning candidate**.

Previously, A* was called for every candidate building on every activity assignment, making the cost O(buildings × visitors) per frame.

### Platform Detection

A single `isMobile(): boolean` is exported from `src/utils/platform.ts`.
Previously duplicated in `Scene.ts`, `Renderer.ts`, and `Visitor.ts`.

### Frame Rate (GameLoop)

- `GameLoop` takes a **target frame rate** and renders every Nth display refresh, choosing N so the result is the closest rate not below the target.
- Desktop target: `60` fps (60 on 60/120/240 Hz displays, 72 on 144 Hz). Mobile target: `30` fps.
- The display refresh rate is measured from `requestAnimationFrame` timestamps and re-estimated continuously.
- All simulation uses `deltaTime` (capped at `0.1 s`), so the cap does not change gameplay speed.

### Visitor Rendering (VisitorCrowdRenderer)

- Visitor bodies are **not** individual skinned meshes. `VisitorCrowdRenderer` draws every visitor of a given kid model with one `InstancedMesh` per material.
- The walk cycle is baked once per model into a vertex animation texture (`32` frames plus the rest pose); each instance only carries its animation frame.
- `Visitor` owns simulation state plus its small in-world extras (mood emoji, and a fallback capsule until the model is baked) and exposes `isWalking` / `walkTime` for the renderer.
- `VisitorSystem.update()` calls `crowd.sync(visitors)` once per frame after visitors are updated and removed.
- Visitors hidden inside a ride are skipped, exactly as their group visibility dictates.

### Model and Texture Budgets

- Models in `public/models` are decimated with `npm run optimize:models` (`scripts/optimize-models.mjs`), which holds a per-model triangle budget (rides `45k-70k`, shops and services `18k`, decorations `2k-8k`, visitors `4k`; a result up to 2× its budget is accepted).
- The surrounding forest ring uses dedicated `tree_bg.glb` / `tree2_bg.glb` variants (`~1.5k` triangles) because it is 240 instances seen through fog.
- Textures inside the models are KTX2, resized with `npm run optimize:textures` (`scripts/optimize-textures.mjs`, needs the KTX-Software `ktx` CLI): rides `1024 px` colour and `512 px` data maps; decorations, visitors and background trees `512 px`.
- Standalone images (build-menu thumbnails, scene textures, menu background, guide animation) are WebP. `logo.png` is kept beside `logo.webp` for the social preview and the web manifest.
- A model added later should be run through both scripts before shipping; they skip what is already within budget.

### Opening Warm-up

- On a new game the screen stays black until `Game.prepareOpeningVisuals()` resolves: scenery and the three visitor models are loaded, visitor walk cycles are baked, every shader is compiled and every texture uploaded (`GameRenderer.warmUp`).
- The intro camera then starts and two frames render before the reveal, so nothing heavy lands on a visible frame.
- The wait is bounded by `OPENING_VISUALS_TIMEOUT_MS` (`6 s`) in `App.tsx`; it only matters for a stalled download.
- Visitor models are preloaded at start rather than when the first visitor of each kind spawns.

### Height Fog

- Height fog is patched into every standard material on the fog layer. The scene is checked every frame, so a new model is patched before its first draw and its shaders compile once. All patched materials share one uniform set and one program cache key, so materials with the same features share a compiled shader.
- Fog noise uses `2` simplex octaves per sample; fog drift is time-based, not frame-based.

### Hover Events

- `buildingHovered` is emitted only when the hovered building changes, not on every mouse move.
- `BuildingTooltip` tracks the cursor itself and moves its DOM node directly; mouse movement does not re-render React.
