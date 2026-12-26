<script lang="ts">
  import ProfilePage from "#lib/components/profile/ProfilePage.svelte";

  let { data } = $props();
</script>

{#if data.user}
  <ProfilePage
    id={data.user.id}
    viewerId={data.user.id}
    activityTypes={data.activityTypes}
    unitSystem={data.unitSystem}
    first={data.first}
  />
{/if}
