<script lang="ts">
  import { runRequest } from "#lib/effect.ts";

  import type * as Effect from "effect/Effect";

  import { Check, Search, UserPlus, Users, X } from "@lucide/svelte";
  import { Button } from "kumo-svelte/components/button";
  import { Banner } from "kumo-svelte/components/banner";
  import { Empty } from "kumo-svelte/components/empty";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import UserAvatar from "#lib/components/UserAvatar.svelte";
  import {
    socialControllerAccept,
    socialControllerIgnore,
    socialControllerPeople,
    socialControllerRequests,
    socialControllerSend,
    socialControllerUnfollow,
  } from "#lib/api.ts";
  import { userDisplayName } from "#lib/user-name.ts";
  import { t } from "#lib/i18n.ts";

  type Person = Effect.Effect.Success<
    ReturnType<typeof socialControllerPeople>
  >[number];
  type RequestItem = Effect.Effect.Success<
    ReturnType<typeof socialControllerRequests>
  >[number];
  let query = $state("");
  let people = $state<Person[]>([]);
  let requests = $state<RequestItem[]>([]);
  let loading = $state(false);
  let showRequests = $state(false);
  let error = $state("");

  async function search() {
    loading = true;
    error = "";
    try {
      people = (await runRequest(
        socialControllerPeople({ query }),
      )) as Person[];
    } catch {
      error = t("could_not_load_people");
    } finally {
      loading = false;
    }
  }

  async function toggleFollow(person: Person) {
    try {
      if (person.relation.following) {
        await runRequest(socialControllerUnfollow({ id: person.user.id }));
        person.relation = { ...person.relation, following: false };
      } else if (!person.relation.outgoingRequest) {
        await runRequest(socialControllerSend({ id: person.user.id }));
        person.relation = { ...person.relation, outgoingRequest: true };
      }
    } catch {
      error = t("could_not_update_follow_request");
    }
  }

  async function loadRequests() {
    showRequests = !showRequests;
    if (showRequests)
      requests = (await runRequest(
        socialControllerRequests({
          direction: "incoming",
        }),
      )) as RequestItem[];
  }

  async function accept(id: string) {
    await runRequest(socialControllerAccept({ id }));
    requests = requests.filter((request) => request.id !== id);
  }
  async function ignore(id: string) {
    await runRequest(socialControllerIgnore({ id }));
    requests = requests.filter((request) => request.id !== id);
  }

  $effect(() => {
    void search();
  });
</script>

<svelte:head><title>{t("people")} · Kondis</title></svelte:head>

<div class="mx-auto w-full max-w-3xl px-4 py-8 md:px-8 md:py-10">
  <PageHeader
    title={t("people")}
    description={t("follow_athletes_description")}
  >
    {#snippet actions()}
      <Button variant="secondary" icon={UserPlus} onclick={loadRequests}
        >{t("requests")}</Button
      >
    {/snippet}
  </PageHeader>

  {#if showRequests}
    <section class="mb-8 grid gap-3" aria-label={t("follow_requests")}>
      <h2 class="text-lg font-semibold">{t("incoming_requests")}</h2>
      {#if requests.length === 0}
        <p class="text-base text-kumo-subtle">{t("no_pending_requests")}</p>
      {:else}
        <LayerCard class="divide-y divide-kumo-hairline">
          {#each requests as request (request.id)}
            <div class="flex flex-wrap items-center gap-3 px-4 py-3">
              <UserAvatar
                name={userDisplayName(request.user)}
                src={request.user.avatarUrl}
                size={40}
              />
              <span class="min-w-0 flex-1 truncate text-base font-medium"
                >{userDisplayName(request.user)}</span
              >
              <div class="flex gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  icon={Check}
                  onclick={() => accept(request.id)}>{t("accept")}</Button
                >
                <Button
                  size="sm"
                  variant="ghost"
                  icon={X}
                  onclick={() => ignore(request.id)}>{t("ignore")}</Button
                >
              </div>
            </div>
          {/each}
        </LayerCard>
      {/if}
    </section>
  {/if}

  <form
    class="mb-6 flex gap-2"
    role="search"
    onsubmit={(event) => {
      event.preventDefault();
      void search();
    }}
  >
    <div class="relative min-w-0 flex-1">
      <Search
        class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-kumo-subtle"
        size={16}
      />
      <input
        class="h-9 w-full rounded-lg bg-kumo-base pr-3 pl-9 text-base text-kumo-default shadow-xs ring ring-kumo-line outline-none placeholder:text-kumo-placeholder focus:ring-2 focus:ring-kumo-focus"
        bind:value={query}
        placeholder={t("search_by_name")}
        aria-label={t("search_people")}
      />
    </div>
    <Button type="submit" variant="secondary">{t("search")}</Button>
  </form>

  {#if error}<Banner class="mb-6" variant="error" text={error} />{/if}

  <section aria-label={t("people")}>
    {#if people.length > 0}
      <LayerCard class="divide-y divide-kumo-hairline">
        {#each people as person (person.user.id)}
          <article class="flex items-center gap-3 px-4 py-3">
            <UserAvatar
              name={userDisplayName(person.user)}
              src={person.user.avatarUrl}
              size={40}
            />
            <a
              class="min-w-0 flex-1 truncate text-base font-medium text-kumo-default hover:underline"
              href={`/people/${person.user.id}`}
              >{userDisplayName(person.user)}</a
            >
            <Button
              size="sm"
              variant={person.relation.following ||
              person.relation.outgoingRequest
                ? "secondary"
                : "primary"}
              disabled={person.relation.blockedViewer ||
                person.relation.blockedByViewer}
              onclick={() => toggleFollow(person)}
              >{person.relation.following
                ? t("following")
                : person.relation.outgoingRequest
                  ? t("requested")
                  : t("follow")}</Button
            >
          </article>
        {/each}
      </LayerCard>
    {:else if !loading}
      <LayerCard>
        <Empty
          title={t("no_people_found")}
          description={t("try_different_name")}
        >
          {#snippet icon()}<Users size={28} strokeWidth={1.5} />{/snippet}
        </Empty>
      </LayerCard>
    {/if}
  </section>
</div>
