<script lang="ts">
  import UploadForm from "#lib/components/UploadForm.svelte";
  import { t } from "#lib/i18n.ts";

  let { data } = $props();
</script>

<svelte:head><title>{t("upload_activity_file")} · Kondis</title></svelte:head>

<div class="mx-auto w-full max-w-3xl px-4 py-8 md:px-8 md:py-10">
  <UploadForm eventsUrl={data.eventsUrl} userId={data.user?.id} />
</div>
