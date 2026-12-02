<script lang="ts">
  import { page } from "$app/state";
  import { ArrowLeft, RouteOff } from "@lucide/svelte";
  import { t } from "#lib/i18n.ts";
</script>

<div
  class="mx-auto grid min-h-[60vh] max-w-lg content-center justify-items-start gap-4 px-6 py-16"
>
  <span
    class="grid size-12 place-items-center rounded-lg bg-kumo-base text-signal-text shadow-xs ring ring-kumo-line"
    ><RouteOff size={24} strokeWidth={1.75} /></span
  >
  <p class="text-base font-medium text-kumo-subtle">
    {t("error_label")}
    {page.status}
  </p>
  <h1 class="text-3xl font-semibold text-balance">
    {page.error?.message ?? t("error_generic_title")}
  </h1>
  <a
    class="mt-2 inline-flex items-center gap-2 font-medium text-kumo-link hover:underline"
    href="/"><ArrowLeft size={16} /> {t("return_to_activities")}</a
  >
</div>
