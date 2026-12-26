<script lang="ts">
  import { page } from "$app/state";
  import ProfilePage from "#lib/components/profile/ProfilePage.svelte";

  let { data } = $props();
</script>

{#if page.params.id}
  <ProfilePage
    id={page.params.id}
    viewerId={data.user?.id}
    activityTypes={data.activityTypes}
    unitSystem={data.unitSystem}
    first={data.first}
  />
{/if}
