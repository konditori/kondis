<script lang="ts">
  import { DataExportScope } from "@kondis/sdk";
  import { Badge } from "kumo-svelte/components/badge";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import DataExports from "#lib/components/DataExports.svelte";
  import { t } from "#lib/i18n.ts";

  let { data } = $props();

  const REGISTRATION_VARIABLE = "KONDIS_REGISTRATION_ENABLED";
  // Split around the variable name so it can be set in code type.
  const envHint = t("admin_signups_env", {
    variable: REGISTRATION_VARIABLE,
  }).split(REGISTRATION_VARIABLE);
</script>

<svelte:head
  ><title>{t("admin_server")} · {t("administration")} · Kondis</title
  ></svelte:head
>

{#snippet sectionIntro(title: string, description: string)}
  <div class="grid content-start gap-1.5">
    <h2 class="text-lg font-semibold">{title}</h2>
    <p class="text-base text-kumo-subtle">{description}</p>
  </div>
{/snippet}

<div
  class="max-w-4xl divide-y divide-kumo-hairline border-t border-kumo-hairline"
>
  <section class="grid gap-4 py-8 md:grid-cols-[15rem_minmax(0,1fr)] md:gap-8">
    {@render sectionIntro(
      t("admin_signups_title"),
      t("admin_signups_description"),
    )}
    <LayerCard class="grid gap-3 px-5 py-4">
      {#if data.registrationEnabled !== null}
        <p class="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Badge variant={data.registrationEnabled ? "success" : "secondary"}
            >{data.registrationEnabled
              ? t("admin_signups_open")
              : t("admin_signups_closed")}</Badge
          >
          <span class="text-base text-kumo-default"
            >{data.registrationEnabled
              ? t("admin_signups_open_detail")
              : t("admin_signups_closed_detail")}</span
          >
        </p>
      {/if}
      <p class="text-base text-kumo-subtle">
        {#each envHint as part, index}{#if index > 0}<code
              class="rounded bg-kumo-fill px-1 py-0.5 text-[0.9em] text-kumo-default"
              >{REGISTRATION_VARIABLE}</code
            >{/if}{part}{/each}
      </p>
    </LayerCard>
  </section>

  <section class="grid gap-4 py-8 md:grid-cols-[15rem_minmax(0,1fr)] md:gap-8">
    {@render sectionIntro(
      t("server_export_title"),
      t("server_export_description"),
    )}
    <DataExports scope={DataExportScope.Server} />
  </section>
</div>
