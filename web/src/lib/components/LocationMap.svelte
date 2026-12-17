<script lang="ts">
  import { onMount } from "svelte";
  import { t } from "#lib/i18n.ts";

  let {
    location,
  }: {
    location: { latitude: number; longitude: number };
  } = $props();
  let container = $state<HTMLDivElement>();

  // A single place, for an activity with no route: a strength workout, or a recording that got one GPS fix.
  onMount(() => {
    if (!container) return;
    const mapContainer = container;
    const { latitude, longitude } = location;
    let disposed = false;
    let map: import("leaflet").Map | undefined;
    let observer: ResizeObserver | undefined;

    void import("leaflet").then((L) => {
      if (disposed) return;
      map = L.map(mapContainer, {
        zoomControl: false,
        attributionControl: true,
        scrollWheelZoom: false,
      }).setView([latitude, longitude], 15);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: t("map_attribution"),
      }).addTo(map);
      L.control.zoom({ position: "bottomright" }).addTo(map);
      L.marker([latitude, longitude], {
        icon: L.divIcon({
          className: "location-pin",
          html: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 10c0 4.99-5.54 10.19-7.4 11.8a1 1 0 0 1-1.2 0C9.54 20.19 4 14.99 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/></svg>`,
          iconSize: [34, 34],
          iconAnchor: [17, 32],
        }),
        interactive: false,
        keyboard: false,
      }).addTo(map);

      observer = new ResizeObserver(() => map?.invalidateSize());
      observer.observe(mapContainer);
    });

    return () => {
      disposed = true;
      observer?.disconnect();
      map?.remove();
    };
  });
</script>

<div
  class="route-map"
  bind:this={container}
  role="region"
  aria-label={t("activity_location_map")}
></div>
