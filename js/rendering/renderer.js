/**
 * HTML5 Canvas Renderer for Rail of a Time.
 *
 * Pure presentation layer: reads Simulation state and Camera without mutating
 * simulation rules. Uses the exact same edge polylines and obstacle crossing
 * runs as Infrastructure Cost calculations.
 */

import { CONFIG } from '../config.js';
import { pointAlong, offsetPolyline, octilinearVariants, polylineMetrics, crossingRuns } from '../core/geometry.js';
import { contrastInk } from '../core/color.js';
import { THEMES } from './theme.js';

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.theme = THEMES.light;
    this.dpr = 1;
    this.popups = []; // floating delivery score popups (cosmetic only)
    this.stationAnims = new Map(); // spawn pop-in timestamps
    this.lastDrainedSim = null;
  }

  setTheme(themeName) {
    this.theme = THEMES[themeName] || THEMES.light;
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    if (this.canvas.width !== Math.floor(w * this.dpr) || this.canvas.height !== Math.floor(h * this.dpr)) {
      this.canvas.width = Math.floor(w * this.dpr);
      this.canvas.height = Math.floor(h * this.dpr);
    }
    return { width: w, height: h };
  }

  consumeVisualEvents(sim, onEvent = null) {
    if (this.lastDrainedSim !== sim) {
      this.popups = [];
      this.stationAnims.clear();
      this.lastDrainedSim = sim;
    }
    while (sim.visualEvents.length > 0) {
      const ev = sim.visualEvents.shift();
      if (onEvent) onEvent(ev);
      if (ev.type === 'deliver') {
        this.popups.push({
          x: ev.x,
          y: ev.y - 14,
          text: ev.late ? 'Late' : `+${ev.points}`,
          color: ev.color,
          late: ev.late,
          created: performance.now(),
        });
      } else if (ev.type === 'station') {
        this.stationAnims.set(ev.station, performance.now());
      }
    }
    const now = performance.now();
    this.popups = this.popups.filter((p) => now - p.created < 1100);
  }

  render(sim, camera, interaction = {}) {
    const { width, height } = this.resize();
    camera.setViewport(width, height);
    this.consumeVisualEvents(sim, interaction.onVisualEvent || null);

    const ctx = this.ctx;
    const th = this.theme;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    // Background
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, width, height);

    // World transform
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(camera.zoom, camera.zoom);
    ctx.translate(-camera.x, -camera.y);

    this.drawGrid(ctx, camera, width, height);
    this.drawTerrain(ctx, sim.env.terrain);
    this.drawLines(ctx, sim, interaction);
    this.drawPreview(ctx, sim, interaction);
    this.drawTrains(ctx, sim, interaction);
    this.drawStations(ctx, sim, camera, interaction);
    this.drawPopups(ctx, camera);

    ctx.restore();
    ctx.restore();
  }

  drawGrid(ctx, camera, vw, vh) {
    const step = 200;
    const tl = camera.screenToWorld(0, 0);
    const br = camera.screenToWorld(vw, vh);
    const x0 = Math.floor(tl.x / step) * step;
    const y0 = Math.floor(tl.y / step) * step;
    ctx.strokeStyle = this.theme.grid;
    ctx.lineWidth = 1 / camera.zoom;
    ctx.beginPath();
    for (let x = x0; x <= br.x + step; x += step) {
      ctx.moveTo(x, tl.y);
      ctx.lineTo(x, br.y);
    }
    for (let y = y0; y <= br.y + step; y += step) {
      ctx.moveTo(tl.x, y);
      ctx.lineTo(br.x, y);
    }
    ctx.stroke();
  }

  drawTerrain(ctx, terrain) {
    const th = this.theme;
    // Rivers first
    for (const o of terrain.obstacles) {
      if (o.type !== 'river') continue;
      this.tracePoly(ctx, o.polygon);
      ctx.fillStyle = th.riverFill;
      ctx.fill();
      ctx.strokeStyle = th.riverBank;
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
    // Mountains with contour levels
    for (const o of terrain.obstacles) {
      if (o.type !== 'mountain') continue;
      this.tracePoly(ctx, o.polygon);
      ctx.fillStyle = th.mountainFills[0];
      ctx.fill();
      ctx.strokeStyle = th.mountainStroke;
      ctx.lineWidth = 2;
      ctx.stroke();
      if (o.contours) {
        for (let i = 0; i < o.contours.length; i++) {
          this.tracePoly(ctx, o.contours[i]);
          ctx.fillStyle = th.mountainFills[Math.min(i + 1, th.mountainFills.length - 1)];
          ctx.fill();
          ctx.strokeStyle = th.mountainStroke;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
      if (o.peak) {
        ctx.fillStyle = th.mountainStroke;
        ctx.beginPath();
        ctx.moveTo(o.peak.x, o.peak.y - 6);
        ctx.lineTo(o.peak.x + 5, o.peak.y + 4);
        ctx.lineTo(o.peak.x - 5, o.peak.y + 4);
        ctx.closePath();
        ctx.fill();
      }
    }
  }

  tracePoly(ctx, poly) {
    ctx.beginPath();
    for (let i = 0; i < poly.length; i++) {
      if (i === 0) ctx.moveTo(poly[i].x, poly[i].y);
      else ctx.lineTo(poly[i].x, poly[i].y);
    }
    ctx.closePath();
  }

  drawLines(ctx, sim, interaction) {
    const active = sim.activeLines();
    if (active.length === 0) return;

    // Count how many lines use each physical segment (canonical edge key) for parallel offsets
    const edgeLines = new Map();
    for (const line of active) {
      const m = line.stations.length;
      const segs = line.circular ? m : m - 1;
      for (let i = 0; i < segs; i++) {
        const g = sim.segmentGeometry(line, i);
        if (!edgeLines.has(g.edge.key)) edgeLines.set(g.edge.key, []);
        edgeLines.get(g.edge.key).push(line.id);
      }
    }

    const lw = CONFIG.rendering.lineWidth;
    const th = this.theme;
    const selectedLine = interaction.selectedLineId ?? -1;
    const dimOthers = selectedLine >= 0 && interaction.dimUnselected;

    for (const line of active) {
      const m = line.stations.length;
      const segs = line.circular ? m : m - 1;
      ctx.save();
      ctx.globalAlpha = dimOthers && line.id !== selectedLine ? 0.35 : 1.0;

      for (let i = 0; i < segs; i++) {
        const g = sim.segmentGeometry(line, i);
        const list = edgeLines.get(g.edge.key);
        const rank = list.indexOf(line.id);
        const offsetAmt = (rank - (list.length - 1) / 2) * (lw + 1.5);
        const oriented = g.flip ? g.edge.points.slice().reverse() : g.edge.points;
        const pts = offsetAmt !== 0 ? offsetPolyline(oriented, offsetAmt) : oriented;

        // Casing for bridge / tunnel crossings (drawn once per physical edge on rank 0)
        if (rank === 0 && g.edge.crossings.length > 0) {
          this.drawCrossingMarkers(ctx, g.edge, lw);
        }

        // Main coloured track
        ctx.strokeStyle = line.color;
        ctx.lineWidth = lw;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        for (let k = 0; k < pts.length; k++) {
          if (k === 0) ctx.moveTo(pts[k].x, pts[k].y);
          else ctx.lineTo(pts[k].x, pts[k].y);
        }
        ctx.stroke();

        // Subtle mountain tunnel dashed centreline over mountain runs
        for (const c of g.edge.crossings) {
          if (c.type !== 'mountain') continue;
          for (const [s, e] of c.runs) {
            const p0 = pointAlong(g.edge.points, g.edge.cumulative, s);
            const p1 = pointAlong(g.edge.points, g.edge.cumulative, e);
            ctx.save();
            ctx.strokeStyle = th.tunnelDash;
            ctx.lineWidth = 2;
            ctx.setLineDash([5, 5]);
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.stroke();
            ctx.restore();
          }
        }
      }

      // Open line terminal T-bars
      if (!line.circular) {
        this.drawTerminalCap(ctx, sim, line, 0, 1, lw);
        this.drawTerminalCap(ctx, sim, line, m - 1, -1, lw);
      }
      ctx.restore();
    }
  }

  drawCrossingMarkers(ctx, edge, lw) {
    const th = this.theme;
    for (const c of edge.crossings) {
      if (c.type !== 'river') continue;
      for (const [s, e] of c.runs) {
        const p0 = pointAlong(edge.points, edge.cumulative, s);
        const p1 = pointAlong(edge.points, edge.cumulative, e);
        ctx.save();
        ctx.strokeStyle = th.bridgeCasing;
        ctx.lineWidth = lw + 7;
        ctx.lineCap = 'butt';
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  drawTerminalCap(ctx, sim, line, idx, dir, lw) {
    const m = line.stations.length;
    const seg = dir === 1 ? idx : idx - 1;
    const g = sim.segmentGeometry(line, seg);
    const st = sim.stations[line.stations[idx]];
    const other = sim.stations[line.stations[idx + dir]];
    const pts = g.flip ? g.edge.points.slice().reverse() : g.edge.points;
    const refPt = dir === 1 ? pts[1] || other : pts[pts.length - 2] || other;
    const ang = Math.atan2(st.y - refPt.y, st.x - refPt.x);
    const distOut = CONFIG.rendering.stationRadius + 10;
    const cx = st.x + Math.cos(ang) * distOut;
    const cy = st.y + Math.sin(ang) * distOut;
    const nx = -Math.sin(ang) * (lw * 1.15);
    const ny = Math.cos(ang) * (lw * 1.15);

    ctx.strokeStyle = line.color;
    ctx.lineWidth = lw * 0.85;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(st.x, st.y);
    ctx.lineTo(cx, cy);
    ctx.moveTo(cx - nx, cy - ny);
    ctx.lineTo(cx + nx, cy + ny);
    ctx.stroke();
  }

  drawPreview(ctx, sim, interaction) {
    const pv = interaction.preview;
    if (!pv || !pv.fromStation) return;
    const from = sim.stations[pv.fromStation];
    const target = pv.toStation != null ? sim.stations[pv.toStation] : pv.cursorWorld;
    if (!from || !target) return;

    let points;
    let cost = 0;
    if (pv.toStation != null && pv.toStation !== pv.fromStation) {
      const geo = sim.env.edgeGeometry(from, target);
      points = geo.a === from.id ? geo.points : geo.points.slice().reverse();
      cost = geo.cost;
    } else {
      const variants = octilinearVariants(from, target);
      points = variants[0];
      const { cumulative } = polylineMetrics(points);
      for (const o of sim.env.terrain.obstacles) {
        const cr = crossingRuns(points, cumulative, o, sim.config.infrastructure.mergeGap);
        if (cr.count > 0) {
          cost += cr.count * (o.type === 'river' ? sim.config.infrastructure.riverCost : sim.config.infrastructure.mountainCost);
        }
      }
    }

    ctx.save();
    ctx.strokeStyle = pv.valid === false ? this.theme.previewInvalid : (pv.color || '#2563d9');
    ctx.lineWidth = CONFIG.rendering.lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalAlpha = 0.65;
    ctx.setLineDash([12, 8]);
    ctx.beginPath();
    for (let i = 0; i < points.length; i++) {
      if (i === 0) ctx.moveTo(points[i].x, points[i].y);
      else ctx.lineTo(points[i].x, points[i].y);
    }
    ctx.stroke();

    // Floating cost / invalid indicator near midpoint
    if (cost > 0 || pv.valid === false) {
      const mid = points[Math.floor(points.length / 2)];
      const label = pv.valid === false ? (pv.reason || 'Invalid') : `+${cost} Infra`;
      ctx.setLineDash([]);
      ctx.globalAlpha = 0.92;
      ctx.font = '600 12px Inter, system-ui, sans-serif';
      const tw = ctx.measureText(label).width + 14;
      ctx.fillStyle = pv.valid === false ? this.theme.dangerRed : '#1e293b';
      this.roundRect(ctx, mid.x - tw / 2, mid.y - 22, tw, 20, 6);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, mid.x, mid.y - 12);
    }
    ctx.restore();
  }

  drawTrains(ctx, sim, interaction) {
    const cfg = CONFIG.rendering;
    const th = this.theme;
    const now = performance.now();
    const boardDurMs = sim.config.trains.boardSeconds * 1000;

    for (const train of sim.trains) {
      if (train.returned) continue;
      const pose = sim.trainPose(train);
      const line = sim.lines[train.lineId];
      const color = line ? line.color : train.color;
      const cap = sim.trainCapacity(train);
      const isHovered = interaction.hoveredTrainId === train.id;

      ctx.save();
      ctx.translate(pose.x, pose.y);
      ctx.rotate(pose.angle);

      // Draw trailing extra carriages first (behind locomotive)
      const len = train.type === 'carriage' ? cfg.trainLength * 1.28 : train.type === 'shinkansen' ? cfg.trainLength * 1.12 : cfg.trainLength;
      const wid = cfg.trainWidth;
      for (let c = 1; c <= train.carriages; c++) {
        const cx = -c * (len * 0.85 + 5);
        ctx.fillStyle = color;
        ctx.strokeStyle = th.trainOutline;
        ctx.lineWidth = 1.5;
        this.roundRect(ctx, cx - len * 0.4, -wid / 2, len * 0.78, wid, 4);
        ctx.fill();
        ctx.stroke();
      }

      // Main locomotive body
      ctx.fillStyle = color;
      ctx.strokeStyle = isHovered ? '#ffffff' : th.trainOutline;
      ctx.lineWidth = isHovered ? 2.5 : 1.5;

      if (train.type === 'shinkansen') {
        // Tapered high-speed bullet nose
        ctx.beginPath();
        ctx.moveTo(-len / 2, -wid / 2);
        ctx.lineTo(len * 0.22, -wid / 2);
        ctx.quadraticCurveTo(len * 0.58, -wid * 0.2, len * 0.58, 0);
        ctx.quadraticCurveTo(len * 0.58, wid * 0.2, len * 0.22, wid / 2);
        ctx.lineTo(-len / 2, wid / 2);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        // Speed stripe
        ctx.fillStyle = th.trainWindow;
        ctx.fillRect(-len * 0.35, -1.5, len * 0.65, 3);
      } else if (train.type === 'carriage') {
        // Long articulated carriage train
        this.roundRect(ctx, -len / 2, -wid / 2 - 0.5, len, wid + 1, 4);
        ctx.fill();
        ctx.stroke();
        ctx.strokeStyle = th.trainWindow;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(0, -wid / 2 + 2);
        ctx.lineTo(0, wid / 2 - 2);
        ctx.stroke();
      } else {
        // Standard rounded rectangle
        this.roundRect(ctx, -len / 2, -wid / 2, len, wid, 4.5);
        ctx.fill();
        ctx.stroke();
      }

      // Front headlight accent
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(len * 0.36, 0, 2, 0, Math.PI * 2);
      ctx.fill();

      // Tiny passenger count pips inside train
      const onboard = train.passengers.length;
      if (onboard > 0) {
        const cols = Math.min(6, Math.max(3, Math.ceil(cap / 2)));
        const stepX = (len * 0.62) / cols;
        const startX = -len * 0.34;
        for (let i = 0; i < onboard; i++) {
          const col = i % cols;
          const row = Math.floor(i / cols);
          const py = (row - (Math.ceil(onboard / cols) - 1) / 2) * 4.2;
          const destColor = sim.stations[train.passengers[i].dest]?.color || '#ffffff';
          ctx.fillStyle = destColor;
          ctx.beginPath();
          ctx.arc(startX + col * stepX, py, 2.0, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();

      // Boarding tween animation (in world space, purely visual)
      for (const p of train.passengers) {
        if (p.animStart >= 0) {
          const elapsedSim = (sim.time - p.animStart) * 1000;
          if (elapsedSim >= 0 && elapsedSim < boardDurMs * 1.4) {
            const t = Math.min(1, elapsedSim / (boardDurMs * 1.4));
            const ax = p.animFromX + (pose.x - p.animFromX) * t;
            const ay = p.animFromY + (pose.y - p.animFromY) * t;
            ctx.fillStyle = sim.stations[p.dest]?.color || '#ffffff';
            ctx.beginPath();
            ctx.arc(ax, ay, cfg.passengerRadius * (1 - 0.3 * t), 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      void now;
    }
  }

  drawStations(ctx, sim, camera, interaction) {
    const r = CONFIG.rendering.stationRadius;
    const th = this.theme;
    const grace = sim.env.graceSeconds();
    const warnRatio = sim.config.overcrowding.warningRatio;
    const highlightId = interaction.selectedStationId ?? interaction.hoveredStationId ?? -1;

    for (const s of sim.stations) {
      const cap = sim.stationCapacity(s);
      const waitCount = s.waiting.length;
      const isInterchange = s.lines.length >= 2;
      const isSelected = highlightId === s.id;
      const crowdFrac = s.crowdTimer / grace;

      // Spawn pop-in scale
      let scale = 1;
      const animT = this.stationAnims.get(s.id);
      if (animT) {
        const dt = (performance.now() - animT) / 420;
        if (dt < 1) scale = 0.4 + 0.6 * Math.sin(dt * Math.PI * 0.5);
        else this.stationAnims.delete(s.id);
      }

      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.scale(scale, scale);

      // Overcrowding radial timer arc
      if (crowdFrac > 0.01) {
        const warnR = r + (s.hub ? 14 : isInterchange ? 12 : 9);
        ctx.strokeStyle = crowdFrac > 0.6 ? th.dangerRed : th.warningAmber;
        ctx.lineWidth = 4.5;
        ctx.beginPath();
        ctx.arc(0, 0, warnR, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, crowdFrac));
        ctx.stroke();

        // Subtle pulse ring near failure
        if (crowdFrac > 0.55) {
          const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 160);
          ctx.strokeStyle = th.dangerRed;
          ctx.globalAlpha = 0.25 + 0.35 * pulse;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(0, 0, warnR + 5 + pulse * 4, 0, Math.PI * 2);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
      } else if (waitCount >= cap * warnRatio) {
        // 80% early warning ring
        ctx.strokeStyle = th.warningAmber;
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.arc(0, 0, r + 8, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Highlight ring on hover/select
      if (isSelected) {
        ctx.strokeStyle = '#3b82f6';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(0, 0, r + 11, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Outer ring for Interchange Hub or standard Interchange
      if (s.hub) {
        ctx.fillStyle = th.stationRing;
        ctx.strokeStyle = th.hubStroke;
        ctx.lineWidth = 4.2;
        ctx.beginPath();
        ctx.arc(0, 0, r + 6.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (isInterchange) {
        ctx.fillStyle = th.stationRing;
        ctx.strokeStyle = th.stationStroke;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(0, 0, r + 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      // Station marker core
      ctx.fillStyle = s.color;
      ctx.strokeStyle = th.stationRing;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = th.stationStroke;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.stroke();

      // Hub indicator mark inside station
      if (s.hub) {
        ctx.fillStyle = contrastInk(s.color);
        ctx.font = '700 10px Inter, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('H', 0, 0.5);
      }

      // Station name label (hidden only if zoomed extremely far out)
      if (camera.zoom > 0.28 || isSelected) {
        const fontSize = CONFIG.rendering.labelFontSize;
        ctx.font = `600 ${fontSize}px Inter, system-ui, sans-serif`;
        const label = s.name;
        const tw = ctx.measureText(label).width;
        const lx = 0;
        const ly = -r - 13;
        ctx.fillStyle = th.labelBg;
        this.roundRect(ctx, lx - tw / 2 - 5, ly - 9, tw + 10, 17, 5);
        ctx.fill();
        ctx.fillStyle = th.labelText;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, lx, ly);
      }

      ctx.restore();

      // Directional platform passenger queues around the station
      this.drawStationQueues(ctx, sim, s, highlightId);
    }
  }

  drawStationQueues(ctx, sim, station, highlightDestId) {
    if (station.waiting.length === 0) return;
    const th = this.theme;
    const r = CONFIG.rendering.stationRadius;
    const pr = CONFIG.rendering.passengerRadius;

    // Group passengers deterministically by queue key
    const groups = new Map();
    for (const p of station.waiting) {
      if (!groups.has(p.queue)) groups.set(p.queue, []);
      groups.get(p.queue).push(p);
    }
    const keys = [...groups.keys()].sort((a, b) => {
      if (a === 'U') return 1;
      if (b === 'U') return -1;
      return a.localeCompare(b);
    });

    const startX = station.x + r + 10;
    const startY = station.y - 4;
    const rowSpacing = pr * 2 + 5;
    const colSpacing = pr * 2 + 3;
    const maxPerRow = 6;

    let currentY = startY;

    for (const key of keys) {
      const list = groups.get(key);
      const isUnassigned = key === 'U';
      let tagColor = '#64748b';
      let dirSymbol = '?';
      if (!isUnassigned) {
        const [lidStr, dirStr] = key.split(':');
        const lid = Number(lidStr);
        const line = sim.lines[lid];
        tagColor = line ? line.color : '#64748b';
        dirSymbol = dirStr === '1' ? '›' : '‹';
      }

      // Small directional platform accent bar + arrow
      ctx.save();
      ctx.fillStyle = tagColor;
      this.roundRect(ctx, startX - 3, currentY - pr - 1, 3, pr * 2 + 2, 1.5);
      ctx.fill();

      ctx.fillStyle = th.queueText;
      ctx.font = '700 10px Inter, system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(dirSymbol, startX + 2, currentY);

      const pxStart = startX + 11;
      for (let i = 0; i < list.length; i++) {
        const row = Math.floor(i / maxPerRow);
        const col = i % maxPerRow;
        const px = pxStart + col * colSpacing;
        const py = currentY + row * rowSpacing;
        const p = list[i];
        const destColor = sim.stations[p.dest]?.color || '#64748b';

        this.drawPassengerCircle(ctx, px, py, pr, p, destColor, sim.time, highlightDestId === p.dest);
      }

      const rowsUsed = Math.max(1, Math.ceil(list.length / maxPerRow));
      currentY += rowsUsed * rowSpacing + 2;
      ctx.restore();
    }
  }

  drawPassengerCircle(ctx, x, y, r, p, color, now, highlighted) {
    if (highlighted) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(x, y, r + 2, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (p.late || now >= p.deadline) {
      // Late passenger: hollow circle with destination colour outline
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.9;
      ctx.beginPath();
      ctx.arc(x, y, r - 0.6, 0, Math.PI * 2);
      ctx.stroke();
      return;
    }

    // On-time passenger: circular clock countdown wedge
    const total = Math.max(0.1, p.deadline - p.spawnTime);
    const remFrac = Math.max(0, Math.min(1, (p.deadline - now) / total));

    // Faint backdrop ring
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;

    ctx.fillStyle = color;
    ctx.beginPath();
    if (remFrac >= 0.995) {
      ctx.arc(x, y, r, 0, Math.PI * 2);
    } else {
      ctx.moveTo(x, y);
      const start = -Math.PI / 2;
      ctx.arc(x, y, r, start, start + Math.PI * 2 * remFrac);
      ctx.closePath();
    }
    ctx.fill();
  }

  drawPopups(ctx, camera) {
    if (this.popups.length === 0) return;
    const now = performance.now();
    ctx.save();
    ctx.font = `700 ${Math.max(11, 13 / Math.sqrt(camera.zoom))}px Inter, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    for (const p of this.popups) {
      const age = (now - p.created) / 1100;
      const y = p.y - age * 26;
      ctx.globalAlpha = 1 - age;
      ctx.fillStyle = p.late ? this.theme.dangerRed : this.theme.labelText;
      ctx.fillText(p.text, p.x, y);
    }
    ctx.restore();
  }

  roundRect(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }
}

/**
 * Standalone animated transit network backdrop for the Main Menu.
 * Uses its own purely cosmetic deterministic generator so it NEVER touches
 * the actual gameplay PRNG or world state.
 */
export class MenuBackdrop {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.theme = THEMES.light;
    this.running = false;
    this.raf = 0;
    this.stations = [
      { x: 0.16, y: 0.28, color: '#2ea043', name: 'Taman Bahagia' },
      { x: 0.34, y: 0.42, color: '#e67e22', name: 'Bukit Bintang' },
      { x: 0.53, y: 0.33, color: '#3b82f6', name: 'Bandar Putra' },
      { x: 0.72, y: 0.45, color: '#a855f7', name: 'Tasik Jaya' },
      { x: 0.85, y: 0.26, color: '#ec4899', name: 'Seri Damai' },
      { x: 0.27, y: 0.72, color: '#14b8a6', name: 'Desa Sentosa' },
      { x: 0.56, y: 0.68, color: '#eab308', name: 'Kota Murni' },
      { x: 0.78, y: 0.74, color: '#ef4444', name: 'Puncak Suria' },
    ];
    this.lines = [
      { color: '#e8492f', pts: [0, 1, 2, 3, 4], speed: 0.085, phase: 0.1 },
      { color: '#2563d9', pts: [5, 1, 2, 6, 7], speed: 0.068, phase: 0.55 },
      { color: '#0f9d6b', pts: [0, 5, 6, 3], speed: 0.055, phase: 0.32 },
    ];
  }

  setTheme(name) {
    this.theme = THEMES[name] || THEMES.light;
  }

  start() {
    if (this.running) return;
    this.running = true;
    const tick = (t) => {
      if (!this.running) return;
      this.draw(t / 1000);
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  draw(t) {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    if (this.canvas.width !== Math.floor(w * dpr) || this.canvas.height !== Math.floor(h * dpr)) {
      this.canvas.width = Math.floor(w * dpr);
      this.canvas.height = Math.floor(h * dpr);
    }

    const ctx = this.ctx;
    const th = this.theme;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    // Gentle river band across backdrop
    ctx.strokeStyle = th.riverFill;
    ctx.lineWidth = Math.max(24, w * 0.032);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-40, h * 0.58);
    ctx.bezierCurveTo(w * 0.32, h * 0.45, w * 0.64, h * 0.72, w + 40, h * 0.48);
    ctx.stroke();

    const pos = (i) => ({ x: this.stations[i].x * w, y: this.stations[i].y * h });

    // Lines
    ctx.lineWidth = 7;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const line of this.lines) {
      ctx.strokeStyle = line.color;
      ctx.globalAlpha = 0.58;
      ctx.beginPath();
      line.pts.forEach((si, idx) => {
        const p = pos(si);
        if (idx === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.stroke();

      // Moving train along polyline
      const segs = line.pts.length - 1;
      const cycle = ((t * line.speed + line.phase) % 2);
      const u = cycle <= 1 ? cycle : 2 - cycle;
      const f = u * segs;
      const idx = Math.min(segs - 1, Math.floor(f));
      const frac = f - idx;
      const a = pos(line.pts[idx]), b = pos(line.pts[idx + 1]);
      const tx = a.x + (b.x - a.x) * frac;
      const ty = a.y + (b.y - a.y) * frac;
      const ang = Math.atan2(b.y - a.y, b.x - a.x) + (cycle > 1 ? Math.PI : 0);
      ctx.save();
      ctx.globalAlpha = 0.92;
      ctx.translate(tx, ty);
      ctx.rotate(ang);
      ctx.fillStyle = line.color;
      ctx.fillRect(-14, -6, 28, 12);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(6, -2, 4, 4);
      ctx.restore();
    }

    // Stations + subtle passenger circles
    ctx.globalAlpha = 0.88;
    for (let i = 0; i < this.stations.length; i++) {
      const s = this.stations[i];
      const p = pos(i);
      ctx.fillStyle = s.color;
      ctx.strokeStyle = th.stationRing;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Subtle passenger dots
      for (let d = 0; d < 2; d++) {
        const c = this.stations[(i + d + 2) % this.stations.length].color;
        ctx.fillStyle = c;
        ctx.beginPath();
        ctx.arc(p.x + 17 + d * 10, p.y - 2, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }
}
