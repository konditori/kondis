<script lang="ts">
  import { Role } from "@kondis/sdk";
  import { Check, UserPlus } from "@lucide/svelte";
  import { Badge } from "kumo-svelte/components/badge";
  import { Banner } from "kumo-svelte/components/banner";
  import { Button } from "kumo-svelte/components/button";
  import { Checkbox } from "kumo-svelte/components/checkbox";
  import { Dialog } from "kumo-svelte/components/dialog";
  import { Input } from "kumo-svelte/components/input";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { Table } from "kumo-svelte/components/table";
  import { invalidateAll } from "$app/navigation";
  import UserAvatar from "#lib/components/UserAvatar.svelte";
  import { fetchResponse, runRequest } from "#lib/effect.ts";
  import { localDate } from "#lib/format.ts";
  import { t, type TranslationKey } from "#lib/i18n.ts";
  import { userDisplayName } from "#lib/user-name.ts";

  let { data } = $props();

  const MIN_PASSWORD_LENGTH = 10;

  let dialogOpen = $state(false);
  let firstName = $state("");
  let lastName = $state("");
  let email = $state("");
  let password = $state("");
  let makeAdmin = $state(false);
  let busy = $state(false);
  let formError = $state<TranslationKey | "">("");
  let added = $state("");

  const canSubmit = $derived(
    !busy &&
      firstName.trim() !== "" &&
      lastName.trim() !== "" &&
      email.trim() !== "" &&
      password.length >= MIN_PASSWORD_LENGTH,
  );

  function openDialog() {
    firstName = "";
    lastName = "";
    email = "";
    password = "";
    makeAdmin = false;
    formError = "";
    dialogOpen = true;
  }

  async function addUser(event: SubmitEvent) {
    event.preventDefault();
    if (!canSubmit) return;
    busy = true;
    formError = "";
    try {
      const response = await runRequest(
        fetchResponse(fetch, "/api/v1/users", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            firstName: firstName.trim(),
            lastName: lastName.trim(),
            email: email.trim(),
            password,
            role: makeAdmin ? Role.Admin : Role.User,
          }),
        }),
      );
      if (response.status === 409) {
        formError = "admin_add_user_email_taken";
        return;
      }
      if (response.status === 400) {
        formError = "admin_add_user_invalid";
        return;
      }
      if (!response.ok) throw new Error();
      added = `${firstName.trim()} ${lastName.trim()}`;
      dialogOpen = false;
      await invalidateAll();
    } catch {
      formError = "admin_add_user_error";
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head
  ><title>{t("admin_users")} · {t("administration")} · Kondis</title
  ></svelte:head
>

<section class="grid gap-3" aria-labelledby="users-heading">
  <div class="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
    <div class="grid gap-1">
      <h2 id="users-heading" class="text-lg font-semibold">
        {t("admin_users")}
        {#if data.users}<span
            class="ml-1.5 text-base font-normal text-kumo-subtle tabular-nums"
            >{data.users.length === 1
              ? t("admin_users_count_one")
              : t("admin_users_count", { count: data.users.length })}</span
          >{/if}
      </h2>
      <p class="text-base text-kumo-subtle">{t("admin_users_description")}</p>
    </div>
    <div class="flex flex-wrap items-center gap-3">
      {#if added}<span
          class="inline-flex items-center gap-1.5 text-base font-medium text-kumo-success"
          role="status"
          ><Check size={16} />
          {t("admin_user_added", { name: added })}</span
        >{/if}
      <Button variant="primary" icon={UserPlus} onclick={openDialog}
        >{t("admin_add_user")}</Button
      >
    </div>
  </div>

  {#if !data.users}
    <Banner variant="error" text={t("admin_users_load_error")} />
  {:else}
    <LayerCard class="overflow-x-auto">
      <Table>
        <Table.Header variant="compact">
          <Table.Row>
            <Table.Head>{t("name")}</Table.Head>
            <Table.Head class="max-md:hidden">{t("email")}</Table.Head>
            <Table.Head>{t("admin_role")}</Table.Head>
            <Table.Head class="text-right max-sm:hidden"
              >{t("admin_joined")}</Table.Head
            >
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {#each data.users as user (user.id)}
            {@const name = userDisplayName(user)}
            <Table.Row>
              <Table.Cell>
                <a
                  class="group flex min-w-0 items-center gap-3"
                  href={`/people/${user.id}`}
                >
                  <UserAvatar {name} src={user.avatarUrl} size={32} />
                  <span class="grid min-w-0">
                    <span
                      class="truncate font-medium text-kumo-default group-hover:text-kumo-link group-hover:underline"
                      >{name}{#if user.id === data.user?.id}<span
                          class="ml-1.5 font-normal text-kumo-subtle"
                          >({t("you")})</span
                        >{/if}</span
                    >
                    <span class="truncate text-base text-kumo-subtle md:hidden"
                      >{user.email}</span
                    >
                  </span>
                </a>
              </Table.Cell>
              <Table.Cell class="text-kumo-subtle max-md:hidden"
                >{user.email}</Table.Cell
              >
              <Table.Cell>
                {#if user.role === Role.Admin}
                  <Badge variant="primary">{t("admin_role_admin")}</Badge>
                {:else}
                  <Badge variant="secondary">{t("admin_role_member")}</Badge>
                {/if}
              </Table.Cell>
              <Table.Cell
                class="text-right whitespace-nowrap text-kumo-subtle max-sm:hidden"
              >
                <time datetime={user.createdAt}
                  >{localDate(user.createdAt)}</time
                >
              </Table.Cell>
            </Table.Row>
          {/each}
        </Table.Body>
      </Table>
    </LayerCard>
  {/if}
</section>

<Dialog
  bind:open={dialogOpen}
  title={t("admin_add_user")}
  description={t("admin_add_user_description")}
  size="lg"
>
  <form class="mt-2 grid gap-4" onsubmit={addUser}>
    <div class="grid gap-4 sm:grid-cols-2">
      <Input
        label={t("first_name")}
        bind:value={firstName}
        maxlength={80}
        autocomplete="off"
        required
      />
      <Input
        label={t("last_name")}
        bind:value={lastName}
        maxlength={80}
        autocomplete="off"
        required
      />
    </div>
    <Input
      label={t("email")}
      type="email"
      bind:value={email}
      autocomplete="off"
      required
    />
    <Input
      label={t("password")}
      type="password"
      description={t("admin_password_hint")}
      bind:value={password}
      minlength={MIN_PASSWORD_LENGTH}
      autocomplete="new-password"
      required
    />
    <div class="grid gap-1">
      <Checkbox label={t("admin_add_user_admin")} bind:checked={makeAdmin} />
      <p class="pl-6 text-base text-kumo-subtle">
        {t("admin_add_user_admin_hint")}
      </p>
    </div>
    {#if formError}<Banner variant="error" text={t(formError)} />{/if}
    <div class="flex justify-end gap-2 pt-1">
      <Button variant="secondary" onclick={() => (dialogOpen = false)}
        >{t("common_cancel")}</Button
      >
      <Button
        type="submit"
        variant="primary"
        icon={UserPlus}
        loading={busy}
        disabled={!canSubmit}>{t("admin_add_user")}</Button
      >
    </div>
  </form>
</Dialog>
