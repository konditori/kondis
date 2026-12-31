<script lang="ts">
  import { t } from "#lib/i18n.ts";

  let { paused }: { paused: boolean } = $props();
</script>

<span
  class="grid h-5 shrink-0 place-items-center rounded-full bg-kumo-danger px-2 pb-0.5 text-xs leading-none font-semibold text-white"
  >{paused ? t("paused") : t("live")}</span
>
