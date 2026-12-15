// Plain messages for Supabase auth errors: what happened, what to do next.
const MESSAGES: Record<string, string> = {
  invalid_credentials: "That email and password don't match. Check both and try again.",
  signup_disabled: "Sign-ups are closed. If you already have an account, sign in instead.",
  user_already_exists: "There's already an account with that email. Sign in instead.",
  email_exists: "There's already an account with that email. Sign in instead.",
  weak_password: "That password is too weak. Use at least 8 characters, mixing letters and numbers.",
  email_address_invalid: "That email address doesn't look right. Check it and try again.",
  validation_failed: "That email address doesn't look right. Check it and try again.",
  over_request_rate_limit: "Too many attempts. Wait a minute, then try again.",
  over_email_send_rate_limit: "Too many attempts. Wait a minute, then try again.",
  email_not_confirmed:
    "This account's email isn't confirmed. Turn off \"Confirm email\" in Supabase (see SETUP.md), then sign in.",
  user_banned: "This account is blocked. Unblock it in the Supabase dashboard.",
};

export const FALLBACK_MESSAGE = "Something went wrong on our side. Try again in a moment.";

export function authErrorMessage(code: string | undefined): string {
  return (code && MESSAGES[code]) || FALLBACK_MESSAGE;
}
