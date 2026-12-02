<script lang="ts">
  import { Banner } from "kumo-svelte/components/banner";
  import { Button } from "kumo-svelte/components/button";
  import { Input } from "kumo-svelte/components/input";
  import AuthLayout from "#lib/components/AuthLayout.svelte";
  import { t } from "#lib/i18n.ts";
  let { form } = $props();
</script>

<svelte:head><title>{t("create_kondis_account")}</title></svelte:head>
<AuthLayout title={t("create_your_account")} lede={t("setup_token_verified")}>
  <form class="grid gap-5" method="POST" action="?/setup">
    <div class="grid gap-5 sm:grid-cols-2">
      <Input
        required
        label={t("first_name")}
        name="firstName"
        autocomplete="given-name"
        value={form?.firstName ?? ""}
      />
      <Input
        required
        label={t("last_name")}
        name="lastName"
        autocomplete="family-name"
        value={form?.lastName ?? ""}
      />
    </div>
    <Input
      required
      label={t("email")}
      name="email"
      type="email"
      autocomplete="email"
      value={form?.email ?? ""}
    />
    <Input
      required
      label={t("password")}
      name="password"
      type="password"
      autocomplete="new-password"
      minlength={10}
    />
    <Input
      required
      label={t("confirm_password")}
      name="confirmPassword"
      type="password"
      autocomplete="new-password"
      minlength={10}
    />
    {#if form?.error}<Banner variant="error" text={form.error} />{/if}
    <Button
      class="w-full justify-center"
      variant="primary"
      size="lg"
      type="submit">{t("set_up")}</Button
    >
  </form>
</AuthLayout>
