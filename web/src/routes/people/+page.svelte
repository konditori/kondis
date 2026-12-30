<script lang="ts">
  import { runRequest } from "#lib/effect.ts";

  import { snapshot } from "$app/navigation";
  import type * as Micro from "effect/Micro";
  import { onMount, tick, untrack } from "svelte";

  import { Check, Search, UserPlus, Users, X } from "@lucide/svelte";
  import { Button } from "kumo-svelte/components/button";
  import { Banner } from "kumo-svelte/components/banner";
  import { Empty } from "kumo-svelte/components/empty";
  import { InputGroup } from "kumo-svelte/components/input-group";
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
  import { afterHydration, FIRST_ROWS } from "#lib/first-answer.ts";
  import { userDisplayName } from "#lib/user-name.ts";
  import { t } from "#lib/i18n.ts";

  type Person = Micro.Micro.Success<
    ReturnType<typeof socialControllerPeople>
  >[number];
  type RequestItem = Micro.Micro.Success<
    ReturnType<typeof socialControllerRequests>
  >[number];
  let { data } = $props();
  /** The people a new document came with. The first search is then done already. */
  let first = untrack(() => data.first as Person[] | null);
  let rows = $state(first ? FIRST_ROWS : Infinity);
  /** All the people the document came with are in the list, so there is no search to wait for. */
  let firstShown = false;
  let query = $state("");
  let people = $state<Person[]>(first ?? []);
  /** Null until they have loaded. */
  let requests = $state<RequestItem[] | null>(null);
  let loading = $state(false);
  let showRequests = $state(false);
  let error = $state("");

  /** The same as on the feed, so that a word is one search instead of one per letter. */
  const SEARCH_DELAY_MS = 200;
  let latest: AbortController | undefined;
  let typed = false;

  type Place = { account?: string; query: string; scrollY: number };
  /** The place to go back to. Set until the list is there again, so leaving before that does not lose it. */
  let saved: Place | undefined;
  /** Where the page was before the list was there, to tell whether the person has scrolled since. */
  let startY = 0;

  // Only the search is kept, and people are searched for again: who may see whom can have changed.
  snapshot<Place>({
    id: "people",
    capture: () =>
      saved?.query === query
        ? saved
        : { account: data.user?.id, query, scrollY },
    restore: (value) => {
      // The tab keeps this when someone else signs in.
      if (value.account !== data.user?.id) return;
      saved = value;
      startY = scrollY;
      if (query === value.query) {
        if (firstShown) void goToPlace(query);
        return;
      }
      query = value.query;
      typed = false;
    },
    reset: () => (saved = undefined),
  });

  /** Goes back to the place when `name`, whose people are in the list now, is the search it belongs to. */
  async function goToPlace(name: string) {
    const place = saved;
    if (!place) return;
    const scrolled = scrollY !== startY;
    // A list that is shorter now goes to its end.
    if (name === place.query && !scrolled) {
      await tick();
      scrollTo({ top: place.scrollY, behavior: "instant" });
    }
    saved = undefined;
  }

  /** Replaces the search before it, whose answer could otherwise come last. */
  function search(delay = 0) {
    latest?.abort();
    const { signal } = (latest = new AbortController());
    const name = query;
    loading = true;
    error = "";
    const start = async () => {
      try {
        const found = await runRequest(
          socialControllerPeople({ query: name }, { signal }),
        );
        if (signal.aborted) return;
        people = found as Person[];
        void goToPlace(name);
      } catch {
        if (!signal.aborted) error = t("could_not_load_people");
      } finally {
        if (!signal.aborted) loading = false;
      }
    };
    const timer = setTimeout(start, delay);
    signal.addEventListener("abort", () => clearTimeout(timer));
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
    if (!showRequests) return;
    error = "";
    try {
      requests = (await runRequest(
        socialControllerRequests({
          direction: "incoming",
        }),
      )) as RequestItem[];
    } catch {
      error = t("could_not_load_follow_requests");
    }
  }

  async function answer(
    id: string,
    send: typeof socialControllerAccept | typeof socialControllerIgnore,
  ) {
    error = "";
    try {
      await runRequest(send({ id }));
      requests = requests?.filter((request) => request.id !== id) ?? null;
    } catch {
      error = t("could_not_update_follow_request");
    }
  }

  onMount(async () => {
    const cameWithPeople = Boolean(first);
    await afterHydration();
    rows = Infinity;
    // Not when another search has replaced them.
    if (!cameWithPeople || latest) return;
    firstShown = true;
    void goToPlace("");
  });

  $effect(() => {
    const searched = first && !query;
    first = null;
    if (!searched) search(typed ? SEARCH_DELAY_MS : 0);
    typed = true;
    return () => latest?.abort();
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
      {#if requests?.length === 0}
        <p class="text-base text-kumo-subtle">{t("no_pending_requests")}</p>
      {:else if requests}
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
                  onclick={() => answer(request.id, socialControllerAccept)}
                  >{t("accept")}</Button
                >
                <Button
                  size="sm"
                  variant="ghost"
                  icon={X}
                  onclick={() => answer(request.id, socialControllerIgnore)}
                  >{t("ignore")}</Button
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
      search();
    }}
  >
    <div class="min-w-0 flex-1">
      <InputGroup>
        <InputGroup.Addon><Search size={16} /></InputGroup.Addon>
        <InputGroup.Input
          bind:value={query}
          placeholder={t("search_by_name")}
          aria-label={t("search_people")}
        />
      </InputGroup>
    </div>
    <Button type="submit" variant="secondary">{t("search")}</Button>
  </form>

  {#if error}<Banner class="mb-6" variant="error" text={error} />{/if}

  <section aria-label={t("people")}>
    {#if people.length > 0}
      <LayerCard class="divide-y divide-kumo-hairline">
        {#each people.slice(0, rows) as person (person.user.id)}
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
