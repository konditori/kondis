<script lang="ts">
  import { t } from "#lib/i18n.ts";
  import WarmupIcon from "./WarmupIcon.svelte";

  /* What stands in a logged set's circle: its number among the working sets, or that it is a warm-up or a drop set. */
  let { sets, index }: { sets: readonly { kind: string }[]; index: number } =
    $props();

  const kind = $derived(sets[index]?.kind);
</script>

{#if kind === "warmup"}
  <span title={t("strength_kind_warmup")}
    ><WarmupIcon size={18} /><span class="sr-only"
      >{t("strength_kind_warmup")}</span
    ></span
  >
{:else if kind === "drop"}
  <abbr title={t("strength_kind_drop")} class="no-underline"
    >{t("strength_drop_abbr")}</abbr
  >
{:else}
  {sets.slice(0, index + 1).filter(({ kind }) => kind === "working").length}
{/if}
