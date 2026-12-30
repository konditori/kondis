import { t, preferredLocale } from "#lib/i18n.ts";
import type { ActivityType } from "#lib/types.ts";
import type { BestEffortValueKind } from "#lib/types.ts";
import type { UnitSystem } from "#lib/units.ts";

const DATE_TIME_FORMATS = {
  date: { weekday: "long", day: "numeric", month: "long", year: "numeric" },
  time: { hour: "2-digit", minute: "2-digit" },
  dateTime: { dateStyle: "medium", timeStyle: "medium" },
} satisfies Record<string, Intl.DateTimeFormatOptions>;

// Creating an Intl formatter loads locale data, which costs far more than formatting with one. Pages format many
// values, so reuse one formatter per locale and set of options.
function cachedFormats<Options, Format>(
  create: new (locale: string, options: Options) => Format,
) {
  const formats = new Map<string, Format>();
  return (options: Options, locale: string = preferredLocale()): Format => {
    const key = `${locale}:${JSON.stringify(options)}`;
    let format = formats.get(key);
    if (!format) {
      format = new create(locale, options);
      formats.set(key, format);
    }
    return format;
  };
}

export const dateTimeFormat = cachedFormats<
  Intl.DateTimeFormatOptions,
  Intl.DateTimeFormat
>(Intl.DateTimeFormat);
export const numberFormat = cachedFormats<
  Intl.NumberFormatOptions,
  Intl.NumberFormat
>(Intl.NumberFormat);
const relativeTimeFormat = cachedFormats<
  Intl.RelativeTimeFormatOptions,
  Intl.RelativeTimeFormat
>(Intl.RelativeTimeFormat);

export const METERS_PER_MILE = 1609.344;
const METERS_PER_YARD = 0.9144;
export const FEET_PER_METER = 3.28084;
const MILES_PER_HOUR_PER_METER_PER_SECOND = 2.236936;
const RELATIVE_TIME_MAX_AGE_SECONDS = 7 * 86_400;
const RELATIVE_TIME_FUTURE_TOLERANCE_SECONDS = 60;

export function activityName(activity: {
  name: string | null;
  sport: ActivityType;
}): string {
  if (activity.name) return activity.name;
  return t(activity.sport);
}

export function distance(value: number | null, unitSystem: UnitSystem): string {
  if (value == null) return "—";
  const converted =
    unitSystem === "metric" ? value / 1000 : value / METERS_PER_MILE;
  const unit = unitSystem === "metric" ? "km" : "mi";
  return `${converted.toFixed(converted >= 10 ? 1 : 2)} ${unit}`;
}

export function elevation(
  value: number | null,
  unitSystem: UnitSystem,
): string {
  if (value == null) return "—";
  return unitSystem === "metric"
    ? `${Math.round(value)} m`
    : `${Math.round(value * FEET_PER_METER)} ft`;
}

export function duration(seconds: number | null): string {
  if (seconds == null) return "—";
  return effortDuration(Math.max(0, seconds));
}

/** Splits a formatted metric such as "14.2 km" into its number and unit. */
export function splitUnit(value: string): { amount: string; unit: string } {
  const match = /^(\S+)\s+(.+)$/.exec(value);
  return match
    ? { amount: match[1], unit: match[2] }
    : { amount: value, unit: "" };
}

export function ordinal(value: number): string {
  if (preferredLocale() === "sv")
    return `${value}:${value % 100 === 11 || value % 100 === 12 ? "e" : value % 10 === 1 || value % 10 === 2 ? "a" : "e"}`;
  const lastTwoDigits = value % 100;
  const suffix =
    lastTwoDigits >= 11 && lastTwoDigits <= 13
      ? "th"
      : value % 10 === 1
        ? "st"
        : value % 10 === 2
          ? "nd"
          : value % 10 === 3
            ? "rd"
            : "th";
  return `${value}${suffix}`;
}

export function speed(value: number | null, unitSystem: UnitSystem): string {
  if (value == null) return "—";
  return unitSystem === "metric"
    ? `${(value * 3.6).toFixed(1)} km/h`
    : `${(value * MILES_PER_HOUR_PER_METER_PER_SECOND).toFixed(1)} mph`;
}

export function pace(
  value: number | null,
  unitSystem: UnitSystem,
  swimming = false,
): string {
  if (value == null || value <= 0 || !Number.isFinite(value)) return "—";
  const distanceMeters = swimming
    ? unitSystem === "metric"
      ? 100
      : 100 * METERS_PER_YARD
    : unitSystem === "metric"
      ? 1000
      : METERS_PER_MILE;
  const unit = swimming
    ? unitSystem === "metric"
      ? "100m"
      : "100yd"
    : unitSystem === "metric"
      ? "km"
      : "mi";
  const paceSeconds = Math.round(distanceMeters / value);
  const minutes = Math.floor(paceSeconds / 60);
  const seconds = paceSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")} min/${unit}`;
}

export function effortDuration(seconds: number): string {
  const rounded = Math.round(seconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const remainder = rounded % 60;
  return hours
    ? `${hours}:${minutes.toString().padStart(2, "0")}:${remainder.toString().padStart(2, "0")}`
    : `${minutes}:${remainder.toString().padStart(2, "0")}`;
}

export function bestEffortValue(
  value: number,
  kind: BestEffortValueKind,
  unitSystem: UnitSystem,
): string {
  switch (kind) {
    case "duration":
      return effortDuration(value);
    case "distance":
      return distance(value, unitSystem);
    case "elevation":
      return elevation(value, unitSystem);
    case "power":
      return `${Math.round(value)} W`;
  }
}

export function localDate(value: string): string {
  const date = new Date(value);
  const today = new Date();
  const dayStart = (source: Date) =>
    new Date(
      source.getFullYear(),
      source.getMonth(),
      source.getDate(),
    ).getTime();
  const dayDifference = Math.round(
    (dayStart(today) - dayStart(date)) / 86_400_000,
  );

  if (dayDifference === 0) return t("today");
  if (dayDifference === 1) return t("yesterday");
  if (dayDifference === -1) return t("tomorrow");

  return dateTimeFormat(DATE_TIME_FORMATS.date).format(date);
}

export function localTime(value: string): string {
  return dateTimeFormat(DATE_TIME_FORMATS.time).format(new Date(value));
}

export function relativeTime(
  value: string | Date,
  now = new Date(),
  options: { justNowSeconds?: number; showSeconds?: boolean } = {},
): string {
  const { justNowSeconds = 45, showSeconds = false } = options;
  const seconds = Math.max(
    0,
    Math.floor((now.getTime() - new Date(value).getTime()) / 1000),
  );
  const ago = (value: number, unit: Intl.RelativeTimeFormatUnit) =>
    relativeTimeFormat({}).format(-value, unit);
  if (seconds < justNowSeconds) return t("just_now");
  if (showSeconds && seconds < 60) return ago(seconds, "second");
  if (seconds < 90) return ago(1, "minute");

  const minutes = Math.floor(seconds / 60);
  if (minutes < 45) return ago(minutes, "minute");
  if (minutes < 90) return ago(1, "hour");

  const hours = Math.floor(minutes / 60);
  if (hours < 22) return ago(hours, "hour");
  if (hours < 36) return ago(1, "day");

  const days = Math.floor(hours / 24);
  if (days < 7) return ago(days, "day");
  if (days < 14) return ago(1, "week");

  const weeks = Math.floor(days / 7);
  if (days < 28) return ago(weeks, "week");
  if (days < 60) return ago(1, "month");

  const months = Math.floor(days / 30);
  if (months < 12) return ago(months, "month");
  if (days < 730) return ago(1, "year");
  return ago(Math.floor(days / 365), "year");
}

export function relativeOrDateTime(
  value: string | Date,
  now = new Date(),
  options: { justNowSeconds?: number; showSeconds?: boolean } = {},
): string {
  const timestamp = new Date(value);
  const ageInSeconds = (now.getTime() - timestamp.getTime()) / 1000;

  if (
    ageInSeconds > -RELATIVE_TIME_FUTURE_TOLERANCE_SECONDS &&
    ageInSeconds < RELATIVE_TIME_MAX_AGE_SECONDS
  ) {
    return relativeTime(timestamp, now, options);
  }

  return dateTimeFormat(DATE_TIME_FORMATS.dateTime).format(timestamp);
}
