// Sets a new password for an existing account, using the secret key.
// Usage: npm run password:reset -- --email=<email>
import { createAdminClient } from "@/lib/supabase/admin";
import { arg, promptHidden } from "./lib/cli";

async function main() {
  const email = arg("email")?.trim().toLowerCase();
  if (!email || email === "true") {
    throw new Error("Pass the account email: npm run password:reset -- --email=<email>");
  }

  const admin = createAdminClient();
  const user = await findUserByEmail(admin, email);
  if (!user) throw new Error(`No account found for ${email}.`);

  const password = await promptHidden("New password (at least 8 characters): ");
  if (password.length < 8) throw new Error("That password is shorter than 8 characters. Nothing changed.");
  const again = await promptHidden("Type it again: ");
  if (again !== password) throw new Error("The two passwords don't match. Nothing changed.");

  const { error } = await admin.auth.admin.updateUserById(user.id, { password });
  if (error) throw new Error(`Supabase refused the new password (${error.code ?? error.name}). Nothing changed.`);
  console.log(`Password updated for ${email}. Sign in with it now.`);
}

async function findUserByEmail(admin: ReturnType<typeof createAdminClient>, email: string) {
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`Couldn't list accounts (${error.code ?? error.name}).`);
    const match = data.users.find((u) => u.email?.toLowerCase() === email);
    if (match) return match;
    if (data.users.length < 200) return null;
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : "Something went wrong.");
  process.exit(1);
});
