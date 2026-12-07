<script lang="ts">
  import { Archive, ArrowRight, Dumbbell, FileUp } from "@lucide/svelte";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import { t } from "#lib/i18n.ts";

  const choices = [
    {
      href: "/upload/activity",
      title: t("individual_activity_file"),
      description: t("upload_files"),
      icon: FileUp,
    },
    {
      href: "/upload/strava",
      title: t("strava_takeout"),
      description: t("activity_import_strava_description"),
      icon: Archive,
    },
    {
      href: "/upload/strengthlog",
      title: t("strength_import_file"),
      description: t("strength_import_hint"),
      icon: Dumbbell,
    },
  ];
</script>

<svelte:head><title>{t("upload_activity")} · Kondis</title></svelte:head>

<div class="mx-auto w-full max-w-3xl px-4 py-8 md:px-8 md:py-10">
  <PageHeader
    title={t("upload_activity")}
    description={t("upload_activity_page_description")}
  />

  <div class="grid gap-3">
    {#each choices as choice (choice.href)}
      <LayerCard
        as="a"
        href={choice.href}
        class="group flex items-center gap-4 px-5 py-5 hover:ring-kumo-interact"
      >
        <span
          class="grid size-12 shrink-0 place-items-center rounded-lg bg-signal-soft text-signal-text"
          ><choice.icon size={22} strokeWidth={1.75} /></span
        >
        <span class="grid min-w-0 flex-1 gap-1">
          <strong class="text-lg font-semibold">{choice.title}</strong>
          <span class="text-base text-kumo-subtle">{choice.description}</span>
        </span>
        <ArrowRight
          class="shrink-0 text-kumo-subtle group-hover:translate-x-0.5 group-hover:text-kumo-default"
          size={20}
        />
      </LayerCard>
    {/each}
  </div>
</div>
