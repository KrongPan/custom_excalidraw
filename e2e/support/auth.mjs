import { Session } from "./session.mjs";

/**
 * Run the real authorization-code + PKCE flow against the mock provider and
 * return the app session (the `boards_session` cookie). No headers or test-only
 * backdoors: this is the same dance a browser performs.
 */
export async function login(baseUrl, idpOrigin, user) {
  const session = new Session(baseUrl);
  const start = await session.request("/auth/login?returnTo=/");
  if (start.status !== 302) throw new Error(`/auth/login answered ${start.status}`);
  const authorize = start.headers.get("location");
  if (!authorize?.startsWith(idpOrigin)) throw new Error(`unexpected authorize URL: ${authorize}`);

  const consent = await fetch(authorize, {
    redirect: "manual",
    headers: { cookie: `mock_user=${encodeURIComponent(user)}` },
  });
  const callback = consent.headers.get("location");
  if (consent.status !== 302 || !callback) throw new Error(`mock /authorize answered ${consent.status}`);

  const done = await session.request(callback);
  if (done.status !== 302) throw new Error(`/auth/callback answered ${done.status}`);
  if (!session.cookies.has("boards_session")) throw new Error("callback did not set boards_session");
  return session;
}
