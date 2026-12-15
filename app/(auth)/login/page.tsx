import { NotBuilt } from "@/components/not-built";

export const metadata = { title: "Sign in" };

export default function LoginPage() {
  return (
    <main className="mx-auto max-w-md px-5 py-16">
      <NotBuilt title="Sign in" phase={1} />
    </main>
  );
}
