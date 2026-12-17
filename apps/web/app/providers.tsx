"use client";

import { useEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { initDatabase, seedDemoPlans } from "@/lib/offline/db";
import { syncOutbox } from "@/lib/offline/sync";
import { useSettingsStore } from "@/lib/settings";
import { usePwaStore } from "@/features/pwa/pwaStore";

async function bootstrap(): Promise<void> {
  try {
    await initDatabase();
    await seedDemoPlans();
  } catch {
    // IndexedDB may be unavailable in private modes; UI still allows manual use where possible.
  }
  try {
    await useSettingsStore.getState().hydrate();
  } catch {
    // ignore
  }
  void usePwaStore.getState().initPwa();
  if (typeof navigator === "undefined" || navigator.onLine !== false) {
    void syncOutbox().catch(() => {});
  }
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: 1,
            staleTime: 30_000,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );
  const theme = useSettingsStore((s) => s.theme);
  const language = useSettingsStore((s) => s.language);

  useEffect(() => {
    void bootstrap();
    const onOnline = () => {
      void syncOutbox().catch(() => {});
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") {
      delete root.dataset.theme;
    } else {
      root.dataset.theme = theme;
    }
  }, [theme]);

  useEffect(() => {
    document.documentElement.lang = language === "en" ? "en" : "pt-BR";
  }, [language]);

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
