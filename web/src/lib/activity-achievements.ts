import { t } from "#lib/i18n.ts";

export type AchievementEffort = {
  overallRank: number;
  yearRank: number;
};

export function achievementRank(effort: AchievementEffort): number {
  return effort.overallRank <= 3 ? effort.overallRank : effort.yearRank;
}

export function achievementMedalLabel(rank: number): string {
  return t(
    rank === 1 ? "medal_gold" : rank === 2 ? "medal_silver" : "medal_bronze",
  );
}

/** Gold first. The server sends at most one effort for each medal. */
export function byMedal<T extends AchievementEffort>(efforts: T[]): T[] {
  return efforts.toSorted((a, b) => achievementRank(a) - achievementRank(b));
}

export function shouldShowAchievementCount(
  count: number,
  efforts: AchievementEffort[],
): boolean {
  if (count <= 1) return false;

  const ranks = new Set(efforts.map(achievementRank));
  if (count === 2 && ranks.has(2) && ranks.has(3)) return false;
  if (count === 3 && [1, 2, 3].every((rank) => ranks.has(rank))) return false;
  return true;
}
