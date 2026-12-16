/**
 * Rail of a Time - central game configuration.
 *
 * Every balancing value used by the simulation, the world generator, the
 * optimizer and the renderer lives here. Values are provisional balancing
 * defaults that were tuned through headless AI playtests (see
 * DEVELOPMENT_LOG.md). Units:
 *   - distances: logical world units (independent of screen pixels)
 *   - time: simulation seconds
 *   - speed: world units per simulation second
 */

export const GAME_VERSION = '1.0.0';

export const CONFIG = {
  world: {
    /** Logical world size. The city grows outwards from the centre. */
    width: 3000,
    height: 1900,
    /** Stations never spawn closer than this to the world border. */
    edgeMargin: 90,
  },

  simulation: {
    /** Fixed simulation step for live gameplay (seconds). */
    fixedDt: 1 / 60,
    /** Largest real-time frame delta accepted per animation frame (prevents spiral of death). */
    maxFrameDelta: 0.25,
    /** Interval for recording score history samples (seconds). */
    historyInterval: 5,
  },

  stations: {
    /** Number of stations generated inside the opening interval. */
    initialCount: 2,
    /** Opening interval for the initial stations (seconds). */
    openingInterval: [0.6, 3.5],
    /** Minimum distance between two station centres. */
    minSeparation: 125,
    /** Required clearance between a station centre and an obstacle boundary. */
    obstacleClearance: 42,
    /** Upper bound on the number of stations in one city. */
    maxStations: 56,
    /** Base interval between station spawns after the opening (seconds, scaled by difficulty). */
    baseSpawnInterval: 24,
    /** Spawn interval multiplier = floor + (1 - floor) * exp(-k / decay)  (k = station index). */
    spawnIntervalFloor: 0.62,
    spawnIntervalDecay: 14,
    /** Random jitter applied to spawn intervals (uniform multiplier range). */
    spawnJitter: [0.8, 1.2],
    /** City growth radius r(n) = growthBase + growthPerSqrtStation * sqrt(n). */
    growthBase: 230,
    growthPerSqrtStation: 96,
    /** Ellipse aspect of the growth region (x radius multiplier, y radius multiplier). */
    growthAspect: [1.45, 0.92],
    /** Candidate positions sampled per new station (best candidate is chosen). */
    candidateSamples: 34,
    /** Preferred distance to the nearest existing station (urban clustering). */
    preferredNeighbourDistance: 185,
    preferredNeighbourSpread: 70,
    /** Station popularity range (affects how often a station is an origin or destination). */
    popularityRange: [0.65, 1.45],
    /** Waiting capacity of a normal station and of an Interchange Hub. */
    capacity: 20,
    hubCapacity: 40,
  },

  naming: {
    prefixes: ['Taman', 'Bukit', 'Tasik', 'Bandar', 'Kampung', 'Desa', 'Kota', 'Sungai', 'Puncak', 'Seri',
      'Pantai', 'Padang', 'Batu', 'Teluk', 'Alam', 'Lembah', 'Jalan', 'Pulau'],
    suffixes: ['Bahagia', 'Jaya', 'Bintang', 'Indah', 'Perdana', 'Sentosa', 'Damai', 'Murni', 'Harmoni',
      'Cempaka', 'Melati', 'Kenanga', 'Putra', 'Impian', 'Bestari', 'Aman', 'Ria', 'Saujana', 'Cemerlang',
      'Suria', 'Mutiara', 'Permai', 'Setia', 'Mewah', 'Tropika', 'Delima', 'Angkasa', 'Gemilang', 'Kasturi',
      'Seroja', 'Mawar', 'Teratai', 'Pelangi', 'Bayu', 'Wangsa', 'Utama', 'Mega', 'Nusa', 'Raya', 'Sejati'],
    /** Deterministic fallback qualifiers used when every base suffix is already anchored. */
    fallbackQualifiers: ['Baru', 'Utara', 'Selatan', 'Timur', 'Barat', 'Tengah', 'Hilir', 'Hulu'],
    /** Stations sharing a suffix must lie within this distance of the suffix anchor. */
    clusterRadius: 300,
    /** Probability of joining an existing nearby suffix cluster (when one is available). */
    joinClusterProbability: 0.62,
    /** Probability that a new suffix cluster starts with a bare suffix name ("Bintang"). */
    bareSuffixProbability: 0.22,
  },

  passengers: {
    /** City-wide arrival rate (passengers / s) = rateMultiplier * (baseRate + perStationRate * n) * timeFactor. */
    baseRate: 0.06,
    perStationRate: 0.042,
    /** Demand growth: timeFactor = 1 + demandGrowthPerMinute * minutes (scaled by difficulty). */
    demandGrowthPerMinute: 0.025,
    /** Upper bound on the time factor. */
    maxTimeFactor: 2.6,
    /** Destination weighting: weight = popularity * (distanceBias + (1 - distanceBias) * min(1, d / distanceBiasRange)). */
    distanceBias: 0.55,
    distanceBiasRange: 650,
  },

  deadlines: {
    /** Allowed time = (baseAllowance + distance / referenceSpeed * multiplier) * difficulty.deadlineFactor. */
    baseAllowance: 40,
    referenceSpeed: 52,
    multiplier: 3.1,
  },

  trains: {
    /** Speed of a Standard Train (world units / s). Other types use relative multipliers. */
    baseSpeed: 52,
    types: {
      standard: { name: 'Standard Train', relativeSpeed: 1.25, capacity: 6, acceptsCarriages: true },
      carriage: { name: 'Carriage Train', relativeSpeed: 0.75, capacity: 18, acceptsCarriages: true },
      shinkansen: { name: 'Shinkansen', relativeSpeed: 2.5, capacity: 6, acceptsCarriages: false },
    },
    /** Additional carriage upgrade. */
    carriageCapacity: 6,
    carriageSpeedMultiplier: 0.9,
    maxCarriagesPerTrain: 2,
    /** Lower bound for effective speed as a fraction of base speed (never zero). */
    minSpeedFraction: 0.25,
    /** Time to unload or board one passenger (seconds). */
    boardSeconds: 0.3,
    /** Minimum stop time at every station (seconds). */
    minDwell: 0.45,
    /** Maximum dwell time for boarding (unloading always completes). */
    maxDwell: 4.0,
    /** Acceleration ramp: distance over which a train reaches full speed after leaving a station. */
    rampDistance: 26,
    rampMinFactor: 0.35,
  },

  spacing: {
    /** A follower slows down when its gap is below this fraction of the ideal spacing. */
    gapThreshold: 0.72,
    /** Lowest speed factor the spacing controller may apply. */
    minFactor: 0.55,
  },

  overcrowding: {
    /** Early warning when waiting passengers exceed this fraction of capacity. */
    warningRatio: 0.8,
    /** Timer recovery speed (fraction of real time) while the station is back under capacity. */
    recoveryRate: 0.5,
  },

  resources: {
    /** Starting inventory (identical for human and computer). */
    initialLineSlots: 3,
    initialTrains: { standard: 4, carriage: 0, shinkansen: 0 },
    initialCarriages: 2,
    initialHubs: 1,
    /** Maximum number of line slots (equals the number of line colours). */
    maxLineSlots: 7,
  },

  lineColors: [
    { name: 'Vermilion', hex: '#e8492f' },
    { name: 'Royal Blue', hex: '#2563d9' },
    { name: 'Jade', hex: '#0f9d6b' },
    { name: 'Saffron', hex: '#f0a202' },
    { name: 'Violet', hex: '#7d3ccf' },
    { name: 'Magenta', hex: '#d6338a' },
    { name: 'Graphite', hex: '#4b5563' },
  ],

  milestones: {
    /** Passengers served (on time or late) required for each reward. */
    thresholds: [25, 50, 75, 100, 125, 150, 175, 200, 225, 250, 300, 400, 500, 600, 700, 850, 1000],
    /** After the listed thresholds: next = previous + extraStep + extraStepGrowth * k. */
    extraStep: 350,
    extraStepGrowth: 50,
  },

  rewards: {
    /** Relative probability of each reward card type being offered. */
    weights: { standard: 1.0, shinkansen: 0.8, carriageTrain: 0.85, carriage: 0.9, line: 0.95, hub: 0.75 },
    cardsPerMilestone: 3,
  },

  infrastructure: {
    /** Infrastructure Cost per crossing (soft constraint). */
    riverCost: 1,
    mountainCost: 2,
    /** Two inside-runs of the same obstacle closer than this are merged into one crossing. */
    mergeGap: 8,
  },

  scoring: {
    /** On-time reward = round(baseDelivery + distanceMultiplier * directDistance / referenceDistance). */
    baseDelivery: 10,
    distanceMultiplier: 20,
    referenceDistance: 500,
    /** Points subtracted once when a passenger misses their deadline. */
    latePenalty: 5,
    /** Points subtracted per unit of active Infrastructure Cost (active network, not cumulative). */
    infrastructureWeight: 15,
  },

  difficulties: {
    easy: {
      label: 'Easy',
      spawnIntervalFactor: 1.3,
      rateMultiplier: 0.8,
      demandGrowthFactor: 0.7,
      deadlineFactor: 1.25,
      graceSeconds: 20,
      terrain: { riverChance: 0.35, maxRivers: 1, mountainChance: 0.3, maxMountains: 1, sizeFactor: 0.85 },
    },
    normal: {
      label: 'Normal',
      spawnIntervalFactor: 1.0,
      rateMultiplier: 1.0,
      demandGrowthFactor: 1.0,
      deadlineFactor: 1.0,
      graceSeconds: 15,
      terrain: { riverChance: 0.62, maxRivers: 2, mountainChance: 0.55, maxMountains: 2, sizeFactor: 1.0 },
    },
    hard: {
      label: 'Hard',
      spawnIntervalFactor: 0.8,
      rateMultiplier: 1.15,
      demandGrowthFactor: 1.4,
      deadlineFactor: 0.85,
      graceSeconds: 11,
      terrain: { riverChance: 0.88, maxRivers: 3, mountainChance: 0.8, maxMountains: 3, sizeFactor: 1.12 },
    },
  },

  terrain: {
    /** Probability that each additional obstacle (after the first) appears: chance * decay^i. */
    additionalDecay: 0.75,
    riverHalfWidth: [20, 30],
    riverSamples: 90,
    mountainRadius: [130, 210],
    mountainVertices: 48,
    /** Obstacles cannot cover the city centre region (keeps the opening playable). */
    centreClearRadius: 210,
    /** Maximum fraction of the world area that obstacles may cover. */
    maxCoverage: 0.17,
  },

  optimizer: {
    /** Candidate evaluation (predictive simulation). */
    horizon: 45,
    predictionDt: 0.4,
    /** Number of common random demand scenarios used for every candidate in one cycle. */
    scenarios: 1,
    /** Cost weights (all in "score points" units). */
    weights: {
      onTimeReward: 1.0,
      lateDeliveryCredit: 3,
      newlyLate: 6,
      waitingPerPassengerSecond: 0.06,
      unreachablePassenger: 6,
      unconnectedStation: 70,
      congestion: 60,
      overcrowdTimer: 260,
      failure: 6000,
      infrastructure: 15,
      modification: 3,
      idleLineSlot: 0,
    },
    /** Simulated Annealing defaults for the live AI. */
    sa: {
      evaluationBudget: 100,
      initialAcceptance: 0.45,
      temperatureSamples: 10,
      minTemperatureRatio: 0.003,
      /** null = derive cooling so that T reaches the minimum at the end of the budget. */
      coolingRate: null,
    },
    /** Reward card evaluation uses a smaller SA budget per card. */
    rewardBudgetPerCard: 40,
    /** When the AI optimizes (simulation seconds). */
    periodicInterval: 18,
    crowdTriggerRatio: 0.78,
    minTriggerGap: 7,
    /** Optimization results are applied this many simulation seconds after the snapshot. */
    applyDelay: 2.0,
    /** Relative improvement required before a new plan replaces the live network. */
    minImprovement: 4,
    /** Neighbourhood operator weights. */
    moveWeights: {
      insertStation: 3.0, removeStation: 1.0, swapStations: 1.0, reverseSegment: 1.0, moveStation: 1.2,
      createLine: 1.0, deleteLine: 0.4, extendLine: 2.0, closeLoop: 0.5, openLoop: 0.4,
      createInterchange: 1.2, reassignTrain: 1.2, assignTrain: 1.8, removeTrain: 0.4,
      allocateCarriage: 1.0, allocateHub: 0.8, splitLine: 0.4, mergeLines: 0.4,
    },
  },

  lab: {
    defaultStations: 14,
    defaultBudget: 200,
    defaultHorizon: 50,
    defaultRuns: 3,
    defaultCoolingRate: 0.985,
    defaultInitialAcceptance: 0.45,
    /** Resources given to Lab scenarios. */
    resources: { lineSlots: 3, trains: { standard: 3, carriage: 1, shinkansen: 1 }, carriages: 1, hubs: 1 },
  },

  rendering: {
    stationRadius: 13,
    lineWidth: 8,
    passengerRadius: 4.2,
    trainLength: 30,
    trainWidth: 14,
    labelFontSize: 13,
    cameraPadding: 170,
    cameraLerp: 0.06,
    minZoom: 0.18,
    maxZoom: 3.2,
  },
};

/** Difficulty lookup with a safe fallback to Normal. */
export function getDifficulty(key) {
  return CONFIG.difficulties[key] || CONFIG.difficulties.normal;
}

/** Milestone threshold for a zero-based milestone index (deterministic, unbounded). */
export function milestoneThreshold(index) {
  const list = CONFIG.milestones.thresholds;
  if (index < list.length) return list[index];
  let value = list[list.length - 1];
  for (let k = 0; k <= index - list.length; k++) {
    value += CONFIG.milestones.extraStep + CONFIG.milestones.extraStepGrowth * k;
  }
  return value;
}

/** Maps reward card types to the train type they grant (if any). */
export const REWARD_TRAIN_TYPE = { standard: 'standard', shinkansen: 'shinkansen', carriageTrain: 'carriage' };

/** Human-readable reward card information, derived from the live configuration values. */
export function rewardCardInfo(type) {
  const t = CONFIG.trains;
  const trainStats = (key) => [
    `Speed ${t.types[key].relativeSpeed.toFixed(2)}×`,
    `Capacity ${t.types[key].capacity}`,
  ];
  switch (type) {
    case 'standard':
      return { name: 'Standard Train', description: 'A balanced train that suits any line.',
        stats: trainStats('standard'), pros: ['Balanced speed and capacity', 'Accepts extra carriages'], cons: [] };
    case 'shinkansen':
      return { name: 'Shinkansen', description: 'A high-speed set for long, fast corridors.',
        stats: trainStats('shinkansen'), pros: ['Fastest train'], cons: ['Smallest capacity', 'Cannot take carriages'] };
    case 'carriageTrain':
      return { name: 'Carriage Train', description: 'A long, slow train for crowded lines.',
        stats: trainStats('carriage'), pros: ['Double capacity', 'Accepts extra carriages'], cons: ['Slower than standard'] };
    case 'carriage':
      return { name: 'Additional Carriage', description: 'Attach to a Standard or Carriage Train.',
        stats: [`+${t.carriageCapacity} capacity`, `Speed ×${t.carriageSpeedMultiplier.toFixed(2)}`],
        pros: ['More seats on a busy line'], cons: ['The train becomes slower', `Max ${t.maxCarriagesPerTrain} per train`] };
    case 'line':
      return { name: 'New Railway Line', description: 'Unlock one more line colour.',
        stats: ['+1 line slot'], pros: ['Reach new districts', 'Create interchanges'], cons: ['Needs a train to operate'] };
    case 'hub':
      return { name: 'Interchange Hub', description: 'Permanently enlarge one station.',
        stats: [`Capacity ${CONFIG.stations.capacity} → ${CONFIG.stations.hubCapacity}`],
        pros: ['Relieves an overcrowded station'], cons: ['Placement is permanent'] };
    default:
      return { name: type, description: '', stats: [], pros: [], cons: [] };
  }
}
