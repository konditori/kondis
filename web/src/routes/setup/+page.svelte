<script lang="ts">
  import { Banner } from "kumo-svelte/components/banner";
  import { Button } from "kumo-svelte/components/button";
  import { Input } from "kumo-svelte/components/input";
  import AuthLayout from "#lib/components/AuthLayout.svelte";
  import { t } from "#lib/i18n.ts";
  let { data, form } = $props();
</script>

<svelte:head><title>{t("welcome_to_kondis")}</title></svelte:head>
<AuthLayout title={t("welcome_to_kondis")} lede={t("setup_token_description")}>
  <form class="grid gap-5" method="POST" action="?/verify">
    <Input
      required
      label={t("setup_token")}
      name="setupToken"
      type="password"
      autocomplete="off"
    />
    {#if form?.error}<Banner variant="error" text={form.error} />
    {:else if data.expired}<Banner
        variant="alert"
        text={t("setup_verification_expired")}
      />{/if}
    <Button
      class="w-full justify-center"
      variant="primary"
      size="lg"
      type="submit">{t("common_confirm")}</Button
    >
  </form>
</AuthLayout>
