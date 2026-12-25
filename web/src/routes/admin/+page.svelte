<script lang="ts">
  import { DataExportScope } from "@kondis/sdk";
  import { ExternalLink } from "@lucide/svelte";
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

  // The commands of the Restore section in the README inside every server export.
  const restoreSteps: { text: string; command?: string }[] = [
    {
      text: t("server_restore_step_extract"),
      command: "export KONDIS_EXPORT=/path/to/kondis-server-export",
    },
    { text: t("server_restore_step_empty") },
    {
      text: t("server_restore_step_access"),
      command: [
        "docker compose exec database \\",
        "  /docker-entrypoint-initdb.d/01-create-runtime-role.sh",
      ].join("\n"),
    },
    {
      text: t("server_restore_step_rows"),
      command: [
        "docker compose run --rm \\",
        '  --volume "$KONDIS_EXPORT":/restore:ro \\',
        "  kondis-migrate node dist/bin/restore.js /restore",
      ].join("\n"),
    },
    {
      text: t("server_restore_step_files"),
      command: [
        "docker compose run --rm --no-deps \\",
        '  --volume "$KONDIS_EXPORT/files":/import:ro \\',
        "  kondis-server node import-media.mjs /import",
      ].join("\n"),
    },
    { text: t("server_restore_step_start"), command: "docker compose up -d" },
  ];
  const RESTORE_GUIDE =
    "https://docs.kondis.org/docs/install/backups#restore-an-export";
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

  <section class="grid gap-4 py-8 md:grid-cols-[15rem_minmax(0,1fr)] md:gap-8">
    {@render sectionIntro(
      t("server_restore_title"),
      t("server_restore_description"),
    )}
    <LayerCard class="grid gap-5 px-5 py-5">
      <ol class="grid gap-5">
        {#each restoreSteps as step, index (step.text)}
          <li class="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3 gap-y-2">
            <span
              class="grid size-7 place-items-center rounded-full bg-kumo-fill text-sm font-semibold text-kumo-default tabular-nums"
              aria-hidden="true">{index + 1}</span
            >
            <p class="self-center text-base text-kumo-default">{step.text}</p>
            {#if step.command}
              <pre
                class="col-start-2 overflow-x-auto rounded-lg bg-kumo-fill px-3 py-2.5 text-sm leading-relaxed text-kumo-default"><code
                  >{step.command}</code
                ></pre>
            {/if}
          </li>
        {/each}
      </ol>
      <a
        class="inline-flex w-max items-center gap-1.5 text-base font-medium text-kumo-link hover:underline"
        href={RESTORE_GUIDE}
        target="_blank"
        rel="noreferrer"
        >{t("server_restore_guide")}
        <ExternalLink size={15} aria-hidden="true" /></a
      >
    </LayerCard>
  </section>
</div>
