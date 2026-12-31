/** What better-auth's `?error=` codes mean to the person who just tried to sign in. */
const SIGN_IN_ERRORS: Record<string, string> = {
  access_denied: 'Sign-in was cancelled.',
  account_not_linked:
    'That email already has an account with another sign-in method. Sign in with that one first.',
  unable_to_link_account: "Couldn't link that account to your existing one.",
  email_not_found:
    "Your provider didn't share an email address. Make one public or verified, then try again.",
};

export function signInErrorMessage(code: string | string[] | undefined) {
  if (typeof code !== 'string' || !code) {
    return null;
  }
  return Object.hasOwn(SIGN_IN_ERRORS, code)
    ? SIGN_IN_ERRORS[code]
    : "Sign-in didn't work. Try again.";
}
