<script lang="ts">
  import { Banner } from "kumo-svelte/components/banner";
  import { Button } from "kumo-svelte/components/button";
  import { Input } from "kumo-svelte/components/input";
  import AuthLayout from "#lib/components/AuthLayout.svelte";
  import { t } from "#lib/i18n.ts";
  let { data, form } = $props();
</script>

<svelte:head><title>{t("auth_sign_in")} · Kondis</title></svelte:head>
<AuthLayout title={t("auth_sign_in")}>
  <form class="grid gap-5" method="POST" action="?/login">
    {#if data.returnTo}<input
        type="hidden"
        name="returnTo"
        value={data.returnTo}
      />{/if}
    <Input
      required
      label={t("email")}
      name="email"
      type="email"
      autocomplete="email"
    />
    <Input
      required
      label={t("password")}
      name="password"
      type="password"
      autocomplete="current-password"
    />
    {#if form?.error}<Banner variant="error" text={form.error} />{/if}
    <Button
      class="w-full justify-center"
      variant="primary"
      size="lg"
      type="submit">{t("auth_sign_in")}</Button
    >
  </form>
  {#snippet footer()}
    {#if data.registrationEnabled}
      {t("dont_have_account")}
      <a class="font-medium text-kumo-link hover:underline" href="/register"
        >{t("create_one")}</a
      >
    {/if}
  {/snippet}
</AuthLayout>
