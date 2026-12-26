<script lang="ts">
  import { Banner } from "kumo-svelte/components/banner";
  import { Input } from "kumo-svelte/components/input";
  import { t } from "#lib/i18n.ts";

  /* The name, email and password of a new account, with what the server said about the last try. */
  let {
    form,
  }: {
    form: {
      firstName?: string;
      lastName?: string;
      email?: string;
      error?: string;
    } | null;
  } = $props();
</script>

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
