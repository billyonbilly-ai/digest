"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const links = [
  { href: "/", label: "Today" },
  { href: "/archive", label: "Archive" },
  { href: "/settings", label: "Settings" },
];

// Without a pathname (during prerender) no link is marked current.
export function NavLinks({ pathname }: { pathname?: string }) {
  return (
    <ul className="flex gap-1">
      {links.map(({ href, label }) => {
        const active =
          pathname !== undefined && (href === "/" ? pathname === "/" : pathname.startsWith(href));
        return (
          <li key={href}>
            <Link
              href={href}
              aria-current={active ? "page" : undefined}
              className="inline-flex min-h-11 items-center px-2 text-sm text-muted underline-offset-[6px] hover:text-ink aria-[current=page]:text-ink aria-[current=page]:underline aria-[current=page]:decoration-accent aria-[current=page]:decoration-2"
            >
              {label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function CurrentNavLinks() {
  return <NavLinks pathname={usePathname()} />;
}
