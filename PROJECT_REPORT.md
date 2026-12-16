# Project Report — Rail of a Time

Technical documentation of the implemented optimization system, game simulation, and experimental framework for **Rail of a Time**.

---

## 1. Problem Definition & Intended Users

**Problem:** Dynamic, stochastic, resource-constrained metropolitan railway network design and fleet allocation. Over continuous simulation time $t$, stations appear on valid land around procedural river and mountain obstacles, and passengers arrive with unique destination stations and individual straight-line-distance deadlines. The operator must construct and adapt non-branching railway lines, allocate heterogeneous trains and carriages, and place permanent interchange hubs so that passengers are delivered on time while preventing any station from exceeding its waiting capacity beyond the overcrowding grace period.

**Intended Users:** Strategy game players seeking an accessible transit management game, and optimization students inspecting how Simulated Annealing adapts dynamic transportation networks under resource limits inside the Optimization Lab.

**SDG Contribution (SDG 11 — Sustainable Cities and Communities):** Illustrates public transit accessibility, station overcrowding risk, modal fleet trade-offs (speed vs. capacity), and geographic infrastructure penalties (bridges and tunnels) in an educational simulation.

---

## 2. Data Generation & Fairness

- **Seeded PRNG (`js/core/random.js`):** Uses `cyrb128` string hashing and `sfc32` generators. Independent deterministic streams (`createStream(seed, subsystem, difficulty)`) isolate terrain, station timing, station placement, station naming, station colour (`OKLab`), passenger timing, passenger destinations, milestone rewards, and AI search randomness.
- **Progressive Event Schedule (`js/core/world.js`):** `World.advanceTo(t)` generates station spawns and passenger arrivals strictly in chronological order up to simulation time $t$. Both the human and computer `Simulation` instances read from the identical `World` event arrays and receive identical `World.rewardOffer(milestoneIndex)` card triplets.
- **No Future Leakage:** The AI evaluator only reads stations and active passengers present in its current snapshot and generates synthetic common-random-number future demand over $[t, t + H]$ using the public arrival rate formula `world.passengerRate(t, n)`.

---

## 3. Decision Variables & Solution Encoding

Defined in `js/optimization/encoding.js`:

```json
{
  "lines": [
    { "id": 0, "stations": [0, 3, 2, 5], "circular": false, "trainKeys": ["live_1"] }
  ],
  "carriageAssignments": { "live_1": 1 },
  "hubStations": [2]
}
```

- **Line topology:** Active line slots $l \in \{0, \dots, L_{\max}-1\}$, ordered station sequences $S_l$ without repeats, open vs. circular flag (`circular`).
- **Fleet assignment:** Mapping each owned train key (active or inventory) to at most one line.
- **Upgrades:** Non-negative carriage counts per compatible train and permanent Interchange Hub station IDs.

---

## 4. Constraints

### Hard Constraints (Enforced structurally & validated in `validatePlan`)
1. Active lines $\le$ `inventory.lineSlots` ($\le 7$).
2. No branching or duplicate station IDs within a single line; minimum 2 stations (3 for circular loops).
3. Each train is assigned to at most one line; total assigned trains and carriages never exceed owned inventory; Shinkansen trains cannot carry extra carriages; carriages $\le 2$ per train; already-committed hubs/carriages are preserved in live edits.
4. Train onboard load never exceeds `trainCapacity(train)`.
5. Stations cannot spawn inside river/mountain polygons or closer than `obstacleClearance = 42`.
6. **Terminal Operational Constraint:** If any station's waiting queue stays above capacity (`20`, or `40` for a Hub) until `crowdTimer >= graceSeconds` (`20s` Easy, `15s` Normal, `11s` Hard), that competitor fails.

### Soft Constraints & Penalties
- **Infrastructure Cost (`env.edgeGeometry`):** Canonical per-edge cost using the minimum-crossing octilinear polyline: `1` per distinct river crossing, `2` per distinct mountain crossing. Shared physical corridors across multiple coloured lines are charged once.
- **Late Passengers:** A passenger missing `deadline` becomes late once, incurring `latePenalty = 5` and awarding `0` positive delivery points upon eventual arrival.
- **Predictive Soft Penalties (Optimizer only):** Waiting-time accumulation, unreachable waiting passengers, unconnected stations, peak station congestion ratio, crowding timer ratio, and network modification count (`planModificationCount`).

---

## 5. Objective Functions

### Gameplay Score (`Simulation.score`, visible to player)
$$\text{Score} = \text{round}\!\left(\sum_{p \in \text{OnTime}} \text{round}\!\left(10 + 20 \cdot \frac{d_{\text{direct}}(p)}{500}\right) - 5 \cdot N_{\text{missed}} - 15 \cdot C_{\text{infra}}\right)$$

### Optimizer Candidate Cost (`createEvaluator`, minimization)
Evaluated by running an isolated `Simulation.fromSnapshot` clone forward for `horizon = 45s` (`dt = 0.4s`) under common-random-number demand scenarios:

$$\text{Cost} = P_{\text{fail}} + 6\,\Delta N_{\text{missed}} + 15\,C_{\text{infra}} + 0.06\,\Delta W + 6\,N_{\text{unreach}} + 70\,N_{\text{unconn}} + 60\,r_{\text{cong}}^2 + 260\,r_{\text{crowd}}^2 + 3\,M_{\text{edit}} - \Delta R_{\text{onTime}} - 3\,\Delta N_{\text{lateDeliv}}$$

where $r_{\text{cong}} = \max_s (\text{waiting}_s / \text{cap}_s)$, $r_{\text{crowd}} = \max_s (\text{crowdTimer}_s / \text{grace})$, and $P_{\text{fail}} = 6000 + 40 \cdot (t_{\text{end}} - t_{\text{fail}})$ if terminal failure occurs during the horizon.

---

## 6. Simulated Annealing Design (`js/optimization/simulatedAnnealing.js`)

- **Warm Start:** Live AI starts from its current valid network (or a nearest-neighbour initial line via `buildInitialNetworkPlan` at 2 stations).
- **Temperature Calibration:** `T0` is calibrated dynamically from `10` sampled valid neighbour moves using $T_0 = -\text{median}(\Delta^+)/\ln(p_0)$ with default target acceptance $p_0 = 0.45$.
- **Cooling Schedule:** Geometric cooling $T_{k+1} = \max(T_{\min}, \alpha T_k)$, with $\alpha$ derived to reach `0.003 * T0` at the end of the evaluation budget (`100` evaluations live, configurable in Optimization Lab).
- **Metropolis Acceptance:** Accept $\Delta \le 0$; otherwise accept with probability $\exp(-\Delta / T)$. Returns `bestPlan` seen across the entire run.
- **18 Neighbourhood Operators (`js/optimization/neighborhood.js`):** `insertStation`, `removeStation`, `swapStations`, `reverseSegment`, `moveStation`, `createLine`, `deleteLine`, `extendLine`, `closeLoop`, `openLoop`, `createInterchange`, `reassignTrain`, `assignTrain`, `removeTrain`, `allocateCarriage`, `allocateHub`, `splitLine`, `mergeLines`.
- **Reward Selection (`runRewardJob`):** For each usable offered card at a milestone, applies the card to an isolated snapshot clone and runs a `40`-evaluation SA rollout, selecting the card yielding the lowest predicted cost.
- **Execution:** Runs off the main UI thread in a module Web Worker (`js/optimization/optimizationWorker.js`), re-validating candidate plans against live state before committing via the safe-editing API.

---

## 7. Search-Space Analysis (Simplified Exact Subproblem)

Consider the simplified subproblem of designing a **single open bidirectional railway line** that visits all $n \ge 2$ existing stations exactly once, with 1 train assigned:
- Each ordering of the $n$ stations gives $n!$ permutations.
- Because an open bidirectional line operates identically forward and backward, reversing the sequence $[s_1, \dots, s_n]$ represents the same undirected route, yielding exactly:
  $$|\Omega_{\text{open}}(n)| = \frac{n!}{2}$$
  (For $n = 10$, $10!/2 = 1,814,400$; for $n = 14$, $14!/2 = 43,589,145,600$; see `python/search_space.py`.)
- For a single **circular** loop visiting all $n \ge 3$ stations, rotational and reflectional symmetry gives $(n-1)!/2$.

In the full game, allowing up to $L$ simultaneous lines of variable subsets of stations (with shared interchanges), open/circular toggles, heterogeneous train assignments across lines, carriages, and permanent hub placements expands the combinatorial space enormously beyond $n!/2$, justifying metaheuristic search (Simulated Annealing) over exhaustive enumeration.

---

## 8. Experimental Methodology & Verification

- **Optimization Lab (`js/ui/optimizationLab.js`):** Compares Simulated Annealing against an independent Random Search baseline (`randomValidPlan`) using the exact same snapshot, demand scenarios, evaluator, and evaluation budget. Exports full per-run tables as CSV and JSON.
- **Automated Tests:** Implemented in `tests/test_core.mjs` and `tests/test_optimization.mjs` (12 automated test suites covering determinism, naming proximity, obstacle clearance, infrastructure crossings, BFS hop-optimal routing, passenger conservation invariants, safe editing, spacing, SA cooling/monotonic best-so-far/immutability, and headless AI execution).
- **Offline Analysis:** `python/verify_scoring.py`, `python/analyze_results.py`, and `python/search_space.py`.
