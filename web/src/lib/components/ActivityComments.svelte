<script lang="ts">
  import { runRequest } from "#lib/effect.ts";

  import { MoreVertical, Pencil, Send, Trash2, X } from "@lucide/svelte";
  import {
    getSdkRequestOptions,
    socialControllerComment,
    socialControllerComments,
    socialControllerDeleteComment,
    socialControllerUpdateComment,
  } from "#lib/api.ts";
  import { Banner } from "kumo-svelte/components/banner";
  import { Button } from "kumo-svelte/components/button";
  import { DropdownMenu } from "kumo-svelte/components/dropdown-menu";
  import { Input } from "kumo-svelte/components/input";
  import { InputGroup } from "kumo-svelte/components/input-group";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import UserAvatar from "#lib/components/UserAvatar.svelte";
  import type { ActivityDetail } from "#lib/types.ts";
  import { relativeTime } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";
  import { userDisplayName } from "#lib/user-name.ts";
  import { subscribeToActivityEvents } from "#lib/realtime.ts";
  import { onMount } from "svelte";

  let {
    activity,
    viewerId,
    eventsUrl,
    viewerName = "You",
    viewerAvatarUrl,
  }: {
    activity: ActivityDetail;
    viewerId?: string;
    eventsUrl: string;
    viewerName?: string;
    viewerAvatarUrl?: string | null;
  } = $props();
  type Comment = {
    id: string;
    body: string;
    createdAt: string;
    updatedAt: string;
    user: {
      id: string;
      firstName: string;
      lastName: string;
      avatarUrl: string | null;
    };
  };
  // Likes, edits and photos replace the activity object, which must not load the comments again.
  const activityId = $derived(activity.id);
  let comments = $state<Comment[]>([]);
  let body = $state("");
  let editingId = $state<string | null>(null);
  let editingBody = $state("");
  let openMenuId = $state<string | null>(null);
  let loading = $state(true);
  let sending = $state(false);
  let saving = $state(false);
  let error = $state("");
  let loadFailed = $state(false);
  let loads = 0;
  const locallyAddedCommentIds = new Set<string>();

  function sortChronologically(items: Comment[]): Comment[] {
    return [...items].sort(
      (left, right) =>
        Date.parse(left.createdAt) - Date.parse(right.createdAt) ||
        left.id.localeCompare(right.id),
    );
  }

  function upsertComment(comment: Comment) {
    comments = sortChronologically([
      ...comments.filter((item) => item.id !== comment.id),
      comment,
    ]);
  }

  async function load() {
    const current = ++loads;
    const loaded = new Map<string, Comment>();
    let cursor = "";
    try {
      do {
        const result = await runRequest(
          socialControllerComments(
            { id: activityId, cursor, limit: 50 },
            getSdkRequestOptions(),
          ),
        );
        if (current !== loads) return;
        for (const comment of result.comments as Comment[])
          loaded.set(comment.id, comment);
        cursor = result.nextCursor ?? "";
      } while (cursor);
      comments = sortChronologically([...loaded.values()]);
      loadFailed = false;
    } catch {
      if (current === loads) loadFailed = true;
    } finally {
      if (current === loads) loading = false;
    }
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!body.trim() || sending) return;
    sending = true;
    error = "";
    try {
      const result = await runRequest(
        socialControllerComment(
          { id: activityId, commentCreateDto: { body: body.trim() } },
          getSdkRequestOptions(),
        ),
      );
      body = "";
      const comment = result as Comment;
      if (!comments.some((item) => item.id === comment.id)) {
        locallyAddedCommentIds.add(comment.id);
      }
      upsertComment(comment);
    } catch {
      error = t("could_not_post_comment");
    } finally {
      sending = false;
    }
  }

  function beginEdit(comment: Comment) {
    editingId = comment.id;
    editingBody = comment.body;
    openMenuId = null;
  }

  function cancelEdit() {
    editingId = null;
    editingBody = "";
  }

  async function saveEdit(comment: Comment) {
    if (!editingBody.trim() || saving) return;
    saving = true;
    error = "";
    try {
      const result = await runRequest(
        socialControllerUpdateComment(
          {
            activityId,
            commentId: comment.id,
            commentUpdateDto: { body: editingBody.trim() },
          },
          getSdkRequestOptions(),
        ),
      );
      comments = comments.map((item) =>
        item.id === comment.id ? (result as Comment) : item,
      );
      cancelEdit();
    } catch {
      error = t("could_not_edit_comment");
    } finally {
      saving = false;
    }
  }

  async function remove(id: string) {
    openMenuId = null;
    error = "";
    try {
      await runRequest(
        socialControllerDeleteComment(
          { activityId, commentId: id },
          getSdkRequestOptions(),
        ),
      );
      comments = comments.filter((comment) => comment.id !== id);
    } catch {
      error = t("could_not_delete_comment");
    }
  }

  $effect(() => {
    void load();
  });

  onMount(() =>
    subscribeToActivityEvents(
      eventsUrl,
      (event) => {
        if (
          event.type === "activity.comment.created" &&
          event.activity.id === activityId
        ) {
          if (event.comment) {
            if (locallyAddedCommentIds.delete(event.comment.id)) return;
            upsertComment(event.comment);
          } else {
            void load();
          }
        } else if (
          (event.type === "activity.comment.updated" ||
            event.type === "activity.comment.deleted") &&
          event.activity.id === activityId
        ) {
          void load();
        }
      },
      (missedEvents) => {
        if (missedEvents) void load();
      },
      { activityId },
    ),
  );
</script>

<section
  id="comments"
  class="mx-auto grid w-full max-w-6xl scroll-mt-24 gap-3 px-4 pb-16 md:px-8"
  aria-label={t("comments")}
>
  <h2 class="text-lg font-semibold">{t("comments")}</h2>
  {#if loadFailed}<Banner
      variant="error"
      text={t("could_not_load_comments")}
    />{/if}
  {#if error}<Banner variant="error" text={error} />{/if}
  <LayerCard class="max-w-3xl divide-y divide-kumo-hairline">
    {#if loading}
      <p class="px-4 py-4 text-base text-kumo-subtle">
        {t("loading_comments")}
      </p>
    {:else}
      {#each comments as comment (comment.id)}
        <article class="flex items-start gap-3 px-4 py-3.5">
          <UserAvatar
            name={userDisplayName(comment.user)}
            src={comment.user.avatarUrl}
            size={36}
          />
          <div class="grid min-w-0 flex-1 gap-1">
            <div class="flex flex-wrap items-baseline gap-x-2">
              <strong class="text-base font-semibold"
                >{userDisplayName(comment.user)}</strong
              >
              <time
                class="text-base text-kumo-subtle"
                datetime={comment.createdAt}
                >{relativeTime(comment.createdAt)}</time
              >
            </div>
            {#if editingId === comment.id}
              <form
                class="flex flex-wrap gap-2"
                onsubmit={(event) => {
                  event.preventDefault();
                  void saveEdit(comment);
                }}
              >
                <Input
                  class="min-w-0 flex-1 basis-48"
                  bind:value={editingBody}
                  maxlength={2000}
                  aria-label={t("edit_comment")}
                />
                <Button
                  type="submit"
                  variant="primary"
                  disabled={saving || !editingBody.trim()}
                  >{t("common_save")}</Button
                >
                <Button variant="ghost" icon={X} onclick={cancelEdit}
                  >{t("common_cancel")}</Button
                >
              </form>
            {:else}
              <p class="text-base break-words whitespace-pre-line">
                {comment.body}
              </p>
            {/if}
          </div>
          {#if viewerId === comment.user.id && editingId !== comment.id}
            <DropdownMenu>
              <DropdownMenu.Trigger>
                {#snippet child({ props })}
                  <Button
                    {...props}
                    variant="ghost"
                    shape="square"
                    class="size-8 text-kumo-subtle hover:text-kumo-default"
                    icon={MoreVertical}
                    aria-label={t("comment_actions")}
                  />
                {/snippet}
              </DropdownMenu.Trigger>
              <DropdownMenu.Content side="bottom" align="end">
                <DropdownMenu.Item
                  icon={Pencil}
                  onSelect={() => beginEdit(comment)}
                  >{t("edit")}</DropdownMenu.Item
                >
                <DropdownMenu.Item
                  icon={Trash2}
                  variant="danger"
                  onSelect={() => void remove(comment.id)}
                  >{t("common_delete")}</DropdownMenu.Item
                >
              </DropdownMenu.Content>
            </DropdownMenu>
          {/if}
        </article>
      {/each}
    {/if}
    <div class="flex items-center gap-3 bg-kumo-elevated px-4 py-3">
      <UserAvatar name={viewerName} src={viewerAvatarUrl} size={36} />
      <form class="min-w-0 flex-1" onsubmit={submit}>
        <InputGroup size="lg" class="rounded-full bg-kumo-base">
          <InputGroup.Input
            class="pl-4"
            bind:value={body}
            maxlength={2000}
            placeholder={t("add_a_comment")}
            aria-label={t("comment")}
          />
          <InputGroup.Addon align="end" containsButton>
            <InputGroup.Button
              type="submit"
              variant="primary"
              shape="circle"
              icon={Send}
              disabled={sending || !body.trim()}
              aria-label={t("send_comment")}
              tooltip={t("send_comment")}
            />
          </InputGroup.Addon>
        </InputGroup>
      </form>
    </div>
  </LayerCard>
</section>
