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
  let comments = $state<Comment[]>([]);
  let body = $state("");
  let editingId = $state<string | null>(null);
  let editingBody = $state("");
  let openMenuId = $state<string | null>(null);
  let loading = $state(true);
  let sending = $state(false);
  let saving = $state(false);
  let error = $state("");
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
    loading = true;
    try {
      const result = await runRequest(
        socialControllerComments(
          { id: activity.id, cursor: "", limit: 50 },
          getSdkRequestOptions(),
        ),
      );
      comments = sortChronologically(result.comments as Comment[]);
    } catch {
      error = "Could not load comments.";
    } finally {
      loading = false;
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
          { id: activity.id, commentCreateDto: { body: body.trim() } },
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
      error = "Could not add comment.";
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
            activityId: activity.id,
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
      error = "Could not edit comment.";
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
          { activityId: activity.id, commentId: id },
          getSdkRequestOptions(),
        ),
      );
      comments = comments.filter((comment) => comment.id !== id);
    } catch {
      error = "Could not delete comment.";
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
          event.activity.id === activity.id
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
          event.activity.id === activity.id
        ) {
          void load();
        }
      },
      () => {},
      { activityId: activity.id },
    ),
  );
</script>

<section
  id="comments"
  class="mx-auto grid w-full max-w-6xl scroll-mt-24 gap-3 px-4 pb-16 md:px-8"
  aria-label={t("comments")}
>
  <h2 class="text-lg font-semibold">{t("comments")}</h2>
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
                <input
                  class="h-9 min-w-0 flex-1 basis-48 rounded-lg bg-kumo-control px-3 text-base ring ring-kumo-line outline-none focus:ring-2 focus:ring-kumo-focus"
                  bind:value={editingBody}
                  maxlength="2000"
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
                  <button
                    {...props}
                    class="grid size-8 place-items-center rounded-md text-kumo-subtle hover:bg-kumo-tint hover:text-kumo-default"
                    type="button"
                    aria-label={t("comment_actions")}
                    ><MoreVertical size={16} /></button
                  >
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
      <form class="relative min-w-0 flex-1" onsubmit={submit}>
        <input
          class="h-10 w-full rounded-full bg-kumo-base pr-12 pl-4 text-base ring ring-kumo-line outline-none placeholder:text-kumo-placeholder focus:ring-2 focus:ring-kumo-focus"
          bind:value={body}
          maxlength="2000"
          placeholder={t("add_a_comment")}
          aria-label={t("comment")}
        />
        <button
          class="absolute top-1/2 right-1.5 grid size-8 -translate-y-1/2 place-items-center rounded-full bg-kumo-brand text-white hover:bg-kumo-brand-hover disabled:bg-kumo-fill disabled:text-kumo-subtle"
          type="submit"
          disabled={sending || !body.trim()}
          aria-label={t("send_comment")}
          title={t("send_comment")}
        >
          <Send size={15} />
        </button>
      </form>
    </div>
  </LayerCard>
</section>
