// 通用 UI 件：toast、useMut（统一失效缓存+失败提示）、Modal/ConfirmModal、
// 按钮/输入样式、归档切换、相片弹窗。删除确认统一走 ConfirmModal。
import {
createContext, useCallback, useContext, useEffect, useRef, useState,
type ReactNode,
} from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { generateBookImage, pickUrl, retainSpec, uploadBookImageFile, type ImageCategory, type ImageSet } from "./images";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();

/* ---------- toast ---------- */
const ToastCtx = createContext<(msg: string) => void>(() => {});
export function useToast() {
  return useContext(ToastCtx);
}
export function ToastProvider({ children }: { children: ReactNode }) {
  const [msgs, setMsgs] = useState<{ id: number; text: string }[]>([]);
  const push = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setMsgs((m) => [...m.slice(-3), { id, text }]);
    setTimeout(() => setMsgs((m) => m.filter((x) => x.id !== id)), 3600);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-24 z-[90] flex flex-col items-center gap-2 px-4 md:bottom-8">
        {msgs.map((m) => (
          <div key={m.id} role="status" className="fade-in max-w-md rounded-full bg-[var(--text)] px-4 py-2 text-sm text-[var(--bg)] shadow-lg">
            {m.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/** Mutation that invalidates book data and reports failures as a toast. */
export function useMut<TArgs, TRes>(
  fn: (args: TArgs) => Promise<TRes>,
  opts?: { success?: string; onSuccess?: (res: TRes, args: TArgs) => void },
) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: fn,
    onSuccess: (res, args) => {
      void qc.invalidateQueries({ queryKey: ["books"] });
      void qc.invalidateQueries({ queryKey: ["book"] });
      if (opts?.success) toast(opts.success);
      opts?.onSuccess?.(res, args);
    },
    onError: (e) => toast(e instanceof Error ? e.message : "操作失败，请重试"),
  });
}

/* ---------- primitives ---------- */
export const inputCls =
  "w-full rounded-lg border border-[var(--border)] bg-[var(--bg-2)] px-3 py-2 text-base outline-none focus:border-[var(--border-2)] focus:bg-[var(--surface)]";
export const btnCls =
  "inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-2)] bg-[var(--surface-2)] px-3.5 py-2 text-sm font-medium transition hover:border-[var(--gold)] disabled:opacity-50";
export const primaryBtnCls =
  "inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] transition hover:brightness-110 disabled:opacity-50";
export const chipCls =
  "inline-flex items-center rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-0.5 text-xs text-[var(--dim)]";

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  // Plain div, not <label>: wrapping the control in a label made some
  // browsers/shells draw a bright highlight box around the whole field
  // (label + input) on click. Controls carry their own aria-labels.
  return (
    <div className="block">
      <span className="mb-1 block text-sm font-medium text-[var(--dim)]">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-xs text-[var(--faint)]">{hint}</span> : null}
    </div>
  );
}

export function Modal({
  title, onClose, children, wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className={`fade-in flex max-h-[92dvh] w-full flex-col rounded-t-2xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl sm:rounded-2xl ${wide ? "sm:max-w-3xl" : "sm:max-w-xl"}`}>
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3.5">
          <h2 className="font-serif-cn text-lg font-bold">{title}</h2>
          <button type="button" aria-label="关闭" onClick={onClose} className="flex h-9 w-9 items-center justify-center rounded-full text-xl text-[var(--dim)] hover:bg-[var(--surface-2)]">
            ×
          </button>
        </div>
        <div className="overflow-y-auto px-5 py-4">{children}</div>
      </div>
    </div>
  );
}

export function ConfirmModal({
  title, body, confirmLabel, onCancel, onConfirm, pending,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
  pending?: boolean;
}) {
  return (
    <Modal title={title} onClose={onCancel}>
      <p className="text-base leading-relaxed">{body}</p>
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className={btnCls} disabled={pending} onClick={onCancel}>取消</button>
        <button type="button" className={primaryBtnCls} disabled={pending} onClick={onConfirm}>
          {pending ? "删除中…" : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

export function Empty({ text, action }: { text: string; action?: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-[var(--border-2)] px-5 py-10 text-center">
      <p className="text-[var(--dim)]">{text}</p>
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  );
}

/** 归档切换：默认未归档 / 只看归档 / 全部显示（图鉴与人物共用，放页面左上）。 */
export function ArchiveToggle({
  view, onChange, activeCount, archivedCount,
}: {
  view: "active" | "archived" | "all";
  onChange: (v: "active" | "archived" | "all") => void;
  activeCount: number;
  archivedCount: number;
}) {
  const options = [
    { key: "active" as const, label: `未归档 ${activeCount}` },
    { key: "archived" as const, label: `归档 ${archivedCount}` },
    { key: "all" as const, label: "全部显示" },
  ];
  return (
    <div className="flex shrink-0 overflow-hidden rounded-lg border border-[var(--border-2)]" role="group" aria-label="归档显示切换">
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          aria-pressed={view === o.key}
          className={`px-2.5 py-2 text-sm transition ${view === o.key ? "bg-[var(--gold-soft)] font-semibold text-[var(--gold)]" : "bg-[var(--surface-2)] text-[var(--dim)] hover:text-[var(--text)]"}`}
          onClick={() => onChange(o.key)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function ArchiveIcon({ size = 15 }: { size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="3" width="20" height="5" rx="1" />
      <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" />
      <path d="M10 12h4" />
    </svg>
  );
}

export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-serif-cn text-xl font-bold">{children}</h2>
      {right ? <div className="ml-auto flex flex-wrap items-center gap-2">{right}</div> : null}
    </div>
  );
}

/* ---------- image picker: local upload or AI generation ---------- */
export interface ImageValue {
  key: string | null;
  url: string | null;
  /** 图片编号（登记表 id）：记录保存时存编号。 */
  imageId?: string | null;
}

export function ImagePicker({
  label, value, onChange, orientation = "portrait", genPlaceholder, aspect = "aspect-[3/4]",
  bookId = null, category = "other", purpose = "",
}: {
  label: string;
  value: ImageValue;
  onChange: (v: ImageValue) => void;
  orientation?: "square" | "landscape" | "portrait";
  genPlaceholder: string;
  aspect?: string;
  /** 相片登记绑定到哪本书；分类决定保留档（封面/地图800，其余320）。 */
  bookId?: number | null;
  category?: ImageCategory;
  purpose?: string;
}) {
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState<"" | "upload" | "gen">("");

  async function onFile(file: File | undefined) {
    if (!file) return;
    setBusy("upload");
    try {
      // 统一上传：先按分类压到保留档，再走 uploadBookImage 登记绑定到书。
      const res = await uploadBookImageFile(bookId, category, file, purpose);
      onChange({ key: res.key, url: res.url, imageId: res.imageId });
      toast(`相片已压缩（${retainSpec(category).label}）并登记`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "上传失败，请重试");
    } finally {
      setBusy("");
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function onGenerate() {
    if (!prompt.trim()) {
      toast("先写一句想要的画面，再点生成");
      return;
    }
    setBusy("gen");
    try {
      // AI 生成与手动上传同一套：生成临时原图 → 压缩到保留档 → 统一接口登记 → 删临时原图。
      const res = await generateBookImage(bookId, category, prompt.trim(), orientation, purpose);
      onChange({ key: res.key, url: res.url, imageId: res.imageId });
      toast(`图片已生成并压缩（${retainSpec(category).label}）`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "生成失败，请重试");
    } finally {
      setBusy("");
    }
  }

  return (
    <div>
      <span className="mb-1 block text-sm font-medium text-[var(--dim)]">{label}</span>
      <div className="flex gap-3">
        <div className={`${aspect} w-28 shrink-0 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg-2)]`}>
          {value.url ? (
            <img src={value.url} alt={label} loading="lazy" decoding="async" className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full items-center justify-center px-2 text-center text-xs text-[var(--faint)]">暂无图片</div>
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btnCls} disabled={busy !== ""} onClick={() => fileRef.current?.click()}>
              {busy === "upload" ? "上传中…" : "本地上传"}
            </button>
            {value.key ? (
              <button type="button" className={btnCls} disabled={busy !== ""} onClick={() => onChange({ key: null, url: null, imageId: null })}>
                移除
              </button>
            ) : null}
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            aria-label={`上传${label}`}
            className="hidden"
            onChange={(e) => void onFile(e.target.files?.[0])}
          />
          <div className="flex gap-2">
            <input
              {...FIELDS.generateImage.prompt}
              aria-label={`${label}生成描述`}
              className={inputCls}
              placeholder={genPlaceholder}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
            <button type="button" className={`${btnCls} shrink-0`} disabled={busy !== ""} onClick={() => void onGenerate()}>
              {busy === "gen" ? "生成中…" : "AI 生成"}
            </button>
          </div>
          <p className="text-xs text-[var(--faint)]">可以本地上传，也可以写一句画面描述让 Muse 生成。相片只保留一档（{retainSpec(category).label}），不留原图；点开弹窗看的也是这一档。</p>
        </div>
      </div>
    </div>
  );
}

export function Avatar({ name, url, size = 44 }: { name: string; url: string | null; size?: number }) {
  if (url) {
    return <img src={url} alt={name} loading="lazy" decoding="async" style={{ width: size, height: size }} className="shrink-0 rounded-full border border-[var(--border-2)] object-cover" />;
  }
  return (
    <div
      aria-hidden
      style={{ width: size, height: size, fontSize: size * 0.42 }}
      className="font-serif-cn flex shrink-0 items-center justify-center rounded-full border border-[var(--border-2)] bg-[var(--gold-soft)] font-bold text-[var(--gold)]"
    >
      {name.slice(0, 1) || "?"}
    </div>
  );
}

/* ---------- tiered image rendering ---------- */

/**
 * 渲染保留档相片（单档存储，thumb/medium 槽位只是兼容旧数据），
 * lazy 加载 + LQIP 模糊占位。`zoomable` 点开进弹窗看图，
 * 弹窗里显示的也是保留档（不保留原图）。
 */
export function SmartImg({
  set, alt, tier = "thumb", sizes, className, eager, zoomable,
}: {
  set: ImageSet;
  alt: string;
  tier?: "thumb" | "medium";
  sizes?: string;
  className?: string;
  eager?: boolean;
  zoomable?: boolean;
}) {
  const [loaded, setLoaded] = useState(false);
  const [zoom, setZoom] = useState(false);
  const src = pickUrl(set, tier);
  if (!src) return null;
  const srcSet = [
    set.thumb ? `${set.thumb} 320w` : null,
    set.medium && set.medium !== set.thumb ? `${set.medium} 800w` : null,
    set.original && set.original !== set.thumb && set.original !== set.medium
      ? `${set.original} 800w`
      : null,
  ]
    .filter(Boolean)
    .join(", ");
  const img = (
    <img
      src={src}
      srcSet={srcSet || undefined}
      sizes={sizes}
      alt={alt}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      onLoad={() => setLoaded(true)}
      className={className}
      style={{
        backgroundImage: set.blur && !loaded ? `url(${set.blur})` : undefined,
        backgroundSize: "cover",
        backgroundPosition: "center",
      }}
    />
  );
  const retainedUrl = set.original ?? set.medium ?? set.thumb;
  if (!zoomable || !retainedUrl) return img;
  return (
    <>
      <button
        type="button"
        aria-label={`弹窗查看相片：${alt}`}
        className="block h-full w-full cursor-zoom-in"
        onClick={(e) => {
          e.stopPropagation();
          setZoom(true);
        }}
      >
        {img}
      </button>
      {zoom ? (
        <div
          className="fixed inset-0 z-[95] flex items-end justify-center bg-black/70 p-0 sm:items-center sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label={`${alt}相片弹窗`}
          onClick={() => setZoom(false)}
        >
          <div
            className="fade-in flex max-h-[94dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl sm:rounded-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 border-b border-[var(--border)] px-4 py-3">
              <h3 className="font-serif-cn min-w-0 flex-1 truncate text-base font-bold">{alt}</h3>
              <button
                type="button"
                aria-label="关闭相片弹窗"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xl text-[var(--dim)] hover:bg-[var(--surface-2)]"
                onClick={() => setZoom(false)}
              >
                ×
              </button>
            </div>
            <div className="flex min-h-0 flex-1 items-center justify-center bg-[var(--bg-2)] p-3">
              <img src={retainedUrl} alt={alt} className="max-h-[76dvh] w-auto max-w-full rounded-lg object-contain" />
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

/**
 * Incremental rendering for long walls: render the first page, then grow
 * as the sentinel scrolls into view (or via the "显示更多" button). With
 * hundreds/thousands of characters the DOM and image requests stay bounded
 * to what is actually on screen.
 */
export function useIncremental(total: number, resetKey: string, pageSize = 48) {
  const [count, setCount] = useState(pageSize);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    setCount(pageSize);
  }, [resetKey, pageSize]);
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || count >= total) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setCount((c) => c + pageSize);
      },
      { rootMargin: "600px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [count, total, pageSize]);
  return {
    count: Math.min(count, total),
    hasMore: count < total,
    showMore: () => setCount((c) => c + pageSize),
    sentinelRef,
  };
}
