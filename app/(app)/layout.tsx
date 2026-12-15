import Link from "next/link";
import { Suspense } from "react";
import { CurrentNavLinks, NavLinks } from "@/components/nav";
import { SampleDataLabel } from "@/components/sample-data-label";

export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="mx-auto flex min-h-dvh max-w-2xl flex-col px-5">
      <header className="flex items-center justify-between border-b border-rule py-2">
        <div className="flex items-center gap-2">
          <Link
            href="/"
            className="inline-flex min-h-11 items-center font-serif text-2xl font-semibold tracking-tight"
          >
            Digest
          </Link>
          <SampleDataLabel />
        </div>
        <nav aria-label="Main">
          <Suspense fallback={<NavLinks />}>
            <CurrentNavLinks />
          </Suspense>
        </nav>
      </header>
      <main className="flex-1 py-10">{children}</main>
    </div>
  );
}
