<script lang="ts">
  import { Button } from "kumo-svelte/components/button";
  import AccountFields from "#lib/components/AccountFields.svelte";
  import AuthLayout from "#lib/components/AuthLayout.svelte";
  import { t } from "#lib/i18n.ts";
  let { form } = $props();
</script>

<svelte:head><title>{t("auth_create_account")} · Kondis</title></svelte:head>
<AuthLayout title={t("create_your_account")}>
  <form class="grid gap-5" method="POST" action="?/register">
    <AccountFields {form} />
    <Button
      class="w-full justify-center"
      variant="primary"
      size="lg"
      type="submit">{t("auth_create_account")}</Button
    >
  </form>
  {#snippet footer()}
    {t("already_have_account")}
    <a class="font-medium text-kumo-link hover:underline" href="/login"
      >{t("auth_sign_in")}</a
    >
  {/snippet}
</AuthLayout>
