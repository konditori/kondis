<script lang="ts">
  import { invalidate } from "$app/navigation";
  import { ACCOUNT_DEPENDENCY, checkAccount } from "#lib/account.ts";
  import { fetchResponse, runRequest } from "#lib/effect.ts";

  import {
    Archive,
    Camera,
    Check,
    ChevronRight,
    Dumbbell,
    FolderInput,
    Plug,
    Trash2,
    Upload,
  } from "@lucide/svelte";
  import { Banner } from "kumo-svelte/components/banner";
  import { Button, LinkButton } from "kumo-svelte/components/button";
  import { Input } from "kumo-svelte/components/input";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { Radio } from "kumo-svelte/components/radio";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import { onDestroy, untrack } from "svelte";
  import type { UnitSystem } from "#lib/units.ts";
  import UserAvatar from "#lib/components/UserAvatar.svelte";
  import DataExports from "#lib/components/DataExports.svelte";
  import { DataExportScope } from "@kondis/sdk";
  import { userDisplayName } from "#lib/user-name.ts";
  import { t } from "#lib/i18n.ts";

  let { data, form } = $props();

  const imports = [
    {
      href: "/settings/import/strava",
      title: t("import_strava_title"),
      description: t("import_strava_description"),
      icon: Archive,
    },
    {
      href: "/settings/import/strengthlog",
      title: t("strength_import_title"),
      description: t("strength_import_hint"),
      icon: Dumbbell,
    },
    {
      href: "/settings/import/kondis",
      title: t("import_kondis_title"),
      description: t("import_kondis_description"),
      icon: FolderInput,
    },
  ];
  let selected = $state<UnitSystem>(untrack(() => data.unitSystem));
  const avatarUrl = $derived(data.user?.avatarUrl ?? null);
  /** How long to wait before each time the page asks whether a new picture is stored. */
  const AVATAR_WAITS_MS = [0, 500, 500, 1_000, 2_000, 4_000, 8_000];
  let left = false;
  onDestroy(() => (left = true));
  let avatarBusy = $state(false);
  let avatarError = $state("");
  let firstName = $state(untrack(() => data.user?.firstName ?? ""));
  let lastName = $state(untrack(() => data.user?.lastName ?? ""));
  let nameBusy = $state(false);
  let nameError = $state("");

  async function saveName() {
    nameBusy = true;
    nameError = "";
    try {
      const response = await runRequest(
        fetchResponse(fetch, "/api/v1/users/me", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            firstName: firstName.trim(),
            lastName: lastName.trim(),
          }),
        }),
      );
      if (!response.ok) throw new Error();
      const saved = (await response.json()) as {
        firstName: string;
        lastName: string;
      };
      firstName = saved.firstName;
      lastName = saved.lastName;
      window.location.reload();
    } catch {
      nameError = t("could_not_save_name");
    } finally {
      nameBusy = false;
    }
  }

  async function uploadAvatar(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    avatarBusy = true;
    avatarError = "";
    const body = new FormData();
    body.append("file", file);
    try {
      const response = await runRequest(
        fetchResponse(fetch, "/api/v1/users/me/avatar", {
          method: "POST",
          body,
        }),
      );
      if (!response.ok) throw new Error();
      const result = (await response.json()) as { avatarUrl: string };
      // The server may still have to scale it. The account gets this address once it has.
      for (const wait of AVATAR_WAITS_MS) {
        await new Promise((resolve) => setTimeout(resolve, wait));
        // The next page asks for the account by itself.
        if (left || !data.user) return;
        if ((await checkAccount(data.user)) === "changed" && !left)
          await invalidate(ACCOUNT_DEPENDENCY);
        if (avatarUrl === result.avatarUrl) return;
      }
      // Either it could not be read, or the server is busy and the picture shows later.
      avatarError = t("processing_taking_long");
    } catch {
      avatarError = t("could_not_save_profile_picture");
    } finally {
      avatarBusy = false;
      input.value = "";
    }
  }

  async function removeAvatar() {
    avatarBusy = true;
    avatarError = "";
    try {
      const response = await runRequest(
        fetchResponse(fetch, "/api/v1/users/me/avatar", {
          method: "DELETE",
        }),
      );
      if (!response.ok) throw new Error();
      await invalidate(ACCOUNT_DEPENDENCY);
    } catch {
      avatarError = t("could_not_remove_profile_picture");
    } finally {
      avatarBusy = false;
    }
  }
</script>

<svelte:head><title>{t("settings")} · Kondis</title></svelte:head>

{#snippet sectionIntro(title: string, description?: string)}
  <div class="grid content-start gap-1.5">
    <h2 class="text-lg font-semibold">{title}</h2>
    {#if description}<p class="text-base text-kumo-subtle">
        {description}
      </p>{/if}
  </div>
{/snippet}

<div class="mx-auto w-full max-w-4xl px-4 py-8 md:px-8 md:py-10">
  <PageHeader title={t("settings")} description={t("choose_activity_display")}>
    {#snippet actions()}
      <LinkButton href="/settings/strava" variant="secondary" icon={Upload}
        >{t("strava")}</LinkButton
      >
      <LinkButton href="/settings/connections" variant="secondary" icon={Plug}
        >{t("connected_apps")}</LinkButton
      >
    {/snippet}
  </PageHeader>

  <div class="divide-y divide-kumo-hairline border-t border-kumo-hairline">
    <section
      class="grid gap-4 py-8 md:grid-cols-[15rem_minmax(0,1fr)] md:gap-8"
    >
      {@render sectionIntro(t("your_name"), t("name_description"))}
      <LayerCard class="grid gap-5 px-5 py-4">
        <div class="grid gap-4 sm:grid-cols-2">
          <Input
            label={t("first_name")}
            bind:value={firstName}
            maxlength={80}
            autocomplete="given-name"
          />
          <Input
            label={t("last_name")}
            bind:value={lastName}
            maxlength={80}
            autocomplete="family-name"
          />
        </div>
        <div class="flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            icon={Check}
            loading={nameBusy}
            onclick={saveName}
            disabled={nameBusy || !firstName.trim() || !lastName.trim()}
            >{nameBusy ? t("saving") : t("save_name")}</Button
          >
          {#if nameError}<span class="text-base text-kumo-danger" role="alert"
              >{nameError}</span
            >{/if}
        </div>
      </LayerCard>
    </section>

    <section
      class="grid gap-4 py-8 md:grid-cols-[15rem_minmax(0,1fr)] md:gap-8"
    >
      {@render sectionIntro(
        t("profile_picture"),
        t("profile_picture_description"),
      )}
      <LayerCard class="flex flex-wrap items-center gap-5 px-5 py-4">
        <UserAvatar
          name={data.user ? userDisplayName(data.user) : t("you")}
          src={avatarUrl}
          size={72}
        />
        <div class="grid gap-3">
          <div class="flex flex-wrap items-center gap-2">
            <label
              class="inline-flex h-9 items-center gap-2 rounded-lg bg-kumo-base px-3 text-base font-medium text-kumo-default shadow-xs ring ring-kumo-line hover:bg-kumo-tint has-disabled:opacity-50 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-kumo-focus"
            >
              <Camera size={16} />
              {avatarBusy ? t("saving") : t("choose_picture")}
              <input
                class="sr-only"
                type="file"
                accept="image/jpeg,image/png,image/webp,image/heic,image/avif"
                onchange={uploadAvatar}
                disabled={avatarBusy}
              />
            </label>
            {#if avatarUrl}<Button
                variant="ghost"
                icon={Trash2}
                onclick={removeAvatar}
                disabled={avatarBusy}>{t("remove")}</Button
              >{/if}
          </div>
          {#if avatarError}<p class="text-base text-kumo-danger" role="alert">
              {avatarError}
            </p>{/if}
        </div>
      </LayerCard>
    </section>

    <form
      method="POST"
      class="grid gap-4 py-8 md:grid-cols-[15rem_minmax(0,1fr)] md:gap-8"
    >
      {@render sectionIntro(t("units_of_measurement"), t("units_account_hint"))}
      <LayerCard class="grid gap-5 px-5 py-4">
        <Radio
          name="unitSystem"
          legend={t("display_units")}
          appearance="card"
          orientation="horizontal"
          bind:value={selected}
          options={[
            { value: "metric", label: t("metric") },
            { value: "imperial", label: t("imperial") },
          ]}
        />
        <div class="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary">{t("save_preference")}</Button
          >
          {#if form?.saved}<span
              class="inline-flex items-center gap-1.5 text-base font-medium text-kumo-success"
              role="status"><Check size={16} /> {t("saved")}</span
            >{/if}
        </div>
        {#if form?.error}<Banner variant="error" text={t(form.error)} />{/if}
      </LayerCard>
    </form>

    <section
      class="grid gap-4 py-8 md:grid-cols-[15rem_minmax(0,1fr)] md:gap-8"
    >
      {@render sectionIntro(
        t("data_export_title"),
        t("data_export_description"),
      )}
      <DataExports scope={DataExportScope.User} />
    </section>

    <section
      class="grid gap-4 py-8 md:grid-cols-[15rem_minmax(0,1fr)] md:gap-8"
    >
      {@render sectionIntro(
        t("import_data_title"),
        t("import_data_description"),
      )}
      <LayerCard class="grid divide-y divide-kumo-hairline p-0">
        {#each imports as item (item.href)}
          <a
            href={item.href}
            class="group flex items-center gap-4 px-5 py-4 first:rounded-t-[inherit] last:rounded-b-[inherit] hover:bg-kumo-tint focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-kumo-focus"
          >
            <span
              class="grid size-10 shrink-0 place-items-center rounded-lg bg-signal-soft text-signal-text"
              ><item.icon size={20} strokeWidth={1.75} /></span
            >
            <span class="grid min-w-0 flex-1 gap-0.5">
              <strong class="text-base font-semibold text-kumo-default"
                >{item.title}</strong
              >
              <span class="text-base text-kumo-subtle">{item.description}</span>
            </span>
            <ChevronRight
              class="shrink-0 text-kumo-subtle group-hover:translate-x-0.5 group-hover:text-kumo-default motion-reduce:group-hover:translate-x-0"
              size={18}
            />
          </a>
        {/each}
      </LayerCard>
    </section>
  </div>
</div>
