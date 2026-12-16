import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../js/config.js';
import { World, Environment } from '../js/core/world.js';
import { Simulation } from '../js/core/simulation.js';
import { Router } from '../js/core/routing.js';
import { pointInPolygon, distanceToPolygonBoundary, crossingRuns, polylineMetrics } from '../js/core/geometry.js';

function makeStaticWorld(stationCoords, obstacles = [], difficultyKey = 'normal') {
  const terrain = { obstacles, coverage: 0 };
  const env = new Environment({ seed: 'test', difficultyKey, config: CONFIG, terrain });
  const stations = stationCoords.map((p, id) => ({
    id,
    name: `Station ${id}`,
    prefix: 'Taman',
    suffix: `S${id}`,
    x: p.x,
    y: p.y,
    color: `#${((id + 1) * 123456).toString(16).padStart(6, '0').slice(0, 6)}`,
    spawnTime: 0,
    popularity: 1,
  }));
  return { env, events: { stations, passengers: [] } };
}

test('Deterministic generation: same seed produces identical world and events', () => {
  const w1 = new World('KL-2026', 'normal');
  const w2 = new World('KL-2026', 'normal');
  w1.advanceTo(300);
  w2.advanceTo(300);
  assert.deepEqual(w1.terrain, w2.terrain);
  assert.deepEqual(w1.stations, w2.stations);
  assert.deepEqual(w1.passengers, w2.passengers);
  for (let m = 0; m < 6; m++) {
    assert.deepEqual(w1.rewardOffer(m), w2.rewardOffer(m));
  }
  const w3 = new World('KL-2027', 'normal');
  w3.advanceTo(100);
  assert.notDeepEqual(w1.stations.slice(0, 4), w3.stations.slice(0, 4));
});

test('Station generation: unique names, suffix proximity, obstacle clearance, separation', () => {
  const w = new World('penang-123', 'hard');
  w.advanceTo(1200);
  assert.ok(w.stations.length >= 25);

  const names = new Set();
  const suffixGroups = new Map();
  for (const s of w.stations) {
    assert.ok(!names.has(s.name), `Duplicate station name: ${s.name}`);
    names.add(s.name);
    if (!suffixGroups.has(s.suffix)) suffixGroups.set(s.suffix, []);
    suffixGroups.get(s.suffix).push(s);

    // Must be outside all obstacles with clearance
    for (const o of w.terrain.obstacles) {
      assert.ok(!pointInPolygon(s.x, s.y, o.polygon, o.bounds), `Station ${s.id} inside obstacle`);
      assert.ok(
        distanceToPolygonBoundary(s.x, s.y, o.polygon) >= CONFIG.stations.obstacleClearance - 1e-6,
        `Station ${s.id} too close to obstacle`,
      );
    }
  }

  // Pairwise minimum separation
  for (let i = 0; i < w.stations.length; i++) {
    for (let j = i + 1; j < w.stations.length; j++) {
      const d = Math.hypot(w.stations[i].x - w.stations[j].x, w.stations[i].y - w.stations[j].y);
      assert.ok(d >= CONFIG.stations.minSeparation - 1e-6, `Stations ${i} & ${j} overlap (${d})`);
    }
  }

  // Suffix cluster proximity: stations sharing a suffix are near their anchor
  for (const [suffix, group] of suffixGroups.entries()) {
    const anchor = group[0];
    for (const member of group) {
      const d = Math.hypot(member.x - anchor.x, member.y - anchor.y);
      assert.ok(d <= CONFIG.naming.clusterRadius, `Suffix ${suffix} spread too far (${d})`);
    }
  }
});

test('Infrastructure crossing: river, mountain, multiple obstacles, boundary merging, shared tracks', () => {
  const river = {
    id: 0,
    type: 'river',
    polygon: [{ x: 480, y: 0 }, { x: 520, y: 0 }, { x: 520, y: 1000 }, { x: 480, y: 1000 }],
    bounds: { minX: 480, minY: 0, maxX: 520, maxY: 1000 },
  };
  const mountain = {
    id: 1,
    type: 'mountain',
    polygon: [{ x: 700, y: 400 }, { x: 850, y: 400 }, { x: 850, y: 600 }, { x: 700, y: 600 }],
    bounds: { minX: 700, minY: 400, maxX: 850, maxY: 600 },
  };

  // Single crossing check
  const pts = [{ x: 300, y: 500 }, { x: 950, y: 500 }];
  const m = polylineMetrics(pts);
  assert.equal(crossingRuns(pts, m.cumulative, river, 8).count, 1);
  assert.equal(crossingRuns(pts, m.cumulative, mountain, 8).count, 1);

  const { env, events } = makeStaticWorld(
    [{ x: 300, y: 500 }, { x: 600, y: 500 }, { x: 950, y: 500 }],
    [river, mountain],
  );
  const sim = new Simulation(env, events);
  sim.step(0.01);

  // Line 0 crosses river (cost 1) and mountain (cost 2) -> total 3
  sim.createLine([0, 1, 2], false, 0);
  assert.equal(sim.infrastructure.cost, 3);
  assert.equal(sim.infrastructure.river, 1);
  assert.equal(sim.infrastructure.mountain, 1);

  // Line 1 shares physical segment 0-1 (across river): shared crossing is charged ONCE
  sim.createLine([0, 1], false, 1);
  assert.equal(sim.infrastructure.cost, 3);

  // Removing line 0 leaves only line 1 across river -> cost drops to 1
  sim.deleteLine(0);
  assert.equal(sim.infrastructure.cost, 1);

  // Removing line 1 -> cost drops to 0
  sim.deleteLine(1);
  assert.equal(sim.infrastructure.cost, 0);
});

test('Routing: fewest station hops wins even against faster/shorter-distance alternative', () => {
  // 0 -> 1 -> 2 -> 3 (3 hops on line 0) vs 0 -> 4 -> 3 (2 hops on line 1)
  const services = [
    { id: 0, stations: [0, 1, 2, 3], circular: false, dirs: [1, -1] },
    { id: 1, stations: [0, 4, 3], circular: false, dirs: [1, -1] },
  ];
  const router = new Router(services, 5);
  const route = router.routeFromStation(0, 3);
  assert.equal(route.hops, 2);
  assert.equal(route.line, 1);

  // If line 1 is removed from service, falls back to line 0 (3 hops)
  const router2 = new Router([services[0]], 5);
  const route2 = router2.routeFromStation(0, 3);
  assert.equal(route2.hops, 3);
  assert.equal(route2.line, 0);

  // Circular route directionality: 0 -> 1 -> 2 -> 3 (dir +1 only), going from 0 to 3 is 3 hops, 3 to 0 is 1 hop
  const loopRouter = new Router([{ id: 0, stations: [0, 1, 2, 3], circular: true, dirs: [1] }], 4);
  assert.equal(loopRouter.routeFromStation(0, 3).hops, 3);
  assert.equal(loopRouter.routeFromStation(3, 0).hops, 1);
  assert.equal(loopRouter.routeFromStation(3, 0).dir, 1);
});

test('Passengers: deadlines, late state, transfers, conservation, route recalculation', () => {
  const { env, events } = makeStaticWorld([
    { x: 300, y: 500 },
    { x: 500, y: 500 },
    { x: 700, y: 500 },
    { x: 900, y: 500 },
  ]);
  // One passenger from 0 to 3 with short deadline, one with long deadline
  events.passengers.push(
    { id: 0, time: 0.1, origin: 0, destination: 3, distance: 600, deadline: 2.0 },
    { id: 1, time: 0.2, origin: 0, destination: 3, distance: 600, deadline: 120.0 },
  );
  const sim = new Simulation(env, events, { rewardsEnabled: false });
  sim.step(1.0);
  assert.equal(sim.stats.generated, 2);
  // Unreachable before lines are built
  assert.equal(sim.stations[0].waiting[0].legLine, -1);

  // Build two lines requiring a transfer at station 1: [0, 1] and [1, 2, 3]
  sim.createLine([0, 1], false, 0);
  sim.createLine([1, 2, 3], false, 1);
  sim.placeTrain('standard', 0);
  sim.placeTrain('standard', 1);

  const deadlineBefore = sim.passengers.get(0).deadline;
  sim.step(0.1);
  assert.equal(sim.passengers.get(0).deadline, deadlineBefore);
  assert.equal(sim.stations[0].waiting[0].legLine, 0);

  // Step past passenger 0's deadline while travelling
  for (let i = 0; i < 600; i++) sim.step(0.1);

  assert.equal(sim.stats.missed, 1); // Passenger 0 became late exactly once
  assert.equal(sim.stats.delivered, 2);
  assert.equal(sim.stats.onTime, 1);
  assert.equal(sim.stats.lateDelivered, 1);
  assert.ok(sim.stats.transfers >= 2);
  assert.deepEqual(sim.checkInvariants(), []);
});

test('Trains: capacity, carriages, spacing, safe live editing & train removal preserve passengers', () => {
  const { env, events } = makeStaticWorld([
    { x: 200, y: 500 },
    { x: 600, y: 500 },
    { x: 1000, y: 500 },
    { x: 1400, y: 500 },
  ]);
  for (let i = 0; i < 18; i++) {
    events.passengers.push({ id: i, time: 0.1, origin: 0, destination: 3, distance: 1200, deadline: 500 });
  }
  const sim = new Simulation(env, events, { failureEnabled: false, rewardsEnabled: false });
  sim.inventory.carriages = 2;
  sim.inventory.trains.shinkansen = 1;
  sim.step(0.5);

  sim.createLine([0, 1, 2, 3], false, 0);
  const resStd = sim.placeTrain('standard', 0, 0, 10, 1);
  const resShink = sim.placeTrain('shinkansen', 0, 2, 10, -1);
  assert.ok(resStd.ok && resShink.ok);

  // Carriage compatible with standard, incompatible with shinkansen
  assert.equal(sim.addCarriage(resShink.trainId).ok, false);
  const baseSpeed = sim.trainSpeed(sim.trains[0]);
  assert.equal(sim.addCarriage(resStd.trainId).ok, true);
  assert.equal(sim.trainCapacity(sim.trains[0]), CONFIG.trains.types.standard.capacity + CONFIG.trains.carriageCapacity);
  assert.ok(sim.trainSpeed(sim.trains[0]) < baseSpeed);

  // Step until trains pick up passengers
  for (let i = 0; i < 120; i++) {
    sim.step(0.1);
    assert.deepEqual(sim.checkInvariants(), []);
  }

  // Live line edit: remove station 2 while trains are moving
  assert.equal(sim.setLineStations(0, [0, 1, 3], false).ok, true);
  assert.deepEqual(sim.checkInvariants(), []);

  // Remove a train while it may carry passengers
  sim.removeTrain(resStd.trainId);
  for (let i = 0; i < 2000; i++) {
    sim.step(0.1);
    assert.deepEqual(sim.checkInvariants(), []);
  }
  assert.equal(sim.stats.delivered, 18);
  // Returned train + carriage restored to inventory
  assert.equal(sim.inventory.trains.standard, CONFIG.resources.initialTrains.standard);
  assert.equal(sim.inventory.carriages, 2);
});

test('Automatic train spacing slows close followers on shared line', () => {
  const { env, events } = makeStaticWorld([
    { x: 200, y: 500 },
    { x: 600, y: 500 },
    { x: 1000, y: 500 },
    { x: 1400, y: 500 },
  ]);
  const sim = new Simulation(env, events, { failureEnabled: false, rewardsEnabled: false });
  sim.step(0.1);
  sim.createLine([0, 1, 2, 3], false, 0);
  // Place two identical trains right behind each other
  const t1 = sim.placeTrain('standard', 0, 0, 200, 1);
  const t2 = sim.placeTrain('standard', 0, 0, 150, 1);
  assert.ok(t1.ok && t2.ok);
  sim.step(0.1);
  const lead = sim.trains.find((t) => t.id === t1.trainId);
  const follow = sim.trains.find((t) => t.id === t2.trainId);
  assert.equal(lead.spacingFactor, 1);
  assert.ok(follow.spacingFactor < 1, `Follower should slow down, got ${follow.spacingFactor}`);
});

test('Resource limits, interchange hubs, overcrowding game over, and frame-rate independence', () => {
  const { env, events } = makeStaticWorld([{ x: 300, y: 500 }, { x: 600, y: 500 }]);
  for (let i = 0; i < 30; i++) {
    events.passengers.push({ id: i, time: 0.1, origin: 0, destination: 1, distance: 300, deadline: 500 });
  }

  // Frame-rate independence: 60 Hz vs 120 Hz on a connected line with a train
  const sim60 = new Simulation(env, events, { failureEnabled: false, rewardsEnabled: false });
  const sim120 = new Simulation(env, events, { failureEnabled: false, rewardsEnabled: false });
  for (const s of [sim60, sim120]) {
    s.step(0.2);
    s.createLine([0, 1], false, 0);
    s.placeTrain('standard', 0, 0, 50, 1);
  }
  for (let i = 0; i < 60 * 30; i++) sim60.step(1 / 60);
  for (let i = 0; i < 120 * 30; i++) sim120.step(1 / 120);
  assert.equal(sim60.stats.delivered, sim120.stats.delivered);
  assert.equal(sim60.score, sim120.score);

  // Overcrowding failure when unserved
  const simFail = new Simulation(env, events, { failureEnabled: true });
  simFail.inventory.hubs = 1;
  simFail.step(0.2);
  // Hub doubles capacity to 40, preventing failure for 30 passengers
  assert.equal(simFail.placeHub(0).ok, true);
  assert.equal(simFail.placeHub(0).ok, false);
  for (let i = 0; i < 200; i++) simFail.step(0.1);
  assert.equal(simFail.failed, false);

  // Without hub: capacity 20 exceeded -> fails after grace period
  const simFail2 = new Simulation(env, events, { failureEnabled: true });
  for (let i = 0; i < 250; i++) simFail2.step(0.1);
  assert.equal(simFail2.failed, true);
  assert.equal(simFail2.failure.stationId, 0);
  assert.equal(simFail2.failure.reason, 'overcrowding');
});

test('Resource limits: line slot cap and return on deletion', () => {
  const { env, events } = makeStaticWorld([
    { x: 200, y: 200 }, { x: 400, y: 200 }, { x: 600, y: 200 }, { x: 800, y: 200 }, { x: 1000, y: 200 },
  ]);
  const sim = new Simulation(env, events);
  sim.step(0.1);
  const slots = CONFIG.resources.initialLineSlots;
  for (let i = 0; i < slots; i++) {
    assert.equal(sim.createLine([i, i + 1]).ok, true);
  }
  assert.equal(sim.createLine([0, 2]).ok, false); // reached initialLineSlots cap
  sim.deleteLine(0);
  assert.equal(sim.createLine([0, 2]).ok, true); // slot returned
});
