/** The message the server gave for a failed request, or `fallback` when it gave none. */
export function serverMessage(error: unknown, fallback: string): string {
  const data = (error as { data?: unknown } | null)?.data;
  if (typeof data === "string") {
    try {
      const parsed = JSON.parse(data) as { message?: unknown };
      if (typeof parsed.message === "string") return parsed.message;
    } catch {
      // Not JSON: a proxy's page, which says nothing useful.
    }
  }
  const message = (data as { message?: unknown } | null | undefined)?.message;
  return typeof message === "string" && message ? message : fallback;
}

/** Where Strava sends the user back to after they approve their API application. */
export const stravaReturnPath = "/settings/strava";
