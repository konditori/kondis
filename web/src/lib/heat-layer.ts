import type * as Leaflet from "leaflet";
import { renderHeat, type HeatOptions } from "#lib/heatmap.ts";

export const HEAT_PANE = "heat";

/**
 * A heatmap layer built on Leaflet's renderer, which already pads the canvas past the view,
 * redraws once a pan or zoom ends and scales the old frame during the zoom animation.
 */
export function heatLayer(
  L: typeof Leaflet,
  map: Leaflet.Map,
  coordinates: readonly Leaflet.LatLng[],
  times: readonly number[] | null,
  options: HeatOptions = {},
): Leaflet.Layer {
  if (!map.getPane(HEAT_PANE)) {
    const pane = map.createPane(HEAT_PANE);
    pane.style.zIndex = "350";
  }
  // Leaflet's Renderer hooks are internal: typed loosely here, used as L.Canvas uses them.
  const Renderer = (
    L.Renderer as unknown as {
      extend: (props: object) => new (options: object) => Leaflet.Layer;
    }
  ).extend({
    _initContainer(this: { _container: HTMLCanvasElement }) {
      this._container = document.createElement("canvas");
      this._container.className = "route-heat-canvas";
    },
    _destroyContainer(this: { _container: HTMLCanvasElement }) {
      this._container.remove();
    },
    _updatePaths() {},
    _update(this: {
      _map: Leaflet.Map & { _animatingZoom?: boolean };
      _bounds?: Leaflet.Bounds;
      _container: HTMLCanvasElement;
    }) {
      if (this._map._animatingZoom && this._bounds) return;
      (L.Renderer.prototype as unknown as { _update: () => void })._update.call(
        this,
      );
      const bounds = this._bounds!;
      const size = bounds.getSize();
      const scale = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
      const width = Math.max(1, Math.round(size.x * scale));
      const height = Math.max(1, Math.round(size.y * scale));
      const canvas = this._container;
      L.DomUtil.setPosition(canvas, bounds.min!);
      canvas.width = width;
      canvas.height = height;
      canvas.style.width = `${size.x}px`;
      canvas.style.height = `${size.y}px`;
      const points = coordinates.map((coordinate) => {
        const point = this._map.latLngToLayerPoint(coordinate);
        return {
          x: (point.x - bounds.min!.x) * scale,
          y: (point.y - bounds.min!.y) * scale,
        };
      });
      const pixels = renderHeat(points, times, width, height, {
        ...options,
        scale,
      });
      const context = canvas.getContext("2d");
      if (!context) return;
      context.clearRect(0, 0, width, height);
      if (pixels)
        context.putImageData(new ImageData(pixels, width, height), 0, 0);
    },
  });
  return new Renderer({ padding: 0.4, pane: HEAT_PANE });
}
