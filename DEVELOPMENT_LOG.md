# Development Log — Rail of a Time

Chronological log of actual implementation decisions, issues encountered during testing, fixes applied, and known limitations.

---

## 1. Architecture & Implementation Decisions

- **Pure Client-Side ES Modules:** Structured the codebase into separated layers (`core/`, `optimization/`, `rendering/`, `ui/`) with zero build tools or backend dependencies so the project runs directly on GitHub Pages and local static servers.
- **Unified Geometry for Rendering & Infrastructure Cost:** `Environment.edgeGeometry()` computes the octilinear polyline between each unordered station pair once and stores obstacle crossing intervals (`crossingRuns`). Both `Renderer` (bridge casings / tunnel dashes) and `Simulation` (active Infrastructure Cost) read the exact same geometry.
- **Shared Safe-Editing API:** Both human pointer/tap actions and the Simulated Annealing AI modify networks strictly through `createLine`, `setLineStations`, `deleteLine`, `placeTrain`, `removeTrain`, `addCarriage`, and `placeHub`. Trains on removed segments finish traversing their existing physical track to reach a station and unload before rejoining or returning to the depot.
- **Non-blocking Background Optimization:** Live Simulated Annealing runs and Optimization Lab benchmarks execute inside an ES module Web Worker (`js/optimization/optimizationWorker.js`), with a synchronous fallback for headless Node tests.

---

## 2. Actual Issues Encountered & Resolved

1. **Stale Router Cache on Intra-Step Station Spawn (`routing.js` / `simulation.js`):**
   - *How identified:* Running the live application in headless Chrome CDP (`verify_browser.mjs`) while building an Optimization Lab scenario threw `TypeError: Cannot read properties of undefined (reading 'service')` inside `Router.neighbours`.
   - *Root cause:* Inside a single `Simulation.consumeEvents(tNew)` call, a newly spawned station incremented `this.stations.length`, and a passenger arriving later in the same step called `getRouter()`. Because `networkVersion` had not changed, `getRouter()` returned the cached `Router` with the previous `stationCount`, causing `state < this.stationCount` to evaluate false for the new station ID.
   - *Fix:* Updated `Simulation.getRouter()` to verify `this.router.stationCount === this.stations.length` before reusing a cached router, and added explicit bounds validation in `Router.routeFromStation()`.

2. **Immutable Optimization Context (`encoding.js`):**
   - *How identified:* Code review during candidate evaluation implementation.
   - *Root cause:* `applyPlanToSimulation()` initially stored newly placed train IDs on `f._placedTrainId` inside `context.fleet`, which would mutate shared context objects across evaluations.
   - *Fix:* Replaced the property write with a local `placedIds` `Map` inside `applyPlanToSimulation()`.

3. **Live AI Optimization Frequency & Rollout Budget (`config.js`):**
   - *How identified:* Running a 900-second headless AI benchmark across Easy, Normal, and Hard (`balance_ai.mjs`) with `horizon=50s, dt=0.25s, budget=140` caused excessive synchronous runtime when crowding alerts re-triggered every 4 seconds.
   - *Fix:* Tuned predictive rollout step to `dt = 0.4s` (`horizon = 45s`), SA live cycle budget to `100` evaluations, and `minTriggerGap = 7s`. Subsequent headless runs completed in ~6–14s per full game with realistic survival durations (Easy `757.9s`, Normal `622.8s`, Hard `404.5s`).

4. **Train Removal Test Horizon (`tests/test_core.mjs`):**
   - *How identified:* Test 6 (`Trains: capacity, carriages, spacing, safe live editing & train removal`) initially failed with `8 !== 18` delivered passengers.
   - *Root cause:* After removing the Standard Train, the remaining capacity-4 Shinkansen required ~80 seconds of round trips to transport all 18 passengers across the 1200-unit corridor, exceeding the test's initial 60-second step loop.
   - *Fix:* Extended the test simulation loop to 200 seconds; all 18 passengers delivered with zero invariant violations.

5. **Results Header Button Layout & AI Inspect Banner Wrapping (`css/main.css`):**
   - *How identified:* Visual inspection of headless Chrome screenshots (`03_inspect_ai.png`, `04_results.png`).
   - *Fix:* Added `align-items: flex-start` to `.results-top` so action buttons retain normal height, and `white-space: nowrap` plus `top: 96px` on `.inspect-banner`.

---

## 3. Verification Summary

- `node --test tests/test_core.mjs tests/test_optimization.mjs`: 12/12 tests passing.
- Headless AI simulation runs across Easy, Normal, and Hard difficulties: verified survival progression, SA cycles, reward selection, and passenger conservation.
- Headless Chrome CDP end-to-end check: verified Main Menu, Gameplay, AI Inspection, Results Screen, and Optimization Lab execution.

---

## 4. Known Limitations

- The live AI evaluates candidate plans over a finite `45s` prediction horizon and does not re-optimize mid-cycle when a worker job is already in flight.
- Headless catch-up for the AI after human failure is bounded to `+600s` simulation time / `5000ms` wall-clock time so slow devices cannot hang.
