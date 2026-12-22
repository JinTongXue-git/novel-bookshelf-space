// 应用入口：书架 ↔ 书内两级切换，记住上次打开的书（localStorage）。
// 左边栏在 BookView 里，未经 Wong 要求不要动边栏结构。
import { useEffect, useState } from "react";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { ToastProvider } from "./ui";
import { Bookshelf } from "./Bookshelf";
import { BookView } from "./BookView";
import type { ModuleKey } from "./lib";

export function App() {
  const [openBook, setOpenBook] = useState<{ id: number; module?: ModuleKey } | null>(() => {
    try {
      const saved = localStorage.getItem("novel-space-open-book");
      const id = saved ? Number(saved) || null : null;
      return id ? { id } : null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    try {
      if (openBook == null) localStorage.removeItem("novel-space-open-book");
      else localStorage.setItem("novel-space-open-book", String(openBook.id));
    } catch {
      /* storage unavailable */
    }
  }, [openBook]);

  return (
    <ToastProvider>
      <div className="min-h-dvh bg-[var(--bg)] text-[var(--text)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        {openBook == null ? (
          <Bookshelf onOpenBook={(id, module) => setOpenBook({ id, module })} />
        ) : (
          <BookView
            key={openBook.id}
            bookId={openBook.id}
            initialModule={openBook.module}
            onBack={() => setOpenBook(null)}
          />
        )}
      </div>
    </ToastProvider>
  );
}
