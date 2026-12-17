<script lang="ts">
  import { runRequest } from "#lib/effect.ts";

  import { onMount } from "svelte";
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { ArrowLeft, ExternalLink, Link2, Trash2 } from "@lucide/svelte";
  import { Banner } from "kumo-svelte/components/banner";
  import { Button, LinkButton } from "kumo-svelte/components/button";
  import { ClipboardText } from "kumo-svelte/components/clipboard-text";
  import { Input } from "kumo-svelte/components/input";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { Loader } from "kumo-svelte/components/loader";
  import { SensitiveInput } from "kumo-svelte/components/sensitive-input";
  import { getSdkRequestOptions } from "#lib/api.ts";
  import {
    stravaControllerAuthorize,
    stravaControllerCompleteAuthorization,
    stravaControllerGetConnection,
    stravaControllerRemoveApplication,
    stravaControllerRemoveSession,
    stravaControllerSaveApplication,
    stravaControllerSaveSession,
    type StravaConnectionDtoOutput,
  } from "@kondis/sdk/effect";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import { t } from "#lib/i18n.ts";
  import { serverMessage, stravaReturnPath } from "#lib/strava.ts";

  let connection = $state<StravaConnectionDtoOutput | null>(null);
  let loaded = $state(false);
  let error = $state("");
  let notice = $state("");
  let busy = $state<"" | "application" | "authorize" | "session" | "remove">(
    "",
  );
  let clientId = $state("");
  let clientSecret = $state("");
  let cookie = $state("");

  // Strava wants the bare host name here, without a scheme or port.
  const callbackDomain = $derived(page.url.hostname);
  const methodText = $derived.by(() => {
    if (!connection?.method) return t("strava_status_none");
    if (connection.method === "session") return t("strava_status_session");
    return connection.api.athleteName
      ? t("strava_status_api_athlete", { name: connection.api.athleteName })
      : t("strava_status_api");
  });

  // A change gives back the updated connection, or nothing when it leaves the page.
  type Change = Promise<StravaConnectionDtoOutput | void>;

  async function run(kind: typeof busy, action: () => Change) {
    busy = kind;
    error = "";
    notice = "";
    try {
      const result = await action();
      if (result) connection = result;
      return true;
    } catch (failure) {
      error = serverMessage(failure, t("strava_could_not_update"));
      return false;
    } finally {
      busy = "";
    }
  }

  // Strava sends the user back here with ?code=… after they approve the application, or ?error=… when they don't.
  async function finishAuthorization(params: URLSearchParams) {
    const code = params.get("code");
    const state = params.get("state");
    const denied = params.get("error");
    if (!code && !denied) return;
    await goto(stravaReturnPath, { replaceState: true });
    if (denied || !code || !state) {
      error = t("strava_authorization_denied");
      return;
    }
    const done = await run("authorize", () =>
      runRequest(
        stravaControllerCompleteAuthorization(
          {
            stravaAuthorizeCompleteDto: {
              code,
              state,
              scope: params.get("scope") ?? "",
            },
          },
          getSdkRequestOptions(),
        ),
      ),
    );
    if (done) notice = t("strava_authorized");
  }

  onMount(() => {
    const params = new URLSearchParams(page.url.search);
    void runRequest(stravaControllerGetConnection(getSdkRequestOptions()))
      .then((result) => {
        connection = result;
        clientId = result.api.clientId ?? "";
      })
      .catch((failure) => {
        error = serverMessage(failure, t("strava_could_not_load"));
      })
      .finally(() => {
        loaded = true;
        void finishAuthorization(params);
      });
  });

  async function connect() {
    const redirectUri = new URL(stravaReturnPath, page.url.origin).href;
    await run("authorize", async () => {
      const { url } = await runRequest(
        stravaControllerAuthorize(
          { stravaAuthorizeDto: { redirectUri } },
          getSdkRequestOptions(),
        ),
      );
      window.location.assign(url);
    });
  }

  async function saveApplication() {
    const saved = await run("application", () =>
      runRequest(
        stravaControllerSaveApplication(
          {
            stravaApplicationDto: {
              clientId: clientId.trim(),
              clientSecret: clientSecret.trim(),
            },
          },
          getSdkRequestOptions(),
        ),
      ),
    );
    if (!saved) return;
    clientSecret = "";
    await connect();
  }

  async function removeApplication() {
    if (!window.confirm(t("strava_remove_application_confirm"))) return;
    const removed = await run("remove", () =>
      runRequest(stravaControllerRemoveApplication(getSdkRequestOptions())),
    );
    if (removed) clientId = "";
  }

  async function saveSession() {
    const saved = await run("session", () =>
      runRequest(
        stravaControllerSaveSession(
          { stravaSessionDto: { cookie: cookie.trim() } },
          getSdkRequestOptions(),
        ),
      ),
    );
    if (!saved) return;
    cookie = "";
    notice = t("strava_session_saved_notice");
  }

  async function removeSession() {
    await run("remove", () =>
      runRequest(stravaControllerRemoveSession(getSdkRequestOptions())),
    );
  }
</script>

<svelte:head><title>{t("strava")} · Kondis</title></svelte:head>

{#snippet sectionIntro(title: string, description: string)}
  <div class="grid content-start gap-1.5">
    <h2 class="text-lg font-semibold">{title}</h2>
    <p class="text-base text-kumo-subtle">{description}</p>
  </div>
{/snippet}

<div class="mx-auto w-full max-w-4xl px-4 py-8 md:px-8 md:py-10">
  <PageHeader
    title={t("strava")}
    description={t("strava_settings_description")}
  >
    {#snippet lead()}
      <a
        class="inline-flex w-max items-center gap-1.5 text-base font-medium text-kumo-subtle hover:text-kumo-default"
        href="/settings"><ArrowLeft size={16} /> {t("settings")}</a
      >
    {/snippet}
  </PageHeader>

  {#if error}<Banner class="mb-6" variant="error" text={error} />{/if}
  {#if notice}<Banner class="mb-6" text={notice} />{/if}

  {#if !loaded}
    <p class="flex items-center gap-2 text-base text-kumo-subtle">
      <Loader size="sm" />
      {t("loading")}
    </p>
  {:else if connection}
    <div class="divide-y divide-kumo-hairline border-t border-kumo-hairline">
      <section
        class="grid gap-4 py-8 md:grid-cols-[15rem_minmax(0,1fr)] md:gap-8"
        aria-live="polite"
      >
        {@render sectionIntro(
          t("strava_status"),
          t("strava_status_description"),
        )}
        <div class="flex items-start gap-3 py-1">
          <span
            class={[
              "mt-2 size-2.5 shrink-0 rounded-full",
              connection.method ? "bg-kumo-success" : "bg-kumo-line",
            ]}
            aria-hidden="true"
          ></span>
          <p class="text-lg text-pretty">{methodText}</p>
        </div>
      </section>

      <section
        class="grid gap-4 py-8 md:grid-cols-[15rem_minmax(0,1fr)] md:gap-8"
      >
        {@render sectionIntro(
          t("strava_api_title"),
          t("strava_api_description"),
        )}
        <LayerCard class="grid gap-5 px-5 py-4">
          {#if connection.api.connected}
            <div class="flex flex-wrap items-center justify-between gap-3">
              <p class="text-base font-medium">
                {connection.api.athleteName
                  ? t("strava_connected_as", {
                      name: connection.api.athleteName,
                    })
                  : t("strava_connected")}
              </p>
              <div class="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  icon={Link2}
                  loading={busy === "authorize"}
                  disabled={busy !== ""}
                  onclick={connect}>{t("strava_connect_again")}</Button
                >
                <Button
                  variant="secondary-destructive"
                  icon={Trash2}
                  disabled={busy !== ""}
                  onclick={removeApplication}
                  >{t("strava_remove_application")}</Button
                >
              </div>
            </div>
          {:else}
            <ol
              class="grid list-decimal gap-4 pl-5 text-base marker:text-kumo-subtle"
            >
              <li class="pl-1">
                <div class="grid gap-2">
                  <span>{t("strava_api_step_create")}</span>
                  <LinkButton
                    class="w-max"
                    size="sm"
                    variant="secondary"
                    icon={ExternalLink}
                    href="https://www.strava.com/settings/api"
                    external>{t("strava_open_api_settings")}</LinkButton
                  >
                </div>
              </li>
              <li class="pl-1">
                <div class="grid gap-2">
                  <span>{t("strava_api_step_domain")}</span>
                  <ClipboardText
                    class="w-full"
                    text={callbackDomain}
                    tooltip={{
                      text: t("copy_to_clipboard"),
                      copiedText: t("copied_to_clipboard"),
                    }}
                    labels={{ copyAction: t("copy_to_clipboard") }}
                  />
                </div>
              </li>
              <li class="pl-1">{t("strava_api_step_credentials")}</li>
            </ol>
            <form
              class="grid gap-4"
              onsubmit={(event) => {
                event.preventDefault();
                void saveApplication();
              }}
            >
              <div class="grid gap-4 sm:grid-cols-2">
                <Input
                  label={t("strava_client_id")}
                  bind:value={clientId}
                  inputmode="numeric"
                  autocomplete="off"
                  maxlength={20}
                />
                <SensitiveInput
                  label={t("strava_client_secret")}
                  bind:value={clientSecret}
                  autocomplete="off"
                />
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <Button
                  type="submit"
                  variant="primary"
                  icon={Link2}
                  loading={busy === "application" || busy === "authorize"}
                  disabled={busy !== "" ||
                    !clientId.trim() ||
                    !clientSecret.trim()}>{t("strava_save_and_connect")}</Button
                >
                {#if connection.api.clientId}
                  <Button
                    variant="ghost"
                    icon={Trash2}
                    disabled={busy !== ""}
                    onclick={removeApplication}
                    >{t("strava_remove_application")}</Button
                  >
                {/if}
              </div>
            </form>
          {/if}
        </LayerCard>
      </section>

      <section
        class="grid gap-4 py-8 md:grid-cols-[15rem_minmax(0,1fr)] md:gap-8"
      >
        {@render sectionIntro(
          t("strava_session_title"),
          t("strava_session_description"),
        )}
        <LayerCard class="grid gap-5 px-5 py-4">
          {#if connection.session.saved}
            <div class="flex flex-wrap items-start justify-between gap-3">
              <p class="max-w-prose text-base">{t("strava_session_saved")}</p>
              <Button
                variant="secondary-destructive"
                icon={Trash2}
                disabled={busy !== ""}
                onclick={removeSession}>{t("strava_remove_session")}</Button
              >
            </div>
          {/if}
          <details class="text-base">
            <summary class="w-max cursor-pointer font-medium text-kumo-default"
              >{t("strava_cookie_help")}</summary
            >
            <ol
              class="mt-3 grid list-decimal gap-2 pl-5 text-kumo-subtle marker:text-kumo-subtle"
            >
              <li class="pl-1">{t("strava_cookie_step_sign_in")}</li>
              <li class="pl-1">{t("strava_cookie_step_tools")}</li>
              <li class="pl-1">{t("strava_cookie_step_find")}</li>
              <li class="pl-1">{t("strava_cookie_step_copy")}</li>
            </ol>
          </details>
          <form
            class="grid gap-4"
            onsubmit={(event) => {
              event.preventDefault();
              void saveSession();
            }}
          >
            <SensitiveInput
              label={connection.session.saved
                ? t("strava_cookie_replace")
                : t("strava_cookie")}
              description={t("strava_cookie_description")}
              bind:value={cookie}
              autocomplete="off"
              required
            />
            <Button
              class="w-max"
              type="submit"
              variant={connection.api.connected ? "secondary" : "primary"}
              loading={busy === "session"}
              disabled={busy !== "" || !cookie.trim()}
              >{busy === "session"
                ? t("strava_checking")
                : t("strava_check_and_save")}</Button
            >
          </form>
          {#if connection.api.connected && connection.session.saved}
            <p class="text-base text-kumo-subtle">{t("strava_both_note")}</p>
          {/if}
        </LayerCard>
      </section>
    </div>
  {/if}
</div>
