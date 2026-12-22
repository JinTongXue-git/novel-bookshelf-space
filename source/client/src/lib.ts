// 客户端类型与小工具（Book/Entity 类型、格式化、模块定义）。
import type { ApiResponse } from "./api";
import type { api } from "./api";

export type Book = ApiResponse<typeof api, "listBooks">["books"][number];
export type Entity = ApiResponse<typeof api, "getBook">["entities"][number];

export const BOOK_STATUSES = ["构思中", "大纲中", "写作中", "连载中", "已完本", "已暂停"];
export const SETTING_CATEGORIES = [
  "主角",
  "修炼体系",
  "世界尺度与距离",
  "势力与宗门",
  "种族与生灵",
  "法宝与功法",
  "地理与秘境",
  "信息与传闻",
  "其他",
];
export const TIERS = ["主角", "重要配角", "次要", "龙套"];
export const RELATION_TYPES = ["亲属", "师徒", "同门/同伴", "盟友", "敌对", "暧昧/恋人", "上下级", "宿敌", "其他"];
export const CHAPTER_STATUSES = ["草稿", "待审", "已通过", "已发布"];
export const FORESHADOW_STATUSES = ["未回收", "已回收", "续作保留"];
export const MATERIAL_CATEGORIES = ["灵感片段", "场景描写", "对话梗", "参考链接", "命名备选", "废案", "其他"];
export const REVIEW_STATUSES = ["待拍板", "已通过", "已驳回"];
export const PUBLISH_CATEGORIES = ["平台与签约", "合同条款", "发布排期", "平台数据", "收入记录", "备选平台", "其他"];
export const OUTLINE_LEVELS = ["总纲", "卷纲", "章纲"];
export const OUTLINE_STATUSES = ["未写", "写作中", "已完成"];

export type ModuleKey =
  | "overview" | "read" | "settings" | "characters" | "artifacts" | "techniques"
  | "plants" | "talismans" | "pills" | "inheritances" | "sects" | "graph" | "map" | "outline"
  | "foreshadows" | "timeline" | "materials" | "reviews" | "publish" | "api";

export const MODULES: { key: ModuleKey; label: string; icon: string }[] = [
  { key: "overview", label: "总览", icon: "◈" },
  { key: "read", label: "阅读", icon: "❦" },
  { key: "settings", label: "设定", icon: "❖" },
  { key: "characters", label: "人物", icon: "♟" },
  { key: "graph", label: "关系图", icon: "⌘" },
  { key: "artifacts", label: "法宝图鉴", icon: "鼎" },
  { key: "techniques", label: "功法图鉴", icon: "诀" },
  { key: "plants", label: "植物图鉴", icon: "草" },
  { key: "talismans", label: "符箓图鉴", icon: "符" },
  { key: "pills", label: "丹药图鉴", icon: "丹" },
  { key: "inheritances", label: "传承图鉴", icon: "承" },
  { key: "sects", label: "宗门图鉴", icon: "宗" },
  { key: "map", label: "世界地图", icon: "✦" },
  { key: "outline", label: "大纲", icon: "☰" },
  { key: "foreshadows", label: "伏笔", icon: "⚑" },
  { key: "timeline", label: "时间线", icon: "↝" },
  { key: "materials", label: "素材", icon: "✎" },
  { key: "reviews", label: "审稿", icon: "✓" },
  { key: "publish", label: "发布", icon: "➤" },
  { key: "api", label: "API 目录", icon: "⌗" },
];

/** 归档标记：data.archived=true 时页面默认隐藏、搜索 API 默认不查（不删除）。 */
export function entityArchived(e: Entity): boolean {
  return e.data.archived === true;
}

export type ArchiveView = "active" | "archived" | "all";
export const ARCHIVE_VIEWS: { key: ArchiveView; label: string }[] = [
  { key: "active", label: "未归档" },
  { key: "archived", label: "归档" },
  { key: "all", label: "全部显示" },
];

export function archiveViewMatch(view: ArchiveView, e: Entity): boolean {
  if (view === "all") return true;
  return view === "archived" ? entityArchived(e) : !entityArchived(e);
}

/** 品阶筛选关键词：只显示当前图鉴品阶里实际出现的。 */
export const GRADE_FILTER_KEYWORDS = [
  "黄阶", "玄阶", "地阶", "天阶", "仙阶", "帝阶", "界生",
  "低阶", "中阶", "高阶", "下品", "中品", "上品", "极品",
  "一品", "二品", "三品", "四品", "五品", "六品", "七品", "八品", "九品",
  "凡器", "法器", "灵器", "灵宝", "道器", "残缺", "完整", "圆满",
  "百年", "千年", "万年", "炼气", "筑基", "金丹", "元婴", "化神", "道宫",
  "家族", "小宗门", "中型宗门", "大宗门", "圣地",
];

export function dstr(e: Entity, key: string): string {
  const v = e.data[key];
  return typeof v === "string" ? v : v == null ? "" : String(v);
}
export function dnum(e: Entity, key: string, fallback = 0): number {
  const v = e.data[key];
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

export function fmtWords(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(n >= 100000 ? 0 : 1).replace(/\.0$/, "")}万字`;
  return `${n}字`;
}

export function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return `今天 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function countWords(text: string): number {
  return text.replace(/\s/g, "").length;
}

export function entityPayload(e: Entity, patch: Partial<Entity> & { data?: Record<string, unknown> }) {
  return {
    id: e.id,
    bookId: patch.bookId !== undefined ? patch.bookId : e.bookId,
    kind: patch.kind ?? e.kind,
    title: patch.title ?? e.title,
    category: patch.category ?? e.category,
    status: patch.status ?? e.status,
    body: patch.body ?? e.body,
    ...(e.kind === "chapter" || patch.content !== undefined
      ? { content: patch.content ?? e.content }
      : {}),
    tags: patch.tags ?? e.tags,
    sortOrder: patch.sortOrder ?? e.sortOrder,
    data: patch.data ?? e.data,
    imageKey: patch.imageKey !== undefined ? patch.imageKey : e.imageKey,
    imageId: patch.imageId !== undefined ? patch.imageId : e.imageId,
  };
}

/* ---------- chapter helpers ---------- */

export function chapterNo(e: Entity): number {
  return dnum(e, "no", 0);
}

export function chapterContent(e: Entity): string {
  return e.content || dstr(e, "content");
}

export function sortedChapters(entities: Entity[]): Entity[] {
  return entities
    .filter((e) => e.kind === "chapter")
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
}

export function chapterHeading(e: Entity): string {
  const title = e.title.trim();
  if (/^第\s*\d+\s*章/.test(title)) return title;
  const no = chapterNo(e);
  return title ? `第${no}章 ${title}` : `第${no}章（未命名）`;
}

export function splitParagraphs(text: string): string[] {
  return text
    .split(/\n+/)
    .map((s) => s.replace(/^[\s　]+/, "").trim())
    .filter(Boolean);
}

export function readingProgress(entities: Entity[]): { chapterId: number; chapterNo: number; ratio: number } | null {
  const p = entities.find((e) => e.kind === "progress");
  if (!p) return null;
  const chapterId = dnum(p, "chapterId", 0);
  if (!chapterId) return null;
  return { chapterId, chapterNo: dnum(p, "chapterNo", 0), ratio: dnum(p, "ratio", 0) };
}

export function bookPayload(b: Book, patch: Partial<Book>) {
  return {
    id: b.id,
    title: patch.title ?? b.title,
    genre: patch.genre ?? b.genre,
    status: patch.status ?? b.status,
    platform: patch.platform ?? b.platform,
    targetWords: patch.targetWords ?? b.targetWords,
    pitch: patch.pitch ?? b.pitch,
    coreSetting: patch.coreSetting ?? b.coreSetting,
    audience: patch.audience ?? b.audience,
    ending: patch.ending ?? b.ending,
    endingLocked: patch.endingLocked ?? b.endingLocked,
    coverKey: patch.coverKey !== undefined ? patch.coverKey : b.coverKey,
    coverImageId: patch.coverImageId !== undefined ? patch.coverImageId : b.coverImageId,
    archived: patch.archived ?? b.archived,
  };
}

export const RELATION_COLORS: Record<string, string> = {
  "亲属": "#c9a35c",
  "师徒": "#7d9fc4",
  "同门/同伴": "#7fae6d",
  "盟友": "#5fb3a1",
  "敌对": "#c8432b",
  "暧昧/恋人": "#d47fa6",
  "上下级": "#9a8fd4",
  "宿敌": "#e06c3a",
  "其他": "#a39c8d",
};

export const ARTIFACT_CATEGORIES = ["剑", "刀", "枪", "棍", "弓", "鼎", "塔", "丹炉", "扇", "琴", "飞行法器", "传讯法宝", "玉简", "阵法", "印记", "灵药", "信物", "其他"];
export const TECHNIQUE_CATEGORIES = ["修炼书籍", "剑修", "刀修", "枪修", "棍修", "弓修", "鼎修", "塔修", "丹修", "扇修", "琴修", "邪宗秘法", "异族天赋", "其他"];
export const PLANT_CATEGORIES = ["疗伤灵药", "修炼灵植", "毒草", "灵木", "水生灵植", "异族灵植", "秘境奇植", "其他"];
export const TALISMAN_CATEGORIES = ["攻伐符", "护身符", "遁行符", "传讯符", "镇封符", "辅助符", "邪宗符箓", "其他"];
export const PILL_CATEGORIES = ["疗伤丹", "修炼丹", "突破丹", "护脉养魂丹", "解毒丹", "延寿丹", "邪宗丹药", "其他"];
export const SECT_CATEGORIES = ["修仙家族", "散修势力", "小宗门", "中型宗门", "大宗门", "圣地大教", "商会势力", "邪宗", "异族势力", "其他"];
export const INHERITANCE_CATEGORIES = ["剑道传承", "刀道传承", "枪道传承", "棍道传承", "扇道传承", "弓道传承", "丹药传承", "符箓传承", "阵法传承", "机关术传承", "琴道传承", "塔道传承", "鼎道传承", "巫祭传承", "异族传承", "邪宗传承", "宗门多脉传承", "其他"];

export const ATLAS_STATUSES = ["已登场", "传闻中", "未正式登场", "未登场"];
