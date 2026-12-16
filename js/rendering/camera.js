/**
 * 2D Camera with automatic city-fit framing, smooth transitions, and manual
 * pan/zoom overrides. Camera coordinates never mutate world coordinates.
 */

import { CONFIG } from '../config.js';
import { clamp, lerp } from '../core/geometry.js';

export class Camera {
  constructor(worldWidth = CONFIG.world.width, worldHeight = CONFIG.world.height) {
    this.x = worldWidth / 2;
    this.y = worldHeight / 2;
    this.zoom = 1.0;
    this.targetX = this.x;
    this.targetY = this.y;
    this.targetZoom = 1.0;
    this.autoFollow = true;
    this.viewportWidth = 1280;
    this.viewportHeight = 720;
  }

  setViewport(w, h) {
    this.viewportWidth = Math.max(1, w);
    this.viewportHeight = Math.max(1, h);
  }

  fitStations(stations, immediate = false) {
    if (!stations || stations.length === 0) {
      this.targetX = CONFIG.world.width / 2;
      this.targetY = CONFIG.world.height / 2;
      this.targetZoom = 1.0;
    } else {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const s of stations) {
        if (s.x < minX) minX = s.x;
        if (s.y < minY) minY = s.y;
        if (s.x > maxX) maxX = s.x;
        if (s.y > maxY) maxY = s.y;
      }
      const pad = CONFIG.rendering.cameraPadding;
      const spanX = Math.max(380, (maxX - minX) + pad * 2);
      const spanY = Math.max(260, (maxY - minY) + pad * 2);
      const zx = (this.viewportWidth * 0.88) / spanX;
      const zy = (this.viewportHeight * 0.78) / spanY;
      this.targetX = (minX + maxX) / 2;
      this.targetY = (minY + maxY) / 2;
      this.targetZoom = clamp(Math.min(zx, zy), CONFIG.rendering.minZoom, 1.35);
    }
    if (immediate) {
      this.x = this.targetX;
      this.y = this.targetY;
      this.zoom = this.targetZoom;
    }
  }

  update(stations) {
    if (this.autoFollow) this.fitStations(stations, false);
    const t = CONFIG.rendering.cameraLerp;
    this.x = lerp(this.x, this.targetX, t);
    this.y = lerp(this.y, this.targetY, t);
    this.zoom = lerp(this.zoom, this.targetZoom, t);
  }

  panScreen(dx, dy) {
    this.autoFollow = false;
    this.targetX -= dx / this.zoom;
    this.targetY -= dy / this.zoom;
    this.x = this.targetX;
    this.y = this.targetY;
  }

  zoomAt(factor, screenX, screenY) {
    this.autoFollow = false;
    const before = this.screenToWorld(screenX, screenY);
    this.targetZoom = clamp(this.targetZoom * factor, CONFIG.rendering.minZoom, CONFIG.rendering.maxZoom);
    this.zoom = this.targetZoom;
    const after = this.screenToWorld(screenX, screenY);
    this.targetX += before.x - after.x;
    this.targetY += before.y - after.y;
    this.x = this.targetX;
    this.y = this.targetY;
  }

  resetAutoFollow(stations) {
    this.autoFollow = true;
    this.fitStations(stations, false);
  }

  worldToScreen(wx, wy) {
    return {
      x: (wx - this.x) * this.zoom + this.viewportWidth / 2,
      y: (wy - this.y) * this.zoom + this.viewportHeight / 2,
    };
  }

  screenToWorld(sx, sy) {
    return {
      x: (sx - this.viewportWidth / 2) / this.zoom + this.x,
      y: (sy - this.viewportHeight / 2) / this.zoom + this.y,
    };
  }
}
