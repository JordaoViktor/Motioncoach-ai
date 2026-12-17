"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CalendarCheck, Dumbbell, History, Home, Settings } from "lucide-react";
import { cn } from "@/lib/utils";
import { useI18n } from "@/lib/i18n";

const navItems = [
  { href: "/", key: "navToday" as const, icon: Home },
  { href: "/history", key: "navHistory" as const, icon: History },
  { href: "/settings", key: "navSettings" as const, icon: Settings },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { t } = useI18n();
  const isSession = pathname?.startsWith("/session/");

  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-primary focus:px-3 focus:py-2 focus:text-primary-foreground"
      >
        {t("todayTitle")}
      </a>
      <header className="safe-top sticky top-0 z-30 border-b border-border bg-background/95 backdrop-blur">
        <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-2 px-4 py-2">
          <Link
            href="/"
            className="flex items-center gap-2 rounded-lg py-1 text-base font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <CalendarCheck aria-hidden="true" className="h-5 w-5" />
            </span>
            <span>{t("appName")}</span>
          </Link>
          <Link
            href="/workouts"
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl px-3 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <Dumbbell aria-hidden="true" className="h-4 w-4" />
            <span>{t("navWorkouts")}</span>
          </Link>
        </div>
      </header>

      <main
        id="main"
        className={cn(
          "mx-auto w-full max-w-3xl flex-1 px-4 pt-4",
          isSession ? "pb-6" : "pb-28",
        )}
      >
        {children}
      </main>

      {!isSession ? (
        <nav
          aria-label="Principal"
          className="safe-bottom fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background/95 backdrop-blur"
        >
          <ul className="mx-auto flex w-full max-w-3xl items-stretch justify-around px-2 pt-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active =
                item.href === "/" ? pathname === "/" : pathname?.startsWith(item.href);
              return (
                <li key={item.href} className="flex-1">
                  <Link
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex min-h-[52px] flex-col items-center justify-center gap-0.5 rounded-xl px-2 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
                      active
                        ? "text-primary"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Icon aria-hidden="true" className="h-5 w-5" />
                    <span>{t(item.key)}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      ) : null}
    </div>
  );
}
