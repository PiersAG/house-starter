"use client";

// The primary nav's "More" menu (card 2.3.49), split out of components/AppNav.tsx so the
// menu library it needs loads only when a nav has more destinations than the bar holds
// (app-business-core issue 765, "bundle size optimization"). AppNav imports it with
// next/dynamic; everything else about the nav stays in AppNav.

import Link from "next/link";
import type { NavItem } from "@/lib/nav/primary-nav";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export default function AppNavMore({
  overflow,
  pathname,
  active,
}: {
  overflow: NavItem[];
  pathname: string;
  active: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`More destinations (${overflow.length})`}
        className={cn(
          "flex min-h-11 w-full items-center justify-center rounded font-medium",
          "focus:outline-none focus-visible:ring-2 focus-visible:ring-primary",
          "h-full flex-col gap-0.5 px-1 py-2 text-fluid-xs",
          "@roomy/appnav:h-auto @roomy/appnav:w-auto @roomy/appnav:flex-row",
          "@roomy/appnav:gap-0 @roomy/appnav:px-3 @roomy/appnav:py-1.5",
          "@roomy/appnav:text-fluid-sm",
          active
            ? "text-primary @roomy/appnav:bg-surface @roomy/appnav:text-text-primary"
            : "text-text-secondary hover:bg-surface hover:text-text-primary",
        )}
      >
        <span
          aria-hidden
          className={cn(
            "h-0.5 w-6 rounded-full @roomy/appnav:hidden",
            active ? "bg-primary" : "bg-transparent",
          )}
        />
        <span className="max-w-full truncate">More</span>
      </DropdownMenuTrigger>
      {/* side="top": in the bar arrangement there is nothing below to
          open into. Radix flips it automatically where there is. */}
      <DropdownMenuContent side="top" align="end" className="min-w-44">
        {overflow.map((item) => (
          <DropdownMenuItem key={item.href} asChild>
            <Link
              href={item.href}
              aria-current={pathname === item.href ? "page" : undefined}
              className="min-h-11 w-full cursor-pointer text-fluid-sm"
            >
              {item.label}
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
