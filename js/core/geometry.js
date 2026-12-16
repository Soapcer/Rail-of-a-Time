/**
 * Geometry helpers shared by world generation, the simulation, the optimizer
 * and the renderer. Obstacles are polygons; railway connections are
 * octilinear polylines. The SAME polylines are used for train movement,
 * rendering and Infrastructure Cost, so collision and visuals always agree.
 */

export function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function polygonBounds(poly) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

export function polygonArea(poly) {
  let area = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    area += (poly[j].x + poly[i].x) * (poly[j].y - poly[i].y);
  }
  return Math.abs(area) / 2;
}

/** Ray-casting point-in-polygon test. */
export function pointInPolygon(x, y, poly, bounds) {
  if (bounds && (x < bounds.minX || x > bounds.maxX || y < bounds.minY || y > bounds.maxY)) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y, xj = poly[j].x, yj = poly[j].y;
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Distance from a point to a segment. */
export function pointSegmentDistance(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = clamp(t, 0, 1);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function distanceToPolygonBoundary(x, y, poly) {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const d = pointSegmentDistance(x, y, poly[j].x, poly[j].y, poly[i].x, poly[i].y);
    if (d < best) best = d;
  }
  return best;
}

/** Parameter t on segment p->q where it intersects segment a->b, or -1. */
export function segmentIntersectionT(px, py, qx, qy, ax, ay, bx, by) {
  const rx = qx - px, ry = qy - py, sx = bx - ax, sy = by - ay;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-12) return -1;
  const t = ((ax - px) * sy - (ay - py) * sx) / denom;
  const u = ((ax - px) * ry - (ay - py) * rx) / denom;
  if (t < 0 || t > 1 || u < 0 || u > 1) return -1;
  return t;
}

/** Builds cumulative lengths for a polyline. */
export function polylineMetrics(points) {
  const cumulative = [0];
  for (let i = 1; i < points.length; i++) {
    cumulative.push(cumulative[i - 1] + dist(points[i - 1], points[i]));
  }
  return { cumulative, length: cumulative[cumulative.length - 1] };
}

/** Position and heading at distance d along a polyline. */
export function pointAlong(points, cumulative, d) {
  const total = cumulative[cumulative.length - 1];
  const target = clamp(d, 0, total);
  let i = 1;
  while (i < points.length - 1 && cumulative[i] < target) i++;
  const segLen = cumulative[i] - cumulative[i - 1];
  const t = segLen > 0 ? (target - cumulative[i - 1]) / segLen : 0;
  const a = points[i - 1], b = points[i];
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, angle: Math.atan2(b.y - a.y, b.x - a.x) };
}

/** Closest point on a polyline to p: returns { distance, along }. */
export function closestOnPolyline(points, cumulative, p) {
  let best = { distance: Infinity, along: 0 };
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2 : 0;
    t = clamp(t, 0, 1);
    const x = a.x + t * dx, y = a.y + t * dy;
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < best.distance) best = { distance: d, along: cumulative[i - 1] + t * Math.sqrt(len2) };
  }
  return best;
}

/**
 * The two octilinear (0/45/90 degree) routes between a and b with a single bend.
 * Returns one route when a straight octilinear line already connects them.
 */
export function octilinearVariants(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const adx = Math.abs(dx), ady = Math.abs(dy);
  const sx = Math.sign(dx), sy = Math.sign(dy);
  if (adx < 1 || ady < 1 || Math.abs(adx - ady) < 1) return [[{ x: a.x, y: a.y }, { x: b.x, y: b.y }]];
  const diag = Math.min(adx, ady);
  const diagonalFirst = { x: a.x + sx * diag, y: a.y + sy * diag };
  const straightFirst = adx > ady
    ? { x: a.x + sx * (adx - ady), y: a.y }
    : { x: a.x, y: a.y + sy * (ady - adx) };
  return [
    [{ x: a.x, y: a.y }, straightFirst, { x: b.x, y: b.y }],
    [{ x: a.x, y: a.y }, diagonalFirst, { x: b.x, y: b.y }],
  ];
}

/**
 * Counts how many separate times a polyline passes through a polygon.
 * The polyline is split at every boundary intersection; each maximal run of
 * consecutive inside intervals counts as ONE crossing, so entering and leaving
 * an obstacle is a single crossing. Runs separated by an outside gap shorter
 * than `mergeGap` are merged (grazing a boundary does not create extra bridges).
 * Returns { count, runs: [[startAlong, endAlong], ...] }.
 */
export function crossingRuns(points, cumulative, obstacle, mergeGap = 0) {
  const { polygon, bounds } = obstacle;
  // Quick reject on bounding boxes.
  const pb = polygonBounds(points);
  if (pb.maxX < bounds.minX || pb.minX > bounds.maxX || pb.maxY < bounds.minY || pb.minY > bounds.maxY) {
    return { count: 0, runs: [] };
  }
  const cuts = [0, cumulative[cumulative.length - 1]];
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1], q = points[i];
    const segLen = cumulative[i] - cumulative[i - 1];
    for (let k = 0, j = polygon.length - 1; k < polygon.length; j = k++) {
      const t = segmentIntersectionT(p.x, p.y, q.x, q.y, polygon[j].x, polygon[j].y, polygon[k].x, polygon[k].y);
      if (t >= 0) cuts.push(cumulative[i - 1] + t * segLen);
    }
  }
  cuts.sort((x, y) => x - y);
  const runs = [];
  for (let i = 1; i < cuts.length; i++) {
    const s = cuts[i - 1], e = cuts[i];
    if (e - s < 1e-6) continue;
    const mid = pointAlong(points, cumulative, (s + e) / 2);
    if (pointInPolygon(mid.x, mid.y, polygon, bounds)) {
      const last = runs[runs.length - 1];
      if (last && s - last[1] <= Math.max(mergeGap, 1e-6)) last[1] = e;
      else runs.push([s, e]);
    }
  }
  return { count: runs.length, runs };
}

/**
 * Offsets a polyline sideways by `offset` (positive = left of travel direction),
 * using mitred joins. Used only for drawing parallel lines on shared track.
 */
export function offsetPolyline(points, offset) {
  if (offset === 0 || points.length < 2) return points;
  const normals = [];
  for (let i = 1; i < points.length; i++) {
    const dx = points[i].x - points[i - 1].x, dy = points[i].y - points[i - 1].y;
    const len = Math.hypot(dx, dy) || 1;
    normals.push({ x: -dy / len, y: dx / len });
  }
  const out = [];
  for (let i = 0; i < points.length; i++) {
    let nx, ny;
    if (i === 0) ({ x: nx, y: ny } = normals[0]);
    else if (i === points.length - 1) ({ x: nx, y: ny } = normals[normals.length - 1]);
    else {
      const a = normals[i - 1], b = normals[i];
      nx = a.x + b.x; ny = a.y + b.y;
      const len = Math.hypot(nx, ny) || 1;
      nx /= len; ny /= len;
      const cos = nx * a.x + ny * a.y;
      const scale = 1 / Math.max(0.5, cos);
      nx *= scale; ny *= scale;
    }
    out.push({ x: points[i].x + nx * offset, y: points[i].y + ny * offset });
  }
  return out;
}

/** Catmull-Rom interpolation of a control point list into a dense smooth curve. */
export function catmullRom(controls, samplesPerSpan) {
  const out = [];
  for (let i = 0; i < controls.length - 1; i++) {
    const p0 = controls[Math.max(0, i - 1)], p1 = controls[i];
    const p2 = controls[i + 1], p3 = controls[Math.min(controls.length - 1, i + 2)];
    for (let s = 0; s < samplesPerSpan; s++) {
      const t = s / samplesPerSpan, t2 = t * t, t3 = t2 * t;
      out.push({
        x: 0.5 * (2 * p1.x + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
        y: 0.5 * (2 * p1.y + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
      });
    }
  }
  out.push({ ...controls[controls.length - 1] });
  return out;
}
