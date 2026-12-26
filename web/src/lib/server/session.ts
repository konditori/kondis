import type { Cookies } from "@sveltejs/kit";

/** Signs the browser in, for 30 days. */
export function setSessionCookie(
  cookies: Cookies,
  url: URL,
  accessToken: string,
) {
  cookies.set("kondis_session", accessToken, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: url.protocol === "https:",
    maxAge: 60 * 60 * 24 * 30,
  });
}
