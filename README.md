# Rail of a Time

**Every connection counts.**

**Rail of a Time** is a browser-based metropolitan railway management and optimization game inspired by *Mini Metro*, built with HTML5, CSS3, Vanilla JavaScript (ES modules), and HTML5 Canvas. It runs 100% client-side and is directly compatible with GitHub Pages.

## Key Features

- **Unique Malaysian Stations & Destinations:** Procedurally named stations using regional suffix clusters (`Taman`, `Bukit`, `Bandar`, `Tasik`, etc. paired with clustered suffixes such as `Bintang`, `Jaya`, `Bahagia`). Each station has a distinct perceptual OKLab colour, and every passenger is a circle coloured to match their specific destination station.
- **Individual Passenger Deadlines:** Every passenger has a distance-based arrival deadline computed from straight-line distance at spawn time. On-time passengers display a shrinking radial clock countdown; expired passengers become hollow coloured rings (late) that still count towards milestones when delivered, but earn zero delivery points and incur a one-time missed-deadline penalty.
- **Directional Platforms & Shortest-Stop Pathfinding:** Waiting passengers sort into directional platform queues (`line:direction` or `?` when unreachable) and automatically route via Breadth-First Search / unweighted Dijkstra to minimize station-to-station hops.
- **Geographical Obstacles & Infrastructure Cost:** Seeded rivers and mountains use unified polygon geometry for rendering, station clearance, and active-network bridge/tunnel Infrastructure Cost accounting (shared physical corridors are charged once).
- **Distinct Rolling Stock:**
  - **Standard Train:** Relative speed `1.00×`, capacity `6`, accepts extra carriages.
  - **Carriage Train:** Relative speed `0.75×`, capacity `12`, accepts extra carriages.
  - **Shinkansen:** Relative speed `1.75×`, capacity `4`, rejects extra carriages.
  - **Additional Carriages:** `+6` capacity, `×0.90` speed multiplier per carriage (up to 2).
- **Human vs. Simulated Annealing AI:** Both competitors share the exact same world seed, obstacles, station spawns, passenger arrivals, starting inventory, and milestone offers, while managing completely independent railway networks.
- **Optimization Lab:** Dedicated experimental sandbox comparing **Simulated Annealing** against a genuine **Random Search** baseline on identical scenarios, complete with convergence curves, SA temperature/current-cost plots, before/after network renders, and CSV/JSON export.
- **Audio & Sound Effects:** Plays `audio/LobbyTheme.mp3` across all UI screens (Main Menu, Optimization Lab, Results) and `audio/SpaceCruise.mp3` during active Play Match gameplay, paired with Web Audio API procedural sound effects for station connections, train placements, hub upgrades, deliveries, milestones, and warnings (with volume and mute controls in Settings and the HUD).
- **SDG 11 Alignment:** Highlights Sustainable Cities and Communities (SDG 11.2) trade-offs in urban transit connectivity, congestion, and resource allocation.

## Controls

### Desktop
- **Build / Extend Line:** Left-drag from a station to another station. Drag back to the previous station to shorten; drag to the opposite end of an open line (`>= 3` stations) to close a circular loop.
- **Insert Station:** Drag a railway segment over a station.
- **Place Train / Carriage / Hub:** Drag a resource from the bottom hotbar onto a railway line, train, or station (or click to arm, then click target).
- **Remove Train:** Drag a train back down onto the hotbar (or click train → *Return to Depot*). It unloads safely at the next station before returning to inventory.
- **Inspect / Reorder:** Click any station or train to inspect, reorder stops (`←`/`→`), close/open loops, or upgrade hubs.
- **Camera:** Drag empty space to pan; scroll wheel to zoom; `F` to auto-fit.
- **Shortcuts:** `Space` Pause/Resume · `1–7` Select line colour · `Tab` Inspect AI · `Esc` Cancel.

### Mobile & Touch
- Full Pointer Events support (`touch-action: none` on the map canvas).
- Two-finger pinch to zoom, one-finger drag on empty space to pan.
- Tap-to-select & tap-to-connect: tap any station → press **Connect From Here** → tap destination station; or tap any hotbar item and tap its target.

## Project Structure

```text
RailofaTime/
├── index.html
├── package.json
├── run_local_server.py
├── README.md
├── PROJECT_REPORT.md
├── DEVELOPMENT_LOG.md
├── css/
│   └── main.css
├── audio/
│   ├── LobbyTheme.mp3
│   └── SpaceCruise.mp3
├── js/
│   ├── config.js
│   ├── main.js
│   ├── audio/
│   │   └── audioManager.js
│   ├── core/
│   │   ├── color.js
│   │   ├── competition.js
│   │   ├── geometry.js
│   │   ├── random.js
│   │   ├── routing.js
│   │   ├── simulation.js
│   │   └── world.js
│   ├── optimization/
│   │   ├── aiController.js
│   │   ├── encoding.js
│   │   ├── evaluator.js
│   │   ├── neighborhood.js
│   │   ├── optimizationWorker.js
│   │   ├── randomSearch.js
│   │   └── simulatedAnnealing.js
│   ├── rendering/
│   │   ├── camera.js
│   │   ├── renderer.js
│   │   └── theme.js
│   └── ui/
│       ├── inputHandler.js
│       ├── modals.js
│       ├── optimizationLab.js
│       ├── results.js
│       └── rewardCards.js
├── python/
│   ├── analyze_results.py
│   ├── search_space.py
│   └── verify_scoring.py
└── tests/
    ├── test_core.mjs
    └── test_optimization.mjs
```

## Running Locally

### Option 1 — Static Server via Python (Recommended for PyCharm)
```bash
python run_local_server.py
```
Or directly:
```bash
python -m http.server 8000
```
Open `http://127.0.0.1:8000/index.html` in a modern browser. *(Python is used strictly as a local static file server and offline analysis tool; the game has zero server-side dependencies.)*

### Option 2 — PyCharm Built-in Preview / Run Configuration
Right-click `index.html` → **Open in Browser**, or run `run_local_server.py` from PyCharm.

## Running Tests & Python Tools

```bash
# Node.js unit & invariant tests (Node 18+ / 22)
node --test tests/test_core.mjs tests/test_optimization.mjs

# Python scoring verification, search-space combinatorics, and Lab export analysis
python python/verify_scoring.py
python python/search_space.py
python python/analyze_results.py path/to/roat-lab-export.csv
```

## Deploying to GitHub Pages

1. Push the repository to GitHub (ensuring `.idea/` and `.venv/` remain gitignored).
2. Open **Settings → Pages** in the GitHub repository.
3. Under **Build and deployment**, choose **Deploy from a branch**, select your main branch and `/ (root)`, and save.
4. All script and stylesheet paths are relative (`css/main.css`, `js/main.js`), so the site works cleanly at `https://<username>.github.io/<repo>/`.

## Known Limitations

- The AI's Simulated Annealing optimizer runs predictive rollouts over a finite horizon (`45s`) using estimated arrival rates rather than full long-horizon lookahead, so sudden distant city expansions can still create local bottlenecks.
- Headless "Finish AI Simulation" in the post-failure modal is capped at `+600` simulation seconds (or `5000 ms` wall-clock time) to prevent browser hangs on Easy seeds; if the AI still survives, its status is clearly reported as *Survived past limit*.
