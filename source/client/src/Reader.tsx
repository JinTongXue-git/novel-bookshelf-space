// 章节阅读/编辑：像读小说一样读，点正文直接改、自动保存留版本；
// 新建/删除章节、批注、版本历史、阅读进度续读。
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { defaultPortraitSet } from "./art";
import { entityImageSet, pickUrl } from "./images";
import {
CHAPTER_STATUSES, chapterContent, chapterHeading, chapterNo, countWords, dnum, dstr,
entityPayload, fmtDate, fmtWords, readingProgress, sortedChapters, splitParagraphs,
type Book, type Entity,
} from "./lib";
import { Avatar, ConfirmModal, Empty, btnCls, chipCls, inputCls, primaryBtnCls, useMut, useToast } from "./ui";
import { MarkdownView, composeDocMarkdown, docSubcategory, isDocOf } from "./MarkdownDocs";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();

/**
 * 阅读与写书合并为一个模块，始终同一个页面（像飞书文档）：正文与章节标题
 * 本身就是可编辑的，点哪里改哪里，没有阅读/改字两种状态；自动保存、字数
 * 实时更新、每次开始改一章前自动留版本。翻章可切换连续滚动 / 逐章翻页
 * （滑到章末继续下滑跳下一章回顶部，章首继续上滑回上一章）。新建/删除
 * 章节、状态推进、批注、版本、参考、导出等低频操作收进「更多」。
 */

type ThemeKey = "paper" | "eye" | "night" | "study";
const THEMES: Record<ThemeKey, { label: string; bg: string; panel: string; text: string; dim: string; border: string }> = {
  paper: { label: "纸黄", bg: "#f3e9d2", panel: "#efe2c4", text: "#3b3226", dim: "#8a7a5c", border: "#ddd0ae" },
  eye: { label: "护眼", bg: "#cfe5cc", panel: "#c2dcbe", text: "#2e3d2c", dim: "#6d8268", border: "#aec9a8" },
  night: { label: "夜间", bg: "#101114", panel: "#17181c", text: "#b6b1a4", dim: "#6f6c62", border: "#26272d" },
  study: { label: "书房", bg: "#1b1e26", panel: "#20232e", text: "#ece6d8", dim: "#a39c8d", border: "#33302a" },
};
const LINE_HEIGHTS = [
  { value: 1.7, label: "紧凑" },
  { value: 1.95, label: "适中" },
  { value: 2.2, label: "宽松" },
];
const NEXT_STATUS: Record<string, string> = { "草稿": "待审", "待审": "已通过", "已通过": "已发布" };

type FlipMode = "continuous" | "paged";
interface Prefs { fontSize: number; lineHeight: number; theme: ThemeKey; mode: FlipMode }
interface Draft { id: number; title: string; content: string; summary: string; status: string; reviewNote: string }

function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem("novel-reader-prefs");
    if (raw) {
      const p = JSON.parse(raw) as Partial<Prefs>;
      return {
        fontSize: typeof p.fontSize === "number" ? Math.min(24, Math.max(15, p.fontSize)) : 18,
        lineHeight: LINE_HEIGHTS.some((l) => l.value === p.lineHeight) ? (p.lineHeight as number) : 1.95,
        theme: p.theme && p.theme in THEMES ? p.theme : "paper",
        mode: p.mode === "paged" ? "paged" : "continuous",
      };
    }
  } catch { /* storage unavailable */ }
  return { fontSize: 18, lineHeight: 1.95, theme: "paper", mode: "continuous" };
}

function draftFromChapter(e: Entity): Draft {
  return {
    id: e.id,
    title: e.title,
    content: chapterContent(e),
    summary: dstr(e, "summary"),
    status: e.status || "草稿",
    reviewNote: e.body,
  };
}

function stripChapterPrefix(title: string): string {
  return title.replace(/^第\s*\d+\s*章\s*/, "");
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * 章节标题本身可直接改（无单独编辑态）。非受控：只在挂载时写入初值，
 * 之后 DOM 归用户光标所有，自动保存引起的重渲染不会打断输入；
 * 外部恢复版本时靠 key 变化重新挂载。
 */
function EditableTitle({
  initial, ariaLabel, placeholder, dim, onFocus, onBlur, onInput, registerRef,
}: {
  initial: string;
  ariaLabel: string;
  placeholder: string;
  dim: string;
  onFocus: () => void;
  onBlur: () => void;
  onInput: (title: string) => void;
  registerRef: (el: HTMLElement | null) => void;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [empty, setEmpty] = useState(!initial.trim());
  useEffect(() => {
    if (ref.current) ref.current.textContent = initial;
    // 只写初值
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <span
      ref={(el) => { ref.current = el; registerRef(el); }}
      role="textbox"
      aria-label={ariaLabel}
      aria-multiline={false}
      contentEditable
      suppressContentEditableWarning
      data-placeholder={empty ? placeholder : undefined}
      className="min-w-16 cursor-text rounded px-1 outline-none focus:bg-black/5"
      style={{ ["--ce-placeholder" as string]: dim }}
      onFocus={onFocus}
      onBlur={onBlur}
      onKeyDown={(e) => {
        if (e.key === "Enter") { e.preventDefault(); ref.current?.blur(); }
      }}
      onPaste={(e) => {
        e.preventDefault();
        const text = e.clipboardData.getData("text/plain").replace(/\s*\n\s*/g, " ");
        document.execCommand("insertText", false, text);
      }}
      onInput={() => {
        const text = (ref.current?.textContent ?? "").replace(/\n/g, "");
        setEmpty(!text.trim());
        onInput(text);
      }}
    />
  );
}

/**
 * 正文始终可编辑（飞书式单页）：段落直接呈现在书页上，点哪改哪。
 * 非受控 DOM，挂载时写入段落；输入时把段落文本回报给上层自动保存。
 */
function EditableBody({
  initialContent, fontSize, lineHeight, dim, ariaLabel, onFocus, onBlur, onInput, onSaveShortcut, registerRef,
}: {
  initialContent: string;
  fontSize: number;
  lineHeight: number;
  dim: string;
  ariaLabel: string;
  onFocus: () => void;
  onBlur: () => void;
  onInput: (content: string) => void;
  onSaveShortcut: () => void;
  registerRef: (el: HTMLElement | null) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [empty, setEmpty] = useState(splitParagraphs(initialContent).length === 0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const paras = splitParagraphs(initialContent);
    el.innerHTML = paras.map((para) => `<p>${escapeHtml(para)}</p>`).join("");
    // 只写初值
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div
      ref={(el) => { ref.current = el; registerRef(el); }}
      role="textbox"
      aria-label={ariaLabel}
      aria-multiline
      contentEditable
      suppressContentEditableWarning
      data-placeholder={empty ? "直接在这里写正文，自动保存。段落之间空一行就行。" : undefined}
      className="font-serif-cn min-h-40 cursor-text outline-none [&>div]:mb-[0.9em] [&>div]:text-justify [&>div]:[text-indent:2em] [&>p]:mb-[0.9em] [&>p]:text-justify [&>p]:[text-indent:2em]"
      style={{ fontSize, lineHeight, ["--ce-placeholder" as string]: dim }}
      onFocus={onFocus}
      onBlur={onBlur}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          onSaveShortcut();
        }
      }}
      onPaste={(e) => {
        e.preventDefault();
        const text = e.clipboardData.getData("text/plain");
        document.execCommand("insertText", false, text);
      }}
      onInput={() => {
        const text = ref.current?.innerText ?? "";
        const content = splitParagraphs(text).join("\n\n");
        setEmpty(!content);
        onInput(content);
      }}
    />
  );
}

export function ReaderModule({
  book, entities, focusChapterId, clearFocus, onEditCharacter,
}: {
  book: Book;
  entities: Entity[];
  focusChapterId: number | null;
  clearFocus: () => void;
  onEditCharacter: (c: Entity) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const chapters = useMemo(() => sortedChapters(entities), [entities]);
  const progress = useMemo(() => readingProgress(entities), [entities]);

  const initial = useMemo(() => {
    const focus = focusChapterId != null ? chapters.find((c) => c.id === focusChapterId) : undefined;
    if (focus) return { chapter: focus, ratio: 0, resumed: false };
    const saved = progress ? chapters.find((c) => c.id === progress.chapterId) : undefined;
    if (saved) return { chapter: saved, ratio: progress?.ratio ?? 0, resumed: true };
    return { chapter: chapters[0] ?? null, ratio: 0, resumed: false };
    // Only for first mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [loadedIds, setLoadedIds] = useState<number[]>(initial.chapter ? [initial.chapter.id] : []);
  const [currentId, setCurrentId] = useState<number | null>(initial.chapter?.id ?? null);
  const [ratio, setRatio] = useState(initial.ratio);
  const [showToc, setShowToc] = useState(false);
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
  const [savedJson, setSavedJson] = useState<Record<number, string>>({});
  const [savingIds, setSavingIds] = useState<Record<number, boolean>>({});
  const [savedAt, setSavedAt] = useState<Record<number, string>>({});
  const [saveErrors, setSaveErrors] = useState<Record<number, string>>({});
  const [bodyNonce, setBodyNonce] = useState<Record<number, number>>({});
  const [overscroll, setOverscroll] = useState<{ dir: "next" | "prev"; pct: number; label: string } | null>(null);
  const [showMore, setShowMore] = useState(false);
  const [panel, setPanel] = useState<"ref" | "notes" | "versions" | "summary" | null>(null);
  const [deleting, setDeleting] = useState<Entity | null>(null);
  const [restoring, setRestoring] = useState<Entity | null>(null);
  const [exportScope, setExportScope] = useState<"all" | "approved">("all");
  const [quote, setQuote] = useState("");
  const [note, setNote] = useState("");
  const sectionRefs = useRef(new Map<number, HTMLElement>());
  const sentinelRef = useRef<HTMLDivElement>(null);
  const pendingScrollRef = useRef<{ id: number; land: "start" | "end" } | null>(null);
  const bodyRefs = useRef(new Map<number, HTMLElement>());
  const titleRefs = useRef(new Map<number, HTMLElement>());
  const draftsRef = useRef<Record<number, Draft>>({});
  const savedJsonRef = useRef<Record<number, string>>({});
  const snapshotArmedRef = useRef(new Set<number>());
  const savingRef = useRef(new Set<number>());
  const focusedIdRef = useRef<number | null>(null);
  const chaptersRef = useRef<Entity[]>([]);
  const focusRequestRef = useRef<{ id: number; target: "body" | "title"; quote?: string } | null>(null);
  const overscrollRef = useRef({ dir: "" as "" | "next" | "prev", amount: 0, last: 0, cooldownUntil: 0 });
  const overscrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchYRef = useRef<number | null>(null);
  const theme = THEMES[prefs.theme];

  const currentIdx = chapters.findIndex((c) => c.id === currentId);
  const current = currentIdx >= 0 ? chapters[currentIdx] : undefined;
  const overallPct = chapters.length
    ? Math.min(100, Math.round(((Math.max(0, currentIdx) + ratio) / chapters.length) * 100))
    : 0;
  const lastLoadedIdx = loadedIds.length
    ? chapters.findIndex((c) => c.id === loadedIds[loadedIds.length - 1])
    : -1;
  const hasMore = lastLoadedIdx >= 0 && lastLoadedIdx < chapters.length - 1;
  chaptersRef.current = chapters;
  const currentDraft = currentId != null ? drafts[currentId] : undefined;
  const isDirtyDraft = (d: Draft) => JSON.stringify(d) !== savedJson[d.id];

  const annotations = useMemo(
    () => entities.filter((e) => e.kind === "annotation" && dnum(e, "chapterId", -1) === currentId).sort((a, b) => a.id - b.id),
    [entities, currentId],
  );
  const versions = useMemo(
    () => entities.filter((e) => e.kind === "chapter_version" && dnum(e, "chapterId", -1) === currentId).sort((a, b) => b.id - a.id),
    [entities, currentId],
  );

  useEffect(() => {
    try { localStorage.setItem("novel-reader-prefs", JSON.stringify(prefs)); } catch { /* ignore */ }
  }, [prefs]);

  /* ---------- 保存（自动保存 + 留版本） ---------- */

  function setDraftBoth(d: Draft) {
    draftsRef.current = { ...draftsRef.current, [d.id]: d };
    setDrafts(draftsRef.current);
  }
  function setSavedBoth(id: number, json: string) {
    savedJsonRef.current = { ...savedJsonRef.current, [id]: json };
    setSavedJson(savedJsonRef.current);
  }
  function removeDraft(id: number) {
    const next = { ...draftsRef.current };
    delete next[id];
    draftsRef.current = next;
    setDrafts(next);
  }

  /** 首次动这一章时建草稿（基线=库中正文），并武装「改动前留版本」。 */
  function patchDraft(c: Entity, patch: Partial<Draft>): Draft {
    let base = draftsRef.current[c.id];
    if (!base) {
      const latest = chaptersRef.current.find((x) => x.id === c.id) ?? c;
      base = draftFromChapter(latest);
      setSavedBoth(c.id, JSON.stringify(base));
      snapshotArmedRef.current.add(c.id);
    }
    const next = { ...base, ...patch };
    setDraftBoth(next);
    return next;
  }

  async function saveDraft(
    sent: Draft,
    opts: { status?: string; checkpoint?: boolean; checkpointNote?: string; forceSnapshot?: boolean } = {},
  ): Promise<boolean> {
    if (savingRef.current.has(sent.id)) return false;
    const status = opts.status ?? sent.status;
    const snapshotPrevious = opts.forceSnapshot === true || snapshotArmedRef.current.has(sent.id);
    savingRef.current.add(sent.id);
    setSavingIds((m) => ({ ...m, [sent.id]: true }));
    try {
      const res = await api.writeChapter({
        bookId: book.id,
        id: sent.id,
        no: null,
        title: sent.title,
        content: sent.content,
        summary: sent.summary,
        status,
        reviewNote: sent.reviewNote,
        snapshotPrevious,
        checkpoint: opts.checkpoint ?? false,
        checkpointNote: opts.checkpointNote ?? "手动存档",
      });
      snapshotArmedRef.current.delete(sent.id);
      setSavedBoth(sent.id, JSON.stringify({ ...sent, status }));
      const latestDraft = draftsRef.current[sent.id];
      if (latestDraft && JSON.stringify(latestDraft) === JSON.stringify(sent)) {
        if (opts.status) setDraftBoth({ ...sent, status });
        // 已存好且光标不在这一章：撤掉草稿，之后以库中正文为准
        if (focusedIdRef.current !== sent.id) removeDraft(sent.id);
      }
      setSavedAt((m) => ({ ...m, [sent.id]: new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) }));
      setSaveErrors((m) => ({ ...m, [sent.id]: "" }));
      qc.setQueryData<ApiResponse<typeof api, "getBook">>(["book", book.id], (old) => {
        if (!old) return old;
        let wordDelta = 0;
        const nextEntities = old.entities.map((e) => {
          if (e.id !== sent.id) return e;
          wordDelta = res.words - dnum(e, "words", 0);
          return {
            ...e,
            title: sent.title,
            status,
            body: sent.reviewNote,
            content: sent.content,
            data: { ...e.data, no: res.no, content: sent.content, summary: sent.summary, words: res.words },
            updatedAt: new Date().toISOString(),
          };
        });
        return { ...old, entities: nextEntities, book: { ...old.book, wordCount: Math.max(0, old.book.wordCount + wordDelta) } };
      });
      void qc.invalidateQueries({ queryKey: ["books"] });
      if (opts.checkpoint || snapshotPrevious) {
        void qc.invalidateQueries({ queryKey: ["book", book.id] });
      }
      return true;
    } catch (e) {
      setSaveErrors((m) => ({ ...m, [sent.id]: e instanceof Error ? e.message : "保存失败，请重试" }));
      return false;
    } finally {
      savingRef.current.delete(sent.id);
      setSavingIds((m) => ({ ...m, [sent.id]: false }));
    }
  }

  async function waitForSave(id: number) {
    while (savingRef.current.has(id)) {
      await new Promise((r) => setTimeout(r, 90));
    }
  }

  async function flushAllDirty() {
    for (const d of Object.values(draftsRef.current)) {
      await waitForSave(d.id);
      const latest = draftsRef.current[d.id];
      if (latest && JSON.stringify(latest) !== savedJsonRef.current[latest.id]) {
        await saveDraft(latest);
      }
    }
  }

  useEffect(() => {
    const dirtyDrafts = Object.values(drafts).filter((d) => JSON.stringify(d) !== savedJson[d.id]);
    if (!dirtyDrafts.length) return;
    const t = setTimeout(() => {
      for (const d of dirtyDrafts) void saveDraft(d);
    }, 900);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drafts, savedJson]);

  useEffect(
    () => () => {
      for (const d of Object.values(draftsRef.current)) {
        if (JSON.stringify(d) === savedJsonRef.current[d.id]) continue;
        void api.writeChapter({
          bookId: book.id, id: d.id, no: null, title: d.title, content: d.content,
          summary: d.summary, status: d.status, reviewNote: d.reviewNote,
          snapshotPrevious: snapshotArmedRef.current.has(d.id), checkpoint: false, checkpointNote: "手动存档",
        }).catch(() => undefined);
      }
      void qc.invalidateQueries({ queryKey: ["book", book.id] });
    },
    [book.id, qc],
  );

  /* ---------- 正文焦点：始终可编辑，无模式切换 ---------- */

  function handleChapterFocus(id: number) {
    focusedIdRef.current = id;
    setCurrentId((prev) => (prev === id ? prev : id));
  }
  function handleChapterBlur(id: number) {
    if (focusedIdRef.current === id) focusedIdRef.current = null;
    // 下一次再动这一章，重新留一个改动前版本
    snapshotArmedRef.current.add(id);
    const d = draftsRef.current[id];
    if (d && JSON.stringify(d) !== savedJsonRef.current[id]) void saveDraft(d);
    else if (d) removeDraft(id);
  }

  function focusChapter(id: number, target: "body" | "title" = "body", quote?: string) {
    focusRequestRef.current = { id, target, quote };
    const el = target === "title" ? titleRefs.current.get(id) : bodyRefs.current.get(id);
    if (el) {
      focusRequestRef.current = null;
      el.focus();
      if (quote) selectQuote(id, quote);
    }
  }

  function selectQuote(id: number, quote: string) {
    const root = bodyRefs.current.get(id);
    if (!root) return;
    const needle = quote.slice(0, 24);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const text = node.textContent ?? "";
      const at = text.indexOf(needle);
      if (at >= 0) {
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, Math.min(text.length, at + quote.length));
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        (node.parentElement ?? root).scrollIntoView({ block: "center" });
        return;
      }
      node = walker.nextNode();
    }
    toast("正文里已经找不到这段原文了（可能已改掉）");
  }

  useEffect(() => {
    const req = focusRequestRef.current;
    if (!req || !loadedIds.includes(req.id)) return;
    const t = setTimeout(() => {
      if (focusRequestRef.current === req) focusChapter(req.id, req.target, req.quote);
    }, 80);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedIds]);

  /** 状态推进等低频操作（收在「更多」里）。 */
  async function setChapterStatus(status: string, checkpoint: boolean) {
    const c = chaptersRef.current.find((x) => x.id === currentId);
    if (!c) return;
    await waitForSave(c.id);
    const base = draftsRef.current[c.id] ?? draftFromChapter(chaptersRef.current.find((x) => x.id === c.id) ?? c);
    if (!draftsRef.current[c.id]) setSavedBoth(c.id, JSON.stringify(base));
    const sent = { ...base, status };
    setDraftBoth(sent);
    if (await saveDraft(sent, {
      status,
      checkpoint,
      checkpointNote: checkpoint ? `推进到「${status}」存档` : "手动存档",
    })) {
      if (checkpoint) toast(`本章已推进到「${status}」`);
    }
  }

  /* ---------- 章节导航（连续滚动 / 逐章翻页） ---------- */

  async function jumpTo(id: number, land: "start" | "end" = "start") {
    await flushAllDirty();
    setLoadedIds([id]);
    setCurrentId(id);
    setRatio(land === "end" ? 1 : 0);
    setShowToc(false);
    setPanel(null);
    pendingScrollRef.current = { id, land };
  }

  useEffect(() => {
    if (focusChapterId == null) return;
    clearFocus();
    if (chapters.some((c) => c.id === focusChapterId) && focusChapterId !== currentId) {
      void jumpTo(focusChapterId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusChapterId]);

  useEffect(() => {
    if (!initial.resumed || !initial.chapter || initial.ratio <= 0.02) return;
    const id = initial.chapter.id;
    const t = setTimeout(() => {
      const el = sectionRefs.current.get(id);
      if (!el) return;
      const top = el.getBoundingClientRect().top + window.scrollY;
      window.scrollTo({ top: top + initial.ratio * el.offsetHeight - 140 });
    }, 90);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const pending = pendingScrollRef.current;
    if (!pending || !loadedIds.includes(pending.id)) return;
    pendingScrollRef.current = null;
    const t = setTimeout(() => {
      sectionRefs.current.get(pending.id)?.scrollIntoView({ block: pending.land === "end" ? "end" : "start" });
    }, 30);
    return () => clearTimeout(t);
  }, [loadedIds]);

  useEffect(() => {
    let ticking = false;
    function onScroll() {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        const anchor = 150;
        let foundId: number | null = null;
        let foundRatio = 0;
        for (const id of loadedIds) {
          const el = sectionRefs.current.get(id);
          if (!el) continue;
          const rect = el.getBoundingClientRect();
          if (rect.top <= anchor) {
            foundId = id;
            foundRatio = rect.height > 0 ? Math.min(1, Math.max(0, (anchor - rect.top) / rect.height)) : 0;
          }
        }
        if (foundId == null && loadedIds.length) {
          foundId = loadedIds[0] ?? null;
          foundRatio = 0;
        }
        if (foundId != null) {
          setCurrentId((prev) => (prev === foundId ? prev : foundId));
          setRatio((prev) => (Math.abs(prev - foundRatio) > 0.01 ? foundRatio : prev));
        }
      });
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [loadedIds]);

  useEffect(() => {
    if (currentId == null || !current) return;
    const t = setTimeout(() => {
      void api.saveReadingProgress({ bookId: book.id, chapterId: currentId, chapterNo: chapterNo(current), ratio }).catch(() => undefined);
    }, 900);
    return () => clearTimeout(t);
  }, [book.id, currentId, current, ratio]);

  // 连续滚动：滚到底自动接下一章（逐章模式不接，靠过滑翻页）
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore || prefs.mode !== "continuous") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((en) => en.isIntersecting)) return;
        const next = chapters[lastLoadedIdx + 1];
        if (next) setLoadedIds((ids) => (ids.includes(next.id) ? ids : [...ids, next.id]));
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [chapters, hasMore, lastLoadedIdx, prefs.mode]);

  async function goPrev(land: "start" | "end" = "start") {
    const prev = currentIdx > 0 ? chapters[currentIdx - 1] : undefined;
    if (!prev) return;
    await flushAllDirty();
    if (prefs.mode === "continuous" && loadedIds.includes(prev.id)) {
      sectionRefs.current.get(prev.id)?.scrollIntoView({ block: land === "end" ? "end" : "start" });
      setCurrentId(prev.id);
      setRatio(land === "end" ? 1 : 0);
    } else {
      void jumpTo(prev.id, land);
    }
  }

  async function goNext() {
    const next = currentIdx >= 0 && currentIdx < chapters.length - 1 ? chapters[currentIdx + 1] : undefined;
    if (!next) return;
    await flushAllDirty();
    if (prefs.mode === "continuous" && loadedIds.includes(next.id)) {
      sectionRefs.current.get(next.id)?.scrollIntoView({ block: "start" });
      setCurrentId(next.id);
      setRatio(0);
    } else if (prefs.mode === "continuous") {
      pendingScrollRef.current = { id: next.id, land: "start" };
      setLoadedIds((ids) => [...ids, next.id]);
      setCurrentId(next.id);
      setRatio(0);
    } else {
      void jumpTo(next.id, "start");
    }
  }

  function switchMode(mode: FlipMode) {
    if (mode === prefs.mode) return;
    setPrefs((p) => ({ ...p, mode }));
    if (currentId != null) {
      // 切模式后只留当前章：逐章模式一章一页，连续模式从当前章往下接
      setLoadedIds([currentId]);
      pendingScrollRef.current = { id: currentId, land: "start" };
      setRatio(0);
    }
    toast(mode === "paged" ? "逐章翻页：滑到章末继续下滑跳下一章，章首继续上滑回上一章" : "连续滚动：往下读自动接下一章");
  }

  // 逐章模式过滑翻页：章末继续下滑累积到阈值跳下一章回顶部；
  // 章首继续上滑累积到阈值回上一章（落到其章末，顺着往回读）。
  const navRef = useRef({ goNext, goPrev });
  navRef.current = { goNext, goPrev };
  useEffect(() => {
    if (prefs.mode !== "paged") return;
    const WHEEL_THRESHOLD = 420;
    const TOUCH_THRESHOLD = 110;

    function boundaries() {
      if (currentId == null) return null;
      const el = sectionRefs.current.get(currentId);
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return {
        atTop: rect.top >= 96,
        atBottom: rect.bottom <= window.innerHeight + 48,
      };
    }
    function resetOverscroll() {
      overscrollRef.current.dir = "";
      overscrollRef.current.amount = 0;
      setOverscroll(null);
    }
    function accumulate(dir: "next" | "prev", amount: number, threshold: number): boolean {
      const now = Date.now();
      const state = overscrollRef.current;
      if (now < state.cooldownUntil) return false;
      if (state.dir !== dir || now - state.last > 350) {
        state.dir = dir;
        state.amount = 0;
      }
      state.last = now;
      state.amount += amount;
      const idx = chaptersRef.current.findIndex((c) => c.id === currentId);
      const target = dir === "next" ? chaptersRef.current[idx + 1] : chaptersRef.current[idx - 1];
      if (!target) { resetOverscroll(); return false; }
      if (state.amount >= threshold) {
        state.cooldownUntil = now + 900;
        resetOverscroll();
        if (dir === "next") void navRef.current.goNext();
        else void navRef.current.goPrev("end");
        return true;
      }
      setOverscroll({
        dir,
        pct: Math.min(100, Math.round((state.amount / threshold) * 100)),
        label: dir === "next" ? `继续下滑 · ${chapterHeading(target)}` : `继续上滑 · ${chapterHeading(target)}`,
      });
      if (overscrollTimerRef.current) clearTimeout(overscrollTimerRef.current);
      overscrollTimerRef.current = setTimeout(resetOverscroll, 900);
      return false;
    }
    function onWheel(e: WheelEvent) {
      const b = boundaries();
      if (!b) return;
      if (e.deltaY > 0 && b.atBottom) {
        e.preventDefault();
        accumulate("next", e.deltaY, WHEEL_THRESHOLD);
      } else if (e.deltaY < 0 && b.atTop) {
        e.preventDefault();
        accumulate("prev", -e.deltaY, WHEEL_THRESHOLD);
      } else if (overscrollRef.current.amount > 0) {
        resetOverscroll();
      }
    }
    function onTouchStart(e: TouchEvent) {
      touchYRef.current = e.touches[0]?.clientY ?? null;
    }
    function onTouchMove(e: TouchEvent) {
      const y = e.touches[0]?.clientY;
      if (y == null || touchYRef.current == null) return;
      const dy = touchYRef.current - y; // 手指上滑为正 = 往下读
      touchYRef.current = y;
      const b = boundaries();
      if (!b) return;
      if (dy > 0 && b.atBottom) {
        e.preventDefault();
        accumulate("next", dy, TOUCH_THRESHOLD);
      } else if (dy < 0 && b.atTop) {
        e.preventDefault();
        accumulate("prev", -dy, TOUCH_THRESHOLD);
      }
    }
    function onTouchEnd() {
      touchYRef.current = null;
      if (overscrollTimerRef.current) clearTimeout(overscrollTimerRef.current);
      overscrollTimerRef.current = setTimeout(resetOverscroll, 500);
    }
    window.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    return () => {
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      resetOverscroll();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefs.mode, currentId]);

  /* ---------- 章节增删 / 导出 ---------- */

  async function createChapter(afterNo?: number) {
    await flushAllDirty();
    try {
      const res = await api.writeChapter({
        bookId: book.id, id: null, no: afterNo != null ? afterNo + 1 : null,
        title: "", content: "", summary: "", status: "草稿", reviewNote: "",
        snapshotPrevious: false, checkpoint: false, checkpointNote: "手动存档",
      });
      await qc.invalidateQueries({ queryKey: ["book", book.id] });
      void qc.invalidateQueries({ queryKey: ["books"] });
      setLoadedIds([res.id]);
      setCurrentId(res.id);
      setRatio(0);
      pendingScrollRef.current = { id: res.id, land: "start" };
      const d: Draft = { id: res.id, title: "", content: "", summary: "", status: "草稿", reviewNote: "" };
      setSavedBoth(res.id, JSON.stringify(d));
      snapshotArmedRef.current.delete(res.id);
      setDraftBoth(d);
      focusRequestRef.current = { id: res.id, target: "title" };
      toast(`第${res.no}章已建好，直接写吧`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "建章节失败，请重试");
    }
  }

  async function deleteChapter(e: Entity) {
    try {
      await api.deleteEntity({ id: e.id });
      await qc.invalidateQueries({ queryKey: ["book", book.id] });
      void qc.invalidateQueries({ queryKey: ["books"] });
      setDeleting(null);
      removeDraft(e.id);
      const rest = chapters.filter((c) => c.id !== e.id);
      const idx = chapters.findIndex((c) => c.id === e.id);
      const neighbor = rest[Math.min(idx, rest.length - 1)] ?? null;
      if (neighbor) {
        setLoadedIds([neighbor.id]);
        setCurrentId(neighbor.id);
        pendingScrollRef.current = { id: neighbor.id, land: "start" };
      } else {
        setLoadedIds([]);
        setCurrentId(null);
      }
      toast("这一章已删除，后续章号已补齐");
    } catch (err) {
      toast(err instanceof Error ? err.message : "删除失败，请重试");
    }
  }

  const exportMut = useMut(
    (format: "txt" | "markdown") => api.exportManuscript({ bookId: book.id, format, onlyApproved: exportScope === "approved" }),
    {
      onSuccess: (res) => {
        if (res.chapterCount === 0) {
          toast(exportScope === "approved" ? "还没有已通过/已发布的正文可导出" : "还没有正文可导出，先写一章");
          return;
        }
        const blob = new Blob([res.text], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = res.filename;
        a.click();
        URL.revokeObjectURL(url);
        toast(`已导出 ${res.chapterCount} 章正文（${fmtWords(res.words)}）`);
      },
    },
  );

  /* ---------- 批注 ---------- */

  const addAnnotation = useMut(
    () => api.createEntity({
      bookId: book.id, kind: "annotation",
      title: quote.slice(0, 60) || "批注", category: "", status: "", body: note.trim(),
      tags: "", sortOrder: 0, data: { chapterId: currentId, quote, resolved: false }, imageKey: null,
    }),
    { success: "批注已加上", onSuccess: () => { setQuote(""); setNote(""); } },
  );
  const toggleAnnotation = useMut((e: Entity) =>
    api.updateEntity(entityPayload(e, { data: { ...e.data, resolved: e.data.resolved !== true } })),
  );
  const delAnnotation = useMut((id: number) => api.deleteEntity({ id }), { success: "批注已删除" });
  const delVersion = useMut((id: number) => api.deleteEntity({ id }), { success: "该版本已删除" });

  function captureQuote() {
    const selection = window.getSelection();
    const sel = selection?.toString().trim() ?? "";
    const anchor = selection?.anchorNode;
    const holder = anchor instanceof Element ? anchor : anchor?.parentElement;
    const section = holder?.closest<HTMLElement>("[data-chapter-id]");
    if (!sel || !section) {
      toast("先在正文里选中要批注的文字，再点这个按钮");
      return;
    }
    const chapterId = Number(section.dataset.chapterId);
    if (chapterId) setCurrentId(chapterId);
    setQuote(sel.slice(0, 200));
    setPanel("notes");
    toast("已选中这段文字，在批注面板里写意见");
  }

  /* ---------- 本章参考 ---------- */

  const no = current ? chapterNo(current) : 0;
  const outlines = entities.filter((e) => isDocOf(e, "outline"));
  const chapterOutlines = outlines.filter(
    (e) => docSubcategory(e) === "章纲" && (dnum(e, "no", -1) === no || dnum(e, "chapter", -1) === no || e.title.includes(`第${no}章`)),
  );
  const volumeOutlines = outlines.filter((e) => ["卷纲", "篇纲", "总纲"].includes(docSubcategory(e)));
  const haystack = current ? `${current.title}\n${dstr(current, "summary")}\n${currentDraft ? currentDraft.content : chapterContent(current)}` : "";
  const matchedCharacters = entities.filter(
    (e) => e.kind === "character" && e.title.trim().length >= 2 && haystack.includes(e.title.trim()),
  );
  // 伏笔在《伏笔台账》文档里：每条一个 ## 小节，> 状态/埋设/计划回收 行标章节。
  const relatedForeshadows: { key: string; title: string; body: string; label: string }[] = [];
  for (const e of entities.filter((x) => isDocOf(x, "foreshadow"))) {
    const entries: { title: string; status: string; planted: number; recover: number; body: string }[] = [];
    if (e.kind === "markdown_doc") {
      for (const sec of e.body.split(/^##\s+/m).slice(1)) {
        const lines = sec.split("\n");
        const meta = lines.find((l) => l.trim().startsWith(">")) ?? "";
        entries.push({
          title: (lines[0] ?? "").trim(),
          status: /状态：([^·\n]+)/.exec(meta)?.[1]?.trim() ?? "",
          planted: Number(/埋设：第(\d+)章/.exec(meta)?.[1] ?? 0),
          recover: Number(/计划回收：第(\d+)章/.exec(meta)?.[1] ?? 0),
          body: lines.slice(1).filter((l) => !l.trim().startsWith(">")).join("\n").trim(),
        });
      }
      if (!entries.length && e.status) {
        entries.push({ title: e.title, status: e.status, planted: dnum(e, "plantedChapter", 0), recover: dnum(e, "recoverChapter", 0), body: "" });
      }
    } else {
      entries.push({
        title: e.title, status: e.status,
        planted: dnum(e, "plantedChapter", 0), recover: dnum(e, "recoverChapter", 0),
        body: e.body,
      });
    }
    for (const f of entries) {
      const label =
        f.planted === no && no > 0 ? "本章埋设"
        : f.recover === no && f.status === "未回收" ? "本章该回收"
        : f.recover > 0 && f.recover < no && f.status === "未回收" ? "已超期未回收"
        : null;
      if (label) relatedForeshadows.push({ key: `${e.id}-${f.title}`, title: f.title, body: f.body, label });
    }
  }

  if (chapters.length === 0) {
    return (
      <Empty
        text="这本书还没有章节。建第一章，在这里写、读、改字，读顺了再发番茄——不用一写完就往外发。"
        action={<button type="button" className={primaryBtnCls} onClick={() => void createChapter()}>＋ 写第一章</button>}
      />
    );
  }

  const lineHeightLabel = LINE_HEIGHTS.find((l) => l.value === prefs.lineHeight)?.label ?? "适中";
  const themedBtn = { background: "transparent", color: theme.text, borderColor: theme.border } as const;
  const currentStatus = currentDraft?.status ?? current?.status ?? "草稿";
  const nextStatus = NEXT_STATUS[currentStatus];

  const moreItems: { label: string; fn: () => void }[] = [
    { label: "新建一章（接在最后）", fn: () => void createChapter() },
    ...(current ? [{ label: "在本章后插入一章", fn: () => void createChapter(no) }] : []),
    { label: "本章参考（大纲/人物/伏笔）", fn: () => setPanel(panel === "ref" ? null : "ref") },
    { label: `批注${annotations.length ? `（${annotations.length}）` : ""}`, fn: () => setPanel(panel === "notes" ? null : "notes") },
    { label: "对选中文字加批注", fn: captureQuote },
    { label: `版本历史${versions.length ? `（${versions.length}）` : ""}`, fn: () => setPanel(panel === "versions" ? null : "versions") },
    { label: "章节摘要与审稿意见", fn: () => setPanel(panel === "summary" ? null : "summary") },
    ...(current ? [{
      label: "一键排版（整理段落）",
      fn: () => {
        const content = currentDraft?.content ?? chapterContent(current);
        const paras = splitParagraphs(content);
        if (!paras.length) { toast("正文还是空的"); return; }
        patchDraft(current, { content: paras.join("\n\n") });
        setBodyNonce((m) => ({ ...m, [current.id]: (m[current.id] ?? 0) + 1 }));
        toast("已按段落排版");
      },
    }] : []),
  ];

  return (
    <div>
      {/* 工具栏 */}
      <div
        className="sticky top-2 z-30 mb-3 flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 shadow-lg"
        style={{ background: theme.panel, borderColor: theme.border, color: theme.text }}
      >
        <button type="button" className={btnCls} style={themedBtn} onClick={() => setShowToc(true)}>☰ 目录</button>
        <span className="font-serif-cn hidden min-w-0 flex-1 truncate font-semibold sm:block">
          {current ? chapterHeading(current) : `《${book.title}》`}
        </span>
        <span className="text-xs" style={{ color: theme.dim }}>
          {currentIdx + 1}/{chapters.length} 章 · {overallPct}%
        </span>
        <div className="flex items-center gap-1" role="group" aria-label="字号调节">
          <button type="button" aria-label="减小字号" className={btnCls} style={themedBtn} onClick={() => setPrefs((p) => ({ ...p, fontSize: Math.max(15, p.fontSize - 1) }))}>A-</button>
          <span className="w-8 text-center text-sm" aria-label={`当前字号 ${prefs.fontSize}`}>{prefs.fontSize}</span>
          <button type="button" aria-label="增大字号" className={btnCls} style={themedBtn} onClick={() => setPrefs((p) => ({ ...p, fontSize: Math.min(24, p.fontSize + 1) }))}>A+</button>
        </div>
        <button
          type="button" className={btnCls} style={themedBtn}
          aria-label={`行距：${lineHeightLabel}，点按切换`}
          onClick={() => setPrefs((p) => {
            const idx = LINE_HEIGHTS.findIndex((l) => l.value === p.lineHeight);
            const next = LINE_HEIGHTS[(idx + 1) % LINE_HEIGHTS.length];
            return { ...p, lineHeight: next ? next.value : 1.95 };
          })}
        >
          行距·{lineHeightLabel}
        </button>
        <select
          aria-label="阅读背景" className={`${inputCls} w-auto`} style={themedBtn}
          value={prefs.theme}
          onChange={(e) => setPrefs((p) => ({ ...p, theme: e.target.value as ThemeKey }))}
        >
          {(Object.keys(THEMES) as ThemeKey[]).map((k) => (
            <option key={k} value={k}>{THEMES[k].label}背景</option>
          ))}
        </select>
        <select
          aria-label="翻章方式" className={`${inputCls} w-auto`} style={themedBtn}
          value={prefs.mode}
          onChange={(e) => switchMode(e.target.value as FlipMode)}
        >
          <option value="continuous">连续滚动</option>
          <option value="paged">逐章翻页</option>
        </select>
        <div className="relative">
          <button type="button" className={btnCls} style={themedBtn} aria-haspopup="menu" aria-expanded={showMore} onClick={() => setShowMore((v) => !v)}>更多</button>
          {showMore ? (
            <>
              <button type="button" aria-label="关闭更多菜单" className="fixed inset-0 z-30 cursor-default" onClick={() => setShowMore(false)} />
              <div role="menu" className="fixed inset-x-3 bottom-24 z-40 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] py-1.5 text-[var(--text)] shadow-2xl sm:absolute sm:inset-x-auto sm:bottom-auto sm:right-0 sm:top-full sm:mt-1 sm:w-72">
                {current ? (
                  <div className="border-b border-[var(--border)] px-4 py-2.5">
                    <label className="mb-1.5 block text-xs text-[var(--faint)]" htmlFor="chapter-status">本章状态</label>
                    <div className="flex gap-2">
                      <select
                        id="chapter-status" aria-label="章节状态" className={`${inputCls} w-auto flex-1`}
                        value={currentStatus}
                        onChange={(e) => void setChapterStatus(e.target.value, false)}
                      >
                        {CHAPTER_STATUSES.map((st) => <option key={st} value={st}>{st}</option>)}
                        {!CHAPTER_STATUSES.includes(currentStatus) ? <option value={currentStatus}>{currentStatus}</option> : null}
                      </select>
                      {nextStatus ? (
                        <button
                          type="button" className={`${primaryBtnCls} shrink-0`}
                          disabled={savingIds[current.id] === true}
                          onClick={() => { setShowMore(false); void setChapterStatus(nextStatus, true); }}
                        >
                          推进到「{nextStatus}」
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : null}
                {moreItems.map((item) => (
                  <button
                    key={item.label}
                    type="button" role="menuitem"
                    className="block w-full px-4 py-2.5 text-left text-sm hover:bg-[var(--surface-2)]"
                    onClick={() => { setShowMore(false); item.fn(); }}
                  >
                    {item.label}
                  </button>
                ))}
                <div className="mt-1 border-t border-[var(--border)] px-4 py-2.5">
                  <label className="mb-1.5 block text-xs text-[var(--faint)]" htmlFor="export-scope">导出整本正文（发平台用）</label>
                  <select
                    id="export-scope" aria-label="导出范围" className={`${inputCls} mb-2`}
                    value={exportScope}
                    onChange={(e) => setExportScope(e.target.value as typeof exportScope)}
                  >
                    <option value="all">全部正文</option>
                    <option value="approved">只导出已通过/已发布</option>
                  </select>
                  <div className="flex gap-2">
                    <button type="button" className={`${btnCls} flex-1`} disabled={exportMut.isPending} onClick={() => exportMut.mutate("txt")}>TXT</button>
                    <button type="button" className={`${btnCls} flex-1`} disabled={exportMut.isPending} onClick={() => exportMut.mutate("markdown")}>Markdown</button>
                  </div>
                </div>
                {current ? (
                  <button
                    type="button" role="menuitem"
                    className="block w-full border-t border-[var(--border)] px-4 py-2.5 text-left text-sm text-[var(--accent)] hover:bg-[var(--surface-2)]"
                    onClick={() => { setShowMore(false); setDeleting(current); }}
                  >
                    删除本章
                  </button>
                ) : null}
              </div>
            </>
          ) : null}
        </div>
        <div className="h-1 w-full overflow-hidden rounded-full" style={{ background: theme.border }} aria-hidden>
          <div className="h-full rounded-full bg-[var(--gold)] transition-all" style={{ width: `${overallPct}%` }} />
        </div>
      </div>

      <p className="mb-3 text-center text-xs text-[var(--faint)]">
        正文和标题点哪里改哪里，自动保存并留版本。
        {prefs.mode === "paged" ? "逐章翻页：滑到章末继续下滑跳下一章，章首继续上滑回上一章。" : "连续滚动：往下读自动接下一章。"}
      </p>

      {/* 本章面板：参考 / 批注 / 版本 / 摘要 */}
      {panel && current ? (
        <section className="mb-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="mb-3 flex flex-wrap items-center gap-1" role="tablist" aria-label="本章面板">
            {([
              { key: "ref", label: "本章参考" },
              { key: "notes", label: `批注${annotations.length ? ` ${annotations.length}` : ""}` },
              { key: "versions", label: `版本${versions.length ? ` ${versions.length}` : ""}` },
              { key: "summary", label: "摘要与审稿" },
            ] as const).map((t) => (
              <button
                key={t.key} type="button" role="tab" aria-selected={panel === t.key}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium ${panel === t.key ? "bg-[var(--accent-soft)] text-[var(--accent)]" : "text-[var(--dim)] hover:bg-[var(--surface-2)]"}`}
                onClick={() => setPanel(t.key)}
              >
                {t.label}
              </button>
            ))}
            <button type="button" className={`${btnCls} ml-auto`} onClick={() => setPanel(null)}>收起</button>
          </div>

          {panel === "ref" ? (
            <div className="grid gap-4 text-sm md:grid-cols-3">
              <section>
                <h4 className="font-serif-cn mb-1.5 font-bold">本章大纲</h4>
                {chapterOutlines.length === 0 ? (
                  <p className="text-[var(--dim)]">大纲里还没有对应的章纲（章纲标题带「第{no}章」会自动出现在这里）。</p>
                ) : chapterOutlines.map((o) => (
                  <div key={o.id} className="mb-2 rounded-lg bg-[var(--bg-2)] p-3">
                    <p className="font-medium">{o.title}</p>
                    <div className="mt-1 text-[var(--dim)]"><MarkdownView source={composeDocMarkdown(o, "outline").replace(/^#\s+.*\n?/, "")} /></div>
                  </div>
                ))}
                {volumeOutlines.length ? (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-[var(--dim)]">总纲 / 篇纲（{volumeOutlines.length}）</summary>
                    <div className="mt-2 flex flex-col gap-2">
                      {volumeOutlines.map((o) => (
                        <div key={o.id} className="rounded-lg bg-[var(--bg-2)] p-3">
                          <p className="font-medium">[{docSubcategory(o)}] {o.title}</p>
                          <div className="mt-1 text-[var(--dim)]"><MarkdownView source={composeDocMarkdown(o, "outline").replace(/^#\s+.*\n?/, "")} /></div>
                        </div>
                      ))}
                    </div>
                  </details>
                ) : null}
              </section>
              <section>
                <h4 className="font-serif-cn mb-1.5 font-bold">本章出现的人物</h4>
                {matchedCharacters.length === 0 ? (
                  <p className="text-[var(--dim)]">正文里还没提到已建档的人物名字，提到后会自动列在这里。</p>
                ) : (
                  <ul className="flex flex-col gap-2">
                    {matchedCharacters.map((c) => (
                      <li key={c.id}>
                        <button type="button" className="flex w-full items-center gap-2.5 rounded-lg bg-[var(--bg-2)] p-2.5 text-left" onClick={() => onEditCharacter(c)}>
                          <Avatar name={c.title} url={pickUrl(entityImageSet(c, defaultPortraitSet(c.title)), "thumb")} size={36} />
                          <span className="min-w-0">
                            <span className="font-serif-cn block truncate font-semibold">{c.title}</span>
                            <span className="block truncate text-xs text-[var(--faint)]">
                              {[c.status, c.category, dstr(c, "identity")].filter(Boolean).join(" · ")}
                            </span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <section>
                <h4 className="font-serif-cn mb-1.5 font-bold">相关伏笔</h4>
                {relatedForeshadows.length === 0 ? (
                  <p className="text-[var(--dim)]">这一章没有要埋或要回收的伏笔。</p>
                ) : (
                  <ul className="flex flex-col gap-2">
                    {relatedForeshadows.map((f) => (
                      <li key={f.key} className="rounded-lg bg-[var(--bg-2)] p-3">
                        <span className={`${chipCls} ${f.label === "已超期未回收" ? "border-[var(--accent)] text-[var(--accent)]" : "border-[var(--gold)] text-[var(--gold)]"}`}>{f.label}</span>
                        <p className="mt-1.5 font-medium">{f.title}</p>
                        {f.body ? <p className="mt-0.5 whitespace-pre-wrap text-[var(--dim)]">{f.body}</p> : null}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          ) : null}

          {panel === "notes" ? (
            <div className="flex flex-col gap-3 text-sm">
              <div className="rounded-lg bg-[var(--bg-2)] p-3">
                <p className="mb-2 font-medium">给本章加批注</p>
                {quote ? (
                  <blockquote className="mb-2 border-l-2 border-[var(--gold)] pl-2.5 text-[var(--dim)]">「{quote}」</blockquote>
                ) : (
                  <p className="mb-2 text-[var(--faint)]">在正文里选中一段文字，点「更多 → 对选中文字加批注」，意见就钉在那段话上；也可以不选文字，直接写整章意见。</p>
                )}
                <textarea
                  {...FIELDS.createEntity.body}
                  aria-label="批注内容" className={inputCls} rows={3}
                  placeholder="审稿意见：这里节奏拖了 / 这句台词不像他会说的…"
                  value={note} onChange={(e) => setNote(e.target.value)}
                />
                <div className="mt-2 flex gap-2">
                  <button
                    type="button" className={primaryBtnCls}
                    disabled={addAnnotation.isPending}
                    onClick={() => {
                      if (!note.trim()) { toast("先写批注内容"); return; }
                      addAnnotation.mutate(undefined as never);
                    }}
                  >
                    {addAnnotation.isPending ? "保存中…" : "加上批注"}
                  </button>
                  {quote ? <button type="button" className={btnCls} onClick={() => setQuote("")}>取消选段</button> : null}
                </div>
              </div>
              {annotations.length === 0 ? (
                <p className="text-[var(--dim)]">本章还没有批注。</p>
              ) : annotations.map((a) => {
                const resolved = a.data.resolved === true;
                const q = dstr(a, "quote");
                return (
                  <article key={a.id} className={`rounded-lg bg-[var(--bg-2)] p-3 ${resolved ? "opacity-55" : ""}`}>
                    {q ? (
                      <button
                        type="button" className="mb-1.5 block text-left text-[var(--gold)]"
                        onClick={() => {
                          if (!current) return;
                          setPanel(null);
                          focusChapter(current.id, "body", q);
                        }}
                      >
                        「{q}」<span className="ml-1 text-xs text-[var(--faint)]">点此定位原文</span>
                      </button>
                    ) : null}
                    <p className={`whitespace-pre-wrap leading-relaxed ${resolved ? "line-through" : ""}`}>{a.body}</p>
                    <div className="mt-2 flex items-center gap-2">
                      <button type="button" className={btnCls} onClick={() => toggleAnnotation.mutate(a)}>{resolved ? "重新打开" : "标记已处理"}</button>
                      <button type="button" className={btnCls} onClick={() => delAnnotation.mutate(a.id)}>删除</button>
                      <span className="ml-auto text-xs text-[var(--faint)]">{fmtDate(a.createdAt)}</span>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : null}

          {panel === "versions" ? (
            <div className="flex flex-col gap-3 text-sm">
              <p className="text-[var(--dim)]">每次开始改一章、推进状态、手动存档都会留一个版本。恢复旧版本时，当前正文也会先存成版本，不会丢。</p>
              <button
                type="button" className={btnCls}
                disabled={!(currentDraft?.content ?? (current ? chapterContent(current) : "")).trim() || (current != null && savingIds[current.id] === true)}
                onClick={async () => {
                  if (!current) return;
                  await waitForSave(current.id);
                  const sent = draftsRef.current[current.id] ?? draftFromChapter(chaptersRef.current.find((x) => x.id === current.id) ?? current);
                  if (!draftsRef.current[current.id]) { setSavedBoth(current.id, JSON.stringify(sent)); setDraftBoth(sent); }
                  if (await saveDraft(sent, { checkpoint: true, checkpointNote: "手动存档" })) toast("当前正文已存为一个版本");
                }}
              >
                把当前正文存为版本
              </button>
              {versions.length === 0 ? (
                <p className="text-[var(--dim)]">还没有历史版本。</p>
              ) : versions.map((v) => (
                <article key={v.id} className="rounded-lg bg-[var(--bg-2)] p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={chipCls}>{dstr(v, "note") || "历史版本"}</span>
                    <span className="text-xs text-[var(--faint)]">
                      {new Date(v.createdAt).toLocaleString("zh-CN")} · {fmtWords(dnum(v, "words", countWords(v.body)))}
                    </span>
                  </div>
                  <p className="font-serif-cn mt-1.5 font-semibold">{v.title || "（未命名）"}</p>
                  <details className="mt-1">
                    <summary className="cursor-pointer text-[var(--dim)]">查看这个版本的正文</summary>
                    <div className="mt-2 max-h-72 overflow-y-auto whitespace-pre-wrap leading-relaxed text-[var(--dim)]">{v.body}</div>
                  </details>
                  <div className="mt-2 flex gap-2">
                    <button type="button" className={btnCls} onClick={() => setRestoring(v)}>恢复到这个版本</button>
                    <button type="button" className={btnCls} onClick={() => delVersion.mutate(v.id)}>删除版本</button>
                  </div>
                </article>
              ))}
            </div>
          ) : null}

          {panel === "summary" && current ? (
            <div className="grid gap-3 text-sm sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-[var(--dim)]">200 字摘要（写续章靠它接上）</span>
                <textarea
                  {...FIELDS.writeChapter.summary}
                  aria-label="章节摘要" className={inputCls} rows={4}
                  placeholder="这一章发生了什么、结尾停在哪"
                  value={currentDraft?.summary ?? dstr(current, "summary")}
                  onChange={(e) => patchDraft(current, { summary: e.target.value })}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-[var(--dim)]">审稿意见（整章）</span>
                <textarea
                  {...FIELDS.writeChapter.reviewNote}
                  aria-label="审稿意见" className={inputCls} rows={4}
                  placeholder="审稿结论：哪里要改、改成什么样"
                  value={currentDraft?.reviewNote ?? current.body}
                  onChange={(e) => patchDraft(current, { reviewNote: e.target.value })}
                />
              </label>
              <p className="text-xs text-[var(--faint)] sm:col-span-2">随正文一起自动保存。</p>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* 书页：正文始终可编辑，阅读与改字同一页 */}
      <div
        className="mx-auto w-full max-w-5xl rounded-2xl border px-5 py-7 shadow-xl sm:px-10 sm:py-9 lg:px-14"
        style={{ background: theme.bg, borderColor: theme.border, color: theme.text }}
      >
        <header className="mb-8 text-center">
          <h2 className="font-serif-cn text-2xl font-black">《{book.title}》</h2>
          <p className="mt-1.5 text-sm" style={{ color: theme.dim }}>
            {book.genre ? `${book.genre} · ` : ""}共 {chapters.length} 章 · {fmtWords(book.wordCount)}
            {initial.resumed && current ? ` · 上次读到第${chapterNo(current)}章` : ""}
          </p>
        </header>

        {loadedIds.map((id) => {
          const c = chapters.find((x) => x.id === id);
          if (!c) return null;
          const idx = chapters.indexOf(c);
          const chapterDraft = drafts[c.id];
          const isLast = idx === chapters.length - 1;
          const nonce = bodyNonce[c.id] ?? 0;
          const words = chapterDraft ? countWords(chapterDraft.content) : dnum(c, "words", 0);
          const saveState = saveErrors[c.id]
            ? `保存失败：${saveErrors[c.id]}`
            : savingIds[c.id]
              ? "保存中…"
              : chapterDraft && isDirtyDraft(chapterDraft)
                ? "未保存（自动保存中…）"
                : savedAt[c.id]
                  ? `已自动保存 ${savedAt[c.id]}`
                  : "";
          return (
            <section
              key={id}
              data-chapter-id={c.id}
              ref={(el) => {
                if (el) sectionRefs.current.set(id, el);
                else sectionRefs.current.delete(id);
              }}
              className="scroll-mb-28 scroll-mt-28"
              aria-label={chapterHeading(c)}
            >
              <h3 className="font-serif-cn mb-2 flex flex-wrap items-baseline justify-center gap-x-2 text-center text-[22px] font-black leading-snug">
                <span>第{chapterNo(c)}章</span>
                <EditableTitle
                  key={`title-${c.id}-${nonce}`}
                  initial={stripChapterPrefix(chapterDraft?.title ?? c.title)}
                  ariaLabel={`第${chapterNo(c)}章标题（直接改字）`}
                  placeholder="未命名"
                  dim={theme.dim}
                  registerRef={(el) => {
                    if (el) titleRefs.current.set(c.id, el);
                    else titleRefs.current.delete(c.id);
                  }}
                  onFocus={() => handleChapterFocus(c.id)}
                  onBlur={() => handleChapterBlur(c.id)}
                  onInput={(title) => patchDraft(c, { title })}
                />
              </h3>
              <p className="mb-6 text-center text-xs" style={{ color: theme.dim }} role="status">
                {words.toLocaleString("zh-CN")}字 · {chapterDraft?.status ?? c.status ?? "草稿"}
                {saveState ? <span className={saveErrors[c.id] ? "font-semibold text-[var(--accent)]" : ""}> · {saveState}</span> : null}
              </p>
              <EditableBody
                key={`body-${c.id}-${nonce}`}
                initialContent={chapterDraft?.content ?? chapterContent(c)}
                fontSize={prefs.fontSize}
                lineHeight={prefs.lineHeight}
                dim={theme.dim}
                ariaLabel={`${chapterHeading(c)}正文（直接改字）`}
                registerRef={(el) => {
                  if (el) bodyRefs.current.set(c.id, el);
                  else bodyRefs.current.delete(c.id);
                }}
                onFocus={() => handleChapterFocus(c.id)}
                onBlur={() => handleChapterBlur(c.id)}
                onInput={(content) => patchDraft(c, { content })}
                onSaveShortcut={() => {
                  const d = draftsRef.current[c.id];
                  if (d) void saveDraft(d);
                }}
              />
              <div className="mt-8 flex items-center justify-between gap-2 border-t pt-5" style={{ borderColor: theme.border }}>
                <button type="button" className={btnCls} style={themedBtn} disabled={idx === 0} onClick={() => void goPrev()}>
                  ← 上一章
                </button>
                <span className="text-xs" style={{ color: theme.dim }}>
                  第{chapterNo(c)}章 / 共{chapters.length}章
                </span>
                {isLast ? (
                  <button type="button" className={primaryBtnCls} onClick={() => void createChapter()}>
                    已读完 · 写下一章
                  </button>
                ) : (
                  <button type="button" className={btnCls} style={themedBtn} onClick={() => void goNext()}>
                    下一章 →
                  </button>
                )}
              </div>
              {!isLast && prefs.mode === "paged" ? (
                <p className="py-5 text-center text-sm" style={{ color: theme.dim }}>继续下滑，翻到下一章</p>
              ) : null}
              {!isLast && prefs.mode === "continuous" ? <div className="py-6 text-center text-sm" style={{ color: theme.dim }}>· · ·</div> : null}
            </section>
          );
        })}

        {hasMore && prefs.mode === "continuous" ? (
          <div ref={sentinelRef} className="py-4 text-center text-sm" style={{ color: theme.dim }}>
            继续往下读，下一章自动接上…
          </div>
        ) : null}
      </div>

      {overscroll ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-24 z-[70] flex justify-center px-4 md:bottom-10" role="status">
          <div className="w-64 max-w-full rounded-full border border-[var(--border-2)] bg-[var(--surface)] px-4 py-2 shadow-2xl">
            <p className="truncate text-center text-sm">{overscroll.label}</p>
            <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-[var(--bg-2)]">
              <div className="h-full rounded-full bg-[var(--gold)] transition-all" style={{ width: `${overscroll.pct}%` }} />
            </div>
          </div>
        </div>
      ) : null}

      {/* 目录抽屉 */}
      {showToc ? (
        <>
          <button type="button" aria-label="关闭目录" className="fixed inset-0 z-40 bg-black/60" onClick={() => setShowToc(false)} />
          <aside className="fixed inset-y-0 right-0 z-50 flex w-80 max-w-[85vw] flex-col border-l border-[var(--border)] bg-[var(--surface)] p-4 pb-safe">
            <div className="mb-1 flex items-center justify-between">
              <h3 className="font-serif-cn text-lg font-bold">目录</h3>
              <button type="button" aria-label="关闭目录" className={btnCls} onClick={() => setShowToc(false)}>关闭</button>
            </div>
            <p className="mb-3 text-xs text-[var(--faint)]">
              《{book.title}》共 {chapters.length} 章 · 已读 {overallPct}% · 点正文即可改字
            </p>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <ul className="flex flex-col gap-1">
                {chapters.map((c) => {
                  const active = c.id === currentId;
                  const isProgress = progress?.chapterId === c.id;
                  return (
                    <li key={c.id}>
                      <button
                        type="button"
                        aria-current={active ? "true" : undefined}
                        className={`w-full rounded-lg px-3 py-2.5 text-left ${active ? "bg-[var(--accent-soft)]" : "hover:bg-[var(--surface-2)]"}`}
                        onClick={() => void jumpTo(c.id)}
                      >
                        <span className={`font-serif-cn block truncate font-semibold ${active ? "text-[var(--accent)]" : ""}`}>
                          {chapterHeading(c)}
                        </span>
                        <span className="mt-0.5 flex flex-wrap gap-1.5 text-xs text-[var(--faint)]">
                          <span>{c.status || "草稿"}</span>
                          <span>{fmtWords(dnum(c, "words", 0))}</span>
                          {isProgress ? <span className="text-[var(--gold)]">上次读到这里</span> : null}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
            <button type="button" className={`${primaryBtnCls} mt-3 w-full`} onClick={() => { setShowToc(false); void createChapter(); }}>
              ＋ 新建一章（接在最后）
            </button>
          </aside>
        </>
      ) : null}

      {deleting ? (
        <ConfirmModal
          title="删除这一章？"
          body={`「${chapterHeading(deleting)}」的正文、批注和版本都会被删除，后续章节号自动前移补齐。不能恢复——拿不准就先别删，状态留在「草稿」即可。`}
          confirmLabel="确认删除"
          onCancel={() => setDeleting(null)}
          onConfirm={() => void deleteChapter(deleting)}
        />
      ) : null}
      {restoring && current ? (
        <ConfirmModal
          title="恢复到这个版本？"
          body={`本章正文会换成 ${new Date(restoring.createdAt).toLocaleString("zh-CN")} 的版本（${dstr(restoring, "note") || "历史版本"}）。恢复前的当前正文会先自动存成一个版本，随时能再换回来。`}
          confirmLabel="确认恢复"
          onCancel={() => setRestoring(null)}
          onConfirm={async () => {
            await waitForSave(current.id);
            const base = draftsRef.current[current.id] ?? draftFromChapter(chaptersRef.current.find((x) => x.id === current.id) ?? current);
            if (!draftsRef.current[current.id]) setSavedBoth(current.id, JSON.stringify(base));
            const nd: Draft = { ...base, title: restoring.title || base.title, content: restoring.body };
            setDraftBoth(nd);
            setRestoring(null);
            snapshotArmedRef.current.add(current.id);
            setBodyNonce((m) => ({ ...m, [current.id]: (m[current.id] ?? 0) + 1 }));
            if (await saveDraft(nd, { forceSnapshot: true })) toast("已恢复到该版本");
          }}
        />
      ) : null}
    </div>
  );
}
