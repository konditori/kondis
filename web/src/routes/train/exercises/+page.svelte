<script lang="ts">
  import { Search } from "@lucide/svelte";
  import { InputGroup } from "kumo-svelte/components/input-group";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import { t } from "#lib/i18n.ts";
  import { previousPage } from "#lib/previous-page.svelte.ts";

  let { data } = $props();
  const back = previousPage();
  let query = $state("");
  const exercises = $derived(
    data.exercises.filter(
      (exercise) =>
        !exercise.archived &&
        exercise.name
          .toLocaleLowerCase()
          .includes(query.trim().toLocaleLowerCase()),
    ),
  );
</script>

<svelte:head><title>{t("strength_exercises")} · Kondis</title></svelte:head>
<main class="mx-auto w-full max-w-2xl px-4 py-8">
  <a class="text-sm text-kumo-link" href={back.href}>‹ {t("back")}</a>
  <PageHeader title={t("strength_exercises")} />
  <div class="mb-4">
    <InputGroup size="lg">
      <InputGroup.Addon><Search size={16} /></InputGroup.Addon>
      <InputGroup.Input
        type="search"
        aria-label={t("strength_search_exercises")}
        placeholder={t("strength_search_exercises")}
        bind:value={query}
      />
    </InputGroup>
  </div>
  <ul
    class="divide-y divide-kumo-hairline rounded-lg border border-kumo-hairline px-4"
  >
    {#each exercises as exercise (exercise.id)}
      <li>
        <a
          class="block py-3 font-medium hover:underline"
          href={`/train/exercises/${exercise.id}`}>{exercise.name}</a
        >
      </li>
    {:else}
      <li class="py-3 text-kumo-subtle">
        {t("strength_no_exercises", { query })}
      </li>
    {/each}
  </ul>
</main>
