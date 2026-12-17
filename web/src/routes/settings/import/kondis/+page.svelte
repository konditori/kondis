<script lang="ts">
  import TakeoutImport from "#lib/components/TakeoutImport.svelte";
  import { t } from "#lib/i18n.ts";
</script>

<svelte:head><title>{t("import_kondis_title")} · Kondis</title></svelte:head>

<div class="mx-auto w-full max-w-3xl px-4 py-8 md:px-8 md:py-10">
  <TakeoutImport source="kondis" />
</div>
