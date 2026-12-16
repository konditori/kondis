<script lang="ts">
  import { fetchResponse, runRequest } from "#lib/effect.ts";

  import { onMount } from "svelte";
  import { t } from "#lib/i18n.ts";
  let clientName = $state("");
  let scopes = $state<string[]>([]);
  let audience = $state<"api" | "mcp" | null>(null);
  let returnHost = $state("");
  let request = $state<Record<string, string>>({});
  let error = $state("");
  let busy = $state(false);
  onMount(() => {
    void runRequest(
      fetchResponse(
        fetch,
        `/api/v1/connections/authorize${window.location.search}`,
      ),
    )
      .then(async (response) => {
        if (!response.ok) throw new Error(t("authorization_request_invalid"));
        const data = await response.json();
        clientName = data.clientName;
        scopes = data.scopes;
        audience = data.audience ?? null;
        request = data.request;
        returnHost = new URL(data.request.redirect_uri).host;
      })
      .catch((e) => {
        error = e.message;
      });
  });
  async function decide(allow: boolean) {
    busy = true;
    error = "";
    try {
      const response = await runRequest(
        fetchResponse(fetch, "/api/v1/connections/authorize", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ request, allow }),
        }),
      );
      if (!response.ok) throw new Error(t("could_not_authorize_app"));
      window.location.assign((await response.json()).redirect);
    } catch (e) {
      error = e instanceof Error ? e.message : t("could_not_authorize_app");
      busy = false;
    }
  }
  const labels: Record<string, string> = {
    "profile:read": t("authorization_scope_profile"),
    "activities:read": t("authorization_scope_activities"),
    "location:read": t("authorization_scope_location"),
    "activities:write": t("authorization_scope_write"),
    "activities:import": t("authorization_scope_import"),
  };
  import { Button } from "kumo-svelte/components/button";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { Banner } from "kumo-svelte/components/banner";
  import { Check } from "@lucide/svelte";
</script>

<svelte:head
  ><title>{t("authorize_an_app")} · Kondis</title><meta
    name="referrer"
    content="no-referrer"
  /></svelte:head
>
<div class="mx-auto grid w-full max-w-lg gap-6 px-4 py-12 md:py-16">
  <div class="grid gap-2">
    <h1 class="text-3xl font-semibold text-balance">
      {t("connect_app", { app: clientName || t("an_app") })}
    </h1>
    {#if audience}<p class="text-base text-kumo-subtle">
        {audience === "mcp"
          ? t("authorization_via_mcp")
          : t("authorization_via_api")}
      </p>{/if}
  </div>
  {#if error}<Banner variant="error" text={error} />{/if}
  {#if clientName}
    <LayerCard class="grid gap-4 px-5 py-4">
      <p class="text-base font-medium">{t("app_requesting_permission")}</p>
      <ul class="grid gap-2">
        {#each scopes as scope (scope)}<li
            class="flex items-start gap-2 text-base"
          >
            <span class="flex h-lh items-center text-kumo-success"
              ><Check size={16} /></span
            >{labels[scope] ?? scope}
          </li>{/each}
      </ul>
      <p class="text-base text-kumo-subtle">{t("revoke_access_anytime")}</p>
    </LayerCard>
    {#if returnHost}<p class="text-base text-kumo-subtle">
        {t("authorization_return_to", { host: returnHost })}
      </p>{/if}
    <div class="flex flex-wrap gap-2">
      <Button variant="primary" disabled={busy} onclick={() => decide(true)}
        >{t("allow_access")}</Button
      >
      <Button variant="secondary" disabled={busy} onclick={() => decide(false)}
        >{t("deny_access")}</Button
      >
    </div>
  {:else if !error}<p class="text-base text-kumo-subtle">
      {t("loading_request")}
    </p>{/if}
</div>
