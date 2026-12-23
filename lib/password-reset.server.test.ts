import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { afterEach, expect, it, vi } from "vitest";

import { emailPasswordOptions } from "./password-reset.server";

vi.mock("server-only", () => ({}));
const deferred = vi.hoisted(() => [] as Array<() => Promise<void>>);
vi.mock("next/server", () => ({ after: (send: () => Promise<void>) => deferred.push(send) }));

afterEach(() => {
  deferred.length = 0;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const origin = "https://origin.example";
const email = "user@example.com";
const password = "old-password";

function setup() {
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("EMAIL_FROM", "Origin <support@origin.example>");
  vi.stubEnv("RESEND_API_KEY", "test-key");
  const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: "email-id" }));
  vi.stubGlobal("fetch", send);
  const auth = betterAuth({
    baseURL: origin,
    secret: "local-test-only-secret-never-use-outside-this-test",
    database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
    emailAndPassword: emailPasswordOptions(),
    logger: { disabled: true },
  });
  return { auth, send };
}

it("defers delivery, returns the same response for unknown emails, and revokes old logins on reset", async () => {
  const { auth, send } = setup();
  const signup = await auth.api.signUpEmail({
    body: { email, password, name: "Test" },
    returnHeaders: true,
  });
  const headers = new Headers({ cookie: signup.headers.get("set-cookie")!.split(";")[0] });
  expect(await auth.api.getSession({ headers })).toBeTruthy();

  const unknown = await auth.api.requestPasswordReset({ body: { email: "unknown@example.com" } });
  expect(deferred).toHaveLength(0);
  const known = await auth.api.requestPasswordReset({ body: { email, redirectTo: "/other" } });
  expect(known).toEqual(unknown);
  expect(send).not.toHaveBeenCalled();
  expect(deferred).toHaveLength(1);
  await deferred[0]();
  expect(send).toHaveBeenCalledWith(
    "https://api.resend.com/emails",
    expect.objectContaining({
      method: "POST",
      headers: expect.objectContaining({ Authorization: "Bearer test-key" }),
    }),
  );
  const message = JSON.parse(String(send.mock.calls[0][1]?.body));
  expect(message.to).toEqual([email]);
  expect(message.from).toBe("Origin <support@origin.example>");
  const link = new URL(message.text.split("\n\n")[1]);
  expect(message.html).toContain(link.href);
  expect(link.origin).toBe(origin);
  const response = await auth.handler(new Request(link));
  const redirect = new URL(response.headers.get("location")!);
  expect(redirect.pathname).toBe("/reset-password");
  const token = redirect.searchParams.get("token")!;
  expect(token).toBeTruthy();
  const body = { token, newPassword: "updated-password" };
  expect(await auth.api.resetPassword({ body })).toEqual({ status: true });
  expect(await auth.api.getSession({ headers })).toBeNull();
  await expect(auth.api.resetPassword({ body })).rejects.toMatchObject({ body: { code: "INVALID_TOKEN" } });
  await expect(auth.api.signInEmail({ body: { email, password } })).rejects.toMatchObject({
    body: { code: "INVALID_EMAIL_OR_PASSWORD" },
  });
  expect(await auth.api.signInEmail({ body: { email, password: body.newPassword } })).toHaveProperty("token");
});

it("rejects expired links before showing the reset form and on submission", async () => {
  const { auth, send } = setup();
  await auth.api.signUpEmail({ body: { email, password, name: "Test" } });
  await auth.api.requestPasswordReset({ body: { email } });
  await deferred[0]();
  const message = JSON.parse(String(send.mock.calls[0][1]?.body));
  const link = new URL(message.text.split("\n\n")[1]);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 31 * 60_000);
  const response = await auth.handler(new Request(link));
  expect(response.headers.get("location")).toBe(`${origin}/reset-password?error=INVALID_TOKEN`);
  await expect(
    auth.api.resetPassword({
      body: { token: link.pathname.split("/").pop(), newPassword: "updated-password" },
    }),
  ).rejects.toMatchObject({ body: { code: "INVALID_TOKEN" } });
});

it.each(["RESEND_API_KEY", "EMAIL_FROM", "BETTER_AUTH_URL"])("disables recovery without %s", (setting) => {
  setup();
  vi.stubEnv(setting, "");
  expect(emailPasswordOptions().sendResetPassword).toBeUndefined();
});
