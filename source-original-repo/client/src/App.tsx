import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { ToastProvider } from "./ui";
import { Bookshelf } from "./Bookshelf";
import { BookView } from "./BookView";
import { backfillImageVariants, type BackfillProgress } from "./images";
import type { ModuleKey } from "./lib";

export function App() {
  const qc = useQueryClient();
  const [openBook, setOpenBook] = useState<{ id: number; module?: ModuleKey } | null>(() => {
    try {
      const saved = localStorage.getItem("novel-space-open-book");
      const id = saved ? Number(saved) || null : null;
      return id ? { id } : null;
    } catch {
      return null;
    }
  });
  const [backfill, setBackfill] = useState<BackfillProgress | null>(null);
  const backfillStarted = useRef(false);

  useEffect(() => {
    try {
      if (openBook == null) localStorage.removeItem("novel-space-open-book");
      else localStorage.setItem("novel-space-open-book", String(openBook.id));
    } catch {
      /* storage unavailable */
    }
  }, [openBook]);

  // One-time legacy compression: any original without thumb/medium variants
  // (e.g. AI images generated before the pipeline existed, or by the agent
  // directly) gets derived in the background. After that, list pages only
  // ever download the ~15KB thumbs.
  useEffect(() => {
    if (backfillStarted.current) return;
    backfillStarted.current = true;
    const timer = setTimeout(() => {
      void backfillImageVariants((p) => {
        if (p.total > 0) setBackfill(p);
      })
        .then((p) => {
          if (p.total > 0) {
            void qc.invalidateQueries({ queryKey: ["books"] });
            void qc.invalidateQueries({ queryKey: ["book"] });
            void qc.invalidateQueries({ queryKey: ["image-pipeline"] });
          }
          setTimeout(() => setBackfill(null), 4000);
        })
        .catch(() => setBackfill(null));
    }, 600);
    return () => clearTimeout(timer);
  }, [qc]);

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
        {backfill && backfill.total > 0 ? (
          <div className="pointer-events-none fixed inset-x-0 bottom-0 z-[85] flex justify-center px-4 pb-safe">
            <div
              role="status"
              className="fade-in mb-20 max-w-md rounded-full border border-[var(--border-2)] bg-[var(--surface)] px-4 py-2 text-center text-sm shadow-lg md:mb-6"
            >
              {backfill.done >= backfill.total
                ? `图片压缩完成：${backfill.total - backfill.failed}/${backfill.total} 张已生成小图，之后打开只加载小图`
                : `正在给存量图片生成小图（一次性）${backfill.done}/${backfill.total}，之后打开只加载小图…`}
            </div>
          </div>
        ) : null}
      </div>
    </ToastProvider>
  );
}
