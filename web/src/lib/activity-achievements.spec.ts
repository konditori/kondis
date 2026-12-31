import { describe, expect, it } from "vitest";
import {
  achievementRank,
  byMedal,
  shouldShowAchievementCount,
} from "./activity-achievements";

const effort = (overallRank: number, yearRank: number) => ({
  overallRank,
  yearRank,
});

describe("activity achievements", () => {
  it("prefers the overall podium rank for a medal", () => {
    expect(achievementRank(effort(2, 1))).toBe(2);
    expect(achievementRank(effort(4, 3))).toBe(3);
  });

  it("orders medals gold, silver, then bronze", () => {
    expect(
      byMedal([effort(3, 3), effort(1, 1), effort(4, 2)]).map(achievementRank),
    ).toEqual([1, 2, 3]);
  });

  it.each([
    [1, [effort(1, 1)]],
    [2, [effort(2, 2), effort(3, 3)]],
    [3, [effort(1, 1), effort(2, 2), effort(3, 3)]],
  ])("hides redundant count for %s medal display", (count, efforts) => {
    expect(shouldShowAchievementCount(count, efforts)).toBe(false);
  });

  it("keeps the count when two medals are not silver and bronze", () => {
    expect(shouldShowAchievementCount(2, [effort(1, 1), effort(2, 2)])).toBe(
      true,
    );
  });

  it("keeps the count when three medals do not show the full podium", () => {
    expect(shouldShowAchievementCount(3, [effort(1, 1), effort(2, 2)])).toBe(
      true,
    );
  });
});
