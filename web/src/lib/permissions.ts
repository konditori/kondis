import { t, type TranslationKey } from "#lib/i18n.ts";

/** The server's permission catalog, as `GET /api/v1/connections` returns it. */
export type PermissionLevel = "read" | "edit" | "delete";
export type PermissionResource = {
  id: string;
  levels: Partial<Record<PermissionLevel, string>>;
};
export type PermissionGroup = { id: string; resources: PermissionResource[] };

export const PERMISSION_LEVELS: PermissionLevel[] = ["read", "edit", "delete"];

const GROUP_LABELS: Record<string, TranslationKey> = {
  account: "permission_group_account",
  activities: "permission_group_activities",
  strength: "permission_group_strength",
  live: "permission_group_live",
  social: "permission_group_social",
};

const RESOURCE_LABELS: Record<
  string,
  { label: TranslationKey; description: TranslationKey }
> = {
  profile: {
    label: "permission_profile",
    description: "permission_profile_description",
  },
  exports: {
    label: "permission_exports",
    description: "permission_exports_description",
  },
  activities: {
    label: "permission_activities",
    description: "permission_activities_description",
  },
  location: {
    label: "permission_location",
    description: "permission_location_description",
  },
  records: {
    label: "permission_records",
    description: "permission_records_description",
  },
  photos: {
    label: "permission_photos",
    description: "permission_photos_description",
  },
  imports: {
    label: "permission_imports",
    description: "permission_imports_description",
  },
  workouts: {
    label: "permission_workouts",
    description: "permission_workouts_description",
  },
  routines: {
    label: "permission_routines",
    description: "permission_routines_description",
  },
  exercises: {
    label: "permission_exercises",
    description: "permission_exercises_description",
  },
  live: {
    label: "permission_live",
    description: "permission_live_description",
  },
  feed: {
    label: "permission_feed",
    description: "permission_feed_description",
  },
  people: {
    label: "permission_people",
    description: "permission_people_description",
  },
  likes: {
    label: "permission_likes",
    description: "permission_likes_description",
  },
  comments: {
    label: "permission_comments",
    description: "permission_comments_description",
  },
  notifications: {
    label: "permission_notifications",
    description: "permission_notifications_description",
  },
};

const LEVEL_LABELS: Record<PermissionLevel, TranslationKey> = {
  read: "permission_level_read",
  edit: "permission_level_edit",
  delete: "permission_level_delete",
};

// A server newer than this page may list resources it has no words for yet; show their ids rather than nothing.
export const groupLabel = (id: string) =>
  GROUP_LABELS[id] ? t(GROUP_LABELS[id]) : id;
export const resourceLabel = (id: string) =>
  RESOURCE_LABELS[id] ? t(RESOURCE_LABELS[id].label) : id;
export const resourceDescription = (id: string) =>
  RESOURCE_LABELS[id] ? t(RESOURCE_LABELS[id].description) : "";
export const levelLabel = (level: PermissionLevel) => t(LEVEL_LABELS[level]);

export const groupScopes = (group: PermissionGroup) =>
  group.resources.flatMap((resource) => Object.values(resource.levels));

/**
 * One line per resource the scopes touch, in catalog order: "Activities: Read, Edit". Scopes the catalog doesn't
 * know are listed as they are.
 */
export function describeScopes(
  scopes: readonly string[],
  catalog: readonly PermissionGroup[],
): string[] {
  const granted = new Set(scopes);
  const known = new Set<string>();
  const lines: string[] = [];
  for (const group of catalog) {
    for (const resource of group.resources) {
      const levels = PERMISSION_LEVELS.filter((level) => {
        const scope = resource.levels[level];
        if (scope) known.add(scope);
        return scope !== undefined && granted.has(scope);
      });
      if (levels.length > 0) {
        lines.push(
          t("permission_summary", {
            resource: resourceLabel(resource.id),
            levels: levels.map(levelLabel).join(", "),
          }),
        );
      }
    }
  }
  return [...lines, ...scopes.filter((scope) => !known.has(scope))];
}

const IPV4 = /^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/;

const isIPv4 = (value: string) =>
  IPV4.test(value) && value.split(".").every((part) => Number(part) <= 255);

// The URL parser knows IPv6 syntax, including `::` and an embedded IPv4 tail. Zone ids are refused.
const isIPv6 = (value: string) => {
  if (!value.includes(":") || value.includes("%")) return false;
  try {
    new URL(`http://[${value}]/`);
    return true;
  } catch {
    return false;
  }
};

/** An address or CIDR range the server will accept for a key's allowlist. The server checks again. */
export function isIpRange(text: string): boolean {
  const [address = "", prefix, extra] = text.trim().split("/");
  if (extra !== undefined) return false;
  const bits = isIPv4(address) ? 32 : isIPv6(address) ? 128 : 0;
  if (bits === 0) return false;
  if (prefix === undefined) return true;
  return /^(0|[1-9]\d{0,2})$/.test(prefix) && Number(prefix) <= bits;
}
