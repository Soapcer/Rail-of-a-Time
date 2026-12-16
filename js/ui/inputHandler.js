/**
 * Unified Desktop + Mobile Pointer Input Handler.
 *
 * Supports:
 *   - Dragging from station to station to create, extend, shorten, or close lines.
 *   - Dragging a railway segment onto a station to insert that station.
 *   - Tap-to-select & tap-to-connect fallback for touch screens.
 *   - Dragging trains/carriages/hubs from the hotbar onto the canvas (or tap-to-arm).
 *   - Dragging an active train back onto the hotbar to return it to depot.
 *   - Empty-canvas drag to pan, mouse wheel & two-finger pinch to zoom.
 */

import { CONFIG } from '../config.js';
import { dist } from '../core/geometry.js';

export class InputHandler {
  constructor(canvas, camera, getState, callbacks) {
    this.canvas = canvas;
    this.camera = camera;
    this.getState = getState; // () => { sim, readOnly, selectedLineId, hotbarElement }
    this.callbacks = callbacks; // { onSelectLine, onSelectStation, onSelectTrain, onToast, onNetworkEdited }

    this.pointers = new Map();
    this.mode = null; // null | 'pan' | 'pinch' | 'draw_line' | 'insert_seg' | 'drag_train_remove' | 'hotbar_drag'
    this.dragData = null;
    this.armedTool = null; // { kind: 'train'|'carriage'|'hub'|'connect', type?: string, fromStation?: number }

    this.hoveredStationId = -1;
    this.hoveredTrainId = -1;
    this.selectedStationId = -1;
    this.selectedTrainId = -1;
    this.preview = null;

    this.pinchStartDist = 0;
    this.pinchStartZoom = 1;

    this.bindEvents();
  }

  bindEvents() {
    this.canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    window.addEventListener('pointermove', (e) => this.onPointerMove(e));
    window.addEventListener('pointerup', (e) => this.onPointerUp(e));
    window.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    this.canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  canvasCoords(e) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  hitTestStation(sim, worldPt) {
    const r = (CONFIG.rendering.stationRadius + 14) / Math.min(1, this.camera.zoom);
    let best = -1, bestD = r;
    for (const s of sim.stations) {
      const d = dist(s, worldPt);
      if (d < bestD) { bestD = d; best = s.id; }
    }
    return best;
  }

  hitTestTrain(sim, worldPt) {
    const r = 24 / Math.min(1, this.camera.zoom);
    let best = -1, bestD = r;
    for (const t of sim.trains) {
      if (t.returned || t.removing) continue;
      const pose = sim.trainPose(t);
      const d = dist(pose, worldPt);
      if (d < bestD) { bestD = d; best = t.id; }
    }
    return best;
  }

  hitTestSegment(sim, worldPt) {
    const maxD = 16 / Math.min(1, this.camera.zoom);
    return sim.nearestSegment(worldPt, maxD);
  }

  /** Called by the hotbar when the user starts dragging or taps a resource item. */
  startHotbarDrag(e, item) {
    const { sim, readOnly } = this.getState();
    if (!sim || readOnly || sim.failed) return;
    this.mode = 'hotbar_drag';
    this.dragData = {
      pointerId: e.pointerId,
      item, // { kind: 'train'|'carriage'|'hub', type?: string }
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      clientX: e.clientX,
      clientY: e.clientY,
    };
    this.callbacks.onDragGhost?.(item, e.clientX, e.clientY, true);
  }

  armTool(tool) {
    this.armedTool = tool;
    this.callbacks.onArmedChange?.(tool);
  }

  clearArmed() {
    if (this.armedTool) {
      this.armedTool = null;
      this.preview = null;
      this.callbacks.onArmedChange?.(null);
    }
  }

  onPointerDown(e) {
    if (e.button === 2) {
      this.clearArmed();
      this.cancelDrag();
      return;
    }
    const { sim, readOnly, selectedLineId } = this.getState();
    if (!sim) return;

    this.canvas.setPointerCapture?.(e.pointerId);
    const sc = this.canvasCoords(e);
    this.pointers.set(e.pointerId, { x: sc.x, y: sc.y });

    // Two-finger pinch zoom
    if (this.pointers.size === 2) {
      const pts = [...this.pointers.values()];
      this.mode = 'pinch';
      this.preview = null;
      this.pinchStartDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      this.pinchStartZoom = this.camera.zoom;
      return;
    }

    const wp = this.camera.screenToWorld(sc.x, sc.y);
    const hitSt = this.hitTestStation(sim, wp);
    const hitTr = hitSt >= 0 ? -1 : this.hitTestTrain(sim, wp);

    // Handle armed tap-to-place tool (mobile & accessibility)
    if (this.armedTool && !readOnly && !sim.failed) {
      if (this.handleArmedTap(sim, wp, hitSt, hitTr)) return;
    }

    if (!readOnly && !sim.failed && hitSt >= 0) {
      // Decide which line this station drag operates on
      const plan = this.resolveLineDragTarget(sim, hitSt, selectedLineId);
      if (plan) {
        this.mode = 'draw_line';
        this.dragData = {
          pointerId: e.pointerId,
          startScreen: sc,
          moved: false,
          ...plan,
          hoveredTarget: -1,
        };
        return;
      }
    }

    if (!readOnly && !sim.failed && hitTr >= 0) {
      this.mode = 'drag_train_remove';
      this.dragData = {
        pointerId: e.pointerId,
        trainId: hitTr,
        startScreen: sc,
        moved: false,
      };
      return;
    }

    if (!readOnly && !sim.failed) {
      const segHit = this.hitTestSegment(sim, wp);
      if (segHit) {
        this.mode = 'insert_seg';
        this.dragData = {
          pointerId: e.pointerId,
          lineId: segHit.lineId,
          seg: segHit.seg,
          startScreen: sc,
          moved: false,
          cursorWorld: wp,
          targetStation: -1,
        };
        return;
      }
    }

    // Empty space: pan camera
    this.mode = 'pan';
    this.dragData = {
      pointerId: e.pointerId,
      lastX: sc.x,
      lastY: sc.y,
      startX: sc.x,
      startY: sc.y,
      moved: false,
    };
  }

  handleArmedTap(sim, wp, hitSt, hitTr) {
    const tool = this.armedTool;
    if (tool.kind === 'hub') {
      if (hitSt >= 0) {
        const res = sim.placeHub(hitSt);
        this.callbacks.onSound?.(res.ok ? 'hubUpgrade' : 'error');
        this.callbacks.onToast?.(res.ok ? `Hub built at ${sim.stations[hitSt].name}` : res.reason, !res.ok);
        this.clearArmed();
        this.callbacks.onNetworkEdited?.();
        return true;
      }
    } else if (tool.kind === 'carriage') {
      if (hitTr >= 0) {
        const res = sim.addCarriage(hitTr);
        this.callbacks.onSound?.(res.ok ? 'carriageAttach' : 'error');
        this.callbacks.onToast?.(res.ok ? 'Carriage attached!' : res.reason, !res.ok);
        this.clearArmed();
        this.callbacks.onNetworkEdited?.();
        return true;
      }
    } else if (tool.kind === 'train') {
      const segHit = this.hitTestSegment(sim, wp);
      if (segHit) {
        const res = sim.placeTrain(tool.type, segHit.lineId, segHit.seg, segHit.pos);
        this.callbacks.onSound?.(res.ok ? 'trainPlace' : 'error', tool.type);
        this.callbacks.onToast?.(res.ok ? 'Train assigned!' : res.reason, !res.ok);
        this.clearArmed();
        this.callbacks.onNetworkEdited?.();
        return true;
      }
    } else if (tool.kind === 'connect') {
      if (hitSt >= 0 && hitSt !== tool.fromStation) {
        this.commitStationStep(sim, tool.lineId, tool.atStart, tool.fromStation, hitSt);
        this.clearArmed();
        return true;
      }
    }
    this.clearArmed();
    return false;
  }

  resolveLineDragTarget(sim, stationId, selectedLineId) {
    const sel = sim.lines[selectedLineId];
    // 1. Selected line is open and station is an endpoint -> extend/shorten it
    if (sel && !sel.circular) {
      if (sel.stations[0] === stationId) {
        return { action: 'extend', lineId: sel.id, atStart: true, fromStation: stationId, color: sel.color };
      }
      if (sel.stations[sel.stations.length - 1] === stationId) {
        return { action: 'extend', lineId: sel.id, atStart: false, fromStation: stationId, color: sel.color };
      }
    }
    // 2. Selected line slot is empty -> create new line in that slot
    if (!sel && sim.activeLines().length < sim.inventory.lineSlots) {
      return {
        action: 'create',
        lineId: selectedLineId,
        fromStation: stationId,
        color: sim.config.lineColors[selectedLineId].hex,
      };
    }
    // 3. Another active open line ends at this station -> extend it
    for (const l of sim.activeLines()) {
      if (l.circular) continue;
      if (l.stations[0] === stationId) {
        return { action: 'extend', lineId: l.id, atStart: true, fromStation: stationId, color: l.color };
      }
      if (l.stations[l.stations.length - 1] === stationId) {
        return { action: 'extend', lineId: l.id, atStart: false, fromStation: stationId, color: l.color };
      }
    }
    // 4. Any free line slot -> create new line
    const free = sim.freeLineSlot();
    if (free >= 0) {
      return {
        action: 'create',
        lineId: free,
        fromStation: stationId,
        color: sim.config.lineColors[free].hex,
      };
    }
    return null;
  }

  onPointerMove(e) {
    const { sim } = this.getState();
    if (!sim) return;

    // Hotbar drag updates (using window client coords)
    if (this.mode === 'hotbar_drag' && this.dragData && this.dragData.pointerId === e.pointerId) {
      this.dragData.clientX = e.clientX;
      this.dragData.clientY = e.clientY;
      if (Math.hypot(e.clientX - this.dragData.startX, e.clientY - this.dragData.startY) > 6) {
        this.dragData.moved = true;
      }
      this.callbacks.onDragGhost?.(this.dragData.item, e.clientX, e.clientY, true);
      const rect = this.canvas.getBoundingClientRect();
      const wp = this.camera.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
      this.hoveredStationId = this.hitTestStation(sim, wp);
      this.hoveredTrainId = this.hitTestTrain(sim, wp);
      return;
    }

    const sc = this.canvasCoords(e);
    if (this.pointers.has(e.pointerId)) {
      this.pointers.set(e.pointerId, sc);
    }

    // Pinch zoom
    if (this.mode === 'pinch' && this.pointers.size >= 2) {
      const pts = [...this.pointers.values()];
      const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (this.pinchStartDist > 10) {
        const cx = (pts[0].x + pts[1].x) / 2;
        const cy = (pts[0].y + pts[1].y) / 2;
        const factor = d / this.pinchStartDist;
        this.pinchStartDist = d;
        this.camera.zoomAt(factor, cx, cy);
      }
      return;
    }

    const wp = this.camera.screenToWorld(sc.x, sc.y);
    this.hoveredStationId = this.hitTestStation(sim, wp);
    this.hoveredTrainId = this.hoveredStationId >= 0 ? -1 : this.hitTestTrain(sim, wp);

    if (!this.dragData || this.dragData.pointerId !== e.pointerId) {
      // Armed connect preview
      if (this.armedTool?.kind === 'connect') {
        this.preview = {
          fromStation: this.armedTool.fromStation,
          toStation: this.hoveredStationId >= 0 ? this.hoveredStationId : null,
          cursorWorld: wp,
          color: this.armedTool.color,
          valid: true,
        };
      }
      return;
    }

    if (this.mode === 'pan') {
      const dx = sc.x - this.dragData.lastX;
      const dy = sc.y - this.dragData.lastY;
      if (Math.hypot(sc.x - this.dragData.startX, sc.y - this.dragData.startY) > 5) this.dragData.moved = true;
      this.dragData.lastX = sc.x;
      this.dragData.lastY = sc.y;
      if (this.dragData.moved) this.camera.panScreen(dx, dy);
      return;
    }

    if (this.mode === 'draw_line') {
      if (Math.hypot(sc.x - this.dragData.startScreen.x, sc.y - this.dragData.startScreen.y) > 8) {
        this.dragData.moved = true;
      }
      if (!this.dragData.moved) return;
      const target = this.hitTestStation(sim, wp);
      const check = this.validateDragTarget(sim, this.dragData, target);
      if (target >= 0 && target !== this.dragData.fromStation && target !== this.dragData.hoveredTarget && check.valid) {
        this.callbacks.onSound?.('dragHoverStation', this.dragData.lineId);
      }
      this.dragData.hoveredTarget = target;
      this.preview = {
        fromStation: this.dragData.fromStation,
        toStation: target >= 0 ? target : null,
        cursorWorld: wp,
        color: this.dragData.color,
        valid: check.valid,
        reason: check.reason,
      };
      return;
    }

    if (this.mode === 'insert_seg') {
      if (Math.hypot(sc.x - this.dragData.startScreen.x, sc.y - this.dragData.startScreen.y) > 10) {
        this.dragData.moved = true;
      }
      if (!this.dragData.moved) return;
      const target = this.hitTestStation(sim, wp);
      const line = sim.lines[this.dragData.lineId];
      const valid = target >= 0 && line && !line.stations.includes(target);
      if (valid && target !== this.dragData.targetStation) {
        this.callbacks.onSound?.('dragHoverStation', this.dragData.lineId);
      }
      this.dragData.targetStation = target;
      this.preview = {
        fromStation: line ? line.stations[this.dragData.seg] : null,
        toStation: target >= 0 ? target : null,
        cursorWorld: wp,
        color: line ? line.color : '#2563d9',
        valid: target < 0 ? true : valid,
        reason: target >= 0 && !valid ? 'Already on line' : '',
      };
      return;
    }

    if (this.mode === 'drag_train_remove') {
      if (Math.hypot(sc.x - this.dragData.startScreen.x, sc.y - this.dragData.startScreen.y) > 10) {
        this.dragData.moved = true;
        this.callbacks.onDragGhost?.({ kind: 'train_remove', trainId: this.dragData.trainId }, e.clientX, e.clientY, true);
      }
    }
  }

  validateDragTarget(sim, drag, targetId) {
    if (targetId < 0 || targetId === drag.fromStation) return { valid: true, reason: '' };
    if (drag.action === 'create') return { valid: true, reason: '' };
    const line = sim.lines[drag.lineId];
    if (!line) return { valid: false, reason: 'No line' };
    const st = line.stations;
    const prevIdx = drag.atStart ? 1 : st.length - 2;
    const otherEnd = drag.atStart ? st[st.length - 1] : st[0];
    if (targetId === st[prevIdx]) return { valid: true, reason: 'Shorten' };
    if (targetId === otherEnd && st.length >= 3) return { valid: true, reason: 'Close Loop' };
    if (st.includes(targetId)) return { valid: false, reason: 'No branching' };
    return { valid: true, reason: '' };
  }

  commitStationStep(sim, lineId, atStart, fromStation, targetId) {
    const line = sim.lines[lineId];
    if (!line) {
      const res = sim.createLine([fromStation, targetId], false, lineId);
      if (res.ok) {
        this.callbacks.onSound?.('lineConnect', res.lineId, false);
        this.callbacks.onSelectLine?.(res.lineId);
        this.callbacks.onNetworkEdited?.();
      } else {
        this.callbacks.onSound?.('error');
        this.callbacks.onToast?.(res.reason, true);
      }
      return;
    }
    const st = line.stations;
    const prevIdx = atStart ? 1 : st.length - 2;
    if (targetId === st[prevIdx]) {
      // Dragging backwards onto the previous station shortens the line
      const res = sim.removeStationFromLine(lineId, fromStation);
      if (res.ok) {
        this.callbacks.onSound?.(sim.lines[lineId] ? 'lineShorten' : 'lineDelete');
        this.callbacks.onToast?.(sim.lines[lineId] ? 'Shortened line' : 'Line removed');
        this.callbacks.onNetworkEdited?.();
      }
      return;
    }
    const otherEnd = atStart ? st[st.length - 1] : st[0];
    const closingLoop = targetId === otherEnd && st.length >= 3;
    const res = sim.extendLine(lineId, atStart, targetId);
    if (res.ok) {
      this.callbacks.onSound?.('lineConnect', lineId, closingLoop);
      this.callbacks.onSelectLine?.(lineId);
      this.callbacks.onNetworkEdited?.();
    } else {
      this.callbacks.onSound?.('error');
      this.callbacks.onToast?.(res.reason, true);
    }
  }

  onPointerUp(e) {
    const { sim, readOnly } = this.getState();
    this.pointers.delete(e.pointerId);

    if (this.mode === 'hotbar_drag' && this.dragData && this.dragData.pointerId === e.pointerId) {
      this.callbacks.onDragGhost?.(null, 0, 0, false);
      const item = this.dragData.item;
      const moved = this.dragData.moved;
      const rect = this.canvas.getBoundingClientRect();
      const insideCanvas = e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
      this.mode = null;
      this.dragData = null;

      if (!moved) {
        // User tapped/clicked the hotbar item -> arm tap-to-place mode
        this.armTool(item);
        return;
      }
      if (sim && !readOnly && !sim.failed && insideCanvas) {
        const wp = this.camera.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
        if (item.kind === 'hub') {
          const st = this.hitTestStation(sim, wp);
          if (st >= 0) {
            const res = sim.placeHub(st);
            this.callbacks.onSound?.(res.ok ? 'hubUpgrade' : 'error');
            this.callbacks.onToast?.(res.ok ? `Hub built at ${sim.stations[st].name}` : res.reason, !res.ok);
            this.callbacks.onNetworkEdited?.();
          }
        } else if (item.kind === 'carriage') {
          const tr = this.hitTestTrain(sim, wp);
          if (tr >= 0) {
            const res = sim.addCarriage(tr);
            this.callbacks.onSound?.(res.ok ? 'carriageAttach' : 'error');
            this.callbacks.onToast?.(res.ok ? 'Carriage attached!' : res.reason, !res.ok);
            this.callbacks.onNetworkEdited?.();
          }
        } else if (item.kind === 'train') {
          const segHit = this.hitTestSegment(sim, wp);
          if (segHit) {
            const res = sim.placeTrain(item.type, segHit.lineId, segHit.seg, segHit.pos);
            this.callbacks.onSound?.(res.ok ? 'trainPlace' : 'error', item.type);
            this.callbacks.onToast?.(res.ok ? 'Train placed on line!' : res.reason, !res.ok);
            this.callbacks.onNetworkEdited?.();
          } else {
            this.callbacks.onSound?.('error');
            this.callbacks.onToast?.('Drop train onto a railway line', true);
          }
        }
      }
      return;
    }

    if (!this.dragData || this.dragData.pointerId !== e.pointerId) {
      if (this.pointers.size === 0) this.mode = null;
      return;
    }

    const sc = this.canvasCoords(e);
    const wp = this.camera.screenToWorld(sc.x, sc.y);

    if (sim && this.mode === 'draw_line') {
      if (!this.dragData.moved) {
        // Click/tap on station -> select station (inspect & mobile actions)
        this.selectedStationId = this.dragData.fromStation;
        this.selectedTrainId = -1;
        this.callbacks.onSound?.('stationSelect');
        this.callbacks.onSelectStation?.(this.selectedStationId);
      } else {
        const target = this.hitTestStation(sim, wp);
        if (target >= 0 && target !== this.dragData.fromStation) {
          this.commitStationStep(sim, this.dragData.lineId, this.dragData.atStart, this.dragData.fromStation, target);
        }
      }
    } else if (sim && this.mode === 'insert_seg') {
      if (this.dragData.moved && this.dragData.targetStation >= 0) {
        const res = sim.insertStation(this.dragData.lineId, this.dragData.seg, this.dragData.targetStation);
        if (res.ok) {
          this.callbacks.onSound?.('lineConnect', this.dragData.lineId, false);
          this.callbacks.onToast?.(`Inserted ${sim.stations[this.dragData.targetStation].name}`);
          this.callbacks.onNetworkEdited?.();
        } else {
          this.callbacks.onSound?.('error');
          this.callbacks.onToast?.(res.reason, true);
        }
      } else if (!this.dragData.moved) {
        this.callbacks.onSound?.('stationSelect');
        this.callbacks.onSelectLine?.(this.dragData.lineId);
      }
    } else if (sim && this.mode === 'drag_train_remove') {
      this.callbacks.onDragGhost?.(null, 0, 0, false);
      const hotbarRect = this.getState().hotbarElement?.getBoundingClientRect();
      const overHotbar = hotbarRect && e.clientY >= hotbarRect.top - 12;
      if (this.dragData.moved && overHotbar) {
        const res = sim.removeTrain(this.dragData.trainId);
        this.callbacks.onSound?.(res.ok ? 'trainReturn' : 'error');
        this.callbacks.onToast?.(res.ok ? 'Train returning to depot after next stop' : res.reason, !res.ok);
        this.callbacks.onNetworkEdited?.();
      } else if (!this.dragData.moved) {
        this.selectedTrainId = this.dragData.trainId;
        this.selectedStationId = -1;
        this.callbacks.onSound?.('stationSelect');
        this.callbacks.onSelectTrain?.(this.selectedTrainId);
      }
    } else if (sim && this.mode === 'pan' && !this.dragData.moved) {
      const hitSt = this.hitTestStation(sim, wp);
      const hitTr = hitSt < 0 ? this.hitTestTrain(sim, wp) : -1;
      this.selectedStationId = hitSt;
      this.selectedTrainId = hitTr;
      if (hitSt >= 0 || hitTr >= 0) this.callbacks.onSound?.('stationSelect');
      this.callbacks.onSelectStation?.(hitSt);
      this.callbacks.onSelectTrain?.(hitTr);
    }

    this.cancelDrag();
  }

  cancelDrag() {
    this.mode = null;
    this.dragData = null;
    this.preview = null;
    this.callbacks.onDragGhost?.(null, 0, 0, false);
  }

  onWheel(e) {
    e.preventDefault();
    const sc = this.canvasCoords(e);
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    this.camera.zoomAt(factor, sc.x, sc.y);
  }
}
