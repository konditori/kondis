import { t } from "#lib/i18n.ts";
import { userDisplayName, type UserName } from "#lib/user-name.ts";

export type ActivityNotification = {
  type: "activity_like" | "activity_comment" | "follow_request";
  activityName: string | null;
  actor: UserName;
};

export function notificationBadgeLabel(count: unknown): string | null {
  if (typeof count !== "number" || !Number.isFinite(count) || count <= 0) {
    return null;
  }
  return count > 20 ? "20+" : String(count);
}

export function notificationSummary(
  notification: ActivityNotification,
): string {
  const name = userDisplayName(notification.actor);
  const activity = notification.activityName;
  switch (notification.type) {
    case "follow_request":
      return t("notification_follow_request", { name });
    case "activity_like":
      return activity
        ? t("notification_like_named", { name, activity })
        : t("notification_like", { name });
    case "activity_comment":
      return activity
        ? t("notification_comment_named", { name, activity })
        : t("notification_comment", { name });
  }
}
