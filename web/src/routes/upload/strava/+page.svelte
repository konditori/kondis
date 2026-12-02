<script lang="ts">
  import StravaTakeoutImport from "#lib/components/StravaTakeoutImport.svelte";
  import { t } from "#lib/i18n.ts";

  let { data } = $props();
</script>

<svelte:head><title>{t("strava_takeout")} · Kondis</title></svelte:head>

<div class="mx-auto w-full max-w-3xl px-4 py-8 md:px-8 md:py-10">
  <StravaTakeoutImport />
</div>
