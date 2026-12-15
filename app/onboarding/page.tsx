import { NotBuilt } from "@/components/not-built";

export const metadata = { title: "Set up" };

export default function OnboardingPage() {
  return (
    <main className="mx-auto max-w-md px-5 py-16">
      <NotBuilt title="Set up" phase={3} />
    </main>
  );
}
