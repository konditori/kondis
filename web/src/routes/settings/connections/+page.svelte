<script lang="ts">
  import { fetchResponse, runRequest } from "#lib/effect.ts";

  import { onMount } from "svelte";
  import { Banner } from "kumo-svelte/components/banner";
  import { Button } from "kumo-svelte/components/button";
  import { ClipboardText } from "kumo-svelte/components/clipboard-text";
  import { Input } from "kumo-svelte/components/input";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { Loader } from "kumo-svelte/components/loader";
  import { Radio } from "kumo-svelte/components/radio";
  import { Tabs } from "kumo-svelte/components/tabs";
  import { TagInput } from "kumo-svelte/components/tag-input";
  import { ArrowLeft } from "@lucide/svelte";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import PermissionPicker from "#lib/components/PermissionPicker.svelte";
  import { dateTimeFormat } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";
  import {
    describeScopes,
    isIpRange,
    type PermissionGroup,
  } from "#lib/permissions.ts";

  type Connection = {
    id: string;
    name: string;
    kind: string;
    // The OAuth resource the app was approved for: the MCP URL or the REST API URL. Keys have none.
    resource: string | null;
    scopes: string[];
    // Empty when the connection works from any address.
    allowedIps: string[];
    expiresAt: string;
    lastUsedAt: string | null;
    revokedAt: string | null;
  };
  let connections = $state<Connection[]>([]);
  let endpoint = $state<string | null>(null);
  let apiEndpoint = $state<string | null>(null);
  let name = $state("");
  let catalog = $state<PermissionGroup[]>([]);
  let selected = $state(["profile:read", "activities:read"]);
  const expiryPresets = [
    { value: "7", label: t("key_expiration_7_days") },
    { value: "30", label: t("key_expiration_30_days") },
    { value: "90", label: t("key_expiration_90_days") },
    { value: "365", label: t("key_expiration_1_year") },
    { value: "custom", label: t("key_expiration_custom") },
  ];
  let expiry = $state("90");
  let customDays = $state(90);
  const expiresInDays = $derived(
    expiry === "custom" ? Number(customDays) : Number(expiry),
  );
  const expiresOn = $derived(
    Number.isInteger(expiresInDays) &&
      expiresInDays >= 1 &&
      expiresInDays <= 365
      ? dateTimeFormat({ dateStyle: "medium" }).format(
          Date.now() + expiresInDays * 86_400_000,
        )
      : null,
  );
  let allowedIps = $state<string[]>([]);
  let ipField = $state<HTMLElement>();
  let secret = $state("");
  let error = $state("");
  let busy = $state(false);
  let loaded = $state(false);
  let timezone = $state(Intl.DateTimeFormat().resolvedOptions().timeZone);
  let units = $state("metric");
  let saved = $state(false);

  async function request(path: string, init?: RequestInit) {
    const response = await runRequest(
      fetchResponse(fetch, `/api/v1/connections${path}`, init),
    );
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.message ?? t("could_not_update_connections"));
    }
    return response.status === 204 ? null : response.json();
  }
  async function refresh() {
    const result = await request("");
    connections = result.connections;
    endpoint = result.endpoint;
    catalog = result.permissions ?? [];
    apiEndpoint = result.apiEndpoint ?? `${window.location.origin}/api/v1`;
  }
  const connectionKind = (connection: Connection) =>
    connection.kind !== "oauth"
      ? t("api_key")
      : connection.resource?.endsWith("/mcp")
        ? t("connected_assistant")
        : t("connected_app");
  onMount(() => {
    void Promise.all([
      refresh(),
      request("/preferences").then((p) => {
        timezone = p.timezone;
        units = p.units;
      }),
    ])
      .catch((e) => {
        error = e.message;
      })
      .finally(() => {
        loaded = true;
      });
  });
  async function create() {
    error = "";
    secret = "";
    // Valid entries commit when the field loses focus, so text still in it is an address the key would not get.
    const pending = ipField?.querySelector("input")?.value.trim();
    if (pending) {
      error = t("allowed_ips_invalid", { value: pending });
      return;
    }
    busy = true;
    try {
      const result = await request("", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          scopes: selected,
          expiresInDays,
          allowedIps,
        }),
      });
      secret = result.secret;
      name = "";
      allowedIps = [];
      await refresh();
    } catch (e) {
      error = e instanceof Error ? e.message : t("could_not_create_key");
    } finally {
      busy = false;
    }
  }
  async function revoke(id: string) {
    busy = true;
    error = "";
    try {
      await request(`/${id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
      });
      await refresh();
    } catch (e) {
      error = e instanceof Error ? e.message : t("could_not_revoke_connection");
    } finally {
      busy = false;
    }
  }
  async function savePreferences() {
    busy = true;
    error = "";
    saved = false;
    try {
      await request("/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timezone, units }),
      });
      saved = true;
    } catch (e) {
      error = e instanceof Error ? e.message : t("could_not_save_preferences");
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head><title>{t("connected_apps")} · Kondis</title></svelte:head>

{#snippet sectionIntro(title: string, description?: string)}
  <div class="grid content-start gap-1.5">
    <h2 class="text-lg font-semibold">{title}</h2>
    {#if description}<p class="text-base text-kumo-subtle">
        {description}
      </p>{/if}
  </div>
{/snippet}

{#snippet copyable(value: string)}
  <ClipboardText
    class="w-full"
    text={value}
    tooltip={{
      text: t("copy_to_clipboard"),
      copiedText: t("copied_to_clipboard"),
    }}
    labels={{ copyAction: t("copy_to_clipboard") }}
  />
{/snippet}

<div class="mx-auto w-full max-w-4xl px-4 py-8 md:px-8 md:py-10">
  <PageHeader
    title={t("connected_apps")}
    description={t("connected_apps_description")}
  >
    {#snippet lead()}
      <a
        class="inline-flex w-max items-center gap-1.5 text-base font-medium text-kumo-subtle hover:text-kumo-default"
        href="/settings"><ArrowLeft size={16} /> {t("settings")}</a
      >
    {/snippet}
  </PageHeader>

  {#if error}<Banner class="mb-6" variant="error" text={error} />{/if}

  {#if !loaded}
    <p class="flex items-center gap-2 text-base text-kumo-subtle">
      <Loader size="sm" />
      {t("loading_connections")}
    </p>
  {:else}
    <div class="divide-y divide-kumo-hairline border-t border-kumo-hairline">
      <section
        class="grid gap-4 py-8 md:grid-cols-[15rem_minmax(0,1fr)] md:gap-8"
      >
        {@render sectionIntro(
          t("create_an_api_key"),
          t("create_api_key_description"),
        )}
        <LayerCard class="grid gap-5 px-5 py-4">
          {#if apiEndpoint}
            <div class="grid gap-2">
              <span class="text-base font-medium">{t("api_url")}</span>
              {@render copyable(apiEndpoint)}
            </div>
          {/if}
          <form
            class="grid gap-5"
            onsubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <Input
              label={t("connection_name")}
              bind:value={name}
              required
              maxlength={80}
              placeholder={t("connection_name_placeholder")}
            />
            <PermissionPicker {catalog} bind:selected />
            <div class="grid gap-2">
              <span id="key-expiration" class="text-base font-medium"
                >{t("key_expiration")}</span
              >
              <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
                <Tabs
                  variant="segmented"
                  aria-labelledby="key-expiration"
                  tabs={expiryPresets}
                  bind:value={expiry}
                />
                {#if expiry === "custom"}
                  <Input
                    class="w-24"
                    aria-label={t("key_expiration_days")}
                    type="number"
                    bind:value={customDays}
                    min={1}
                    max={365}
                    required
                  />
                {/if}
              </div>
              {#if expiresOn}<p class="text-base text-kumo-subtle">
                  {t("key_expires_on", { date: expiresOn })}
                </p>{/if}
            </div>
            <div bind:this={ipField}>
              <TagInput
                label={t("allowed_ips")}
                description={t("allowed_ips_description")}
                placeholder={t("allowed_ips_placeholder")}
                bind:value={allowedIps}
                validateValue={(value) => isIpRange(value)}
                maxValues={20}
                labels={{
                  input: t("allowed_ips"),
                  removeValue: (value) => t("allowed_ips_remove", { value }),
                  invalidValue: (value) => t("allowed_ips_invalid", { value }),
                  maxValuesReached: (max) => t("allowed_ips_limit", { max }),
                }}
              />
            </div>
            <Button
              class="w-max"
              type="submit"
              variant="primary"
              loading={busy}
              disabled={busy || selected.length === 0}
              >{t("create_api_key")}</Button
            >
          </form>
          {#if secret}
            <div
              class="grid gap-3 rounded-lg bg-kumo-warning-tint px-4 py-3"
              role="status"
            >
              <p class="text-base font-medium text-kumo-default">
                {t("copy_key_once")}
              </p>
              <span class="sr-only">{t("new_api_key")}</span>
              {@render copyable(secret)}
              <Button
                class="w-max"
                size="sm"
                variant="secondary"
                onclick={() => {
                  secret = "";
                }}>{t("dismiss_key")}</Button
              >
            </div>
          {/if}
        </LayerCard>
      </section>

      <section
        class="grid gap-4 py-8 md:grid-cols-[15rem_minmax(0,1fr)] md:gap-8"
      >
        {@render sectionIntro(t("your_connections"))}
        {#if connections.length === 0}
          <p class="text-base text-kumo-subtle">{t("no_connected_apps")}</p>
        {:else}
          <LayerCard class="divide-y divide-kumo-hairline">
            {#each connections as connection (connection.id)}
              <article
                class="flex flex-wrap items-start justify-between gap-4 px-5 py-4"
              >
                <div class="grid min-w-0 gap-1">
                  <h3 class="text-base font-semibold">{connection.name}</h3>
                  <p class="text-base text-kumo-subtle">
                    {connectionKind(connection)} · {connection.revokedAt
                      ? t("revoked")
                      : `${t("expires")} ${dateTimeFormat({ dateStyle: "medium" }).format(new Date(connection.expiresAt))}`}
                  </p>
                  <ul class="grid text-base text-kumo-default">
                    {#each describeScopes(connection.scopes, catalog) as line (line)}
                      <li>{line}</li>
                    {/each}
                  </ul>
                  {#if connection.allowedIps?.length}<p
                      class="text-base text-kumo-subtle"
                    >
                      {t("connection_allowed_ips", {
                        ranges: connection.allowedIps.join(", "),
                      })}
                    </p>{/if}
                  {#if connection.lastUsedAt}<p
                      class="text-base text-kumo-subtle"
                    >
                      {t("last_used")}
                      {dateTimeFormat({
                        dateStyle: "medium",
                        timeStyle: "short",
                      }).format(new Date(connection.lastUsedAt))}
                    </p>{/if}
                </div>
                {#if !connection.revokedAt}<Button
                    size="sm"
                    variant="secondary-destructive"
                    disabled={busy}
                    onclick={() => revoke(connection.id)}
                    >{t("revoke_access")}</Button
                  >{/if}
              </article>
            {/each}
          </LayerCard>
        {/if}
      </section>

      <section
        class="grid gap-4 py-8 md:grid-cols-[15rem_minmax(0,1fr)] md:gap-8"
      >
        {@render sectionIntro(
          t("connect_an_assistant"),
          endpoint
            ? t("connect_an_assistant_description")
            : t("mcp_disabled_description"),
        )}
        {#if endpoint}
          <LayerCard class="grid gap-2 px-5 py-4">
            <span class="text-base font-medium">{t("mcp_server_url")}</span>
            {@render copyable(endpoint)}
          </LayerCard>
        {/if}
      </section>

      <form
        class="grid gap-4 py-8 md:grid-cols-[15rem_minmax(0,1fr)] md:gap-8"
        onsubmit={(e) => {
          e.preventDefault();
          void savePreferences();
        }}
      >
        {@render sectionIntro(
          t("assistant_preferences"),
          t("assistant_preferences_description"),
        )}
        <LayerCard class="grid gap-5 px-5 py-4">
          <Input
            label={t("timezone")}
            bind:value={timezone}
            required
            placeholder={t("timezone_placeholder")}
          />
          <Radio
            legend={t("preferred_display_units")}
            appearance="card"
            orientation="horizontal"
            bind:value={units}
            options={[
              { value: "metric", label: t("metric") },
              { value: "imperial", label: t("imperial") },
            ]}
          />
          <div class="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" disabled={busy}
              >{t("save_preferences")}</Button
            >
            {#if saved}<span
                class="text-base font-medium text-kumo-success"
                role="status">{t("preferences_saved")}</span
              >{/if}
          </div>
        </LayerCard>
      </form>
    </div>
  {/if}
</div>
