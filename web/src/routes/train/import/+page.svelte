<script lang="ts">
  import { strengthControllerImportStrengthLog } from "@kondis/sdk/effect";
  import { getSdkRequestOptions } from "#lib/api.ts";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import { runRequest } from "#lib/effect.ts";
  import { t } from "#lib/i18n.ts";

  let file = $state<File>();
  let busy = $state(false);
  let count = $state<number>();
  let error = $state("");

  async function submit() {
    if (!file || busy) return;
    busy = true;
    error = "";
    count = undefined;
    try {
      const csv = await file.text();
      const result = await runRequest(
        strengthControllerImportStrengthLog(
          { strengthLogImportDto: { csv } },
          getSdkRequestOptions(),
        ),
      );
      count = result.workouts;
    } catch (cause) {
      const status = (cause as { status?: number }).status;
      error =
        status === 400 || status === 413
          ? t("strength_import_invalid")
          : t("strength_import_failed");
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head><title>{t("strength_import_title")} · Kondis</title></svelte:head>
<main class="mx-auto w-full max-w-xl px-4 py-8">
  <a class="text-sm text-kumo-link" href="/train">‹ {t("strength_train")}</a>
  <PageHeader
    title={t("strength_import_title")}
    description={t("strength_import_hint")}
  />
  <form
    class="grid gap-3 rounded-lg border border-kumo-hairline p-4"
    onsubmit={(event) => {
      event.preventDefault();
      void submit();
    }}
  >
    <label class="grid gap-2 font-medium"
      >{t("strength_import_file")}
      <input
        type="file"
        accept=".csv,text/csv"
        required
        disabled={busy}
        onchange={(event) => (file = event.currentTarget.files?.[0])}
      />
    </label>
    <button
      class="justify-self-start rounded-lg bg-signal px-4 py-2 font-semibold text-kumo-inverse disabled:opacity-50"
      type="submit"
      disabled={!file || busy}>{t("strength_import_title")}</button
    >
    {#if error}<p class="text-kumo-danger" role="alert">{error}</p>{/if}
    {#if count !== undefined}<p role="status">
        {t("strength_import_queued", { count })}
        <a class="text-kumo-link underline" href="/train"
          >{t("strength_history")}</a
        >
      </p>{/if}
  </form>
</main>
