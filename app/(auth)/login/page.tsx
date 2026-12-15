import { AuthForm } from "./auth-form";

export const metadata = { title: "Sign in" };

export default function LoginPage() {
  return (
    <main className="mx-auto max-w-md px-5 py-16">
      <AuthForm />
    </main>
  );
}
