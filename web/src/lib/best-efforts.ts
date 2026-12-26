import type { BestEffortType_Output } from "@kondis/sdk/effect";
import {
  bestEffortValue,
  FEET_PER_METER,
  METERS_PER_MILE,
} from "#lib/format.ts";
import { t } from "#lib/i18n.ts";
import type { BestEffortValueKind } from "#lib/types.ts";
import type { UnitSystem } from "#lib/units.ts";

export function bestEffortLabel(type: BestEffortType_Output): string {
  return t(`effort_${type}` as const);
}

/** How long a power best effort lasts, such as "5 min" for `power_5m`. */
export function powerDurationLabel(type: BestEffortType_Output): string {
  const match = /^power_(\d+)(s|m|h)$/.exec(type);
  if (!match) return bestEffortLabel(type);
  const [, amount, unit] = match;
  return t(
    unit === "h"
      ? "power_duration_hours"
      : unit === "m"
        ? "power_duration_minutes"
        : "power_duration_seconds",
    { amount },
  );
}

/** The size of one axis unit in a best effort's values, so the chart's ticks step by whole kilometres,
    miles or feet. Times and power are already in the unit shown. */
export function bestEffortTickScale(
  kind: BestEffortValueKind,
  unitSystem: UnitSystem,
): number {
  const metric = unitSystem === "metric";
  if (kind === "distance") return metric ? 1000 : METERS_PER_MILE;
  if (kind === "elevation") return metric ? 1 : 1 / FEET_PER_METER;
  return 1;
}

/** An axis label for a best effort: as its value reads, but a distance without needless decimals. */
export function bestEffortTick(
  value: number,
  kind: BestEffortValueKind,
  unitSystem: UnitSystem,
): string {
  if (kind !== "distance") return bestEffortValue(value, kind, unitSystem);
  const amount = value / bestEffortTickScale(kind, unitSystem);
  return `${Number(amount.toFixed(1))} ${unitSystem === "metric" ? "km" : "mi"}`;
}
