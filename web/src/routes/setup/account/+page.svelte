<script lang="ts">
  import { Button } from "kumo-svelte/components/button";
  import AccountFields from "#lib/components/AccountFields.svelte";
  import AuthLayout from "#lib/components/AuthLayout.svelte";
  import { t } from "#lib/i18n.ts";
  let { form } = $props();
</script>

<svelte:head><title>{t("create_kondis_account")}</title></svelte:head>
<AuthLayout title={t("create_your_account")} lede={t("setup_token_verified")}>
  <form class="grid gap-5" method="POST" action="?/setup">
    <AccountFields {form} />
    <Button
      class="w-full justify-center"
      variant="primary"
      size="lg"
      type="submit">{t("set_up")}</Button
    >
  </form>
</AuthLayout>
