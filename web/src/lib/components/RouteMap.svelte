<script lang="ts">
  import { onMount } from "svelte";
  import { MapPinOff } from "@lucide/svelte";
  import { ActivityMapType } from "#lib/activity-types.ts";
  import { heatLayer } from "#lib/heat-layer.ts";
  import { t } from "#lib/i18n.ts";

  let {
    coordinates,
    mode = ActivityMapType.Route,
    compact = false,
    live = false,
    showEndpoints = true,
    route = [],
    medals = [],
    highlight = null,
    onPointHover,
  }: {
    coordinates: [number, number][] | null;
    mode?: ActivityMapType;
    compact?: boolean;
    live?: boolean;
    showEndpoints?: boolean;
    route?: { time: number; coordinate: [number, number] }[];
    medals?: {
      type: string;
      rank: number;
      endTime: number;
      distance: number;
      isPower: boolean;
      label: string;
    }[];
    highlight?: {
      startTime: number;
      endTime: number;
      pointTime?: number;
    } | null;
    onPointHover?: (point: { time: number } | null) => void;
  } = $props();
  let container = $state<HTMLDivElement>();
  let map = $state<import("leaflet").Map>();
  let leaflet = $state<typeof import("leaflet")>();
  let highlightCasing = $state<import("leaflet").Polyline>();
  let highlightLine = $state<import("leaflet").Polyline>();
  let highlightStart = $state<import("leaflet").CircleMarker>();
  let highlightEnd = $state<import("leaflet").CircleMarker>();
  let highlightPoint = $state<import("leaflet").CircleMarker>();
  let routeLines = $state<
    {
      line: import("leaflet").Polyline;
      opacity: number;
      dimmedOpacity: number;
    }[]
  >([]);
  let medalMarkers: import("leaflet").Marker[] = [];

  $effect(() => {
    if (!live || !map || !leaflet || !routeLines.length || !coordinates?.length)
      return;
    const points = coordinates.map(([longitude, latitude]) =>
      leaflet!.latLng(latitude, longitude),
    );
    for (const { line } of routeLines) line.setLatLngs(points);
    const bounds = routeLines[0]!.line.getBounds();
    if (!map.getBounds().contains(bounds)) {
      map.fitBounds(bounds, { padding: [36, 36], animate: false });
    }
  });

  function medalCoordinate(endTime: number): [number, number] | null {
    if (route.length === 0) return null;
    const exact = route.find((point) => point.time === endTime);
    if (exact) return exact.coordinate;
    for (let index = 1; index < route.length; index++) {
      const before = route[index - 1]!;
      const after = route[index]!;
      if (endTime < before.time || endTime > after.time) continue;
      if (after.time === before.time) return after.coordinate;
      const ratio = (endTime - before.time) / (after.time - before.time);
      return [
        before.coordinate[0] +
          ratio * (after.coordinate[0] - before.coordinate[0]),
        before.coordinate[1] +
          ratio * (after.coordinate[1] - before.coordinate[1]),
      ];
    }
    return route.reduce((closest, point) =>
      Math.abs(point.time - endTime) < Math.abs(closest.time - endTime)
        ? point
        : closest,
    ).coordinate;
  }

  function escapeHtml(value: string): string {
    return value.replace(
      /[&<>\"']/g,
      (character) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[character]!,
    );
  }

  function medalIcon(L: typeof import("leaflet"), rank: number, label: string) {
    const color =
      rank === 1
        ? "var(--medal-gold)"
        : rank === 2
          ? "var(--medal-silver)"
          : "var(--medal-bronze)";
    return L.divIcon({
      className: "route-medal-marker",
      html: `<span style="--medal-color:${color}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.21 15 2.66 7.14A2 2 0 0 1 4.3 4h15.4a2 2 0 0 1 1.64 3.14L16.79 15"/><path d="M11 12 5.12 2.2"/><path d="m13 12 5.88-9.8"/><circle cx="12" cy="16" r="6"/><path d="M12 18v-4"/><path d="m9.5 16 2.5-2 2.5 2"/></svg><strong>${escapeHtml(label)}</strong><em>${t("lifetime")}</em></span>`,
      iconSize: [190, 38],
      iconAnchor: [16, 36],
    });
  }

  $effect(() => {
    if (!map || !leaflet) return;
    const renderMedals = () => {
      for (const marker of medalMarkers) marker.remove();
      const placed: import("leaflet").Point[] = [];
      medalMarkers = medals
        .slice()
        .sort((left, right) => {
          if (
            !left.isPower &&
            !right.isPower &&
            left.distance !== right.distance
          ) {
            return right.distance - left.distance;
          }
          return left.rank - right.rank;
        })
        .flatMap((medal) => {
          const coordinate = medalCoordinate(medal.endTime);
          if (!coordinate) return [];
          const point = map!.latLngToLayerPoint([coordinate[1], coordinate[0]]);
          if (placed.some((other) => point.distanceTo(other) < 44)) return [];
          placed.push(point);
          return leaflet!
            .marker([coordinate[1], coordinate[0]], {
              icon: medalIcon(leaflet!, medal.rank, medal.label),
              title: t("medal_title", { label: medal.label }),
              interactive: false,
              zIndexOffset: 500,
            })
            .addTo(map!);
        });
    };
    renderMedals();
    map.on("zoomend", renderMedals);
    return () => {
      map?.off("zoomend", renderMedals);
    };
  });

  $effect(() => {
    if (
      !map ||
      !leaflet ||
      !highlightCasing ||
      !highlightLine ||
      !highlightStart ||
      !highlightEnd ||
      !highlightPoint
    )
      return;
    const L = leaflet;
    const setRouteDimmed = (dimmed: boolean) => {
      for (const { line, opacity, dimmedOpacity } of routeLines) {
        line.setStyle({ opacity: dimmed ? dimmedOpacity : opacity });
      }
    };
    if (!highlight) {
      setRouteDimmed(false);
      highlightCasing.setLatLngs([]);
      highlightLine.setLatLngs([]);
      highlightStart.setStyle({ opacity: 0, fillOpacity: 0 });
      highlightEnd.setStyle({ opacity: 0, fillOpacity: 0 });
      highlightPoint.setStyle({ opacity: 0, fillOpacity: 0 });
      return;
    }

    const selected =
      highlight.endTime > highlight.startTime
        ? route.filter(
            (point) =>
              point.time >= highlight.startTime &&
              point.time <= highlight.endTime,
          )
        : [];
    const points = selected.map(({ coordinate }) =>
      L.latLng(coordinate[1], coordinate[0]),
    );
    // Fade the rest of the route so the selected stretch is the only strong line on the map.
    setRouteDimmed(points.length > 0);
    highlightCasing.setLatLngs(points);
    highlightLine.setLatLngs(points);
    if (points.length > 0) {
      highlightStart
        .setLatLng(points[0]!)
        .setStyle({ opacity: 1, fillOpacity: 1 });
      highlightEnd
        .setLatLng(points.at(-1)!)
        .setStyle({ opacity: 1, fillOpacity: 1 });
    } else {
      highlightStart.setStyle({ opacity: 0, fillOpacity: 0 });
      highlightEnd.setStyle({ opacity: 0, fillOpacity: 0 });
    }
    if (highlight.pointTime != null) {
      const point = route.reduce((closest, candidate) =>
        Math.abs(candidate.time - highlight.pointTime!) <
        Math.abs(closest.time - highlight.pointTime!)
          ? candidate
          : closest,
      );
      highlightPoint
        .setLatLng([point.coordinate[1], point.coordinate[0]])
        .setStyle({ opacity: 1, fillOpacity: 1 });
    } else {
      highlightPoint.setStyle({ opacity: 0, fillOpacity: 0 });
    }
  });

  onMount(() => {
    if (!container || !coordinates || coordinates.length < 2) return;

    const mapContainer = container;
    let wanted = false;
    let observer: ResizeObserver | undefined;
    let visibilityObserver: IntersectionObserver | undefined;
    let themeObserver: MutationObserver | undefined;

    const initialize = () => {
      wanted = true;
      void import("leaflet").then((L) => {
        if (!wanted || map) return;
        leaflet = L;
        map = L.map(mapContainer, {
          zoomControl: false,
          attributionControl: true,
          preferCanvas: true,
          dragging: !compact,
          scrollWheelZoom: !compact,
          doubleClickZoom: !compact,
          touchZoom: !compact,
          keyboard: !compact,
        });
        L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19,
          attribution: t("map_attribution"),
        }).addTo(map);
        if (!compact) L.control.zoom({ position: "bottomright" }).addTo(map);

        const points = coordinates.map(([longitude, latitude]) =>
          L.latLng(latitude, longitude),
        );
        const boundsLayer = L.polyline(points);

        if (mode === ActivityMapType.Heatmap) {
          // With sample times the heat shows where the time went; feed cards only have the
          // simplified track, so there it counts how often each place was passed.
          const timed = route.length >= 2;
          heatLayer(
            L,
            map,
            timed
              ? route.map(({ coordinate }) =>
                  L.latLng(coordinate[1], coordinate[0]),
                )
              : points,
            timed ? route.map(({ time }) => time) : null,
            compact ? { core: 1.5, halo: 3, warmth: 5 } : {},
          ).addTo(map);
        } else {
          const outline = L.polyline(points, {
            color: "#ffffff",
            weight: compact ? 7 : 9,
            opacity: 0.9,
            lineCap: "round",
          }).addTo(map);
          const routeLine = L.polyline(points, {
            color: "var(--chart-route)",
            weight: compact ? 4 : 5,
            opacity: 1,
            lineCap: "round",
          }).addTo(map);
          routeLines = [
            { line: outline, opacity: 0.9, dimmedOpacity: 0.5 },
            { line: routeLine, opacity: 1, dimmedOpacity: 0.4 },
          ];
          if (showEndpoints) {
            // HTML markers share their look with the legend beside the map.
            const endpoint = (kind: "start" | "finish") =>
              L.divIcon({
                className: `route-endpoint route-endpoint-${kind}`,
                iconSize: [18, 18],
                iconAnchor: [9, 9],
              });
            L.marker(points[0], {
              icon: endpoint("start"),
              interactive: false,
              keyboard: false,
            }).addTo(map);
            // On a loop the two meet; the finish stays on top.
            L.marker(points.at(-1)!, {
              icon: endpoint("finish"),
              interactive: false,
              keyboard: false,
              zIndexOffset: 100,
            }).addTo(map);
          }
        }

        const hitArea = L.polyline(points, {
          color: "#000",
          weight: 24,
          opacity: 0,
          interactive: true,
        }).addTo(map);
        const updatePoint = (event: import("leaflet").LeafletMouseEvent) => {
          const nearest = route.reduce(
            (closest, candidate) => {
              const candidatePoint = L.latLng(
                candidate.coordinate[1],
                candidate.coordinate[0],
              );
              const candidateDistance = candidatePoint.distanceTo(event.latlng);
              return candidateDistance < closest.distance
                ? { point: candidate, distance: candidateDistance }
                : closest;
            },
            { point: route[0], distance: Number.POSITIVE_INFINITY } as {
              point: (typeof route)[number];
              distance: number;
            },
          );
          onPointHover?.(nearest.point);
        };
        hitArea.on("mousemove mouseover", (event) =>
          updatePoint(event as import("leaflet").LeafletMouseEvent),
        );
        hitArea.on("mouseout", () => onPointHover?.(null));
        // Keep these layers alive and only replace their coordinates on hover.
        // Recreating layers and moving the tiled map made rapid split selection visibly stall.
        highlightCasing = L.polyline([], {
          color: "#fff",
          weight: compact ? 9 : 11,
          opacity: 1,
          lineCap: "round",
          lineJoin: "round",
          interactive: false,
        }).addTo(map);
        highlightLine = L.polyline([], {
          color: "var(--map-route-selected)",
          weight: compact ? 5 : 6,
          opacity: 1,
          lineCap: "round",
          lineJoin: "round",
          interactive: false,
        }).addTo(map);
        highlightStart = L.circleMarker([0, 0], {
          radius: 6,
          color: "#fff",
          weight: 2,
          opacity: 0,
          fillColor: "var(--map-route-selected)",
          fillOpacity: 0,
          interactive: false,
        }).addTo(map);
        highlightEnd = L.circleMarker([0, 0], {
          radius: 6,
          color: "#fff",
          weight: 2,
          opacity: 0,
          fillColor: "var(--map-route-selected)",
          fillOpacity: 0,
          interactive: false,
        }).addTo(map);
        highlightPoint = L.circleMarker([0, 0], {
          radius: 8,
          color: "#fff",
          weight: 3,
          opacity: 0,
          fillColor: "var(--map-route-point)",
          fillOpacity: 0,
          interactive: false,
        }).addTo(map);

        map.fitBounds(boundsLayer.getBounds(), { padding: [36, 36] });

        // Leaflet uses Canvas here, whose paint styles cannot resolve CSS variables.
        const sourceColors = new WeakMap<
          import("leaflet").Path,
          { color?: string; fillColor?: string }
        >();
        const applyColors = () => {
          const palette = getComputedStyle(mapContainer);
          map?.eachLayer((layer) => {
            if (!(layer instanceof L.Path)) return;
            const colors = sourceColors.get(layer) ?? {
              color: layer.options.color,
              fillColor: layer.options.fillColor,
            };
            sourceColors.set(layer, colors);
            const resolveColor = (value: string | undefined) =>
              value?.startsWith("var(")
                ? palette.getPropertyValue(value.slice(4, -1)).trim()
                : value;
            layer.setStyle({
              color: resolveColor(colors.color),
              fillColor: resolveColor(colors.fillColor),
            });
          });
        };
        applyColors();
        themeObserver = new MutationObserver(applyColors);
        themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ["data-theme"],
        });

        observer = new ResizeObserver(() => map?.invalidateSize());
        observer.observe(mapContainer);
      });
    };

    const teardown = () => {
      wanted = false;
      themeObserver?.disconnect();
      observer?.disconnect();
      map?.remove();
      // Leaflet leaves its scroll listener on the container, which would keep every removed map in memory.
      leaflet?.DomEvent.off(mapContainer);
      map = undefined;
      leaflet = undefined;
      highlightCasing = undefined;
      highlightLine = undefined;
      highlightStart = undefined;
      highlightEnd = undefined;
      highlightPoint = undefined;
      routeLines = [];
      medalMarkers = [];
    };

    if (compact && "IntersectionObserver" in window) {
      // Each map holds several megabytes of canvas, so a long feed keeps only the ones near the view.
      visibilityObserver = new IntersectionObserver(
        (entries) => {
          if (entries.at(-1)!.isIntersecting) initialize();
          else if (wanted) teardown();
        },
        { rootMargin: "600px 0px" },
      );
      visibilityObserver.observe(mapContainer);
    } else {
      initialize();
    }

    return () => {
      visibilityObserver?.disconnect();
      teardown();
    };
  });
</script>

{#if coordinates && coordinates.length >= 2}
  <div
    class:route-map-compact={compact}
    class:route-map-heat={mode === ActivityMapType.Heatmap}
    class="route-map"
    bind:this={container}
    role="region"
    aria-label={mode === ActivityMapType.Heatmap
      ? t("activity_density_map")
      : t("activity_route_map")}
  ></div>
{:else}
  <div
    class="flex h-full flex-col items-center justify-center gap-1 bg-kumo-elevated p-6 text-center text-kumo-subtle"
  >
    <MapPinOff size={26} strokeWidth={1.75} /><strong
      class="mt-2 text-base font-semibold text-kumo-default"
      >{t("no_gps_route")}</strong
    ><span class="text-base">{t("no_location_data")}</span>
  </div>
{/if}
