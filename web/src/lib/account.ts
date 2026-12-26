import { fetchResponse, runRequest } from "#lib/effect.ts";

/** What the root layout's load depends on, to load the account again. */
export const ACCOUNT_DEPENDENCY = "kondis:account";

/** Pages without an account: signing in, setting up, and live activities shared with a link. */
export const isPublicPage = (pathname: string) =>
  pathname === "/login" ||
  pathname === "/register" ||
  pathname === "/setup" ||
  pathname.startsWith("/setup/") ||
  pathname.startsWith("/live/");

/**
 * Asks the server whose session this is, and compares the answer with the account on the page: "gone" when the
 * session has ended or belongs to someone else now, "changed" when the account has other details, such as its role.
 */
export async function checkAccount(
  shown: { id: string },
  fetchImpl: typeof fetch = fetch,
): Promise<"same" | "changed" | "gone"> {
  try {
    const response = await runRequest(
      fetchResponse(fetchImpl, "/api/v1/auth/me", { cache: "no-store" }),
    );
    if (response.status === 401) return "gone";
    if (!response.ok) return "same";
    const account = (await response.json()) as { id: string };
    if (account.id !== shown.id) return "gone";
    return JSON.stringify(account) === JSON.stringify(shown)
      ? "same"
      : "changed";
  } catch {
    // Offline or a server that restarts says nothing about the session. The next navigation asks again.
    return "same";
  }
}
