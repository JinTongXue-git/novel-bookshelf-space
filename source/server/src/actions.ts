// 小说素材空间主接口（书架/条目/章节/图片入口/API 目录）。
// 分工：本文件管书与 entities 条目；世界地图在 mapActions.ts；
// 图片登记与整书包在 imageRegistry.ts；相片保留档在 imageRetention.ts；
// AI 批量接口与操作指南在 aiActions.ts（接手先调 aiGuide）；
// 一次性迁移/整理在 mergeActions.ts、luoxiaActions.ts、expandedChapterActions.ts。
// 完整操作手册见仓库根目录 AI-GUIDE.md，与源码一起走，不靠记忆。
import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import type { BatchItem } from "drizzle-orm/batch";
import { asc, desc, eq, inArray, isNull } from "drizzle-orm";
import * as schema from "./schema";
import { mapActions } from "./mapActions";
import { mergeActions } from "./mergeActions";
import { luoxiaActions } from "./luoxiaActions";
import { expandedChapterActions } from "./expandedChapterActions";
import {
  copyMapsForBook, deepReplaceStrings, imageRegistryActions, newImageId, nextNumberedTitle,
  planSharedBodyCopy, registerBlobImage, resolveImageRef,
  syncImageVariantsToRegistry,
} from "./imageRegistry";
import { imageRetentionActions } from "./imageRetention";
import { aiActions } from "./aiActions";

const bookShape = z.object({
  id: z.number(),
  title: z.string(),
  genre: z.string(),
  status: z.string(),
  platform: z.string(),
  targetWords: z.number(),
  pitch: z.string(),
  coreSetting: z.string(),
  audience: z.string(),
  ending: z.string(),
  endingLocked: z.boolean(),
  coverKey: z.string().nullable(),
  coverImageId: z.string().nullable(),
  coverUrl: z.string().nullable(),
  coverThumbUrl: z.string().nullable(),
  coverMediumUrl: z.string().nullable(),
  coverBlur: z.string().nullable(),
  archived: z.boolean(),
  wordCount: z.number(),
  chapterCount: z.number(),
  pendingReviews: z.number(),
  openForeshadows: z.number(),
  sharedBodyImages: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const entityShape = z.object({
  id: z.number(),
  bookId: z.number().nullable(),
  kind: z.string(),
  title: z.string(),
  category: z.string(),
  status: z.string(),
  body: z.string(),
  /** Chapter manuscript text (kind=chapter), mirrored from data.content. */
  content: z.string(),
  tags: z.string(),
  sortOrder: z.number(),
  data: z.record(z.string(), z.unknown()),
  imageKey: z.string().nullable(),
  imageId: z.string().nullable(),
  imageUrl: z.string().nullable(),
  imageThumbUrl: z.string().nullable(),
  imageMediumUrl: z.string().nullable(),
  imageBlur: z.string().nullable(),
  imageWidth: z.number(),
  imageHeight: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

type BookRow = typeof schema.books.$inferSelect;
type EntityRow = typeof schema.entities.$inferSelect;

function parseData(raw: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** 七个图鉴 kind（法宝/功法/植物/符箓/丹药/传承/宗门）。 */
const ATLAS_KINDS = [
  "artifact_atlas", "technique_atlas", "plant_atlas",
  "talisman_atlas", "pill_atlas", "inheritance_atlas", "sect_atlas",
] as const;

function dataStr(data: Record<string, unknown>, key: string): string {
  const v = data[key];
  return typeof v === "string" ? v : v == null ? "" : String(v);
}

function isArchivedRow(row: EntityRow): boolean {
  return parseData(row.data).archived === true;
}

/* ---------- Markdown 文档存储（2026-12-22 Wong 定）----------
   设定/大纲/伏笔/时间线底层是 Markdown 文档：kind="markdown_doc"，
   category=模块中文名，body=含标题的完整 Markdown 原文，
   data.module=setting/outline/foreshadow/timeline，data.category=二级分类/层级。
   迁移前的旧 kind（setting/outline/foreshadow/foreshadowing/timeline）
   由 migrateMarkdownDocs 一次性转入，短条目合并（伏笔台账/后续卷纲骨架）。 */
const DOC_MODULE_LABEL: Record<string, string> = {
  setting: "设定", outline: "大纲", foreshadow: "伏笔", timeline: "时间线",
};
const LEGACY_DOC_KIND: Record<string, string> = {
  setting: "setting", outline: "outline",
  foreshadow: "foreshadow", foreshadowing: "foreshadow", timeline: "timeline",
};

function docModuleOf(row: EntityRow): string | null {
  if (row.kind === "markdown_doc") {
    const m = parseData(row.data).module;
    if (typeof m === "string" && DOC_MODULE_LABEL[m]) return m;
    const byLabel = Object.entries(DOC_MODULE_LABEL).find(([, v]) => v === row.category);
    return byLabel ? byLabel[0] : null;
  }
  return LEGACY_DOC_KIND[row.kind] ?? null;
}

function legacyDocBody(row: EntityRow): string {
  const c = parseData(row.data).content;
  return row.body || (typeof c === "string" ? c : "");
}

/** 旧条目拼成 Markdown 文档原文（与页面 composeDocMarkdown 同格式）。 */
function composeLegacyDocMarkdown(row: EntityRow, module: string): string {
  const d = parseData(row.data);
  const meta: string[] = [];
  if (row.category && row.category !== DOC_MODULE_LABEL[module]) meta.push(`分类：${row.category}`);
  if (row.status) meta.push(`状态：${row.status}`);
  if (module === "outline") {
    if (typeof d.hook === "string" && d.hook) meta.push(`爽点/钩子：${d.hook}`);
    if (typeof d.cliff === "string" && d.cliff) meta.push(`章末悬念：${d.cliff}`);
  }
  if (module === "foreshadow") {
    if (typeof d.plantedChapter === "number" && d.plantedChapter) meta.push(`埋设：第${d.plantedChapter}章`);
    if (typeof d.recoverChapter === "number" && d.recoverChapter) meta.push(`计划回收：第${d.recoverChapter}章`);
  }
  if (module === "timeline") {
    if (typeof d.chapter === "string" && d.chapter) meta.push(`章节：${d.chapter}`);
    if (typeof d.location === "string" && d.location) meta.push(`地点：${d.location}`);
    if (typeof d.people === "string" && d.people) meta.push(`在场人物：${d.people}`);
  }
  if (row.tags) meta.push(`标签：${row.tags}`);
  const parts = [`# ${row.title || "未命名"}`];
  if (meta.length) parts.push(`> ${meta.join(" · ")}`);
  const body = legacyDocBody(row).trim();
  if (body) parts.push(body);
  return parts.join("\n\n");
}

/** 未回收伏笔数：旧条目按 status，台账文档按正文「状态：未回收」小节数。 */
function countOpenForeshadows(rows: EntityRow[]): number {
  let n = 0;
  for (const r of rows) {
    if (docModuleOf(r) !== "foreshadow") continue;
    if (r.kind === "markdown_doc") {
      n += (r.body.match(/状态：未回收/g) ?? []).length;
      if (r.status === "未回收" && !r.body.includes("状态：未回收")) n += 1;
    } else if (r.status === "未回收") {
      n += 1;
    }
  }
  return n;
}

async function blobUrl(ctx: Ctx, key: string | null): Promise<string | null> {
  if (!key) return null;
  try {
    return await ctx.blobs.getUrl(key);
  } catch {
    return null;
  }
}

/* ---------- three-tier image pipeline (original / medium / thumb) ---------- */

type VariantRow = typeof schema.imageVariants.$inferSelect;

/** Load variant mappings for the given original keys, keyed by originalKey. */
async function loadVariants(ctx: Ctx, keys: (string | null | undefined)[]): Promise<Map<string, VariantRow>> {
  const wanted = [...new Set(keys.filter((k): k is string => !!k))];
  const map = new Map<string, VariantRow>();
  if (!wanted.length) return map;
  const rows = await ctx
    .db<typeof schema>()
    .select()
    .from(schema.imageVariants)
    .where(inArray(schema.imageVariants.originalKey, wanted));
  for (const r of rows) map.set(r.originalKey, r);
  return map;
}

interface VariantUrls {
  thumbUrl: string | null;
  mediumUrl: string | null;
  blur: string | null;
  width: number;
  height: number;
}

async function variantUrls(ctx: Ctx, v: VariantRow | undefined): Promise<VariantUrls> {
  if (!v) return { thumbUrl: null, mediumUrl: null, blur: null, width: 0, height: 0 };
  return {
    thumbUrl: await blobUrl(ctx, v.thumbKey),
    mediumUrl: await blobUrl(ctx, v.mediumKey),
    blur: v.blurData || null,
    width: v.width,
    height: v.height,
  };
}

/** Deterministic variant blob keys: stable URLs the browser can cache hard. */
function variantKey(originalKey: string, tier: "thumb" | "medium", mimeType: string): string {
  const ext = mimeType === "image/webp" ? "webp" : mimeType === "image/png" ? "png" : "jpg";
  const id = Buffer.from(originalKey, "utf8").toString("base64url");
  return `variants/${id}/${tier}.${ext}`;
}

async function toBook(
  ctx: Ctx,
  row: BookRow,
  stats?: { words: number; chapters: number; reviews: number; foreshadows: number; sharedBodyImages?: number },
  variants?: Map<string, VariantRow>,
) {
  const coverV = await variantUrls(ctx, row.coverKey ? variants?.get(row.coverKey) : undefined);
  return {
    id: row.id,
    title: row.title,
    genre: row.genre,
    status: row.status,
    platform: row.platform,
    targetWords: row.targetWords,
    pitch: row.pitch,
    coreSetting: row.coreSetting,
    audience: row.audience,
    ending: row.ending,
    endingLocked: row.endingLocked === 1,
    coverKey: row.coverKey,
    coverImageId: row.coverImageId,
    coverUrl: await blobUrl(ctx, row.coverKey),
    coverThumbUrl: coverV.thumbUrl,
    coverMediumUrl: coverV.mediumUrl,
    coverBlur: coverV.blur,
    archived: row.archived === 1,
    wordCount: stats?.words ?? 0,
    chapterCount: stats?.chapters ?? 0,
    pendingReviews: stats?.reviews ?? 0,
    openForeshadows: stats?.foreshadows ?? 0,
    sharedBodyImages: stats?.sharedBodyImages ?? 0,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function toEntity(ctx: Ctx, row: EntityRow, variants?: Map<string, VariantRow>) {
  const data = parseData(row.data);
  const imgV = await variantUrls(ctx, row.imageKey ? variants?.get(row.imageKey) : undefined);
  return {
    id: row.id,
    bookId: row.bookId,
    kind: row.kind,
    title: row.title,
    category: row.category,
    status: row.status,
    body: row.body,
    content: typeof data.content === "string" ? data.content : "",
    tags: row.tags,
    sortOrder: row.sortOrder,
    data,
    imageKey: row.imageKey,
    imageId: row.imageId,
    imageUrl: await blobUrl(ctx, row.imageKey),
    imageThumbUrl: imgV.thumbUrl,
    imageMediumUrl: imgV.mediumUrl,
    imageBlur: imgV.blur,
    imageWidth: imgV.width,
    imageHeight: imgV.height,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function touchBook(ctx: Ctx, bookId: number | null) {
  if (bookId == null) return;
  await ctx.db<typeof schema>().update(schema.books).set({ updatedAt: new Date() }).where(eq(schema.books.id, bookId));
}

/* ---------- chapters: manuscript text, versions, ordering ---------- */

export function countWords(text: string): number {
  return text.replace(/\s/g, "").length;
}

function chapterContentOf(row: EntityRow): string {
  const c = parseData(row.data).content;
  return typeof c === "string" ? c : "";
}

async function listChapters(ctx: Ctx, bookId: number): Promise<EntityRow[]> {
  const rows = await ctx
    .db<typeof schema>()
    .select()
    .from(schema.entities)
    .where(eq(schema.entities.bookId, bookId))
    .orderBy(asc(schema.entities.sortOrder), asc(schema.entities.id));
  return rows.filter((r) => r.kind === "chapter");
}

/** Renumber chapters to 1..N in the given order (data.no + sortOrder). */
async function renumberChapters(ctx: Ctx, bookId: number, orderedIds: number[]) {
  const db = ctx.db<typeof schema>();
  const chapters = await listChapters(ctx, bookId);
  const byId = new Map(chapters.map((c) => [c.id, c]));
  const seen = new Set<number>();
  const order: EntityRow[] = [];
  for (const id of orderedIds) {
    const row = byId.get(id);
    if (row && !seen.has(id)) {
      order.push(row);
      seen.add(id);
    }
  }
  for (const row of chapters) if (!seen.has(row.id)) order.push(row);
  for (let i = 0; i < order.length; i += 1) {
    const row = order[i];
    if (!row) continue;
    const no = i + 1;
    const data = parseData(row.data);
    if (data.no !== no || row.sortOrder !== no) {
      data.no = no;
      await db
        .update(schema.entities)
        .set({ data: JSON.stringify(data), sortOrder: no })
        .where(eq(schema.entities.id, row.id));
    }
  }
}

const MAX_CHAPTER_VERSIONS = 15;

/**
 * Snapshot a chapter's current manuscript as a chapter_version row so any
 * rewrite (by the user or by Muse) can be reviewed and rolled back.
 */
async function snapshotChapterVersion(
  ctx: Ctx,
  chapter: { id: number; bookId: number | null; title: string; content: string; no: number },
  note: string,
) {
  if (!chapter.content.trim() || chapter.bookId == null) return;
  const db = ctx.db<typeof schema>();
  const existing = await db
    .select()
    .from(schema.entities)
    .where(eq(schema.entities.bookId, chapter.bookId))
    .orderBy(asc(schema.entities.id));
  const versions = existing.filter(
    (r) => r.kind === "chapter_version" && parseData(r.data).chapterId === chapter.id,
  );
  const latest = versions[versions.length - 1];
  if (latest && latest.body === chapter.content) return;
  await db.insert(schema.entities).values({
    bookId: chapter.bookId,
    kind: "chapter_version",
    title: chapter.title,
    body: chapter.content,
    data: JSON.stringify({
      chapterId: chapter.id,
      chapterNo: chapter.no,
      words: countWords(chapter.content),
      note,
    }),
  });
  const excess = versions.length + 1 - MAX_CHAPTER_VERSIONS;
  for (let i = 0; i < excess; i += 1) {
    const old = versions[i];
    if (old) await db.delete(schema.entities).where(eq(schema.entities.id, old.id));
  }
}

function chapterHeading(no: number, title: string): string {
  const t = title.trim();
  if (/^第\s*\d+\s*章/.test(t)) return t;
  return t ? `第${no}章 ${t}` : `第${no}章`;
}

function splitParagraphs(text: string): string[] {
  return text
    .split(/\n+/)
    .map((s) => s.replace(/^[\s　]+/, "").trim())
    .filter(Boolean);
}


/* ---------- 图鉴与地图补齐（《金丹遗府》当前进度：19 章） ---------- */

interface AtlasSeed {
  title: string;
  category: string;
  status: string;
  body: string;
  grade: string;
  origin: string;
  holder: string;
  chapter: string;
  glyph: string;
}

const ARTIFACT_SEEDS: AtlasSeed[] = [
  { title: "九层残塔碎片", category: "塔", status: "已登场", glyph: "塔", grade: "品阶不明，疑似上古法宝残片", origin: "落霞小秘境中的九层残塔", holder: "沈临渊（藏于丹田）", chapter: "第5–6章得碎片，第10章起炼化", body: "残塔异象的真正核心。炼化只拓经脉、止血、护心脉，无暴涨，需水磨工夫；奴役营搜身时未被搜出，是洞府核心与遗府传承的伏笔。" },
  { title: "青崖长剑", category: "剑", status: "已登场", glyph: "剑", grade: "凡铁剑", origin: "青崖沈氏", holder: "沈临渊", chapter: "第1章起，第14章矿场断剑", body: "剑身比寻常佩剑略宽，刃口磨得发亮。炼气六层灵力附剑，只能让剑更快更沉，做不到剑气离体；矿场之局中折断。" },
  { title: "听潮城铁剑", category: "剑", status: "已登场", glyph: "剑", grade: "凡铁剑", origin: "听潮城铁匠铺", holder: "沈临渊", chapter: "第16章", body: "逃出晏家势力范围后在听潮城换的铁剑，夜里在盐滩边练剑，被掳时未能带走。" },
  { title: "赤髓芝", category: "灵药", status: "已登场", glyph: "芝", grade: "疗伤灵药", origin: "青石坊市药婆婆的药铺", holder: "原为沈守拙疗伤而买，被晏清漪强买", chapter: "第3–4章", body: "沈守拙旧伤入药所需。药铺抢药是沈临渊与晏清漪结怨的起点，也是灭门因果链的第一环。" },
  { title: "晏家飞舟", category: "飞行法器", status: "已登场", glyph: "舟", grade: "家族飞行法器", origin: "晏家", holder: "陆九章一行", chapter: "第7章", body: "秘境中对方真心放行时备好的退路：飞舟、酒水、保持距离。沈临渊既要又要，拒绝活路杀了晏清漪。" },
  { title: "听风墙传讯玉简", category: "玉简", status: "已登场", glyph: "简", grade: "传讯法器", origin: "玄衡宗传讯法术", holder: "各坊市听风墙", chapter: "第2章起", body: "玄衡宗把政令、战报、秘境开启、通缉悬赏传到各地坊市张贴。传闻夸大、滞后、真假混杂，是边缘家族看世界的一扇小窗。" },
  { title: "黑石阵与灰圈", category: "阵法", status: "已登场", glyph: "阵", grade: "邪宗仪式法器", origin: "归墟教", holder: "乌先生、灰衣管事", chapter: "第17–19章", body: "黑石柱、密密麻麻的灰圈、海上漩涡如眼。劳力扛黑石垒石阵、画灰圈，只露大事一角，全貌看不见。" },
  { title: "编号烙印七四三", category: "印记", status: "已登场", glyph: "印", grade: "奴役印记", origin: "归墟教奴役营地", holder: "沈临渊（手腕）", chapter: "第18章", body: "劳力清点编号烙印，他成了七四三号黑石队劳力。后续可能与乌先生的标记、大秘境死因连成一环。" },
  { title: "顾长庚的折扇", category: "扇", status: "已登场", glyph: "扇", grade: "扇修法器", origin: "玄衡宗外门", holder: "顾长庚", chapter: "第5章", body: "扇主风火幻。玄衡宗外门弟子随行历练，见识远超主角，看边缘家族如看井底。" },
  { title: "贺三的老刀", category: "刀", status: "已登场", glyph: "刀", grade: "刀修兵器", origin: "散修江湖", holder: "贺三", chapter: "第2、13章", body: "老刀客的刀。贺三讲江湖规矩，劝沈临渊留得青山在，未被采纳。" },
  { title: "阿蛮的长棍", category: "棍", status: "已登场", glyph: "棍", grade: "棍修兵器", origin: "万宝楼", holder: "阿蛮", chapter: "第4章", body: "万宝楼伙计兼护卫的长棍，憨直之人用的实在兵器。" },
  { title: "晏九的长枪", category: "枪", status: "已登场", glyph: "枪", grade: "枪修兵器", origin: "晏家药仓守卫", holder: "晏九", chapter: "第13章", body: "药仓守卫的长枪。火烧药仓夜沈临渊伤晏九而退，膨胀至极。" },
  { title: "药婆婆的丹炉", category: "丹炉", status: "已登场", glyph: "炉", grade: "丹炉修法器", origin: "青石坊市药铺", holder: "药婆婆", chapter: "第4章", body: "丹炉炼丹亦可炼人。药婆婆见惯势力倾轧，卖赤髓芝之人。" },
  { title: "半块桂花糕", category: "信物", status: "已登场", glyph: "糕", grade: "凡物", origin: "沈小满", holder: "沈临渊（随身）", chapter: "第9章起", body: "妹妹死后留下的半块桂花糕，沧澜海约定成空的心魔信物。不是法宝，但比法宝更压人。" },
  { title: "苏晚照的古琴", category: "琴", status: "传闻中", glyph: "琴", grade: "琴修法器", origin: "玄衡宗内门", holder: "苏晚照", chapter: "只闻其名于听风墙告示", body: "琴主音律神魂。金丹初期内门弟子，前期只在传闻里出现，后期登场。" },
  { title: "汐月的潮汐琴", category: "琴", status: "未登场", glyph: "琴", grade: "鲛人琴修法器", origin: "沧澜海", holder: "汐月", chapter: "第五篇登场", body: "鲛人歌者的琴，歌声与潮汐相连。视人族寿命为朝露。" },
  { title: "巫九的祭塔", category: "塔", status: "未登场", glyph: "塔", grade: "巫族祭祀法器", origin: "巫族后裔", holder: "巫九", chapter: "第五篇后登场", body: "塔主封镇空间。巫族祭祀血脉，塔修一路与残塔碎片遥相呼应。" },
  { title: "岩生的镇山鼎", category: "鼎", status: "未登场", glyph: "鼎", grade: "石灵族鼎修法器", origin: "石灵族", holder: "岩生", chapter: "第五篇登场", body: "鼎主镇压炼化。石灵族躯体即法宝，迟缓真诚。" },
  { title: "风铃儿的长弓", category: "弓", status: "未登场", glyph: "弓", grade: "羽民弓修法器", origin: "羽民高空城邦", holder: "风铃儿", chapter: "第五篇登场", body: "高空城邦信使的长弓，好奇话多，弓修一路。" },
];

const TECHNIQUE_SEEDS: AtlasSeed[] = [
  { title: "《青崖剑诀》", category: "修炼书籍", status: "已登场", glyph: "诀", grade: "沈家基础剑诀（炼气期）", origin: "青崖沈氏家传", holder: "沈临渊等沈家子弟", chapter: "第1章", body: "主角练的剑诀，第三式起手。心法运转灵力附剑；炼化残塔碎片时也靠它渡灵力。剑是他的执念，也是局限。" },
  { title: "《玄衡御剑诀》", category: "剑修", status: "已登场", glyph: "剑", grade: "各体系皆可争锋大道", origin: "人族主流传承之一", holder: "沈临渊、沈临风、晏行舟等", chapter: "第1章起", body: "不存在剑修独强，强弱看人、看传承、看机缘。主角中上天赋练剑，膨胀多半来自小环境惯养。" },
  { title: "《老刀十三式》", category: "刀修", status: "已登场", glyph: "刀", grade: "江湖散修常见", origin: "散修江湖", holder: "贺三", chapter: "第2章起", body: "刀主杀伐与江湖规矩，老刀客一脉讲究留得青山在。" },
  { title: "《镇楼棍法》", category: "棍修", status: "已登场", glyph: "棍", grade: "护卫实用一路", origin: "万宝楼等势力", holder: "阿蛮", chapter: "第4章", body: "棍势沉实，护卫伙计的实在功夫。" },
  { title: "《破阵枪诀》", category: "枪修", status: "已登场", glyph: "枪", grade: "家族守卫常见", origin: "晏家等家族", holder: "晏九", chapter: "第13章", body: "枪走一线穿透，守卫列阵时最见威力。" },
  { title: "《风火扇诀》", category: "扇修", status: "已登场", glyph: "扇", grade: "宗门弟子传承", origin: "玄衡宗", holder: "顾长庚", chapter: "第5章", body: "扇主风火幻，举手投足间见宗门底蕴，与边缘家族拉开层级差。" },
  { title: "《音律神魂曲》", category: "琴修", status: "传闻中", glyph: "琴", grade: "金丹层级已现传闻", origin: "玄衡宗内门、沧澜海鲛人", holder: "苏晚照、汐月", chapter: "听风墙传闻，第五篇展开", body: "琴以音律动神魂，不见兵刃先夺心神。苏晚照只闻其名，汐月是沧澜海歌者。" },
  { title: "《丹炉诀·炼丹亦炼人》", category: "丹修", status: "已登场", glyph: "炉", grade: "坊市药铺一脉", origin: "青石坊市", holder: "药婆婆、沈阿萝（想学炼丹）", chapter: "第2、4章", body: "丹炉炼丹亦可炼人。沈阿萝管药庐想学炼丹，灭门时死去。" },
  { title: "《封镇塔印诀》", category: "塔修", status: "未登场", glyph: "塔", grade: "上古残塔为证", origin: "巫族、落霞残塔", holder: "巫九；沈临渊持碎片", chapter: "第五篇展开", body: "塔主封镇空间。九层残塔碎片是这条路的残响，主角只摸到一角。" },
  { title: "《镇山鼎诀》", category: "鼎修", status: "未登场", glyph: "鼎", grade: "石灵族传承", origin: "石灵族", holder: "岩生", chapter: "第五篇登场", body: "鼎主镇压炼化，与石灵族躯体即法宝相合。" },
  { title: "《穿云箭诀》", category: "弓修", status: "未登场", glyph: "弓", grade: "羽民传承", origin: "羽民高空城邦", holder: "风铃儿", chapter: "第五篇登场", body: "高空俯射，信使的弓既是武器也是路引。" },
  { title: "归墟教灰气封灵", category: "邪宗秘法", status: "已登场", glyph: "灰", grade: "邪宗秘法", origin: "归墟教", holder: "灰衣人、乌先生", chapter: "第17–19章", body: "灰气封印灵力、灰圈仪式、黑石阵。只露碎片：第七潮、潮眼、被运走的人、远处天象，全貌看不见。" },
  { title: "鲛人潮汐歌", category: "异族天赋", status: "未登场", glyph: "潮", grade: "一出生即顶点的一类", origin: "沧澜海鲛人", holder: "汐月", chapter: "第五篇登场", body: "歌声牵引潮汐。有的体系一出生就是顶点，但每种都有与大道争锋的路。" },
  { title: "巫族祭祀血脉", category: "异族天赋", status: "未登场", glyph: "巫", grade: "血脉传承", origin: "巫族后裔", holder: "巫九", chapter: "第五篇后登场", body: "祭祀血脉与塔修相合，古老而疏离。" },
  { title: "石灵躯体即法宝", category: "异族天赋", status: "未登场", glyph: "石", grade: "躯体即法宝", origin: "石灵族", holder: "岩生、阿石（混血）", chapter: "阿石第18章已登场", body: "石灵族躯体本身就是法宝。阿石是采药少年、石灵混血，与主角同被奴役。" },
];


/** 植物图鉴：灵药灵植按本书当前进度与传闻预置。 */
const PLANT_SEEDS: AtlasSeed[] = [
  { title: "赤髓芝", category: "疗伤灵药", status: "已登场", glyph: "芝", grade: "疗伤灵药，百年火候", origin: "青石坊市药婆婆的药铺", holder: "青石坊市一带山野", chapter: "第3–4章", body: "赤红如髓的灵芝，入药治旧伤。沈守拙疗伤所需，被晏清漪强买，是灭门因果链的第一环。采时须连根下玉刀，断根药性散大半。" },
  { title: "青崖灵茶", category: "修炼灵植", status: "已登场", glyph: "茶", grade: "低阶灵植", origin: "青崖镇后山茶园", holder: "青崖沈氏", chapter: "第1章起", body: "沈家茶园的灵茶，炼气期饮之可稳心神、助行气，是边缘家族拿得出手的体面物。放到宗门只是粗茶——层级差就藏在一盏茶里。" },
  { title: "雾隐草", category: "修炼灵植", status: "传闻中", glyph: "雾", grade: "中阶灵植", origin: "落霞小秘境雾谷", holder: "落霞小秘境", chapter: "听风墙告示提及", body: "生于秘境雾谷，叶面凝雾不散，炼隐息丹的主药。采摘时雾气会短暂散开，采药人最怕那一瞬暴露行踪。" },
  { title: "落霞雾莲", category: "秘境奇植", status: "传闻中", glyph: "莲", grade: "秘境奇植", origin: "落霞小秘境深处", holder: "落霞小秘境", chapter: "只闻其名", body: "霞光里开的莲，花开一刻霞色满谷。据说莲子可护心脉，与残塔碎片护心之效遥相呼应，真假无人证实。" },
  { title: "盐滩灰苔", category: "毒草", status: "已登场", glyph: "苔", grade: "微毒灵植", origin: "听潮城外盐滩", holder: "盐滩", chapter: "第16–17章", body: "盐滩灰圈仪式痕迹旁生的灰苔，沾之皮肤发麻。归墟教灰气过处，草木先变色——邪宗的痕迹，植物比人先知道。" },
  { title: "黑松灵脂", category: "灵木", status: "已登场", glyph: "松", grade: "低阶灵材", origin: "黑松岭", holder: "黑松岭矿场一带", chapter: "第14章", body: "黑松岭老松渗出的灵脂，可入药止血，也可做符墨的胶。矿场劳力偷藏一点，关键时刻能救命。" },
  { title: "沧澜珊瑚枝", category: "水生灵植", status: "传闻中", glyph: "珊", grade: "海中灵材", origin: "沧澜海", holder: "沧澜海鲛人", chapter: "只闻其名", body: "鲛人海域的珊瑚枝，研粉入丹可清心火。人族商队千金求一枝，鲛人只当海底寻常景物——寿命不同，贵贱也不同。" },
  { title: "鲛人泪草", category: "异族灵植", status: "未登场", glyph: "泪", grade: "异族灵植", origin: "沧澜海潮汐带", holder: "鲛人一族", chapter: "第五篇登场", body: "潮起时叶尖凝珠如泪，歌声能催它开花。鲛人以它记年，人族以它入药，同一株草，两种时间。" },
  { title: "石灵地脉藤", category: "异族灵植", status: "未登场", glyph: "藤", grade: "异族灵植", origin: "石灵族聚居地地脉", holder: "石灵族", chapter: "第五篇登场", body: "攀地脉而生的石藤，藤身半石半木。石灵族以它测地脉走向，迟缓而准确，一测就是几十年。" },
  { title: "羽民云絮花", category: "异族灵植", status: "未登场", glyph: "云", grade: "异族灵植", origin: "羽民高空城邦", holder: "羽民一族", chapter: "第五篇登场", body: "开在高空城邦檐角的花，絮轻如云，风起时满城飘絮。羽民信使以絮辨风向，是活的路引。" },
  { title: "巫族祭血藤", category: "异族灵植", status: "未登场", glyph: "祭", grade: "祭祀灵植", origin: "巫族后裔祭地", holder: "巫族后裔", chapter: "第五篇后登场", body: "祭祀时以血浇灌的古藤，藤纹如篆。巫族祭塔之下必有此藤，塔封空间，藤记岁月。" },
  { title: "归墟黑石苔", category: "毒草", status: "已登场", glyph: "黑", grade: "邪宗异植", origin: "归墟教奴役营地黑石阵", holder: "奴役营地", chapter: "第18–19章", body: "黑石柱上爬的黑苔，触之灵力滞涩。劳力扛黑石时手掌发黑，多半是它。营地里没人敢问它是什么。" },
];

/** 符箓图鉴：小地方坊市货与宗门真符拉开层级。 */
const TALISMAN_SEEDS: AtlasSeed[] = [
  { title: "护身符", category: "护身符", status: "已登场", glyph: "护", grade: "坊市黄纸符", origin: "青石坊市符摊", holder: "坊市散修、家族子弟", chapter: "第2章起", body: "黄纸朱砂，激发后撑起一层薄光，挡炼气期一击便碎。沈家子弟出门必备，保命靠的其实是运气。" },
  { title: "传讯符", category: "传讯符", status: "已登场", glyph: "讯", grade: "宗门制式符", origin: "玄衡宗传讯一脉", holder: "各坊市听风墙", chapter: "第2章起", body: "听风墙告示的源头：宗门政令、战报、秘境开启经传讯符抵达坊市再张贴。传闻夸大滞后，符到得快，真相到得慢。" },
  { title: "遁光符", category: "遁行符", status: "传闻中", glyph: "遁", grade: "中阶符箓", origin: "大城符楼", holder: "筑基修士", chapter: "听风墙悬赏告示提及", body: "捏碎化遁光远去，筑基修士的保命底牌。小地方只闻其名——一张符的价格，够沈家一年嚼用。" },
  { title: "剑气符", category: "攻伐符", status: "传闻中", glyph: "剑", grade: "剑修封符", origin: "玄衡宗剑修一脉", holder: "宗门弟子", chapter: "只闻其名", body: "剑修把一道剑气封进符纸，炼气弟子也能放出筑基一击。功法封存、跨境借力，正是传承完整度的体现。" },
  { title: "隐息符", category: "辅助符", status: "已登场", glyph: "隐", grade: "坊市符箓", origin: "青石坊市", holder: "逃亡修士", chapter: "灭门后逃亡期", body: "收敛气息、压低灵力波动。沈临渊藏身野狐岭时靠它躲过搜山，符力耗尽那夜，差点被猎犬闻出来。" },
  { title: "测灵符", category: "辅助符", status: "已登场", glyph: "测", grade: "家族制式符", origin: "各家族、坊市", holder: "沈家、晏家等", chapter: "第1章起", body: "测灵根与道基品质的符，贴于腕上看光色。道基下品者光色浑浊——一张符，测出一个人一生的天花板。" },
  { title: "镇魂符", category: "镇封符", status: "传闻中", glyph: "镇", grade: "宗门符箓", origin: "玄衡宗", holder: "宗门执事", chapter: "只闻其名", body: "镇压神魂、封禁残魂的符。元婴出窍、夺舍重修的传说里，总少不了镇魂符的影子。" },
  { title: "封灵符", category: "邪宗符箓", status: "已登场", glyph: "封", grade: "归墟教符箓", origin: "归墟教", holder: "灰衣人、奴役营地", chapter: "第17–19章", body: "灰气封灵的符箓载体，贴上之后灵力如陷泥沼。编号烙印与封灵符一起，把修士变成劳力。" },
  { title: "潮汐符", category: "辅助符", status: "未登场", glyph: "潮", grade: "鲛人符箓", origin: "沧澜海鲛人", holder: "汐月一族", chapter: "第五篇登场", body: "鲛人以歌声入符，激发时潮声隐隐，可借潮汐之力行船护身。人族符师临摹百年，只得其形。" },
  { title: "驭风符", category: "遁行符", status: "已登场", glyph: "风", grade: "飞行法器配套符", origin: "晏家、宗门", holder: "晏家飞舟", chapter: "第7章", body: "飞舟御风的核心符阵之一。晏家飞舟备好退路那日，驭风符已亮起——活路摆在面前，主角没走。" },
  { title: "破障符", category: "攻伐符", status: "传闻中", glyph: "破", grade: "中阶符箓", origin: "大城符楼", holder: "探秘境的修士", chapter: "听风墙告示提及", body: "破秘境禁制、阵法结界的符，一符一用。落霞小秘境开启时，坊市破障符价格翻了三倍。" },
  { title: "引雷符", category: "攻伐符", status: "传闻中", glyph: "雷", grade: "高阶符箓", origin: "宗门雷法一脉", holder: "金丹修士", chapter: "只闻其名", body: "引天雷封于符中，金丹修士才敢画、才敢用。小地方说书人讲引雷符，讲得像天劫本身。" },
];

/** 丹药图鉴：丹方、火候、丹毒。 */
const PILL_SEEDS: AtlasSeed[] = [
  { title: "回春丹", category: "疗伤丹", status: "已登场", glyph: "春", grade: "下品疗伤丹", origin: "青石坊市药铺", holder: "药婆婆", chapter: "第2–4章", body: "坊市最常见的疗伤丹，止血生肌，丹毒也重，吃多了经脉发堵。沈阿萝管药庐时最想学的，就是把回春丹炼得干净些。" },
  { title: "凝气丹", category: "修炼丹", status: "已登场", glyph: "凝", grade: "炼气期修炼丹", origin: "各家族丹房", holder: "沈家、晏家子弟", chapter: "第1章起", body: "助炼气期凝聚灵气的丹，家族子弟按月领。丹药供给的差距，就是小家族与大势力之间最日常的碾压。" },
  { title: "筑基丹", category: "突破丹", status: "传闻中", glyph: "筑", grade: "突破灵丹", origin: "宗门与大城丹楼", holder: "玄衡宗", chapter: "听风墙告示提及", body: "筑基必备的灵丹，道基品质、筑基灵物、护道阵法缺一不可。小地方一颗难求——筑基是仙师，一半是被丹药卡出来的。" },
  { title: "护脉丹", category: "护脉养魂丹", status: "已登场", glyph: "护", grade: "疗伤护脉丹", origin: "青石坊市药铺", holder: "药婆婆", chapter: "第4章", body: "护住经脉的丹，突破失败、重伤时吊命用。残塔碎片护心脉的效用，与护脉丹相仿而更稳——机缘与丹药，殊途同归。" },
  { title: "辟谷丹", category: "修炼丹", status: "已登场", glyph: "谷", grade: "低阶丹药", origin: "坊市丹摊", holder: "散修、劳力", chapter: "第16章起", body: "一颗管三日不饥，码头扛货的散修、奴役营的劳力都靠它。修仙者的体面，在辟谷丹面前一文不值。" },
  { title: "清心丹", category: "护脉养魂丹", status: "传闻中", glyph: "清", grade: "中阶丹药", origin: "宗门丹房", holder: "玄衡宗弟子", chapter: "只闻其名", body: "压心魔、稳神魂的丹，结丹碎婴时护道。心魔是沈临渊一生的账，清心丹只能压，压不掉。" },
  { title: "解毒丹", category: "解毒丹", status: "已登场", glyph: "解", grade: "坊市丹药", origin: "青石坊市药铺", holder: "采药人、散修", chapter: "第2章起", body: "解寻常草木毒、蛇虫毒。盐滩灰苔的毒它解不了——邪宗的毒，不在坊市丹方的册子里。" },
  { title: "结丹灵物·地火莲子", category: "突破丹", status: "传闻中", glyph: "莲", grade: "结丹灵物", origin: "秘境与大城拍卖", holder: "筑基圆满修士", chapter: "只闻其名", body: "结丹所需的灵物之一，丹成几品，一半看它。金丹法门小地方根本不存在，灵物更不用想——想结丹，先离开小地方。" },
  { title: "养魂丹", category: "护脉养魂丹", status: "传闻中", glyph: "魂", grade: "高阶丹药", origin: "宗门丹房", holder: "元婴修士", chapter: "只闻其名", body: "温养神魂的丹，元婴出窍、夺舍重修的传说里必有此丹。小地方连名字都只在说书人口中出现。" },
  { title: "延寿丹", category: "延寿丹", status: "传闻中", glyph: "寿", grade: "传说丹药", origin: "不知", holder: "不知", chapter: "传说", body: "据说一颗延寿十年，金丹老祖为它能灭一族。真假无人证实——寿元是天花板，丹药想改天花板，先问天答不答应。" },
  { title: "灰气丹", category: "邪宗丹药", status: "已登场", glyph: "灰", grade: "归墟教丹药", origin: "归墟教奴役营地", holder: "灰衣管事发放", chapter: "第18–19章", body: "营地发给劳力的灰丹，吃下力气见长、灵力更滞。给人干活的力气，收走人修炼的路，归墟教的账算得很清楚。" },
  { title: "潮汐丹", category: "修炼丹", status: "未登场", glyph: "潮", grade: "鲛人丹药", origin: "沧澜海鲛人", holder: "鲛人一族", chapter: "第五篇登场", body: "以珊瑚枝、泪草入丹，服之如听潮汐，助水行功法。鲛人寿命悠长，炼丹不计年月，一炉丹炼十年是常事。" },
];

/**
 * 传承图鉴：修炼体系与传承流派。
 * grade=完整度（单条残缺/单条完整/多条完整），holder=掌握势力，
 * chapter=势力层级。小家族小宗门单条传承，大宗门多条完整传承。
 */
const INHERITANCE_SEEDS: AtlasSeed[] = [
  { title: "青崖沈氏剑道传承", category: "剑道传承", status: "已登场", glyph: "沈", grade: "单条残缺（只到炼气）", origin: "沈氏先祖传下，筑基法门口传心授", holder: "青崖沈氏", chapter: "边缘家族", body: "小地方势力的典型：只有一条剑道传承，剑诀只到炼气，筑基靠命硬与机缘，金丹法门根本不存在。主角的膨胀与局限，都从这条残缺传承里长出来。" },
  { title: "晏家传承", category: "剑道传承", status: "已登场", glyph: "晏", grade: "单条完整（至金丹）", origin: "晏家历代积累，与宗门有旧", holder: "晏家", chapter: "上层家族", body: "比沈家高一层：一条传承完整到金丹，老祖坐镇，飞舟、药仓、税卡、矿场成体系。单条传承走到底，就是一方家族的上限。" },
  { title: "玄衡宗多脉传承", category: "宗门多脉传承", status: "传闻中", glyph: "衡", grade: "多条完整（至化神）", origin: "玄衡宗开宗以来诸脉并立", holder: "玄衡宗", chapter: "大宗门", body: "真正的大宗门：剑、扇、琴、丹、符、阵多条传承并行，完整到化神，保密按身份分层——外门知炼气筑基，内门知金丹元婴，真传长老才知化神。传承完整度本身就是统治手段。" },
  { title: "坊市丹药传承", category: "丹药传承", status: "已登场", glyph: "丹", grade: "单条残缺（坊市一脉）", origin: "青石坊市药铺师徒相传", holder: "药婆婆", chapter: "坊市势力", body: "药婆婆的丹炉一脉：回春丹、护脉丹、解毒丹的丹方与火候，传徒不传外。沈阿萝想学炼丹，想学的正是这条小传承——人死了，传承就断了。" },
  { title: "宗门丹道传承", category: "丹药传承", status: "传闻中", glyph: "炉", grade: "单条完整（至元婴）", origin: "玄衡宗丹房一脉", holder: "玄衡宗丹房", chapter: "大宗门一脉", body: "筑基丹、清心丹、养魂丹的完整丹方与丹炉传承，在宗门内部也是一脉重地。丹药传承完整，宗门弟子突破的命就比边缘家族硬。" },
  { title: "符箓传承", category: "符箓传承", status: "传闻中", glyph: "符", grade: "单条完整（宗门一脉）", origin: "玄衡宗符箓一脉，坊市符摊为其末流", holder: "玄衡宗；坊市符师", chapter: "大宗门一脉 / 坊市", body: "画符、封法、传讯成体系：传讯符撑起听风墙，剑气符跨境借力。坊市黄纸符是这条传承流落到小地方的残响。" },
  { title: "阵法传承", category: "阵法传承", status: "传闻中", glyph: "阵", grade: "单条完整（宗门一脉）", origin: "玄衡宗阵法一脉", holder: "玄衡宗；灰衣管事（邪宗阵法）", chapter: "大宗门一脉", body: "护山大阵、渡劫阵法、秘境禁制皆出此脉。无阵法护道硬扛天劫等于死——阵法传承在，宗门渡劫的命就在。归墟教黑石阵是另一条阴冷的阵法路子。" },
  { title: "机关术传承", category: "机关术传承", status: "传闻中", glyph: "机", grade: "单条残缺（散修一脉）", origin: "古机关师流散民间", holder: "散修机关师、万宝楼", chapter: "江湖散修", body: "木石机关、傀儡、飞舟机括的古传承，讲究以巧补力、以物代修。流散民间后多半残缺，万宝楼的货架与护卫机关是其日常面貌；真正的机关大师，只在传闻里。" },
  { title: "琴道传承", category: "琴道传承", status: "传闻中", glyph: "琴", grade: "单条完整（至金丹已现）", origin: "玄衡宗内门琴修一脉", holder: "苏晚照", chapter: "大宗门一脉", body: "音律动神魂，不见兵刃先夺心神。苏晚照金丹初期只是内门弟子——一条完整传承在大宗门里，只是一脉而已。" },
  { title: "刀道传承", category: "刀道传承", status: "已登场", glyph: "刀", grade: "单条残缺（江湖一脉）", origin: "散修江湖师徒相传", holder: "贺三等老刀客", chapter: "江湖散修", body: "刀主杀伐与江湖规矩，传承不在玉简里，在老刀客的嘴里：留得青山在。江湖传承断代最快，人死刀凉。" },
  { title: "塔道传承", category: "塔道传承", status: "未登场", glyph: "塔", grade: "上古残响（残塔为证）", origin: "上古塔修，巫族祭塔为其后裔", holder: "巫九；沈临渊持残塔碎片", chapter: "异族 / 上古", body: "塔主封镇空间。九层残塔碎片是这条传承的残响，主角只摸到一角；巫族祭塔一脉保存得更完整，第五篇后展开。" },
  { title: "鼎道传承", category: "鼎道传承", status: "未登场", glyph: "鼎", grade: "单条完整（异族）", origin: "石灵族祖传", holder: "岩生、石灵族", chapter: "异族", body: "鼎主镇压炼化，与石灵躯体即法宝相合。异族传承不走人族的路，完整度却不输宗门——每种体系都有与大道争锋的潜力。" },
  { title: "鲛人歌传承", category: "异族传承", status: "未登场", glyph: "歌", grade: "天赋传承（一出生近顶点）", origin: "沧澜海鲛人血脉", holder: "汐月、鲛人一族", chapter: "异族", body: "歌声牵引潮汐，传承在血脉里，不在书里。有的体系一出生就是顶点，但顶点之上还有没有路，鲛人自己也在找。" },
  { title: "巫祭传承", category: "巫祭传承", status: "未登场", glyph: "巫", grade: "单条完整（血脉祭祀）", origin: "巫族后裔祭地", holder: "巫九、巫族后裔", chapter: "异族", body: "祭祀血脉与塔修相合，祭血藤、祭塔、古篆成体系。古老而疏离，与人族宗门传承是两条完全不同的河。" },
  { title: "归墟教传承", category: "邪宗传承", status: "已登场", glyph: "墟", grade: "多条并行（全貌不明）", origin: "归墟教，源头不明", holder: "归墟教（乌先生、灰衣管事）", chapter: "邪宗", body: "灰气封灵、黑石阵、封灵符、灰气丹多条路子并行，规矩森严——能养得起奴役营与黑船的，绝不是小势力。它在办一件大事，主角只是编号七四三的劳力，全貌看不见。" },
  { title: "万族王庭传承", category: "异族传承", status: "传闻中", glyph: "王", grade: "多族并行（传闻）", origin: "万族王庭", holder: "万族王庭", chapter: "大地图势力", body: "异族王庭诸族传承并立，是第五篇的地图。现在只是一个名字——小地方的人连王庭在哪都说不清。" },
];


/**
 * 宗门图鉴（只论玄苍界）：按坐镇境界与传承条数分级。
 * grade=层级/坐镇境界，origin=传承条数，holder=辖境，chapter=上属势力。
 */
const SECT_SEEDS: AtlasSeed[] = [
  { title: "青崖沈氏", category: "修仙家族", status: "已登场", glyph: "沈", grade: "修仙家族 · 筑基坐镇（族长沈鹤年）", origin: "单条残缺传承（剑道，只到炼气）", holder: "青崖镇一带，玄衡宗辖境西南极边缘", chapter: "名义上属玄衡宗，实际受晏家压制", body: "主角出身的边缘家族：功法残缺、丹药阵法全缺，筑基即天花板。灭门时一百三十七口真死——小家族在上层势力眼里，只是一行账目。" },
  { title: "晏家", category: "修仙家族", status: "已登场", glyph: "晏", grade: "金丹家族 · 金丹老祖坐镇", origin: "单条完整传承（至金丹）", holder: "晏家城为中心，控制半径约三百里", chapter: "上属玄衡宗，听调不听宣", body: "压在沈家头上的上层家族：飞舟、药仓、税卡、矿场成体系，陆九章布反钓鱼局的层级。单条传承走到底，就是金丹家族的上限；再往上，要么出元婴，要么依附宗门。" },
  { title: "玄衡宗", category: "大宗门", status: "传闻中", glyph: "衡", grade: "大宗门 · 化神坐镇（只闻其名），明面元婴长老", origin: "多条完整传承（剑/扇/琴/丹/符/阵，至化神）", holder: "辖境数千里，青崖镇距玄衡山约五千二百里", chapter: "无上属（本区域顶层）", body: "本区域的大宗门：传承多条完整、保密按身份分层，听风墙传讯覆盖各坊市。对附属日常基本不干预，靠名分与震慑统治边缘；晏家灭沈家它不管，是层级、距离、利益三重原因。" },
  { title: "万宝楼", category: "商会势力", status: "已登场", glyph: "宝", grade: "商会势力 · 筑基坐镇（坊市分楼）", origin: "机关术与商道传承（残缺流散）", holder: "各坊市设楼，青石坊市有分楼", chapter: "依附当地大势力纳贡经营", body: "做修士生意的商会：法器、丹药、符箓、消息都卖。阿蛮是伙计兼护卫。商会不争地盘争渠道，哪方开战它都卖货，也哪方都不敢轻易动它。" },
  { title: "归墟教", category: "邪宗", status: "已登场", glyph: "墟", grade: "邪宗 · 坐镇境界不明（乌先生远影）", origin: "多条并行传承（灰气/黑石阵/封灵符/灰气丹）", holder: "沧澜海沿岸触手，奴役营地与黑船", chapter: "无上属，行事避开大宗门耳目", body: "养得起奴役营、黑船与黑石阵的邪宗，规矩森严，在办一件与第七潮、归墟眼有关的大事。主角只是编号七四三的劳力，全貌看不见。" },
  { title: "落霞门", category: "小宗门", status: "传闻中", glyph: "霞", grade: "小宗门 · 金丹坐镇", origin: "单条传承（剑道，完整至金丹）", holder: "落霞山一带，近落霞小秘境", chapter: "上属玄衡宗，纳贡听调", body: "小宗门的典型：一位金丹掌门、一条完整传承、辖境百余里。秘境开启时要向玄衡宗报备名额，优秀弟子会被上宗挑走——小宗门既是庇护，也是上宗的人才池。" },
  { title: "青石坊市散修会", category: "散修势力", status: "已登场", glyph: "散", grade: "散修势力 · 筑基坐镇", origin: "功法残缺，各修各的", holder: "青石坊市一带", chapter: "依附坊市与晏家势力范围", body: "散修抱团的松散势力：贺三这样的老刀客、药婆婆这样的坊市手艺人都在其中。没有完整传承，靠消息、规矩与人情活着。" },
  { title: "沧澜鲛人海庭", category: "异族势力", status: "传闻中", glyph: "鲛", grade: "异族势力 · 坐镇者寿命悠长，境界不套人族尺子", origin: "鲛人歌传承（血脉天赋）", holder: "沧澜海深处", chapter: "无上属，与人族势力互不统辖", body: "鲛人一族的海庭，视人族寿命为朝露。人族宗门的层级表套不到它头上——硬套，是人族的傲慢。第五篇展开。" },
  { title: "羽民高空城邦", category: "异族势力", status: "未登场", glyph: "羽", grade: "异族势力 · 高空城邦", origin: "羽民御风与弓道传承", holder: "高空城邦，信使往来各方", chapter: "无上属", body: "建在高空的城邦，风铃儿的故乡。信使的长弓既是武器也是路引，消息灵通程度不输听风墙。第五篇登场。" },
  { title: "石灵族聚居地", category: "异族势力", status: "未登场", glyph: "石", grade: "异族势力 · 躯体即法宝", origin: "鼎道传承（单条完整）", holder: "地脉深处聚居地", chapter: "无上属", body: "石灵族迟缓真诚，一测地脉就是几十年。阿石是石灵混血，与主角同被奴役——聚居地再远，也远不过命运。第五篇登场。" },
  { title: "巫族后裔祭地", category: "异族势力", status: "未登场", glyph: "巫", grade: "异族势力 · 祭祀血脉", origin: "巫祭传承（单条完整）", holder: "祭地，祭塔所在", chapter: "无上属", body: "巫九一族的祭地，祭血藤与祭塔成体系。古老而疏离，与人族宗门是两条完全不同的河。第五篇后登场。" },
  { title: "万族王庭", category: "圣地大教", status: "传闻中", glyph: "王", grade: "圣地大教级 · 道宫传说坐镇（只留名）", origin: "多族传承并立", holder: "大地图深处，远在玄衡宗辖境之外", chapter: "无上属", body: "异族王庭，圣地大教的层级：道宫只在传说里，辖境与实力都不是玄苍界边缘能想象的。现在只是一个名字，第五篇的地图。" },
];

/** 宗门层级与管理关系（玄苍界，设定模块·势力与宗门）。 */
const SECT_HIERARCHY_SETTING = {
  title: "宗门层级与管理关系（玄苍界）",
  category: "势力与宗门",
  status: "草案",
  tags: "宗门 层级 传承 信息不对等 待审",
  body: `只论玄苍界。宗门分级按两把尺子：坐镇境界、传承条数与完整度。
修仙家族/散修势力：筑基坐镇，功法残缺（沈家单条残缺只到炼气；晏家单条完整至金丹，是金丹家族，家族层级的上限）。
小宗门/门派：金丹坐镇，单条完整传承，辖境百余里（如落霞门）。
中型宗门：元婴坐镇，数条传承，辖境千里级。
大宗门：化神坐镇（多半只闻其名，明面元婴长老），多条完整传承，辖境数千里（如玄衡宗）。
圣地/大教：道宫传说坐镇，只留名（如万族王庭级势力），边缘地带连其辖境在哪都说不清。

层级关系：一层层管理，但上宗对附属日常基本不干预——纳贡、名分、听调不听宣。附属内部谁当家、怎么分资源、跟邻居小打小闹，上宗懒得管；管的是三件事：贡赋到不到、名分认不认、大事听不听调。庇护靠名分与震慑，不是驻军（青崖镇距玄衡山约五千二百里，核查以月计）。
但同势力内功法传承会干涉：附属的功法要报备，不得私传上宗功法，传承断代要上报，优秀弟子要上送上宗。日常可以放养，传承必须攥在手里——因为传承决定附属能走多远，上宗不许附属悄悄长出第二条完整传承。

不同势力之间为资源、地盘、秘境名额开战：上宗或调停（各打五十大板、重新划界），或下场（站队、借兵、亲自收割）。弱肉强食是底色：没有上宗撑腰的势力被灭，上宗最多事后问一句；有上宗名分的，动手前要先算上宗的账。晏家灭沈家宗门不管，正是这套规则的日常面貌——沈家名分太边缘，贡赋太薄，不值得玄衡宗为它下场。

写作红线：前期正文只写家族与小宗门层级的日常；中型宗门以上只以传闻、告示、路过弟子出现。层级差要写成生活差：丹药按月领还是按颗求、功法完整还是残缺、突破有人护道还是靠命硬。`,
};

/* ---------- 设定二级分类与修炼体系（《金丹遗府》） ---------- */

/** 设定模块二级栏目：entity.category 即分类名，可另建自定义分类。 */
const SETTING_CATEGORY_PRESETS = [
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

/** 存量设定按标题归入二级分类（只动还没归入新分类的条目）。 */
const SETTING_TITLE_CATEGORY: Record<string, string> = {
  "势力层级：沈家→晏家→玄衡宗→更广世界": "势力与宗门",
  "境界体系": "修炼体系",
  "听风墙与传讯告示": "信息与传闻",
  "法宝各成大道": "法宝与功法",
  "秘境规则": "地理与秘境",
  "归墟教与归墟大祭": "势力与宗门",
  "种族概览": "种族与生灵",
  "渺小感写法": "其他",
  "世界尺度与距离（硬设定）": "世界尺度与距离",
  "速度与赶路（硬设定）": "世界尺度与距离",
  "贸易、庇护与消息（硬设定）": "世界尺度与距离",
};

/** 旧分类名 → 新二级分类（其他书的存量设定也按此归类）。 */
const SETTING_OLD_CATEGORY_MAP: Record<string, string> = {
  "世界层级": "势力与宗门",
  "修炼境界": "修炼体系",
  "力量/能力体系": "修炼体系",
  "传闻系统": "信息与传闻",
  "武器法宝": "法宝与功法",
  "秘境": "地理与秘境",
  "魔修": "势力与宗门",
  "种族": "种族与生灵",
  "文风": "其他",
  "世界尺度": "世界尺度与距离",
  "地理与势力": "势力与宗门",
  "历史背景": "其他",
  "术语表": "其他",
  "禁忌与边界": "其他",
};

/**
 * 修炼体系全图（作者视角）：炼气九层→筑基→金丹→元婴→化神为已认可的前段，
 * 炼虚→合体→大乘→渡劫飞升为新编后段。书中人物只知一角，见
 * 「小地方/宗门/大地图」三条与「信息不对等」一条。
 */
const CULTIVATION_LADDER_BODY = `【作者全图，书中人物只知一角】人族境界：炼气九层→筑基→金丹→元婴→化神→炼虚→合体→大乘→渡劫飞升（传说）。前段（炼气至化神）已定；炼虚以上为新编，待审后锁定。

炼气九层：引气入体，灵力存于经脉丹田。灵力只能附在兵器拳脚上，不能离体（沈临渊炼气六层附剑，只能让剑更快更沉）；后期勉强御剑短途，力竭极快。寿元约百岁，比凡人强壮长寿，但仍是「人」。
筑基：筑下道基，灵力化液，御剑长行。道基分品，根基差者终身止步筑基。寿元约二百。筑基家族的天花板，青崖镇的「仙师」。
金丹：灵液凝丹，丹成九品（上三品／中三品／下三品），品阶定上限，下三品几乎无望元婴。遁光飞行，一言可灭一族。寿元约五百。晏家老祖的层级；主角终点金丹中后期。
元婴：碎丹成婴，元婴可出窍，肉身可弃、可夺舍重修（代价极大）。寿元约千载。宗门长老、坐镇一方的层级。
化神：元神寄托天地，能借天地之力，出手带天象。寿元约两千。镇宗老祖，只闻其名，轻易不出手——出手一次，折的可能是寿元与宗门气运。
炼虚（新编）：化神之上，虚实相生，神魂与虚空相接，能短暂撕开空间赶路、藏身。寿元约五千。小地方连这个词都没有，宗门真传只知其名，大地图实有其人。
合体（新编）：元神与肉身、法则合而为一，一举一动即是规则本身，在其领域内言出法随。寿元万载。万族王庭、沧澜海深处那一层的主宰。
大乘（新编）：近乎仙，寿元数万。但天劫将至，不敢全力出手、不敢久留人间，多数在等渡劫时机或压着境界苟活。大乘出手对小地方不是战斗，是天灾。
渡劫飞升（传说）：无人亲见。飞升去哪、仙是什么，本书不揭，留作黑幕给后续的书。

各大境界分初期／中期／后期／圆满（炼气九层除外）。境界差是层级差：差一个大境界，人数、法宝、算计都很难补；越级杀人必须有极特殊条件，并付出看得见的代价，不许常态化。`;

interface SettingSeed {
  title: string;
  category: string;
  status: string;
  tags: string;
  sortOrder: number;
  body: string;
}

const CULTIVATION_SEEDS: SettingSeed[] = [
  {
    title: "小地方的修炼体系：青崖镇只知道什么",
    category: "修炼体系",
    status: "草案",
    tags: "修炼体系 小地图 信息不对等 待审",
    sortOrder: 2,
    body: `主角所在是小地方：青崖镇在玄衡宗辖境的西南极边缘，距玄衡山约五千二百里。名义上受宗门统辖，实际上宗门的影子只剩听风墙告示和偶尔路过的弟子——庇护靠名分与震慑，不是驻军（见「世界尺度与距离」分类）。

小地方知道的体系只有半截：炼气九层是日常，筑基是仙师、是家族天花板，金丹是晏家老祖那种传说人物，元婴、化神只是告示和说书里的词，炼虚以上连词都没有。
功法残缺：沈家《青崖剑诀》只到炼气；筑基法门是家族命根子，口传心授；金丹法门根本不存在——想结丹只能去宗门或大城求机缘。丹药、阵法、护道全缺，突破靠命硬，失败就伤根基、折寿。
认知错位：把筑基当成仙，把金丹老祖当神仙，把传闻当事实，把听风墙上的夸大数字当真。沈临渊的膨胀正是这口井惯出来的：他在青崖镇算中上天赋，放到宗门只是普通外门苗子。

写作红线：前期正文里，小地方人物嘴里不许出现炼虚／合体／大乘的准确解释，最多是听不懂的传闻词；他们谈元婴、化神，必须是谈神话的语气。`,
  },
  {
    title: "宗门的修炼体系：玄衡宗的完整传承与保密分层",
    category: "修炼体系",
    status: "草案",
    tags: "修炼体系 宗门 信息不对等 待审",
    sortOrder: 3,
    body: `宗门有完整传承到化神，但信息按身份分层保密，保密本身就是统治手段：外门只知炼气—筑基，内门知金丹—元婴，真传与长老才知化神、以及炼虚的只言片语。弟子知道多少，先看他是谁。

宗门的体系不只是境界：品阶功法、筑基丹与结丹灵物、渡劫阵法、护道人、秘境名额、听风墙传讯——同样境界，宗门弟子打边缘家族修士像大人打孩子，差的不是天赋，是传承完整度。
层级标尺：苏晚照金丹初期，只是内门弟子；顾长庚一个外门弟子，见识已远超主角。玄衡宗明面坐镇的是元婴长老，化神老祖闭死关、只闻其名（待审：是否实有其人，还是宗门故意留的威慑）。

宗门庇护边缘靠名分与震慑，不是驻军：晏家灭沈家宗门不管，是层级、距离（五千二百里，核查以月计）、利益三重原因，不是宗门不知道天下事。边缘小地方在宗门眼里，是一行账目。`,
  },
  {
    title: "大地图的修炼体系：化神之上与异族的尺子",
    category: "修炼体系",
    status: "草案",
    tags: "修炼体系 大地图 异族 待审",
    sortOrder: 4,
    body: `走出玄衡宗辖境，化神之上是真的：炼虚、合体、大乘在大地图（万族王庭、沧澜海深处、归墟一带及更远）实有其人，只是离青崖镇太远，远到传闻都传不过来。小地方以为化神是顶点，是因为他们的世界只有那么大。

异族不用人族的尺子：鲛人歌声牵引潮汐，一出生即近顶点；石灵躯体即法宝；羽民、巫族血脉各有各的路。把异族硬套炼气／筑基／金丹，是人族的傲慢——书中只许人物这样误判，作者设定不这样定。每种体系都有与大道争锋的潜力，强弱看人、看传承、看机缘。

大能对小地方是天灾级存在：不是仇人，是根本看不见。归墟教在办一件大事，主角只是被卷进去的棋子、编号七四三的劳力——渔民观海，整片海都是克苏鲁，他怎么能察觉。这正是全书的渺小感。
大乘之上，渡劫飞升只留传说与黑幕：飞升去哪、仙是什么，本书不揭，留给后续连着的书。`,
  },
  {
    title: "信息不对等：同一境界，三种认知",
    category: "修炼体系",
    status: "草案",
    tags: "修炼体系 信息不对等 防写崩 待审",
    sortOrder: 5,
    body: `同一境界，在三层人眼里是三回事：
筑基：青崖镇是仙师、家族天花板；宗门是内门门槛、刚入门；大地图是蝼蚁。
金丹：小地方是老祖神仙、一言灭族；宗门是内门弟子／执事层；大地图是能跑腿的。
元婴：小地方是传闻词；宗门是长老、坐镇一方；大地图是中层。
化神：小地方是神话；宗门是镇宗底蕴、只闻其名；大地图是一方强者，但不是顶点。
炼虚以上：小地方连词都没有；宗门真传只知词；大地图实有其人。

穿越者假优势：沈临渊以为自己懂网文的境界全图，其实他懂的只是词——寿元、代价、丹药品阶、异族体系、突破条件，全是缺的或错的。他的信息优势在小地方够用，越往大地图走，越变成害他的自信。
写法：读者只知主角所知。新境界词先以传闻出现，隔很久才实写；每揭开一层，先让主角为旧认知付代价，再给他新认知。`,
  },
  {
    title: "突破、寿元与代价（防写崩）",
    category: "修炼体系",
    status: "草案",
    tags: "修炼体系 寿元 天劫 防写崩 待审",
    sortOrder: 6,
    body: `寿元（作者定数，书中传闻常夸大）：炼气约百岁、筑基约二百、金丹约五百、元婴约千载、化神约两千、炼虚约五千、合体万载、大乘数万。

突破不是攒经验：筑基要道基品质加筑基灵物，根基差终身止步；结丹要机缘加心性，丹成下三品上限锁死；碎丹成婴九死一生；化神要感悟天地法则，闭关百年是常事。没有哪一步是「时间到了自动升级」。
天劫：金丹起有劫，元婴、化神劫数加重，大乘渡劫飞升。无阵法、无护道硬扛等于死——宗门传承完整度，在这里拉开生死差。
代价：伤根基、折寿、心魔。家人真死是沈临渊一生的心魔，结丹、碎婴时都要还账。没有复活，没有修复如初。

赶路速度不在此定数，见「世界尺度与距离」分类的速度表：境界越高赶路越快，但距离永远真实存在，不许瞬移救场、不许上一章在青崖镇下一章到玄衡山。`,
  },
  {
    title: "主角的修炼路线：到金丹中后期为止",
    category: "修炼体系",
    status: "草案",
    tags: "修炼体系 主角 沈临渊 待审",
    sortOrder: 7,
    body: `沈临渊：中上天赋剑修，小地方惯出膨胀。炼气六层开局（第1章），炼气七层被归墟教奴役（第19章）。剑是他的执念，也是局限——不存在剑修独强。

残塔碎片只拓经脉、止血、护心脉，不暴涨、不代打。他的每一步都要自己走，机缘只是让他不死、走得稍稳；靠碎片越级杀人，不许。
路线上限锁定：金丹中后期为终点。闯大秘境算计众人，被反算计身死道消，洞府封存成遗府，成为下一本书主角的机缘。不许突破元婴，不许临死反杀大能，不许复活。

他的修炼史就是信息不对等的还账史：小地方的自信→宗门层级的碾压→大地图的渺小，最后死在自己的算计里。`,
  },
];

const bookInput = z.object({
  title: z.string().trim().min(1, "书名不能为空").max(120),
  genre: z.string().max(60).default(""),
  status: z.string().max(30).default("构思中"),
  platform: z.string().max(60).default(""),
  targetWords: z.number().int().min(0).max(100_000_000).default(0),
  pitch: z.string().max(2000).default(""),
  coreSetting: z.string().max(5000).default(""),
  audience: z.string().max(1000).default(""),
  ending: z.string().max(5000).default(""),
  endingLocked: z.boolean().default(false),
  coverKey: z.string().max(300).nullable().default(null),
  coverImageId: z.string().max(120).nullable().default(null),
  archived: z.boolean().default(false),
});

const entityInput = z.object({
  bookId: z.number().int().positive().nullable(),
  kind: z.string().trim().min(1).max(40),
  title: z.string().max(300).default(""),
  category: z.string().max(120).default(""),
  status: z.string().max(60).default(""),
  body: z.string().max(200_000).default(""),
  /**
   * Chapter manuscript text (kind=chapter). Stored in data.content; word
   * count is computed server-side. Omit on update to keep the existing text.
   * Prefer the writeChapter action for writing chapters.
   */
  content: z.string().max(200_000).optional(),
  tags: z.string().max(500).default(""),
  sortOrder: z.number().default(0),
  data: z.record(z.string(), z.unknown()).default({}),
  imageKey: z.string().max(300).nullable().default(null),
  imageId: z.string().max(120).nullable().default(null),
});

/** 传讯法宝三阶：镇在各地传讯堂的大型收发法宝，同属分组「传讯法宝」。 */
const COMMUNICATION_ARTIFACTS = [
  {
    title: "低阶传讯法宝（小镇传讯堂）",
    status: "已登场",
    grade: "低阶 · 法器",
    origin: "上属宗门统一炼制下发，各镇传讯堂镇守一件",
    holder: "各小镇、坊市传讯堂",
    chapter: "第2章起（听风墙告示即其收讯张贴）",
    body: "每个小镇、坊市都设传讯堂，堂中镇着一件炼制成型的大型收发法宝，灵石供能。它只连上属一线：小地方有妖兽袭击、邪修出没，经传讯堂上报对应宗门；宗门颁布的任务、政令、悬赏也经它下发，收讯后拓印张贴在听风墙上，闲人也能去传讯堂看消息。逐级转发必有延迟，传闻夸大真假混杂。法宝损坏或灵石断供即断讯，开战时是先打的目标。",
  },
  {
    title: "中阶传讯法宝（小宗门传讯堂）",
    status: "传闻中",
    grade: "中阶 · 灵器",
    origin: "小宗门立宗时炼制，或由上属大宗门赐下",
    holder: "小宗门、中型宗门传讯堂",
    chapter: "只闻其名（落霞门一类小宗门镇守）",
    body: "镇在小宗门传讯堂的收发法宝，覆盖宗门辖境诸镇坊市：可同时向辖下各传讯堂发令、颁布任务，也汇总各地急报再决定处置或上报大宗门。小型宗门靠它快速交接辖境事务——小地方报上来的妖兽、邪修之患，经它变成贴回小地方的任务告示。耗灵石数倍于低阶，宗门日常只开固定时辰收发，急报才全天候供能。",
  },
  {
    title: "高阶传讯法宝（大宗门传讯堂）",
    status: "传闻中",
    grade: "高阶 · 法宝（镇宗收发大阵）",
    origin: "大宗门历代炼制维护，阵法与传讯两脉共同镇守",
    holder: "大宗门传讯堂（如玄衡宗）",
    chapter: "只闻其名（听风墙告示的源头）",
    body: "覆盖范围最广的一阶：大宗门有大事要通知，可同时发往各个宗门、大城的传讯堂，再由各传讯堂逐级公布到小地方；平时政令、战报、秘境开启、通缉悬赏也由它源头下发。耗灵石极巨，非大事不全域广播——小地方听风墙上突然贴出的大消息，背后就是它响了一次。边缘家族看世界的一扇小窗，窗框就是这件法宝的覆盖范围。",
  },
];

/** 客户端已有默认图的条目（art.ts），补图时跳过，避免重复生成。 */
const CLIENT_DEFAULT_IMAGE_TITLES = new Set(["九层残塔碎片", "《青崖剑诀》", "黑石阵与灰圈"]);

/** 图鉴条目缺品阶时的低阶默认标注（按种类，只填空）。 */
function defaultGradeFor(row: EntityRow): string {
  const text = `${row.title} ${row.body}`;
  for (const kw of ["高阶", "中阶", "低阶"]) if (text.includes(kw)) return kw;
  switch (row.kind) {
    case "artifact_atlas": return "法器（低阶）";
    case "technique_atlas": return "炼气期功法";
    case "plant_atlas": return "低阶灵植";
    case "talisman_atlas": return "低阶符箓";
    case "pill_atlas": return "一品丹药";
    case "inheritance_atlas": return "单条残缺";
    case "sect_atlas": return "小型势力";
    default: return "低阶";
  }
}

/**
 * 图鉴生图提示词（鲜亮版）：色彩鲜亮鲜艳、光线明亮，拒绝灰暗水墨与雾气沉沉；
 * 每条按自身名称/品阶/介绍生成独一无二的外观，同形制不同品质必须长得不一样。
 * 特殊形制：传讯法宝=卷轴（从上往下摊开、卷面浮现消息光纹，三阶规格递增）；
 * 凡铁剑=普通铁剑，无光芒无特效。
 */
function atlasImagePrompt(row: EntityRow): string {
  const data = parseData(row.data);
  const grade = dataStr(data, "grade");
  const hint = row.body.replace(/\s+/g, "").slice(0, 80);
  const bright = "色彩鲜亮鲜艳、饱和度高、阳光明亮通透，不要灰暗、不要水墨灰调、不要雾气沉沉";
  if (row.category === "传讯法宝" || row.title.includes("传讯法宝")) {
    const tier = row.title.includes("高阶")
      ? "巨型卷轴法宝：卷轴比人还高，悬在宏伟传讯大殿中央，卷面布满金色阵纹，消息光纹如瀑布般在卷面上流动，灵石阵基环绕，气势恢宏"
      : row.title.includes("中阶")
        ? "大型卷轴法宝：半人高的卷轴在宗门传讯堂中从上往下完全摊开，卷面浮现成行流动的金色消息光纹，卷轴两端是精致的青铜轴头"
        : "小型卷轴法宝：小镇传讯堂里一幅卷轴从上往下摊开挂在木架上，卷面浮现淡淡的金色消息光纹，旁边有灵石供能的底座，朴素实用";
    return `中国玄幻彩色插画：${row.title}。${tier}。卷轴是唯一主体，不要画成圆形法阵或罗盘。${bright}。画面无人物特写、无可读文字（消息只用抽象光纹表示）、无水印，竖版构图。`;
  }
  if (/凡铁|铁剑|普通.*剑/.test(`${row.title} ${grade}`) && row.kind === "artifact_atlas") {
    return `中国玄幻彩色插画：一把普普通通的铁剑（${row.title}），凡人铁匠打造的寻常佩剑，剑身是朴素的灰钢色、刃口磨得发亮、简单木柄与粗布剑鞘，放在木桌上，窗外阳光照进来。没有任何光芒、没有任何灵气特效、没有幽绿或蓝色辉光，就是一把普通铁剑。${bright}。无人物、无文字、无水印，竖版构图。`;
  }
  if (row.kind === "talisman_atlas") {
    // 符纸图案一目了然对应功能：主体是功能元素，符纹只作边框点缀，不要满纸鬼画符
    const fn: [RegExp, string][] = [
      [/护身|护体/, "符纸中央画一面金色护盾与半透明光罩，护盾纹路清晰"],
      [/驭风|遁光|遁行|飞行/, "符纸中央画青色风旋与展开的羽翼，风的流线环绕符纸"],
      [/剑气|剑符/, "符纸中央画一把锋利的长剑，剑尖朝上，银白剑气环绕"],
      [/引雷|雷/, "符纸中央画一道紫色闪电劈落，电弧四溅"],
      [/破障|破禁/, "符纸中央画一面正在碎裂的屏障，裂纹中透出白光"],
      [/隐息|隐匿/, "符纸中央画一团正在消散的雾气，人影在雾中若隐若现"],
      [/测灵/, "符纸中央画一道灵光指针与光色刻度盘，指针指向明亮处"],
      [/潮汐|水/, "符纸中央画蓝色海浪卷起浪花，潮汐圆环环绕"],
      [/镇魂|镇封/, "符纸中央画一口镇魂大钟与缠绕的锁链，幽蓝魂火被压在钟下"],
      [/封灵|封印/, "符纸中央画一把大锁与封印锁链，灰气被锁在锁孔里"],
      [/传讯|传信/, "符纸中央画一只展翅飞鸟与扩散的声波圆环"],
      [/火/, "符纸中央画一团红色火焰，火舌升腾"],
    ];
    const hit = fn.find(([re]) => re.test(`${row.title} ${row.category}`));
    const element = hit ? hit[1] : "符纸中央画与这张符功能直接对应的具象元素图案，一眼能看出用途";
    return `中国玄幻彩色插画：一张符箓「${row.title}」悬在明亮背景前，符纸是主体。${element}。符纹只作符纸边缘的边框点缀，不要满纸密密麻麻的鬼画符文字。颜色鲜亮区分元素属性（风青、雷紫、火红、水蓝、护盾金）。这张符的特点：${hint}。${bright}。无人物、无可读文字、无水印，竖版构图。`;
  }
  if (row.kind === "inheritance_atlas") {
    // 传承画具象场景/信物，一眼看出是什么道，颜色鲜艳告别浅淡水墨
    const fn: [RegExp, string][] = [
      [/晏家传承|家族传承/, "家族府邸全景：高门大院、族徽旗帜高悬、演武场与楼阁错落，阳光明媚色彩鲜艳，气派压人"],
      [/剑道|剑/, "一枚发光的「剑种」悬在半空，种子裂开处孕育着一柄小剑，剑气光丝环绕，背景是明亮的剑冢或演武场"],
      [/符箓|符/, "一张书桌上笔墨纸砚齐备，符纸铺展，朱砂符纹鲜明，笔尖悬停，窗外阳光洒在桌面上"],
      [/阵法|阵/, "一块圆形阵盘悬浮，周围插着一圈小旗布阵，阵纹光线连接成图，灵石嵌在阵眼发光"],
      [/鲛人|歌/, "一位鲛族人坐在海边岩石上唱歌，歌声化作可见的金色音波光纹扩散到海面，海浪与夕阳色彩鲜艳"],
      [/琴|音律|乐/, "宫殿大厅中仙音渺渺，古琴、琵琶、笛子等多种乐器有人弹奏，音波光纹在空中流转，宫灯明亮"],
      [/万族|王庭/, "许多不同种类的猛兽与异族生灵并肩而立，虎视眈眈地盯着观者，气势压迫，色彩浓烈"],
      [/丹道|丹药|炼丹/, "一座熊熊燃烧的丹炉，炉盖掀起丹气升腾，旁置药材与丹瓶，火光鲜艳"],
      [/机关/, "木石机关与傀儡工坊，齿轮、机括、飞舟骨架陈列，工匠工具齐备，色彩鲜明"],
      [/巫|祭/, "祭坛上古藤缠绕、篆纹石柱林立，祭火燃烧，巫族祭祀场景神秘而色彩浓烈"],
      [/鼎/, "一尊巨鼎镇在山巅，鼎纹发光，鼎口吞吐灵气，气势厚重"],
      [/刀/, "一柄长刀插在演武场中央，刀气如江河光带环绕，旗帜猎猎"],
      [/枪/, "一杆长枪立在校场，枪尖寒星一点，红缨鲜艳，枪势光纹破空"],
      [/棍/, "一根玄铁长棍横在山门前石台上，棍身纹路清晰，背景山门明亮"],
      [/塔/, "一座高塔矗立，层层塔檐挂铃，塔身光纹流转，云开日出"],
      [/弓|羽民|御风/, "高空城邦的檐角与长弓，羽翼与风旋环绕，蓝天白云色彩明快"],
      [/归墟|邪宗/, "阴冷的黑石阵与灰圈仪式场，灰气翻涌中透出暗红光，压迫感强但画面清晰不灰暗"],
      [/家族|晏家|沈氏|宗门|玄衡/, "家族府邸或宗门大殿全景，族徽旗帜高悬，演武场与楼阁错落，阳光明媚色彩鲜艳"],
    ];
    const hit = fn.find(([re]) => re.test(`${row.title} ${row.category}`));
    const element = hit ? hit[1] : "这条传承的具象信物与祖地场景，一眼能看出是什么道";
    return `中国玄幻彩色插画：传承「${row.title}」（${grade}）。${element}。这条传承的特点：${hint}。${bright}，告别浅淡水墨。无可读文字、无水印，竖版构图。`;
  }
  const scene: Record<string, string> = {
    artifact_atlas: "法宝本体特写，材质与纹饰清晰，灵光颜色与这件法宝自身的属性一致，背景是明亮的山水或工坊一角",
    technique_atlas: "修炼书籍与对应体系的鲜明异象并置，书册装帧、兵器形制按这门功法独有特点画，色彩分明",
    plant_atlas: "灵植本体特写：用鲜明的颜色表现这株植物本身的形状与色泽（花、叶、果、茎各是什么颜色就画什么颜色），同时画出它生长的地形环境（石缝、雾谷、盐滩、海边、高空檐角等按介绍来），阳光照在叶片上，露珠晶莹",
    talisman_atlas: "符箓本体特写，纸色、朱砂或墨色符纹鲜明，激发时的光效颜色与符的作用一致，背景明亮",
    pill_atlas: "丹药本体特写，丹丸颜色、光泽、丹纹按这味丹药的品阶与功效画，旁置药瓶与药材，丹炉火光温暖明亮",
    inheritance_atlas: "传承信物与祖地场景，信物形制按这条传承的体系独有特点画，祠堂或祖地光线明亮，色彩鲜明",
    sect_atlas: "势力驻地全景：山门、建筑、旗帜、地形按这个势力的层级与特点画，蓝天白云、阳光明媚，色彩鲜亮",
  };
  return `中国玄幻彩色插画：${row.title}（${row.category}${grade ? `，品阶：${grade}` : ""}）。${scene[row.kind] ?? "玄幻图鉴插画"}。这件东西的独有特点：${hint}。外观必须与同类其他条目明显不同，品阶高低要在材质、光泽、气势上看得出来；画面主体一眼能看出这是什么、有什么功能。${bright}。画面无人物特写、无文字、无水印，竖版构图。`;
}

/** API 目录数据：全部 action 的用途、参数与返回（侧边栏「API 目录」页与 apiCatalog 共用）。 */
const API_CATALOG: { name: string; group: string; purpose: string; params: string; returns: string }[] = [
  { name: "searchAtlas", group: "快速查询（省 token）", purpose: "图鉴/人物快速搜索：按书、图鉴种类、关键词、品阶、分类、归档状态查名字+简短简介。默认只查未归档，不返回图片与全文，查图鉴先用这个。", params: "bookId?、kind?（七图鉴或 character）、keyword、grade、category、archived=active/archived/all、limit", returns: "total + items[{id,kind,title,category,group,grade,status,archived,hasImage,summary}]" },
  { name: "apiCatalog", group: "快速查询（省 token）", purpose: "列出全部 API 及各自控制/能快速查询的内容，就是本目录。", params: "无", returns: "apis[{name,group,purpose,params,returns}]" },
  { name: "listBooks", group: "快速查询（省 token）", purpose: "书架全部书（封面、字数、待办统计）与跨书灵感池。", params: "无", returns: "books[]、inspirations[]" },
  { name: "listInspirations", group: "快速查询（省 token）", purpose: "跨书灵感池（未归属任何书的点子）。", params: "无", returns: "inspirations[]" },
  { name: "getBook", group: "快速查询（省 token）", purpose: "一本书全部模块数据全量（设定/人物/图鉴/章节正文等）。量大吃 token，只查图鉴/人物请用 searchAtlas。", params: "bookId", returns: "book + entities[]" },
  { name: "getImagePipeline", group: "快速查询（省 token）", purpose: "图片三级压缩管线状态：原图/thumb/medium 数量与字节、缺派生图清单。", params: "无", returns: "referenced、optimized、missing[]、各档字节" },
  { name: "setArchived", group: "归档", purpose: "归档/取消归档一条图鉴或人物：归档只是隐藏不删除，页面默认不显示、searchAtlas 默认不查。", params: "id、archived=true/false", returns: "{id, archived}" },
  { name: "createEntity", group: "条目增删改", purpose: "在某模块新建一条记录（kind 决定模块：character 人物、七图鉴 artifact_atlas 等…；设定/大纲/伏笔/时间线是 Markdown 文档，kind=markdown_doc、category=设定/大纲/伏笔/时间线、body=含标题的完整 Markdown 原文、data={module:setting/outline/foreshadow/timeline, category:二级分类或层级}；data.grade=品阶、data.group=合并分组、data.archived=归档）。", params: "bookId、kind、title、category、status、body、tags、sortOrder、data、imageKey", returns: "新建 entity" },
  { name: "updateEntity", group: "条目增删改", purpose: "更新一条记录（全字段覆盖，改前先读原值；锁定设定文档改动自动留版本）。改设定/大纲/伏笔/时间线就是改 markdown_doc 文档的 body 原文。", params: "id + 同 createEntity 字段", returns: "更新后 entity" },
  { name: "deleteEntity", group: "条目增删改", purpose: "删除一条记录（删章节连带批注版本并自动补齐章号）。不可恢复，归档请用 setArchived。", params: "id", returns: "删除结果" },
  { name: "aiGuide", group: "AI 批量接口", purpose: "AI 操作指南：数据模型、常用工作流、铁律与省 token 查法。接手本空间先调这个，内容绑定在源码（AI-GUIDE.md 同源），不靠记忆。", params: "无", returns: "guide、workflows[{task,steps}]、rules[]" },
  { name: "getBookOverview", group: "AI 批量接口", purpose: "一本书轻量总览：各 kind 计数、章节清单（不带正文）、Markdown 文档清单、地图/沙盒清单、图片数。先查这个再决定读哪条。", params: "bookId", returns: "book、countsByKind、chapters[]、documents[]、maps[]、sandboxes[]、images" },
  { name: "listEntitiesLite / getEntity", group: "AI 批量接口", purpose: "轻量条目清单（标题分类状态+140字摘要，不带全文，按书/kind/关键词/归档过滤）/ 读单条全文。改条目前先定位 id 再读原值。", params: "bookId?、kinds[]、keyword、archived、includeData、limit / id", returns: "total+items[] / 单条全字段" },
  { name: "bulkUpsertEntities", group: "AI 批量接口", purpose: "批量新建/更新条目（≤200条）：按 (bookId,kind,title) 判重，重跑幂等；整批校验、一条不合法整批拒绝。人物/图鉴/素材/Markdown 文档批量补齐用这个；章节走 writeChapter。", params: "bookId、items[{kind,title,category,status,body,tags,sortOrder,data,imageId}]", returns: "created[]、updated[]" },
  { name: "bulkDeleteEntities / bulkSetArchived", group: "AI 批量接口", purpose: "批量删除条目（≤500 id，删章连带批注版本并补齐章号）/ 批量归档隐藏。返回实际数与不存在的 id。", params: "ids[] / ids[]、archived", returns: "deleted、missing[] / updated、missing[]" },
  { name: "listMapMaterials", group: "AI 批量接口", purpose: "地图素材清单：地点图 place / 沙盒 SVG svg / 人物图 figure 全部 key + 归属铁律，传 bookId 附使用次数。摆地点/沙盒前先查。", params: "bookId?", returns: "placeMarkers[]、sandboxSvg[]、figures[]、usage[]、rules[]" },
  { name: "bulkCreateFeatures / bulkUpdateFeatures / bulkDeleteFeatures", group: "AI 批量接口", purpose: "相片地图地点批量新建（≤200，material 只能地点图）/ 批量部分更新（只传要改字段）/ 批量删除（连带连线位置点三态）。整批校验，混入 SVG 素材整批拒绝。", params: "mapId+items[] / items[{id,...patch}] / ids[]", returns: "created[] / updated / deleted+missing[]" },
  { name: "bulkCreateChapterLinks / bulkDeleteChapterLinks / bulkSetChapterPositions", group: "AI 批量接口", purpose: "章节路线连线批量新建/删除；人物章节位置批量设置（同章同人更新，章号不超已写章数）。整章状态优先 writeChapterState。", params: "mapId+items[] / ids[] / mapId+items[]", returns: "created[] / deleted+missing[] / written" },
  { name: "bulkAddSandboxElements / bulkDeleteSandboxElements", group: "AI 批量接口", purpose: "沙盒元素批量摆（≤500，append 追加/replace 清空重摆，svg 与 place 标归属、混库整批拒绝）/ 批量删元素。底图构图层不受影响。", params: "sandboxId、mode、items[{material,materialKind,name,x,y,scale}] / ids[]", returns: "written+totalElements / deleted+missing[]" },
  { name: "bulkCreateCharacters", group: "条目增删改", purpose: "批量新建人物（每行一个名字，统一分层与势力）。", params: "bookId、names[]、tier、faction", returns: "创建数量" },
  { name: "moveInspiration", group: "条目增删改", purpose: "把灵感池一条点子挪进某本书素材库。", params: "id、bookId", returns: "移动后 entity" },
  { name: "createBook", group: "书架", purpose: "在书架新建一本书。", params: "title、genre、status、platform、targetWords、pitch 等", returns: "新建 book" },
  { name: "updateBook", group: "书架", purpose: "更新书的信息、封面、状态或归档标记。", params: "id + 书字段", returns: "更新后 book" },
  { name: "duplicateBook", group: "书架", purpose: "复制一本书为自包含副本：条目+图片登记（新编号）+世界地图整套（地点/位置点/连线/快照引用+沙盒构图与元素）；返回 bodyCopyPlan/snapshotTargets/compositionTargets，页面复制本体到副本专属 key 后换绑。原书不动。", params: "id", returns: "id、entities、images、maps、mapFeatures、chapterPoints、chapterLinks、bodyCopyPlan、snapshotTargets、compositionTargets" },
  { name: "deleteBook", group: "书架", purpose: "删除一本书及全部数据，不可恢复。", params: "id", returns: "删除结果" },
  { name: "writeChapter", group: "章节", purpose: "写/改一章正文（Muse 写书用）：新建或插入章号、改已有章，字数自动统计，改前正文自动存版本。", params: "bookId、title、content、no?、id?、status、summary、reviewNote", returns: "章节 entity" },
  { name: "reorderChapters", group: "章节", purpose: "按 id 顺序重排全书章节，章号自动重编 1..N。", params: "bookId、orderedIds[]", returns: "重排结果" },
  { name: "saveReadingProgress", group: "章节", purpose: "保存阅读进度（读到哪章、章内位置），下次打开续读。", params: "bookId、chapterId、chapterNo、ratio", returns: "进度记录" },
  { name: "uploadBookImage", group: "图片", purpose: "统一相片上传（手动/AI 生成后都走这里）：先按分类压到保留档（封面/地图宽800 WebP q80，人物/图鉴/素材宽320 WebP q72），接口存本体、登记编号绑定到书。记录保存时存 imageId。", params: "bookId、category=cover/character/atlas/map/material/other、image{dataBase64,mimeType,width,height}、purpose/ownerKind/ownerId", returns: "{imageId, key, url}" },
  { name: "generateImage", group: "图片", purpose: "按描述 AI 生成一张图（临时原图）：生成后必须按分类压缩走 uploadBookImage 登记保留档，再 discardTempImage 删临时原图，不直接把原图挂到记录上。", params: "prompt、orientation=portrait/landscape/square", returns: "{key, url, imageId}" },
  { name: "discardTempImage", group: "图片", purpose: "删 AI 生成的临时原图（走完 uploadBookImage 压缩登记后调用）；已被引用的拒绝删。", params: "key、imageId", returns: "{deleted, reason}" },
  { name: "getImagePrunePlan / pruneImageTiers", group: "图片", purpose: "相片保留档清理：查计划（分类/保留档/可释放字节）/ 执行删除原图与多余档（封面/地图只留800、其余只留320；不可逆，必须先导出整书包留底并传 backupExportedAt）。", params: "bookId / bookId、backupExportedAt、imageIds[]、retainedUploads[]", returns: "计划清单 / {pruned, skipped, deletedBlobs, freedBytes, keptSharedBlobs}" },
  { name: "uploadImage", group: "图片", purpose: "旧散落上传路径（已停用，页面不再走）：新相片一律走 uploadBookImage 按分类压缩登记。", params: "dataBase64、mimeType", returns: "{key, url, imageId}" },
  { name: "registerImageVariants", group: "图片", purpose: "旧三档派生登记（已停用）：新管线只保留单档（封面/地图800、其余320），不再派生 thumb/medium 双档。", params: "originalKey、thumb、medium、blurData 等", returns: "派生图 URL 与字节" },
  { name: "exportBook", group: "导出备份", purpose: "整本书导出 Markdown（设定+人物+大纲+章节+伏笔等）文字备份；不含图片，带图整书包用 exportBookPackage。", params: "bookId", returns: "{filename, markdown}" },
  { name: "registerExistingImages", group: "图片登记", purpose: "图片收编迁移（幂等）：先备份登记当前引用清单，再把封面与全部条目图片逐张登记进统一登记表并 head 核对本体，记录回填图片编号。", params: "bookId", returns: "backupId、referencedBefore、registered、recovered、missing[]、totalBytes" },
  { name: "listImages", group: "图片登记", purpose: "一本书图片登记表全部条目（编号/文件名/尺寸/用途/三档变体）。", params: "bookId", returns: "total、referenced、images[]" },
  { name: "auditImages", group: "图片登记", purpose: "逐张核对被引用图片三档本体是否存在。", params: "bookId", returns: "referenced、originalsPresent、thumbsPresent、mediumsPresent、missing[]" },
  { name: "exportBookPackage", group: "导出备份", purpose: "导出整本书包清单（自包含，格式 v2 分层）：bookUuid+内容指纹+书+全部条目+世界地图全表（沙盒构图/地图备份/素材使用记录）+全部图片登记（含地图相片，带分类/分层路径/资产模型字段）+分类注册表快照+excluded 明说不进包项；页面打包 zip=manifest 根目录+data/+images 分层（cover/characters/atlas 七图鉴/map 地图名底图与沙盒构图/materials 人物·SVG·地点图·其他素材）。", params: "bookId", returns: "packageId、bookUuid、fingerprint、schemaVersion、categoryRegistry、book、entities[]、maps、images[]、excluded、counts" },
  { name: "getImageBody", group: "图片登记", purpose: "按图片编号取一张本体（原图/thumb/medium），供组装书包 images/ 文件夹。", params: "imageId、tier", returns: "filename、mimeType、bytes、dataBase64" },
  { name: "putImageBody", group: "图片登记", purpose: "导入/复制时逐张存入图片本体；key 已被登记占用或为已有快照 key 时自动换新 key 存（绝不覆盖原书本体），返回实际 key。", params: "blobKey、mimeType、dataBase64、allowOverwrite?", returns: "blobKey（实际）、requestedKey、remapped、bytes、contentHash" },
  { name: "putImageBodiesBatch", group: "图片登记", purpose: "批量存入图片本体（通用打包管线，导入/复制用）：一次请求存一批（≤24份），占用检查整批一次查清、本体并行存入；防覆盖规则同 putImageBody，返回每份实际 key。", params: "items[{blobKey、mimeType、dataBase64、allowOverwrite?}]", returns: "results[{blobKey、requestedKey、remapped、bytes}]" },
  { name: "checkBookPackageImport", group: "导出备份", purpose: "导入前判重：bookUuid+指纹判定 identical（同书同内容，照常重复导入、书名加递增数字）/different（同书不同内容，返回新旧差异摘要）/same-title（不同书同名，书名加递增数字）/new；校验不过报错列清单。", params: "manifest", returns: "status、existingBookId、incoming/existing 计数摘要" },
  { name: "importBookPackage", group: "导出备份", purpose: "导入整本书包（v1 平铺/v2 分层都认）：先整包校验不产生半本书；书架已有同一本书/同名书不拦截，重复导入成新的一本、书名后加递增数字（2/3/4…），mode=overwrite 才覆盖更新（覆盖前自动留可恢复备份）；图片编号冲突换新编号，原书登记不被夺走；未知分类归 materials/其他素材并在 notes 注明。", params: "manifest、imageKeyMap?、mode?、forceCopy?", returns: "bookId、title、alreadyImported、entities、images、imagesPresent、missingImages[]、notes[]、backupTitle、snapshotTargets、compositionTargets" },
  { name: "getMapAssets", group: "世界地图", purpose: "取一本书登记绑定的地图相片资产（底图/地点标记/人物标记 assetKey→URL），地图显示优先用书自己的图。", params: "bookId", returns: "assets[]" },
  { name: "registerMapAsset", group: "世界地图", purpose: "把地图相片本体登记绑到书（map-plate/map-marker/map-figure，幂等），软件默认库只作新建书种子。", params: "bookId、assetKey、purpose、mapName?、blobKey", returns: "imageId、alreadyRegistered" },
  { name: "planBookBodyCopy / rebindImageBodies", group: "图片登记", purpose: "查一本书与别的书共享本体 key 的图片并给出复制到专属 key 的计划；本体复制后换绑登记（封面/条目镜像同步）。", params: "bookId / bookId+bindings[{imageId,blobKey,thumbKey,mediumKey}]", returns: "sharedImages+plan[] / rebound+missing[]" },
  { name: "compareBooks", group: "导出备份", purpose: "两本书逐项对照验收复制/导入：条目按 kind、章节字数、地图地点位置点连线、沙盒地图/元素/构图散布锚点、图片登记引用、明细签名、共用编号数（应0）与共享本体数。", params: "sourceBookId、copyBookId", returns: "ok、mismatches[]、sharedImageIds、sharedBlobKeys、source、copy" },
  { name: "verifyCopyRoundTrip", group: "导出备份", purpose: "导出→导入副本→逐项对照自检（幂等，副本保留）：原书不动，复核原书图片登记未被夺走。", params: "bookId", returns: "ok、copyBookId、mismatches[]、sharedImageIds、sharedBlobKeys、原书图片前后数、source、copy" },
  { name: "exportManuscript", group: "导出备份", purpose: "只导出正文（章节标题+正文）txt/markdown，发平台用；onlyApproved 只导已通过/已发布。", params: "bookId、format、onlyApproved", returns: "{filename, text}" },
  { name: "completeAtlasData", group: "维护补齐", purpose: "图鉴补齐维护（幂等）：灵芝（赤髓芝）移植物图鉴、补传讯法宝三条、缺品阶补标注、缺图批量生成（maxImages 限量）。", params: "bookId、maxImages", returns: "movedWaterLingzhi、communicationAdded、gradesFilled、imagesGenerated/Failed/Remaining" },
  { name: "seedAtlasesAndMap", group: "维护补齐", purpose: "补齐七图鉴种子条目（已存在不覆盖，可重复调用；旧三世界地图已删除，世界地图走地图 API）。", params: "bookId", returns: "各类 added 数量" },
  { name: "organizeSettingsAndSeedCultivation", group: "维护补齐", purpose: "存量设定归入二级分类；《金丹遗府》另补修炼体系设定（已存在不覆盖）。", params: "bookId", returns: "recategorized、cultivationAdded 等" },
  { name: "renameSettingCategory", group: "维护补齐", purpose: "改设定二级分类名（该分类下全部设定文档一起搬，改成已有名等于合并）。", params: "bookId、from、to", returns: "改名结果" },
  { name: "migrateMarkdownDocs", group: "维护补齐", purpose: "把设定/大纲/伏笔/时间线旧条目一次性迁成 Markdown 文档存储（kind=markdown_doc，body=含标题的完整 MD 原文）；伏笔合并为《伏笔台账》、短卷纲合并为《后续卷纲骨架》，内容不丢。幂等，已迁完再跑是空操作。", params: "bookId?（不传迁全部书）", returns: "books、legacyRows、docsCreated、removedRows" },
  { name: "listWritingPrompts", group: "快速查询（省 token）", purpose: "书架「写作提示词」库全部条目（怎么写修仙小说：开篇/节奏/章节/爽点/大纲/人物/避坑/番茄平台要点），写章前先查对应分类。", params: "无", returns: "prompts[]（category=分类、data.source=来源标注）" },
  { name: "seedWritingPrompts", group: "维护补齐", purpose: "载入预置写作提示词（幂等：已有条目不重复载入、不覆盖 Wong 的增删改）。", params: "无", returns: "{added, total}" },
  { name: "resetCharactersForRewrite", group: "维护补齐", purpose: "重写前人物清理：清除全部人物死亡标记（status 改回分层 主角/重要配角/次要/龙套，境界/身份放 data.state），小传删旧结局/灭门死亡/旧章节进度结论（保留性格欲望关系），主角重置为12岁胎穿少年开局，并按重要程度写入 sortOrder 排序（主角最前、家人核心配角其次、路人最后）。", params: "bookId", returns: "{total, deathCleared, bodiesCleaned, order[{title,tier,state,sortOrder}]}" },
  { name: "regenerateAtlasImages", group: "维护补齐", purpose: "图鉴图片整体重生（鲜亮版，逐条不复用；传讯法宝=卷轴、凡铁剑=普通铁剑），并清除图鉴登场状态标记。服务端生成的是临时原图，跑完后在书架「相片保留档」导出留底并清理到320档。data.imgStyle=bright2 的跳过，可分批调用至 remaining=0。", params: "bookId、kind?（只重生某一图鉴）、maxImages", returns: "{generated, failed, remaining, statusesCleared}" },
  { name: "getMaps", group: "世界地图", purpose: "一本书的地图清单（主世界九宫格相片地图，秘境/上层以后新建）；首次打开自动载入，《金丹遗府》载入试验空间迁移的37个地点。", params: "bookId", returns: "maps[{id,bookId,name,kind,description,featureCount}]" },
  { name: "createMap", group: "世界地图", purpose: "新建一张地图（秘境/上层世界/自定义），独立地点、章节、人物位置、连线与快照。", params: "bookId、name、kind=world/secret/upper/custom、description", returns: "{map}" },
  { name: "renameMap / deleteMap", group: "世界地图", purpose: "地图编辑页：给地图改名（边栏二级栏目同步）/ 删除地图（连带地点、章节位置、连线、三态、快照；主世界绑小说地图时间线不能删）。", params: "mapId、name / mapId", returns: "{map} / {ok,name}" },
  { name: "getSandboxMaps / createSandboxMap / renameSandboxMap / deleteSandboxMap / getSandboxMap / saveSandboxMap / saveSandboxCompositionCell", group: "世界地图", purpose: "沙盒地图（制图工作台，原沙盒快照已并入）：清单（底图构图计数）/ 新建空白 / 改名 / 删除（连元素与构图层）/ 读底图摘要+元素 / 整表保存元素（SVG构图素材与地点图素材都能摆，标 materialKind 归属，混库拒绝）/ 逐格保存刷新出的干净构图图。主世界沙盒带九宫格底图构图层（散布2833+锚点103）。", params: "bookId / bookId、name / sandboxId、name / sandboxId / sandboxId / sandboxId、elements[{material,materialKind=svg/place,name,x,y,scale}] / sandboxId、index、total、image", returns: "{sandboxes[]} / {sandbox} / {sandbox} / {ok,name,deletedElements,remaining} / {sandbox,elements[],compositionImageUrls[]} / {elements[]} / {ok,savedAt}" },
  { name: "getMap", group: "世界地图", purpose: "一张地图全部数据：地点（含三态 lit去过/rumor听闻/dark未知）、现有章节、每章人物位置与连线、三态逐章变化。改地图前先读这个。", params: "mapId", returns: "map、features[]、chapters[]、chapterPoints[]、chapterLinks[]、stateChanges[]" },
  { name: "createFeature / updateFeature / deleteFeature", group: "世界地图", purpose: "新建/更新/删除相片地图地点（material 只能是地点图素材，SVG 构图素材绝不进相片地图、服务端拒绝；中文名 + 坐标 + 三态 + 势力备注）。", params: "create: mapId、material、name、x、y、scale、flip、state、chapter、faction、note、zOrder；update: id+patch；delete: id", returns: "{feature} / {ok}" },
  { name: "writeChapterState", group: "世界地图", purpose: "整章一次写入地图状态（主角/同伴位置、地点三态变化）：章号不得超过小说已写章数（进度条与小说绑定），先全量校验地点存在且属于该地图、三态只进不退，校验不过整章不写；进秘境写到秘境地图、离开写回主世界，进度条自动切图。", params: "mapId、chapter、heroFeatureId?、companions[]、stateChanges[]", returns: "{ok, hero, appliedStateChanges, checks[]核对清单}" },
  { name: "createChapter / deleteChapter / getChapterRoute / getMapTimeline", group: "世界地图", purpose: "地图章节登记/删除与路线读取；getMapTimeline 跨全部地图返回人物位置、连线、地点索引与小说已写最大章号（进度条上限与小说绑定，拉到第N章显示截至该章位置与路线、自动切秘境/主世界）。", params: "mapId、chapter / bookId", returns: "chapter / 删除计数 / novelMaxChapter+maps+points+links+features" },
  { name: "setChapterCharacterPosition / deleteChapterCharacterPosition", group: "世界地图", purpose: "把沈临渊(hero)/陈枣(chenzao)/娇娇(jiaojiao)放到某章指定地点或任意坐标；delete 为从该章起隐藏小人（Alt+点击走此接口，之前章节不受影响，重新放置恢复）。", params: "mapId、chapter、character、featureId 或 x/y、note", returns: "{point} / {ok}" },
  { name: "createChapterLink / updateChapterLink / deleteChapterLink", group: "世界地图", purpose: "某章两个地点间连带顺序号的虚线（两端绑定地点、拖动跟随；label 为空显示自动顺序号，非空显示自定义数字/文字）/ 编辑连线章节、数字文字与颜色 / 删除连线。", params: "mapId、chapter、fromFeatureId、toFeatureId、label、color? / id、chapter?、label?、color? / id", returns: "{link,created} / {link} / {ok}" },
  { name: "getMaterialUsage / recordMaterialUse", group: "世界地图", purpose: "地点图/人物图素材使用记录：相片地图浮窗里常用、最近用的排前面；拖放成功后记录一次。归属校验：place 只能地点图、figure 只能人物图。", params: "bookId / bookId、kind=place/figure、materialKey", returns: "{usage[]} / {ok,useCount}" },
  { name: "getSnapshot / saveSnapshotCell", group: "世界地图", purpose: "已保存快照图兼容读写（沙盒快照已并入沙盒地图，页面无单独入口）：读取快照图与保存时间 / 逐格保存（备份恢复写回）。沙盒构图图走 saveSandboxCompositionCell。", params: "mapId / mapId、index、total、image", returns: "{urls,savedAt} / {ok,savedAt}" },
  { name: "createBackup / addBackupSnapshotImage / addBackupCompositionImage / listBackups / getBackup / restoreBackup / deleteBackup", group: "世界地图", purpose: "新数据模型版本化备份：相片地图全表+沙盒地图（底图构图层+元素标归属）+素材归属清单+快照/构图图副本；逐张存图、列清单、下载、恢复（不误伤章节/文档/图鉴/图片登记）、删除。", params: "bookId、label、clientManifest / backupId、mapId|sandboxId、index、image / bookId / id", returns: "备份 id 与 manifest / 快照与构图图地址 / 恢复计数" },
  { name: "migrateSnapshotToSandboxAndRefreshBackups", group: "维护补齐", purpose: "一次性迁移（幂等）：原沙盒快照九宫格构图迁入主世界沙盒底图构图层、删空测试沙盒「555」、建新模型当前备份并核对计数、删试验空间迁入旧备份。原书章节/人物/图片登记不动。", params: "bookId", returns: "ok、alreadyDone、sandboxId、composition计数、deletedTestSandbox、newBackupId、deletedOldBackupIds、counts、checks[]" },
  { name: "resetMap", group: "世界地图", purpose: "把一张地图恢复初始状态（《金丹遗府》主世界恢复迁移初始地点，其余清空；不预置空章节）。慎用，先备份。", params: "mapId", returns: "{features}" },
  { name: "mergeMapSettingsOutline", group: "维护补齐", purpose: "2026-12-21 合并整理（幂等，跑过不重复）：删旧三世界地图标记、设定合并成几条大设定（主角一条/修炼/公里制尺度/势力/品阶器物/地理秘境/信息传闻）、新八篇大纲替换旧大纲、专用写作提示词并入书架库、主角人物卡融合新角色定义。", params: "bookId", returns: "各项计数与设定/大纲标题清单" },
  { name: "applyLuoxiaFrontRevision", group: "维护补齐", purpose: "前段定稿落地（幂等）：灵根/青云宗/沈晏层级/炼气打斗/炼丹线/落霞福地写进7条大设定并改旧口径，大纲换两卷24章，赤髓芝改火灵芝、残塔改道器碎片，落霞秘境地图建8地点，旧正文与地图章节残留清理。", params: "bookId", returns: "settingsUpdated、mapId、featuresAdded/featureCount、删章与地图残留计数、chapterCountAfter/wordCountAfter" },
  { name: "importExpandedChaptersVol1", group: "维护补齐", purpose: "导入第一卷扩充版章节（幂等）：第7/8/9/11/12/13/14/15/16章用扩充版正文替换对应章号，title/summary/reviewNote 按扩充清单，status 待审，替换前存章节版本；其余章节、地图、图鉴不动，导入过的章跳过不覆盖手改。", params: "bookId", returns: "{replaced[{no,title,words}], skipped[], chapterCount, totalWords, allChapters[{no,title,words}]}" },
  { name: "applyTechniqueGradeLadder", group: "维护补齐", purpose: "写入功法天梯评级（Wong 2026-12-21 定，幂等）：黄阶→玄阶→地阶→天阶→仙阶→帝阶，每阶下/中/上品；玄苍界上限天阶下品、大界域上限仙阶中品、真仙界补全到帝阶，另有世界初开孕育、与帝阶同级的界生功法。写进「品阶与器物」设定。", params: "bookId", returns: "{alreadyDone, created, settingId, title}" },
];

/**
 * 写作提示词预置条目（书架页「写作提示词」，kind=writing_prompt、bookId=null 跨书共用）。
 * 内容为番茄官方作家课堂/作者创作指南的公开要点与各网文平台通用教学共识的整理，
 * 平台规则类以作家后台当期提示为准，不写死数字。Wong 可在页面增删改，种子只载入一次。
 */
const WRITING_PROMPT_SEEDS: { category: string; title: string; body: string; source: string }[] = [
  { category: "开篇", title: "前300字必须进事件", body: "写开篇时：前300字之内必须出现事件或冲突，让读者立刻知道主角遇到了什么麻烦。设定揉进事件里带出，不单独成段介绍世界观；三段话以内必有重点，读者扫一眼就知道这本书讲什么、主角要什么。", source: "番茄官方作家课堂公开要点整理" },
  { category: "开篇", title: "黄金三章四段式", body: "前三章按四段推进：令人不安的处境 → 急待提升的地位 → 充满希望的机缘 → 能展望的未来。先让读者替主角难受，再给希望，最后让读者能想象主角将来有多强，追更的理由就立住了。", source: "番茄官方作家课堂/作者创作指南公开要点整理" },
  { category: "开篇", title: "前三章分工", body: "第一章立人物与第一个麻烦：主角是谁、想要什么、被什么卡住。第二章顶上第一个挑战：麻烦升级、对手或规则压过来。第三章给一次可感知的小高潮或更强的升级信号：让读者尝到甜头，知道这本书的爽点长什么样。", source: "各网文平台通用教学共识整理" },
  { category: "开篇", title: "开头只留一条主线", body: "开头只保留一条主线冲突，其他支线、配角、世界观先压住。配角出场必须服务主线（制造麻烦、给信息、反衬主角），与主线无关的人物和场景一律后置或删掉。", source: "各网文平台通用教学共识整理" },
  { category: "节奏", title: "免费读者零成本弃书", body: "番茄是免费阅读，读者弃书零成本：事件密度必须高，任何一段让读者觉得「没事发生」都可能被划走。写每一章前先问：这一章读者能得到什么新信息、新情绪或新进展？答不上来就重写。", source: "番茄平台公开要点整理" },
  { category: "节奏", title: "每章一个核心事件", body: "每章至少一个核心事件。用一句话说清本章发生了什么——说不清，就是拖沓章，要么补事件，要么并章。日常、赶路、修炼描写都必须挂在一个事件上推进。", source: "各网文平台通用教学共识整理" },
  { category: "节奏", title: "单章四拍", body: "单章按四拍写：钩子（开头抛问题或麻烦）→ 蓄力（阻力加大、信息补齐）→ 爆发/回报（本章的解决或收获）→ 留钩（章末抛下个问题）。四拍缺一，章节就容易散。", source: "各网文平台通用教学共识整理" },
  { category: "节奏", title: "章末双钩子", body: "章末同时留悬念钩和情绪钩：悬念钩是「接下来会怎样」（新敌人、新消息、未揭的底牌），情绪钩是「替主角揪心或期待」（受辱未报、机缘将至）。双钩齐全，读者才点下一章。", source: "番茄官方作家课堂公开要点整理" },
  { category: "节奏", title: "回报的间隔", body: "约每3000字给一个小回报（小胜、小收获、小揭晓），每10–15章一个大高潮并提前在大纲里排好。高潮后可以有1–2章缓冲，但缓冲章也要有小事件推进，不许纯日常灌水。", source: "各网文平台通用教学共识整理" },
  { category: "节奏", title: "删场景与压缩心理", body: "一个场景删掉不影响故事，就删。心理描写压缩到最少，用对话和动作推进情节；情绪写在行为里，不写大段内心独白。", source: "各网文平台通用教学共识整理" },
  { category: "章节", title: "单章字数甜区", body: "单章2000–3000字是甜区，番茄写作宝典建议2100–2300字。太短读者觉得没看过瘾，太长节奏容易拖；一章一个核心事件，字数自然落在甜区。", source: "番茄官方作家课堂/写作宝典公开要点整理" },
  { category: "章节", title: "章节标题写钩子", body: "章节标题写钩子不写废话：写本章最抓人的冲突、结果或悬念（如「听风墙上的悬赏」），不写「修炼」「赶路」「日常」这类无信息标题。标题是读者在目录里决定点不点的最后一道门。", source: "各网文平台通用教学共识整理" },
  { category: "章节", title: "更新稳定优先", body: "日更稳定比偶尔爆发重要：固定更新时间、不断更，算法和读者都吃这一套。存稿优先于灵感爆发，宁可少更一章也不断更。", source: "番茄平台公开要点整理" },
  { category: "爽点与期待", title: "爽点预告链", body: "爽点按预告链运作：预告（先让读者知道有好东西/大场面要来）→ 延迟（中间加阻力拉长期待）→ 兑现（给足、给透）→ 再预告更大的。期待感是追更的发动机，兑现时不能缩水。", source: "各网文平台通用教学共识整理" },
  { category: "爽点与期待", title: "第一章是预告爽点", body: "第一章的任务是预告爽点，不是写爽点：让读者看见主角的处境和将来的可能性（机缘的影子、敌人的强大、目标的高度），把期待拉满，后面再逐个兑现。", source: "番茄官方作家课堂公开要点整理" },
  { category: "爽点与期待", title: "压抑→释放→余韵", body: "情绪曲线走压抑→释放→余韵：先压（受辱、受阻、被看轻），再放（反击、突破、揭晓，给透），最后留余韵（旁人反应、地位变化、新麻烦的影子）。只压不放读者憋屈弃书，只放不压爽点廉价。", source: "各网文平台通用教学共识整理" },
  { category: "爽点与期待", title: "本书反套路：摩擦与代价", body: "《金丹遗府》不走无脑爽文：爽点换成真实摩擦与代价——主角以为自己是天选之子，却总因自然、合理的阻力输掉；不写作死的小反派、不写无脑打脸、不写复活修补。钩子与期待的逻辑不变，只是兑现的是「真实世界的重量」和偶尔的惨胜。", source: "本书约定（Wong 定）" },
  { category: "大纲与升级", title: "先锁结局再写", body: "先锁结局与全书结构（本书八部）再动笔写正文。结局定了，每一卷往哪走、伏笔埋在哪、主角最后变成什么样都有锚点，写到中途不会散架烂尾。", source: "各网文平台通用教学共识整理" },
  { category: "大纲与升级", title: "升级阶梯化", body: "升级阶梯化，不一步登天：每个境界、每个阶段都要有明确的门槛、代价和可见的收获。主角变强要让读者一步步看得见，跳级只会让后面的敌人和冲突全部贬值。", source: "各网文平台通用教学共识整理" },
  { category: "大纲与升级", title: "战力防崩", body: "战力防崩三条：境界数量克制（不为凑字数加境界）；越级战斗必付代价（伤、损耗、底牌用掉、事后虚弱）；强者有强者的位置和顾忌，不无缘无故对小人物出手。写打斗前先查设定里的境界与速度/寿元表。", source: "各网文平台通用教学共识整理" },
  { category: "大纲与升级", title: "每卷大目标与节点高潮", body: "每卷一个大目标（去哪、救谁、夺什么、逃什么），每10–15章一个节点高潮，预先排进大纲再写正文。没有节点的卷会写成流水账。", source: "各网文平台通用教学共识整理" },
  { category: "人物", title: "主角三件套", body: "主角立得住靠三件套：欲望（他想要什么）、阻力（什么挡着他）、改变（这段经历把他变成什么样）。每写一卷检查一次：欲望变了吗、阻力升级了吗、他和卷首还是同一个人吗？", source: "各网文平台通用教学共识整理" },
  { category: "人物", title: "配角出场有功能", body: "配角出场必须有功能：羞辱主角制造压抑、反衬主角的特质、做盟友给资源、或传递关键信息。没有功能的配角不写名字、不给戏份；重要配角要有自己的欲望和利益，不做工具人。", source: "各网文平台通用教学共识整理" },
  { category: "人物", title: "反派智商在线", body: "反派智商在线、利益驱动：他对付主角是因为利益冲突，不是为了送人头；他会试探、会布局、会止损。反派越聪明，主角的胜负越有分量——本书尤其如此，主角输也要输得合理。", source: "各网文平台通用教学共识整理" },
  { category: "避坑", title: "信息倾泻最致命", body: "信息倾泻（世界观整段介绍、境界表整段罗列）是毙稿率最高的写法。读者不关心设定本身，只关心设定如何影响主角眼前的麻烦。设定永远为事件服务。", source: "番茄官方作家课堂公开要点整理" },
  { category: "避坑", title: "设定一次只给一个", body: "设定在情节需要时一次只给一个，用对话和行动带出：打斗时讲法宝品阶、赶路时讲速度与蓝条、看告示时讲传讯堂。给完立刻用上，读者记得住也不出戏。", source: "各网文平台通用教学共识整理" },
  { category: "避坑", title: "三大忌", body: "三大忌：水字数（重复描写、无意义对话）、流水账（起床吃饭赶路睡觉）、无钩收尾（「然后他睡着了」式结尾）。每章结尾检查：读者有没有理由点下一章？没有就改结尾。", source: "各网文平台通用教学共识整理" },
  { category: "番茄平台要点", title: "免费+算法看留存", body: "番茄是免费阅读+广告分成，算法分发看重开头留存与追更数据：前几章留不住人，后面写得再好也拿不到量。开篇与节奏的优先级高于文笔雕琢。", source: "番茄平台公开要点整理（规则以作家后台当期提示为准）" },
  { category: "番茄平台要点", title: "类型适配", body: "节奏快、冲突强、情绪价值密集的类型更适合番茄。修仙玄幻要把升级、冲突、机缘的密度做足；慢热铺陈的写法在免费平台先天吃亏，要用钩子密度补偿。", source: "番茄平台公开要点整理（规则以作家后台当期提示为准）" },
  { category: "番茄平台要点", title: "规则以作家后台为准", body: "签约、推荐、活动、字数与更新要求等平台规则经常调整，一律以番茄作家后台当期提示为准，本页不写死数字。涉及 AI 参与的声明必须如实填写，签约前复查当期标准。", source: "番茄平台公开要点整理（规则以作家后台当期提示为准）" },
];

export const Actions = {
  listBooks: defineAction({
    description: "列出书架上的全部书（含封面、字数与待办统计）和跨书灵感池。",
    request: z.object({}),
    response: z.object({ books: z.array(bookShape), inspirations: z.array(entityShape) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.books).orderBy(desc(schema.books.updatedAt));
      const all = await db.select().from(schema.entities);
      const variants = await loadVariants(ctx, [
        ...rows.map((r) => r.coverKey),
        ...all.filter((e) => e.bookId == null && e.kind === "inspiration").map((e) => e.imageKey),
      ]);
      // 副本与原书共享本体 key 的张数（登记已分离、本体待复制的标记）：
      // 只标副本（导入/复制产生的书），原书不标、不动。
      const allImages = await db.select().from(schema.images);
      const keyBooks = new Map<string, Set<number | null>>();
      for (const img of allImages) {
        if (!keyBooks.has(img.blobKey)) keyBooks.set(img.blobKey, new Set());
        keyBooks.get(img.blobKey)?.add(img.bookId);
      }
      const sharedByBook = new Map<number, number>();
      for (const img of allImages) {
        if (img.bookId == null) continue;
        if ((keyBooks.get(img.blobKey)?.size ?? 0) > 1) {
          sharedByBook.set(img.bookId, (sharedByBook.get(img.bookId) ?? 0) + 1);
        }
      }
      const books = [];
      for (const row of rows) {
        const mine = all.filter((e) => e.bookId === row.id);
        const chapters = mine.filter((e) => e.kind === "chapter");
        const words = chapters.reduce((sum, c) => {
          const w = parseData(c.data).words;
          return sum + (typeof w === "number" ? w : 0);
        }, 0);
        books.push(
          await toBook(
            ctx,
            row,
            {
              words,
              chapters: chapters.length,
              reviews: mine.filter((e) => e.kind === "review" && e.status === "待拍板").length,
              foreshadows: countOpenForeshadows(mine),
              sharedBodyImages: row.sourcePackageId || row.title.endsWith("（副本）")
                ? (sharedByBook.get(row.id) ?? 0)
                : 0,
            },
            variants,
          ),
        );
      }
      const inspirations = [];
      for (const e of all.filter((x) => x.bookId == null && x.kind === "inspiration").sort((a, b) => b.id - a.id)) {
        inspirations.push(await toEntity(ctx, e, variants));
      }
      return { books, inspirations };
    },
  }),

  createBook: defineAction({
    description: "在书架上新建一本书。",
    request: bookInput,
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const cover = await resolveImageRef(ctx, {
        bookId: null, imageId: args.coverImageId, imageKey: args.coverKey,
        purpose: "cover", ownerKind: "book", ownerId: null,
      });
      const [row] = await db
        .insert(schema.books)
        .values({
          title: args.title,
          genre: args.genre,
          status: args.status,
          platform: args.platform,
          targetWords: args.targetWords,
          pitch: args.pitch,
          coreSetting: args.coreSetting,
          audience: args.audience,
          ending: args.ending,
          endingLocked: args.endingLocked ? 1 : 0,
          coverKey: cover.imageKey,
          coverImageId: cover.imageId,
          archived: args.archived ? 1 : 0,
        })
        .returning();
      if (!row) throw new Error("建书失败，请重试");
      if (cover.imageId) {
        await db.update(schema.images).set({ bookId: row.id, ownerId: row.id }).where(eq(schema.images.id, cover.imageId));
      }
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  updateBook: defineAction({
    description: "更新一本书的基本信息、封面、状态或归档标记。",
    request: bookInput.extend({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const cover = await resolveImageRef(ctx, {
        bookId: args.id, imageId: args.coverImageId, imageKey: args.coverKey,
        purpose: "cover", ownerKind: "book", ownerId: args.id,
      });
      await db
        .update(schema.books)
        .set({
          title: args.title,
          genre: args.genre,
          status: args.status,
          platform: args.platform,
          targetWords: args.targetWords,
          pitch: args.pitch,
          coreSetting: args.coreSetting,
          audience: args.audience,
          ending: args.ending,
          endingLocked: args.endingLocked ? 1 : 0,
          coverKey: cover.imageKey,
          coverImageId: cover.imageId,
          archived: args.archived ? 1 : 0,
          updatedAt: new Date(),
        })
        .where(eq(schema.books.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  duplicateBook: defineAction({
    description: "复制一本书为自包含副本：全部条目 + 图片登记（新编号绑副本）+ 世界地图整套（地图/地点坐标三态/章节/人物位置点/连线/三态变化/快照引用 + 沙盒地图底图构图层与元素/构图图引用）。本体 key 先与原书共享，返回 bodyCopyPlan、snapshotTargets 与 compositionTargets，页面逐张复制本体到副本专属 key 后 rebindImageBodies 换绑；原书数据与登记纹丝不动。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      id: z.number(),
      entities: z.number(),
      images: z.number(),
      maps: z.number(),
      mapFeatures: z.number(),
      chapterPoints: z.number(),
      chapterLinks: z.number(),
      bodyCopyPlan: z.array(z.object({
        imageId: z.string(),
        tier: z.enum(["original", "thumb", "medium"]),
        fromKey: z.string(),
        fromUrl: z.string().nullable(),
        toKey: z.string(),
        mimeType: z.string(),
        alreadyCopied: z.boolean(),
      })),
      snapshotTargets: z.array(z.object({
        mapId: z.number(), index: z.number(), filename: z.string(),
        fromKey: z.string(), fromUrl: z.string().nullable(), toKey: z.string(),
      })),
      compositionTargets: z.array(z.object({
        sandboxId: z.number(), index: z.number(), filename: z.string(),
        fromKey: z.string(), fromUrl: z.string().nullable(), toKey: z.string(),
      })),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [src] = await db.select().from(schema.books).where(eq(schema.books.id, args.id));
      if (!src) throw new Error("这本书不存在");
      const allTitles = await db.select({ title: schema.books.title }).from(schema.books);
      const [copy] = await db
        .insert(schema.books)
        .values({
          title: nextNumberedTitle(allTitles.map((b) => b.title), src.title),
          genre: src.genre,
          status: src.status,
          platform: src.platform,
          targetWords: src.targetWords,
          pitch: src.pitch,
          coreSetting: src.coreSetting,
          audience: src.audience,
          ending: src.ending,
          endingLocked: src.endingLocked,
          coverKey: src.coverKey,
          coverImageId: null,
          bookUuid: crypto.randomUUID(),
          archived: 0,
        })
        .returning();
      if (!copy) throw new Error("复制失败，请重试");
      // 图片登记表随书复制：副本有自己的图片编号绑副本，本体 key 先共享，
      // 页面按 bodyCopyPlan 复制本体到副本专属 key 后换绑，原书登记不动。
      const srcImages = await db.select().from(schema.images).where(eq(schema.images.bookId, args.id));
      const imageIdMap = new Map<string, string>();
      for (const img of srcImages) {
        const newId = newImageId();
        imageIdMap.set(img.id, newId);
        await db.insert(schema.images).values({
          ...img, id: newId, bookId: copy.id,
          filename: `${newId}.${img.filename.split(".").pop() || "webp"}`,
          ownerId: img.ownerKind === "book" ? copy.id : img.ownerId,
          source: "copy",
          createdAt: new Date(), updatedAt: new Date(),
        });
      }
      if (src.coverImageId && imageIdMap.has(src.coverImageId)) {
        await db.update(schema.books).set({ coverImageId: imageIdMap.get(src.coverImageId) }).where(eq(schema.books.id, copy.id));
      }
      const rows = await db.select().from(schema.entities).where(eq(schema.entities.bookId, args.id));
      const idMap = new Map<number, number>();
      for (const r of rows) {
        const data = deepReplaceStrings(parseData(r.data), imageIdMap) as Record<string, unknown>;
        const [ins] = await db
          .insert(schema.entities)
          .values({
            bookId: copy.id,
            kind: r.kind,
            title: r.title,
            category: r.category,
            status: r.status,
            body: r.body,
            tags: r.tags,
            sortOrder: r.sortOrder,
            data: JSON.stringify(data),
            imageKey: r.imageKey,
            imageId: r.imageId ? (imageIdMap.get(r.imageId) ?? null) : null,
          })
          .returning();
        if (ins) idMap.set(r.id, ins.id);
      }
      for (const r of rows) {
        const data = deepReplaceStrings(parseData(r.data), imageIdMap) as Record<string, unknown>;
        let changed = false;
        for (const field of ["fromId", "toId", "characterId", "parentId", "mapId", "locationId", "chapterId"]) {
          const v = data[field];
          if (typeof v === "number" && idMap.has(v)) {
            data[field] = idMap.get(v);
            changed = true;
          }
        }
        const newId = idMap.get(r.id);
        if (changed && newId != null) {
          await db.update(schema.entities).set({ data: JSON.stringify(data) }).where(eq(schema.entities.id, newId));
        }
      }
      for (const img of srcImages) {
        if (img.ownerKind === "entity" && img.ownerId != null && idMap.has(img.ownerId)) {
          const newImgId = imageIdMap.get(img.id);
          if (newImgId) {
            await db.update(schema.images).set({ ownerId: idMap.get(img.ownerId) }).where(eq(schema.images.id, newImgId));
          }
        }
      }
      // 世界地图整套复制：地图/地点/章节/位置点/连线/三态/快照引用。
      const mapsResult = await copyMapsForBook(ctx, args.id, copy.id);
      const { plan } = await planSharedBodyCopy(ctx, copy.id);
      ctx.invalidateQueries();
      return {
        id: copy.id,
        entities: rows.length,
        images: srcImages.length,
        maps: mapsResult.maps,
        mapFeatures: mapsResult.mapFeatures,
        chapterPoints: mapsResult.chapterPoints,
        chapterLinks: mapsResult.chapterLinks,
        bodyCopyPlan: plan,
        snapshotTargets: mapsResult.snapshotTargets,
        compositionTargets: mapsResult.compositionTargets,
      };
    },
  }),

  deleteBook: defineAction({
    description: "删除一本书及其全部数据（条目、图片登记、世界地图、沙盒、地图备份一次清完，不可恢复）。书不存在会明确报错，不静默装成功。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      ok: z.boolean(), title: z.string(),
      entities: z.number(), images: z.number(), maps: z.number(), sandboxes: z.number(),
    }),
    async handler(ctx, args) {
      // 删除失效修复（2026-12-22 Wong 反馈）：旧实现逐张地图/沙盒串行删十几趟，
      // 还漏删 map_backups 与 image_registry_backups 留孤儿行；书不存在也返回 ok
      // 让页面以为删了其实没删。现在先核对存在，再用 inArray + db.batch
      // 一次往返清完全部表，返回真实删除计数。
      const db = ctx.db<typeof schema>();
      const [book] = await db.select().from(schema.books).where(eq(schema.books.id, args.id));
      if (!book) throw new Error("这本书不存在，可能已经删掉了，刷新书架看看");
      const bookMaps = await db.select({ id: schema.maps.id })
        .from(schema.maps).where(eq(schema.maps.bookId, args.id));
      const mapIds = bookMaps.map((m) => m.id);
      const bookSandboxes = await db.select({ id: schema.sandboxMaps.id })
        .from(schema.sandboxMaps).where(eq(schema.sandboxMaps.bookId, args.id));
      const sandboxIds = bookSandboxes.map((sb) => sb.id);
      const entityRows = await db.select({ id: schema.entities.id })
        .from(schema.entities).where(eq(schema.entities.bookId, args.id));
      const imageRows = await db.select({ id: schema.images.id })
        .from(schema.images).where(eq(schema.images.bookId, args.id));
      const statements: BatchItem<"sqlite">[] = [];
      if (mapIds.length > 0) {
        statements.push(
          db.delete(schema.mapFeatures).where(inArray(schema.mapFeatures.mapId, mapIds)),
          db.delete(schema.mapChapters).where(inArray(schema.mapChapters.mapId, mapIds)),
          db.delete(schema.chapterPoints).where(inArray(schema.chapterPoints.mapId, mapIds)),
          db.delete(schema.chapterLinks).where(inArray(schema.chapterLinks.mapId, mapIds)),
          db.delete(schema.featureStateChanges).where(inArray(schema.featureStateChanges.mapId, mapIds)),
          db.delete(schema.mapSnapshot).where(inArray(schema.mapSnapshot.mapId, mapIds)),
        );
      }
      if (sandboxIds.length > 0) {
        statements.push(
          db.delete(schema.sandboxElements).where(inArray(schema.sandboxElements.sandboxId, sandboxIds)),
        );
      }
      statements.push(
        db.delete(schema.maps).where(eq(schema.maps.bookId, args.id)),
        db.delete(schema.sandboxMaps).where(eq(schema.sandboxMaps.bookId, args.id)),
        db.delete(schema.mapMaterialUsage).where(eq(schema.mapMaterialUsage.bookId, args.id)),
        db.delete(schema.mapBackups).where(eq(schema.mapBackups.bookId, args.id)),
        db.delete(schema.imageRegistryBackups).where(eq(schema.imageRegistryBackups.bookId, args.id)),
        db.delete(schema.images).where(eq(schema.images.bookId, args.id)),
        db.delete(schema.entities).where(eq(schema.entities.bookId, args.id)),
        db.delete(schema.books).where(eq(schema.books.id, args.id)),
      );
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();
      return {
        ok: true, title: book.title,
        entities: entityRows.length, images: imageRows.length,
        maps: mapIds.length, sandboxes: sandboxIds.length,
      };
    },
  }),

  getBook: defineAction({
    description: "读取一本书的全部模块数据（设定、人物、法宝图鉴 artifact_atlas、功法图鉴 technique_atlas、植物图鉴 plant_atlas、符箓图鉴 talisman_atlas、丹药图鉴 pill_atlas、传承图鉴 inheritance_atlas、宗门图鉴 sect_atlas、关系、大纲、章节正文、批注、章节版本、阅读进度、伏笔、时间线、素材、审稿、发布）。章节正文在 content 字段。",
    request: z.object({ bookId: z.number().int().positive() }),
    response: z.object({ book: bookShape, entities: z.array(entityShape) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.books).where(eq(schema.books.id, args.bookId));
      if (!row) throw new Error("这本书不存在");
      const rows = await db
        .select()
        .from(schema.entities)
        .where(eq(schema.entities.bookId, args.bookId))
        .orderBy(asc(schema.entities.sortOrder), asc(schema.entities.id));
      const variants = await loadVariants(ctx, [row.coverKey, ...rows.map((r) => r.imageKey)]);
      const entities = [];
      for (const r of rows) entities.push(await toEntity(ctx, r, variants));
      const chapters = rows.filter((e) => e.kind === "chapter");
      const words = chapters.reduce((sum, c) => {
        const w = parseData(c.data).words;
        return sum + (typeof w === "number" ? w : 0);
      }, 0);
      const book = await toBook(
        ctx,
        row,
        {
          words,
          chapters: chapters.length,
          reviews: rows.filter((e) => e.kind === "review" && e.status === "待拍板").length,
          foreshadows: countOpenForeshadows(rows),
        },
        variants,
      );
      return { book, entities };
    },
  }),

  createEntity: defineAction({
    description: "在某个模块里新建一条记录（设定 setting，category 为二级分类：修炼体系/世界尺度与距离/势力与宗门/种族与生灵/法宝与功法/地理与秘境/信息与传闻/其他或自定义分类名，status 为草案/已锁定/人物 character/法宝图鉴 artifact_atlas/功法图鉴 technique_atlas（具体功法，data.grade 按天梯标：黄/玄/地/天/仙/帝阶+下中上品·完整度·能修到的境界，玄苍界上限天阶下品、大界域仙阶中品、真仙界帝阶，界生功法与帝阶同级）/植物图鉴 plant_atlas/符箓图鉴 talisman_atlas/丹药图鉴 pill_atlas/传承图鉴 inheritance_atlas（修炼体系与传承流派，data.grade=完整度，data.holder=掌握势力，data.chapter=势力层级）/宗门图鉴 sect_atlas（data.grade=层级/坐镇境界，data.origin=传承条数，data.holder=辖境，data.chapter=上属势力）/大纲/章节/伏笔/素材/审稿等），bookId 为空表示跨书灵感池。图鉴条目：title=中文名称，category=形制或体系，status=已登场/传闻中/未登场，data={grade品阶,origin来历,holder持有者或修炼者,chapter出现章节,glyph图鉴汉字}，图片用 imageKey。设定/大纲/伏笔/时间线不要用旧 kind，新建 Markdown 文档：kind=markdown_doc，category=设定/大纲/伏笔/时间线，title=文档名，body=含「# 标题」的完整 Markdown 原文，data={module:setting/outline/foreshadow/timeline, category:二级分类（设定）或层级总纲/卷纲/章纲（大纲）}，status=草案/已锁定（设定）等。地图地点不要用本接口，世界地图走地图 API（createFeature/updateFeature/writeChapterState）。写章节正文请优先用 writeChapter；用本接口建章节时正文放 content 字段、章号放 data.no，字数自动统计。",
    request: entityInput,
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const data: Record<string, unknown> = { ...args.data };
      if (args.content !== undefined) data.content = args.content;
      let sortOrder = args.sortOrder;
      if (args.kind === "chapter") {
        const content = typeof data.content === "string" ? data.content : "";
        data.words = countWords(content);
        if (!sortOrder && typeof data.no === "number") sortOrder = data.no;
      }
      const [row] = await db
        .insert(schema.entities)
        .values({
          bookId: args.bookId,
          kind: args.kind,
          title: args.title,
          category: args.category,
          status: args.status,
          body: args.body,
          tags: args.tags,
          sortOrder,
          data: JSON.stringify(data),
          imageKey: args.imageKey,
          imageId: args.imageId,
        })
        .returning();
      if (!row) throw new Error("保存失败，请重试");
      if (args.imageId || args.imageKey) {
        const ref = await resolveImageRef(ctx, {
          bookId: args.bookId, imageId: args.imageId, imageKey: args.imageKey,
          purpose: args.kind, ownerKind: "entity", ownerId: row.id,
        });
        await db.update(schema.entities).set({ imageId: ref.imageId, imageKey: ref.imageKey }).where(eq(schema.entities.id, row.id));
      }
      await touchBook(ctx, args.bookId);
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  updateEntity: defineAction({
    description: "更新一条模块记录；已锁定的设定文档被改动时会自动留版本记录。改设定/大纲/伏笔/时间线就是改 markdown_doc 文档（kind/category/data.module 不变，body 传完整 Markdown 原文，改前先读原值）。改章节正文请优先用 writeChapter；用本接口时正文放 content 字段（不传则保留原正文），改动前正文会自动存为章节版本。",
    request: entityInput.extend({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [prev] = await db.select().from(schema.entities).where(eq(schema.entities.id, args.id));
      if (!prev) throw new Error("这条记录不存在");
      const prevData = parseData(prev.data);
      const data: Record<string, unknown> = { ...args.data };
      if (args.content !== undefined) data.content = args.content;
      // Locked settings keep a version history so contradictions are traceable.
      if ((prev.kind === "setting" || (prev.kind === "markdown_doc" && prevData.module === "setting")) && prev.status === "已锁定" && (prev.body !== args.body || prev.title !== args.title)) {
        const history = Array.isArray(prevData.history) ? prevData.history : [];
        history.push({ at: new Date().toISOString(), title: prev.title, body: prev.body });
        data.history = history.slice(-20);
      }
      let sortOrder = args.sortOrder;
      if (prev.kind === "chapter") {
        // Never wipe manuscript text on a partial update.
        if (data.content === undefined && prevData.content !== undefined) data.content = prevData.content;
        if (data.summary === undefined && prevData.summary !== undefined) data.summary = prevData.summary;
        if (data.no === undefined && prevData.no !== undefined) data.no = prevData.no;
        const prevContent = chapterContentOf(prev);
        const nextContent = typeof data.content === "string" ? data.content : "";
        if (prevContent && prevContent !== nextContent) {
          await snapshotChapterVersion(
            ctx,
            {
              id: prev.id,
              bookId: prev.bookId,
              title: prev.title,
              content: prevContent,
              no: typeof prevData.no === "number" ? prevData.no : 0,
            },
            "修改前版本",
          );
        }
        data.words = countWords(nextContent);
        if (!sortOrder && typeof data.no === "number") sortOrder = data.no;
      }
      const ref = await resolveImageRef(ctx, {
        bookId: args.bookId, imageId: args.imageId, imageKey: args.imageKey,
        purpose: args.kind, ownerKind: "entity", ownerId: args.id,
      });
      await db
        .update(schema.entities)
        .set({
          bookId: args.bookId,
          kind: args.kind,
          title: args.title,
          category: args.category,
          status: args.status,
          body: args.body,
          tags: args.tags,
          sortOrder,
          data: JSON.stringify(data),
          imageKey: ref.imageKey,
          imageId: ref.imageId,
          updatedAt: new Date(),
        })
        .where(eq(schema.entities.id, args.id));
      await touchBook(ctx, args.bookId);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteEntity: defineAction({
    description: "删除一条模块记录。删章节会连带删它的批注与版本，并把后续章节号自动前移补齐。记录不存在会明确报错。批量删用 bulkDeleteEntities。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean(), kind: z.string(), title: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [prev] = await db.select().from(schema.entities).where(eq(schema.entities.id, args.id));
      if (!prev) throw new Error("这条记录不存在，可能已经删掉了，刷新页面看看");
      const statements: BatchItem<"sqlite">[] = [
        db.delete(schema.entities).where(eq(schema.entities.id, args.id)),
      ];
      if (prev.kind === "chapter" && prev.bookId != null) {
        const siblings = await db.select().from(schema.entities)
          .where(eq(schema.entities.bookId, prev.bookId));
        const cascadeIds = siblings
          .filter((sib) => (sib.kind === "annotation" || sib.kind === "chapter_version")
            && parseData(sib.data).chapterId === prev.id)
          .map((sib) => sib.id);
        if (cascadeIds.length > 0) {
          statements.push(db.delete(schema.entities).where(inArray(schema.entities.id, cascadeIds)));
        }
      }
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      if (prev.kind === "chapter" && prev.bookId != null) {
        const remaining = await listChapters(ctx, prev.bookId);
        await renumberChapters(ctx, prev.bookId, remaining.map((c) => c.id));
      }
      await touchBook(ctx, prev.bookId);
      ctx.invalidateQueries();
      return { ok: true, kind: prev.kind, title: prev.title };
    },
  }),

  writeChapter: defineAction({
    description:
      "写入或修改一章正文（Muse 写书用这个）：传 bookId+title+content 新建一章（no 不传则接在最后一章后，传了则插入该章号位置、后续章节自动后移）；传 id 则改已有章节。字数自动统计，改动前正文默认自动存为章节版本可恢复。status：草稿/待审/已通过/已发布；summary 是 200 字摘要；reviewNote 是审稿意见。",
    request: z.object({
      bookId: z.number().int().positive(),
      id: z.number().int().positive().nullable().default(null),
      no: z.number().int().min(1).max(100_000).nullable().default(null),
      title: z.string().max(300).default(""),
      content: z.string().max(200_000).default(""),
      summary: z.string().max(2000).nullable().default(null),
      status: z.string().max(30).nullable().default(null),
      reviewNote: z.string().max(20_000).nullable().default(null),
      snapshotPrevious: z.boolean().default(true),
      checkpoint: z.boolean().default(false),
      checkpointNote: z.string().max(120).default("手动存档"),
    }),
    response: z.object({ id: z.number(), no: z.number(), words: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [book] = await db.select().from(schema.books).where(eq(schema.books.id, args.bookId));
      if (!book) throw new Error("这本书不存在");
      const words = countWords(args.content);
      const chapters = await listChapters(ctx, args.bookId);

      if (args.id != null) {
        const prev = chapters.find((c) => c.id === args.id);
        if (!prev) throw new Error("这一章不存在");
        const prevData = parseData(prev.data);
        const prevNo = typeof prevData.no === "number" ? prevData.no : chapters.indexOf(prev) + 1;
        const prevContent = chapterContentOf(prev);
        if (args.snapshotPrevious && prevContent && prevContent !== args.content) {
          await snapshotChapterVersion(
            ctx,
            { id: prev.id, bookId: args.bookId, title: prev.title, content: prevContent, no: prevNo },
            "修改前版本",
          );
        }
        const data: Record<string, unknown> = {
          ...prevData,
          content: args.content,
          words,
          summary: args.summary ?? (typeof prevData.summary === "string" ? prevData.summary : ""),
          no: prevNo,
        };
        await db
          .update(schema.entities)
          .set({
            title: args.title,
            status: args.status ?? prev.status,
            body: args.reviewNote ?? prev.body,
            sortOrder: prevNo,
            data: JSON.stringify(data),
            updatedAt: new Date(),
          })
          .where(eq(schema.entities.id, prev.id));
        if (args.checkpoint) {
          await snapshotChapterVersion(
            ctx,
            { id: prev.id, bookId: args.bookId, title: args.title, content: args.content, no: prevNo },
            args.checkpointNote,
          );
        }
        // Moving a chapter to a new number reorders the whole book.
        let finalNo = prevNo;
        if (args.no != null && args.no !== prevNo) {
          const ids = chapters.map((c) => c.id).filter((id) => id !== prev.id);
          const at = Math.max(0, Math.min(ids.length, args.no - 1));
          ids.splice(at, 0, prev.id);
          await renumberChapters(ctx, args.bookId, ids);
          finalNo = at + 1;
        }
        await touchBook(ctx, args.bookId);
        ctx.invalidateQueries();
        return { id: prev.id, no: finalNo, words };
      }

      const insertAt = args.no == null ? chapters.length : Math.max(0, Math.min(chapters.length, args.no - 1));
      const [row] = await db
        .insert(schema.entities)
        .values({
          bookId: args.bookId,
          kind: "chapter",
          title: args.title,
          status: args.status ?? "草稿",
          body: args.reviewNote ?? "",
          sortOrder: insertAt + 1,
          data: JSON.stringify({
            no: insertAt + 1,
            content: args.content,
            summary: args.summary ?? "",
            words,
          }),
        })
        .returning();
      if (!row) throw new Error("建章节失败，请重试");
      const ids = chapters.map((c) => c.id);
      ids.splice(insertAt, 0, row.id);
      await renumberChapters(ctx, args.bookId, ids);
      if (args.checkpoint) {
        await snapshotChapterVersion(
          ctx,
          { id: row.id, bookId: args.bookId, title: args.title, content: args.content, no: insertAt + 1 },
          args.checkpointNote,
        );
      }
      await touchBook(ctx, args.bookId);
      ctx.invalidateQueries();
      return { id: row.id, no: insertAt + 1, words };
    },
  }),

  reorderChapters: defineAction({
    description: "按给定的章节 id 顺序重排全书章节，章号自动重编为 1..N。",
    request: z.object({
      bookId: z.number().int().positive(),
      orderedIds: z.array(z.number().int().positive()).max(10_000),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await renumberChapters(ctx, args.bookId, args.orderedIds);
      await touchBook(ctx, args.bookId);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  exportManuscript: defineAction({
    description: "导出整本正文（只有章节标题+正文，不含设定素材），txt 或 markdown，用于完稿后发番茄等平台。onlyApproved=true 时只导出已通过/已发布的章节。",
    request: z.object({
      bookId: z.number().int().positive(),
      format: z.enum(["txt", "markdown"]).default("txt"),
      onlyApproved: z.boolean().default(false),
    }),
    response: z.object({ filename: z.string(), text: z.string(), chapterCount: z.number(), words: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [book] = await db.select().from(schema.books).where(eq(schema.books.id, args.bookId));
      if (!book) throw new Error("这本书不存在");
      const chapters = (await listChapters(ctx, args.bookId)).filter((c) => {
        if (!chapterContentOf(c).trim()) return false;
        if (args.onlyApproved && c.status !== "已通过" && c.status !== "已发布") return false;
        return true;
      });
      const parts: string[] = [];
      let words = 0;
      if (args.format === "markdown") parts.push(`# 《${book.title}》`, "");
      else parts.push(`《${book.title}》`, "");
      chapters.forEach((c, i) => {
        const data = parseData(c.data);
        const no = typeof data.no === "number" ? data.no : i + 1;
        const heading = chapterHeading(no, c.title);
        const paras = splitParagraphs(chapterContentOf(c));
        words += countWords(chapterContentOf(c));
        if (args.format === "markdown") {
          parts.push(`## ${heading}`, "", paras.join("\n\n"), "");
        } else {
          parts.push(heading, "", paras.map((p) => `　　${p}`).join("\n\n"), "");
        }
      });
      return {
        filename: `${book.title}-正文.${args.format === "markdown" ? "md" : "txt"}`,
        text: parts.join("\n"),
        chapterCount: chapters.length,
        words,
      };
    },
  }),

  saveReadingProgress: defineAction({
    description: "保存一本书的阅读进度（读到哪一章、章内位置），下次打开阅读模式自动续读。",
    request: z.object({
      bookId: z.number().int().positive(),
      chapterId: z.number().int().positive(),
      chapterNo: z.number().int().min(0).max(100_000).default(0),
      ratio: z.number().min(0).max(1).default(0),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.entities).where(eq(schema.entities.bookId, args.bookId));
      const prev = rows.find((r) => r.kind === "progress");
      const data = JSON.stringify({
        chapterId: args.chapterId,
        chapterNo: args.chapterNo,
        ratio: args.ratio,
      });
      if (prev) {
        await db
          .update(schema.entities)
          .set({ data, updatedAt: new Date() })
          .where(eq(schema.entities.id, prev.id));
      } else {
        await db.insert(schema.entities).values({
          bookId: args.bookId,
          kind: "progress",
          title: "阅读进度",
          data,
        });
      }
      return { ok: true };
    },
  }),

  bulkCreateCharacters: defineAction({
    description: "批量新建人物：每行一个名字，可统一指定分层与势力。",
    request: z.object({
      bookId: z.number().int().positive(),
      names: z.array(z.string().trim().min(1).max(80)).min(1).max(200),
      tier: z.string().max(30).default("次要"),
      faction: z.string().max(80).default(""),
    }),
    response: z.object({ count: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const existingChars = await db
        .select({ sortOrder: schema.entities.sortOrder })
        .from(schema.entities)
        .where(eq(schema.entities.bookId, args.bookId));
      const baseOrder = Math.max(9000, ...existingChars.map((r) => r.sortOrder || 0));
      let count = 0;
      for (const name of args.names) {
        await db.insert(schema.entities).values({
          bookId: args.bookId,
          kind: "character",
          title: name,
          category: args.faction,
          status: args.tier,
          sortOrder: baseOrder + count + 1,
          data: JSON.stringify({ x: 110 + (count % 4) * 165, y: 120 + Math.floor(count / 4) * 170 }),
        });
        count += 1;
      }
      await touchBook(ctx, args.bookId);
      ctx.invalidateQueries();
      return { count };
    },
  }),

  moveInspiration: defineAction({
    description: "把灵感池里的一条点子挪进某本书的素材库。",
    request: z.object({ id: z.number().int().positive(), bookId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.entities)
        .set({ bookId: args.bookId, kind: "material", category: "灵感片段", updatedAt: new Date() })
        .where(eq(schema.entities.id, args.id));
      await touchBook(ctx, args.bookId);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  uploadImage: defineAction({
    description: "旧散落上传路径（已停用）：新相片一律先按分类压缩（封面/地图宽800 WebP q80，人物/图鉴/素材宽320 WebP q72）再走 uploadBookImage 登记绑定到书，不要用本接口存未压缩原图。",
    request: z.object({
      dataBase64: z.string().min(1).max(14_000_000),
      mimeType: z.string().max(60),
      bookId: z.number().int().positive().nullable().default(null),
      purpose: z.string().max(60).default("upload"),
    }),
    response: z.object({ key: z.string(), url: z.string(), imageId: z.string() }),
    async handler(ctx, args) {
      if (!args.mimeType.startsWith("image/")) throw new Error("只能上传图片文件");
      const bytes = Buffer.from(args.dataBase64, "base64");
      if (bytes.length === 0) throw new Error("图片读取失败，请换一张试试");
      if (bytes.length > 10 * 1024 * 1024) throw new Error("图片太大了，请压缩到 10MB 以内");
      const ext = args.mimeType.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "png";
      const key = `uploads/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${ext}`;
      await ctx.blobs.put(key, bytes, { contentType: args.mimeType });
      const url = await ctx.blobs.getUrl(key);
      const row = await registerBlobImage(ctx, {
        bookId: args.bookId, blobKey: key, purpose: args.purpose,
        ownerKind: "", ownerId: null, source: "upload",
      });
      return { key, url, imageId: row.id };
    },
  }),

  generateImage: defineAction({
    description: "按文字描述生成一张图片（临时原图，封面/人物图/图鉴图）：生成后必须按分类压缩（封面/地图宽800 WebP q80，人物/图鉴宽320 WebP q72）走 uploadBookImage 登记保留档，再 discardTempImage 删除临时原图；不要把生成原图直接挂到记录上。",
    request: z.object({
      prompt: z.string().trim().min(1, "先写一句想要的画面").max(2000),
      orientation: z.enum(["square", "landscape", "portrait"]).default("portrait"),
      bookId: z.number().int().positive().nullable().default(null),
      purpose: z.string().max(60).default("generated"),
    }),
    response: z.object({ key: z.string(), url: z.string(), imageId: z.string() }),
    async handler(ctx, args) {
      const media = await ctx.tool.generate_media(args.prompt, { orientation: args.orientation });
      const row = await registerBlobImage(ctx, {
        bookId: args.bookId, blobKey: media.blobKey, purpose: args.purpose,
        ownerKind: "", ownerId: null, source: "generated",
      });
      return { key: media.blobKey, url: media.url, imageId: row.id };
    },
  }),
  registerImageVariants: defineAction({
    description:
      "旧三档派生登记（已停用）：新管线只保留单档（封面/地图800、人物/图鉴/素材320），上传走 uploadBookImage，存量清理走 pruneImageTiers，不要再派生 thumb/medium 双档。",
    request: z.object({
      originalKey: z.string().min(1).max(300),
      width: z.number().int().min(0).max(100_000).default(0),
      height: z.number().int().min(0).max(100_000).default(0),
      originalBytes: z.number().int().min(0).max(100_000_000).default(0),
      thumb: z.object({
        dataBase64: z.string().min(1).max(600_000),
        mimeType: z.string().max(60),
      }),
      medium: z.object({
        dataBase64: z.string().min(1).max(3_000_000),
        mimeType: z.string().max(60),
      }),
      blurData: z.string().max(8_000).default(""),
    }),
    response: z.object({
      thumbUrl: z.string(),
      mediumUrl: z.string(),
      thumbBytes: z.number(),
      mediumBytes: z.number(),
    }),
    async handler(ctx, args) {
      for (const [tier, v] of [["thumb", args.thumb], ["medium", args.medium]] as const) {
        if (!["image/webp", "image/jpeg", "image/png"].includes(v.mimeType)) {
          throw new Error(`${tier} 派生图格式不支持：${v.mimeType}`);
        }
      }
      const thumbBytes = Buffer.from(args.thumb.dataBase64, "base64");
      const mediumBytes = Buffer.from(args.medium.dataBase64, "base64");
      if (!thumbBytes.length || !mediumBytes.length) throw new Error("派生图数据为空");
      if (thumbBytes.length > 400 * 1024) throw new Error("缩略图太大了，请压到 400KB 以内");
      if (mediumBytes.length > 2 * 1024 * 1024) throw new Error("中图太大了，请压到 2MB 以内");
      const thumbKey = variantKey(args.originalKey, "thumb", args.thumb.mimeType);
      const mediumKey = variantKey(args.originalKey, "medium", args.medium.mimeType);
      await ctx.blobs.put(thumbKey, thumbBytes, { contentType: args.thumb.mimeType });
      await ctx.blobs.put(mediumKey, mediumBytes, { contentType: args.medium.mimeType });
      let originalBytes = args.originalBytes;
      if (!originalBytes) {
        try {
          originalBytes = (await ctx.blobs.head(args.originalKey))?.sizeBytes ?? 0;
        } catch {
          originalBytes = 0;
        }
      }
      const now = new Date();
      const values = {
        originalKey: args.originalKey,
        thumbKey,
        mediumKey,
        width: args.width,
        height: args.height,
        originalBytes,
        thumbBytes: thumbBytes.length,
        mediumBytes: mediumBytes.length,
        blurData: args.blurData.startsWith("data:image/") ? args.blurData : "",
        updatedAt: now,
      };
      await ctx
        .db<typeof schema>()
        .insert(schema.imageVariants)
        .values({ ...values, createdAt: now })
        .onConflictDoUpdate({ target: schema.imageVariants.originalKey, set: values });
      await syncImageVariantsToRegistry(ctx, args.originalKey, {
        thumbKey, mediumKey, width: args.width, height: args.height,
        originalBytes, thumbBytes: thumbBytes.length, mediumBytes: mediumBytes.length,
        blurData: values.blurData,
      });
      return {
        thumbUrl: (await blobUrl(ctx, thumbKey)) ?? "",
        mediumUrl: (await blobUrl(ctx, mediumKey)) ?? "",
        thumbBytes: thumbBytes.length,
        mediumBytes: mediumBytes.length,
      };
    },
  }),

  getImagePipeline: defineAction({
    description:
      "旧三档管线状态（兼容保留）：被引用相片数量与原图/thumb/medium 字节。保留档清理进度请查 getImagePrunePlan。",
    request: z.object({}),
    response: z.object({
      referenced: z.number(),
      optimized: z.number(),
      missing: z.array(z.object({ key: z.string(), url: z.string(), bytes: z.number() })),
      originalBytes: z.number(),
      thumbBytes: z.number(),
      mediumBytes: z.number(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [bookRows, entityRows, variantRows] = await Promise.all([
        db.select().from(schema.books),
        db.select().from(schema.entities),
        db.select().from(schema.imageVariants),
      ]);
      const referenced = new Set<string>();
      for (const b of bookRows) if (b.coverKey) referenced.add(b.coverKey);
      for (const e of entityRows) if (e.imageKey) referenced.add(e.imageKey);
      const byKey = new Map(variantRows.map((v) => [v.originalKey, v]));
      let originalBytes = 0;
      let thumbBytes = 0;
      let mediumBytes = 0;
      let optimized = 0;
      const missing: { key: string; url: string; bytes: number }[] = [];
      for (const key of referenced) {
        const v = byKey.get(key);
        if (v) {
          optimized += 1;
          originalBytes += v.originalBytes;
          thumbBytes += v.thumbBytes;
          mediumBytes += v.mediumBytes;
        } else {
          let bytes = 0;
          try {
            bytes = (await ctx.blobs.head(key))?.sizeBytes ?? 0;
          } catch {
            bytes = 0;
          }
          originalBytes += bytes;
          const url = await blobUrl(ctx, key);
          if (url) missing.push({ key, url, bytes });
        }
      }
      return { referenced: referenced.size, optimized, missing, originalBytes, thumbBytes, mediumBytes };
    },
  }),


  searchAtlas: defineAction({
    description:
      "图鉴快速搜索 API（省 token）：按书 bookId、图鉴种类 kind（artifact_atlas 法宝/technique_atlas 功法/plant_atlas 植物/talisman_atlas 符箓/pill_atlas 丹药/inheritance_atlas 传承/sect_atlas 宗门，另可传 character 查人物；不传 kind 查全部七个图鉴）、关键词 keyword（匹配名字/分类/品阶/简介）、品阶 grade（子串匹配，如 天阶下品/黄阶/低阶/二品/残缺；功法天梯黄玄地天仙帝每阶下中上品）、分类 category、归档状态 archived（active 默认只查未归档 / archived 只查归档 / all 全部）查询。只返回名字+简短简介+品阶+分类+分组+是否有图，不返回图片内容与全文。查图鉴/人物先用这个，不要拉 getBook 全量。",
    request: z.object({
      bookId: z.number().int().positive().optional(),
      kind: z.enum([...ATLAS_KINDS, "character"]).optional(),
      keyword: z.string().trim().max(100).default(""),
      grade: z.string().trim().max(60).default(""),
      category: z.string().trim().max(60).default(""),
      archived: z.enum(["active", "archived", "all"]).default("active"),
      limit: z.number().int().min(1).max(200).default(50),
    }),
    response: z.object({
      total: z.number(),
      items: z.array(z.object({
        id: z.number(),
        bookId: z.number().nullable(),
        kind: z.string(),
        title: z.string(),
        category: z.string(),
        group: z.string(),
        grade: z.string(),
        status: z.string(),
        archived: z.boolean(),
        hasImage: z.boolean(),
        summary: z.string(),
      })),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const kinds = args.kind ? [args.kind] : [...ATLAS_KINDS];
      const rows = await db
        .select()
        .from(schema.entities)
        .where(inArray(schema.entities.kind, kinds))
        .orderBy(asc(schema.entities.sortOrder), asc(schema.entities.id));
      const kw = args.keyword;
      const matched = rows.filter((r) => {
        if (args.bookId != null && r.bookId !== args.bookId) return false;
        const data = parseData(r.data);
        const archived = data.archived === true;
        if (args.archived === "active" && archived) return false;
        if (args.archived === "archived" && !archived) return false;
        const grade = r.kind === "character" ? dataStr(data, "state") || r.status : dataStr(data, "grade");
        if (args.grade && !grade.includes(args.grade)) return false;
        if (args.category && r.category !== args.category) return false;
        if (kw) {
          const hay = [r.title, r.category, r.status, grade, dataStr(data, "group"), dataStr(data, "holder"), r.body].join(" ");
          if (!hay.includes(kw)) return false;
        }
        return true;
      });
      return {
        total: matched.length,
        items: matched.slice(0, args.limit).map((r) => {
          const data = parseData(r.data);
          return {
            id: r.id,
            bookId: r.bookId,
            kind: r.kind,
            title: r.title,
            category: r.category,
            group: dataStr(data, "group") || r.category,
            grade: r.kind === "character" ? dataStr(data, "state") || r.status : dataStr(data, "grade"),
            status: r.status,
            archived: data.archived === true,
            hasImage: !!r.imageKey,
            summary: r.body.replace(/\s+/g, " ").trim().slice(0, 120),
          };
        }),
      };
    },
  }),

  setArchived: defineAction({
    description:
      "归档/取消归档一条记录（图鉴条目或人物）：archived=true 归档（只是隐藏不删除，页面默认不显示、searchAtlas 默认不查），false 取消归档恢复显示。",
    request: z.object({
      id: z.number().int().positive(),
      archived: z.boolean(),
    }),
    response: z.object({ id: z.number(), archived: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.entities).where(eq(schema.entities.id, args.id));
      if (!row) throw new Error("这条记录不存在");
      const data = { ...parseData(row.data), archived: args.archived };
      await db
        .update(schema.entities)
        .set({ data: JSON.stringify(data), updatedAt: new Date() })
        .where(eq(schema.entities.id, args.id));
      await touchBook(ctx, row.bookId);
      ctx.invalidateQueries();
      return { id: args.id, archived: args.archived };
    },
  }),

  apiCatalog: defineAction({
    description:
      "API 目录：列出本空间全部 API（action）及各自控制什么、能快速查询什么、参数与返回。找接口先查这个，不要翻源码。",
    request: z.object({}),
    response: z.object({
      apis: z.array(z.object({
        name: z.string(),
        group: z.string(),
        purpose: z.string(),
        params: z.string(),
        returns: z.string(),
      })),
    }),
    async handler() {
      return { apis: API_CATALOG };
    },
  }),

  completeAtlasData: defineAction({
    description:
      "图鉴数据补齐维护（幂等，可重复调用）：①法宝图鉴里误放的灵芝（赤髓芝/水灵芝）移到植物图鉴（保留图片与内容，同名条目合并图片后删重复）；早期条目 category 写成图鉴名的按标题前缀归回形制类别；②法宝图鉴补传讯法宝三条（低阶镇小镇传讯堂/中阶镇小宗门/高阶镇大宗门广覆盖，同属分组「传讯法宝」，已存在不重复建）；③图鉴条目缺品阶的按种类补低阶品阶标注；④宗门/传承/丹药/符箓等图鉴缺图条目批量生成图片（传讯法宝优先，maxImages 控制本次最多生成张数，已有图跳过；新图下次打开页面时自动派生 thumb/medium 小图走三级压缩管线）。",
    request: z.object({
      bookId: z.number().int().positive(),
      maxImages: z.number().int().min(0).max(120).default(80),
    }),
    response: z.object({
      movedWaterLingzhi: z.number(),
      communicationAdded: z.number(),
      gradesFilled: z.number(),
      imagesGenerated: z.number(),
      imagesFailed: z.number(),
      imagesRemaining: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [book] = await db.select().from(schema.books).where(eq(schema.books.id, args.bookId));
      if (!book) throw new Error("这本书不存在");
      const rows = await db.select().from(schema.entities).where(eq(schema.entities.bookId, args.bookId));

      // ① 灵芝类误放法宝图鉴 → 植物图鉴（保留图片与内容）。
      // 数据里实际是「赤髓芝」（用户口述水灵芝）：植物图鉴已有同名条目时，
      // 把法宝条目的图片并入植物条目后删掉法宝重复条目；无同名则整条迁移。
      let movedWaterLingzhi = 0;
      for (const r of rows) {
        if (r.kind !== "artifact_atlas" || !(r.title.includes("水灵芝") || r.title === "赤髓芝")) continue;
        const plantTwin = rows.find((x) => x.kind === "plant_atlas" && x.title === r.title);
        if (plantTwin) {
          if (!plantTwin.imageKey && r.imageKey) {
            await db
              .update(schema.entities)
              .set({ imageKey: r.imageKey, updatedAt: new Date() })
              .where(eq(schema.entities.id, plantTwin.id));
            plantTwin.imageKey = r.imageKey;
          }
          await db.delete(schema.entities).where(eq(schema.entities.id, r.id));
          r.kind = "__deleted__";
        } else {
          const data = parseData(r.data);
          await db
            .update(schema.entities)
            .set({
              kind: "plant_atlas",
              category: "水生灵植",
              data: JSON.stringify({ ...data, glyph: dataStr(data, "glyph") || "芝", group: "" }),
              updatedAt: new Date(),
            })
            .where(eq(schema.entities.id, r.id));
          r.kind = "plant_atlas";
          r.category = "水生灵植";
        }
        movedWaterLingzhi += 1;
      }

      // ①b 早期条目 category 写成了图鉴名（如「法宝图鉴」）：按标题前缀
      // （剑·/刀·/扇·…）归回形制类别，合并分组才有意义。
      const FORM_CATEGORIES = ["剑", "刀", "枪", "棍", "弓", "鼎", "塔", "丹炉", "扇", "琴", "飞行法器", "传讯法宝", "玉简", "阵法", "印记", "灵药", "信物"];
      for (const r of rows) {
        if (!(ATLAS_KINDS as readonly string[]).includes(r.kind)) continue;
        if (!r.category.endsWith("图鉴")) continue;
        const prefix = r.title.split(/[·・]/)[0]?.trim() ?? "";
        const category = FORM_CATEGORIES.includes(prefix) ? prefix : "其他";
        await db
          .update(schema.entities)
          .set({ category, updatedAt: new Date() })
          .where(eq(schema.entities.id, r.id));
        r.category = category;
      }

      // ② 传讯法宝三条（同属分组「传讯法宝」，扇形合并展示）
      let communicationAdded = 0;
      const maxSort = rows.filter((r) => r.kind === "artifact_atlas").reduce((m, r) => Math.max(m, r.sortOrder), 0);
      for (const [i, seed] of COMMUNICATION_ARTIFACTS.entries()) {
        if (rows.some((r) => r.kind === "artifact_atlas" && r.title === seed.title)) continue;
        const [inserted] = await db
          .insert(schema.entities)
          .values({
            bookId: args.bookId,
            kind: "artifact_atlas",
            title: seed.title,
            category: "传讯法宝",
            status: seed.status,
            body: seed.body,
            tags: "传讯堂 传讯",
            sortOrder: maxSort + i + 1,
            data: JSON.stringify({
              grade: seed.grade, origin: seed.origin, holder: seed.holder,
              chapter: seed.chapter, glyph: "讯", group: "传讯法宝",
            }),
          })
          .returning();
        if (inserted) rows.push(inserted);
        communicationAdded += 1;
      }

      // ③ 缺品阶的图鉴条目补低阶品阶标注（只填空，不覆盖已有）
      let gradesFilled = 0;
      for (const r of rows) {
        if (!(ATLAS_KINDS as readonly string[]).includes(r.kind)) continue;
        const data = parseData(r.data);
        if (dataStr(data, "grade").trim()) continue;
        const grade = defaultGradeFor(r);
        await db
          .update(schema.entities)
          .set({ data: JSON.stringify({ ...data, grade }), updatedAt: new Date() })
          .where(eq(schema.entities.id, r.id));
        r.data = JSON.stringify({ ...data, grade });
        gradesFilled += 1;
      }

      // ④ 缺图补图：传讯法宝优先，其次宗门/传承/丹药/符箓，再其余图鉴
      const kindPriority: Record<string, number> = {
        sect_atlas: 1, inheritance_atlas: 2, pill_atlas: 3, talisman_atlas: 4,
        artifact_atlas: 5, technique_atlas: 6, plant_atlas: 7,
      };
      const candidates = rows
        .filter(
          (r) =>
            (ATLAS_KINDS as readonly string[]).includes(r.kind) &&
            !r.imageKey &&
            !isArchivedRow(r) &&
            !CLIENT_DEFAULT_IMAGE_TITLES.has(r.title),
        )
        .sort((a, b) => {
          const pa = a.category === "传讯法宝" ? 0 : (kindPriority[a.kind] ?? 9);
          const pb = b.category === "传讯法宝" ? 0 : (kindPriority[b.kind] ?? 9);
          return pa - pb || a.sortOrder - b.sortOrder || a.id - b.id;
        });
      let imagesGenerated = 0;
      let imagesFailed = 0;
      // 4 张并发一批生成，几十张缺图也能在提交后动作时限内补完；
      // 每张生成完立刻落库，中途超时已生成的也不丢。
      const queue = candidates.slice(0, args.maxImages);
      for (let i = 0; i < queue.length; i += 4) {
        const batch = queue.slice(i, i + 4);
        const results = await Promise.allSettled(
          batch.map(async (r) => {
            const media = await ctx.tool.generate_media(atlasImagePrompt(r), { orientation: "portrait" });
            await db
              .update(schema.entities)
              .set({ imageKey: media.blobKey, imageId: (await registerBlobImage(ctx, { bookId: args.bookId, blobKey: media.blobKey, purpose: r.kind, ownerKind: "entity", ownerId: r.id, source: "generated" })).id, updatedAt: new Date() })
              .where(eq(schema.entities.id, r.id));
            r.imageKey = media.blobKey;
          }),
        );
        for (const res of results) {
          if (res.status === "fulfilled") imagesGenerated += 1;
          else imagesFailed += 1;
        }
      }
      const imagesRemaining = candidates.length - imagesGenerated;
      await touchBook(ctx, args.bookId);
      ctx.invalidateQueries();
      return { movedWaterLingzhi, communicationAdded, gradesFilled, imagesGenerated, imagesFailed, imagesRemaining };
    },
  }),

  regenerateAtlasImages: defineAction({
    description: "图鉴图片整体重生（鲜亮版）：逐条重新生成七图鉴图片，不复用旧图——色彩鲜亮、每条外观独一无二，传讯法宝为卷轴形态、凡铁剑为普通铁剑；同时清除图鉴条目的登场状态标记。已重生的条目标记 data.imgStyle=bright2 跳过，可分批多次调用直至 remaining=0。",
    request: z.object({
      bookId: z.number().int().positive(),
      kind: z.enum(ATLAS_KINDS).optional(),
      maxImages: z.number().int().min(1).max(200).default(8),
    }),
    response: z.object({
      generated: z.number(), failed: z.number(), remaining: z.number(), statusesCleared: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.entities)
        .where(eq(schema.entities.bookId, args.bookId))
        .orderBy(asc(schema.entities.id));
      const atlasRows = rows.filter((r) => (ATLAS_KINDS as readonly string[]).includes(r.kind));
      // 书即将重写：清除全部图鉴条目的登场状态标记（已登场/传闻中/未登场等）
      let statusesCleared = 0;
      for (const r of atlasRows) {
        if (r.status) {
          await db.update(schema.entities).set({ status: "" }).where(eq(schema.entities.id, r.id));
          r.status = "";
          statusesCleared += 1;
        }
      }
      const candidates = atlasRows.filter(
        (r) => (!args.kind || r.kind === args.kind) && dataStr(parseData(r.data), "imgStyle") !== "bright2",
      );
      const queue = candidates.slice(0, args.maxImages);
      let generated = 0;
      let failed = 0;
      for (let i = 0; i < queue.length; i += 4) {
        const batch = queue.slice(i, i + 4);
        const results = await Promise.allSettled(
          batch.map(async (r) => {
            const media = await ctx.tool.generate_media(atlasImagePrompt(r), { orientation: "portrait" });
            const data = { ...parseData(r.data), imgStyle: "bright2" };
            await db
              .update(schema.entities)
              .set({ imageKey: media.blobKey, imageId: (await registerBlobImage(ctx, { bookId: args.bookId, blobKey: media.blobKey, purpose: r.kind, ownerKind: "entity", ownerId: r.id, source: "generated" })).id, data: JSON.stringify(data), updatedAt: new Date() })
              .where(eq(schema.entities.id, r.id));
          }),
        );
        for (const res of results) {
          if (res.status === "fulfilled") generated += 1;
          else failed += 1;
        }
      }
      await touchBook(ctx, args.bookId);
      ctx.invalidateQueries();
      return { generated, failed, remaining: candidates.length - generated, statusesCleared };
    },
  }),


  resetCharactersForRewrite: defineAction({
    description:
      "重写前人物清理（《金丹遗府》）：清除全部人物死亡标记——status 改回分层（主角/重要配角/次要/龙套，供筛选排序），境界/身份写入 data.state（已死亡改为炼气/筑基/凡人等中性状态）；小传与人物字段删旧结局、灭门死亡、不复活、旧章节进度类结论，保留性格/欲望/关系；主角沈临渊重置为12岁胎穿少年开局（去掉被奴役旧状态与所在地）；按重要程度写入 sortOrder 持久排序：主角最前，家人与核心配角其次，各势力重要人物再次，无名路人最后。搜索/筛选/归档不受影响。",
    request: z.object({ bookId: z.number().int().positive() }),
    response: z.object({
      total: z.number(),
      deathCleared: z.number(),
      bodiesCleaned: z.number(),
      order: z.array(z.object({
        title: z.string(), tier: z.string(), state: z.string(), sortOrder: z.number(),
      })),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = (await db
        .select()
        .from(schema.entities)
        .where(eq(schema.entities.bookId, args.bookId))
        .orderBy(asc(schema.entities.id))).filter((r) => r.kind === "character");

      // 重要程度：主角 → 家人 → 核心配角 → 各势力重要人物 → 路人小人物
      const IMPORTANCE = [
        "沈临渊",
        "沈守拙", "柳青蘋", "沈临山", "沈小满", "沈鹤年", "沈七叔", "沈临风", "沈阿萝",
        "晏清漪", "陆九章", "顾长庚", "苏晚照", "晏伯庸", "晏行舟",
        "乌先生", "灰衣管事", "钱四海", "药婆婆", "贺三",
        "汐月", "巫九", "岩生", "风铃儿", "小禾", "阿石", "未命名少年",
        "阿蛮", "晏九", "晏福", "阿贵", "陈老伯", "陈阿婆",
      ];
      // 已死亡/旧剧情状态 → 中性境界或身份（不 invent 具体层数，只给大境界/身份）
      const STATE_RESET: Record<string, string> = {
        "沈临渊": "12岁 · 胎穿少年",
        "沈守拙": "炼气期", "沈临山": "炼气期", "沈鹤年": "筑基期",
        "沈小满": "沈家小妹", "沈七叔": "炼气期", "沈临风": "炼气期",
        "柳青蘋": "沈家主母", "沈阿萝": "炼气期", "晏福": "炼气八层",
        "阿贵": "凡人", "晏九": "炼气九层",
      };
      const TIERS = ["主角", "重要配角", "次要", "龙套"];
      const DEATH_RE = /已死亡|不复活|灭门时真死|灭门战死|灭门时死|灭门清算|晏家清算|追杀身亡|身亡|战死|殒命|死于|死去|所杀|杀死|为掩护死|女儿死后|灭沈家满门|灭门夜|逃亡时为掩护/;
      const scrub = (text: string): string => {
        if (!text) return text;
        const neutral = text
          .replace(/女儿死后灭沈家满门是家族脸面与震慑/g, "家族脸面与震慑不容挑衅")
          .replace(/欲望：为妹复仇/g, "欲望：家族威严与自身前程")
          .replace(/主持清算与反钓鱼/g, "晏家年轻一辈的领头人")
          .replace(/，引灭门清算/g, "");
        return neutral
          .split(/(?<=。)/)
          .filter((sentence) => {
            const t = sentence.trim();
            if (!t) return false;
            if (/【第[^】]*】/.test(t)) return false; // 旧章节进度结论
            if (/^结局[:：]/.test(t)) return false; // 旧结局（主角「终局」是全书锁定前提，保留）
            if (/首次登场：第\d+章/.test(t)) return false; // 旧章号
            if (DEATH_RE.test(t)) return false;
            return true;
          })
          .join("")
          .trim();
      };
      const cleanState = (raw: string): string =>
        raw.replace(/已死亡|死亡|已死|身亡|战死/g, "").replace(/[·\s]+$/, "").trim();

      let deathCleared = 0;
      let bodiesCleaned = 0;
      const order: { title: string; tier: string; state: string; sortOrder: number }[] = [];
      for (const row of rows) {
        const data = { ...parseData(row.data) };
        const rankIdx = IMPORTANCE.indexOf(row.title);
        const rank = rankIdx >= 0 ? rankIdx : 1000 + row.id;
        const tier = rankIdx === 0 ? "主角"
          : rankIdx > 0 && rankIdx <= 15 ? "重要配角"
          : rankIdx > 15 && rankIdx <= 26 ? "次要"
          : rankIdx > 26 ? "龙套"
          : TIERS.includes(row.status) ? row.status : "次要";
        const oldState = dataStr(data, "state");
        const hadDeath = DEATH_RE.test(`${row.status} ${oldState}`) || /已死亡|死亡/.test(row.body);
        let state = STATE_RESET[row.title]
          ?? cleanState(TIERS.includes(row.status) ? oldState : row.status)
          ?? "";
        if (!state || DEATH_RE.test(state)) state = cleanState(oldState);
        if (DEATH_RE.test(state)) state = "";
        data.state = state;
        if (row.title === "沈临渊") {
          data.age = "12岁";
          data.location = "青崖沈家";
        } else if (/奴役|被掳|逃亡|灭门/.test(dataStr(data, "location"))) {
          data.location = "";
        }
        if (/第\d+章/.test(dataStr(data, "firstChapter"))) data.firstChapter = "";
        for (const [k, v] of Object.entries(data)) {
          if (typeof v === "string" && k !== "state" && k !== "location") data[k] = scrub(v);
        }
        const body = scrub(row.body);
        if (body !== row.body) bodiesCleaned += 1;
        if (hadDeath) deathCleared += 1;
        const sortOrder = rank + 1;
        await db
          .update(schema.entities)
          .set({ status: tier, body, sortOrder, data: JSON.stringify(data), updatedAt: new Date() })
          .where(eq(schema.entities.id, row.id));
        order.push({ title: row.title, tier, state, sortOrder });
      }
      order.sort((a, b) => a.sortOrder - b.sortOrder);
      await touchBook(ctx, args.bookId);
      ctx.invalidateQueries();
      return { total: rows.length, deathCleared, bodiesCleaned, order };
    },
  }),

  exportBook: defineAction({
    description: "把整本书导出为 Markdown 文本（设定+人物+大纲+章节+伏笔等），用于备份。",
    request: z.object({ bookId: z.number().int().positive() }),
    response: z.object({ filename: z.string(), markdown: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [book] = await db.select().from(schema.books).where(eq(schema.books.id, args.bookId));
      if (!book) throw new Error("这本书不存在");
      const rows = await db
        .select()
        .from(schema.entities)
        .where(eq(schema.entities.bookId, args.bookId))
        .orderBy(asc(schema.entities.sortOrder), asc(schema.entities.id));
      const byKind = (kind: string) => rows.filter((r) => r.kind === kind);
      const lines: string[] = [
        `# 《${book.title}》`,
        "",
        `- 题材：${book.genre || "—"}　状态：${book.status}　目标平台：${book.platform || "—"}　目标字数：${book.targetWords || "—"}`,
        `- 一句话卖点：${book.pitch || "—"}`,
        `- 核心设定：${book.coreSetting || "—"}`,
        `- 目标读者：${book.audience || "—"}`,
        `- 结局方向${book.endingLocked ? "（已锁定）" : ""}：${book.ending || "—"}`,
        "",
      ];
      const section = (name: string, kind: string, fmt: (r: EntityRow) => string) => {
        const items = byKind(kind);
        if (!items.length) return;
        lines.push(`## ${name}`, "");
        for (const r of items) lines.push(fmt(r), "");
      };
      // 设定/大纲/伏笔/时间线是 Markdown 文档：原文整篇导出（旧条目拼成文档格式）。
      const docSection = (name: string, module: string) => {
        const items = rows.filter((r) => docModuleOf(r) === module);
        if (!items.length) return;
        lines.push(`## ${name}`, "");
        for (const r of items) {
          lines.push(r.kind === "markdown_doc" ? r.body : composeLegacyDocMarkdown(r, module), "");
        }
      };
      docSection("设定文档", "setting");
      section("人物", "character", (r) => {
        const d = parseData(r.data);
        const extra = ["identity", "appearance", "personality", "desire", "fear", "arc", "voice", "location", "state", "secrets"]
          .map((k) => (typeof d[k] === "string" && d[k] ? `- ${k}：${d[k] as string}` : ""))
          .filter(Boolean)
          .join("\n");
        return `### ${r.title}（${r.status}${r.category ? ` · ${r.category}` : ""}）\n${r.body}\n${extra}`;
      });
      const charName = (id: unknown) => rows.find((r) => r.id === id)?.title ?? "?";
      section("人物关系", "relationship", (r) => {
        const d = parseData(r.data);
        return `- ${charName(d.fromId)} — ${r.title || r.category} — ${charName(d.toId)}${r.body ? `：${r.body}` : ""}`;
      });
      docSection("大纲文档", "outline");
      const atlasFmt = (r: EntityRow) => {
        const d = parseData(r.data);
        const meta = [["品阶", d.grade], ["来历", d.origin], ["持有者/修炼者", d.holder], ["出现", d.chapter]]
          .filter(([, v]) => typeof v === "string" && v)
          .map(([k, v]) => `${k}：${v as string}`)
          .join(" · ");
        return `### ${r.title}（${r.category} · ${r.status}）\n${meta}\n${r.body}`;
      };
      section("法宝图鉴", "artifact_atlas", atlasFmt);
      section("功法图鉴", "technique_atlas", atlasFmt);
      section("章节", "chapter", (r) => {
        const d = parseData(r.data);
        const notes = rows
          .filter((x) => x.kind === "annotation" && parseData(x.data).chapterId === r.id)
          .map((x) => {
            const ad = parseData(x.data);
            return `- 批注${typeof ad.quote === "string" && ad.quote ? `「${ad.quote}」` : ""}：${x.body}${ad.resolved ? "（已处理）" : ""}`;
          })
          .join("\n");
        return `### ${chapterHeading(typeof d.no === "number" ? d.no : 0, r.title)}（${r.status} · ${String(d.words ?? 0)}字）\n摘要：${typeof d.summary === "string" ? d.summary : ""}${r.body ? `\n审稿意见：${r.body}` : ""}${notes ? `\n${notes}` : ""}\n\n${typeof d.content === "string" ? d.content : ""}`;
      });
docSection("伏笔文档", "foreshadow");
      section("植物图鉴", "plant_atlas", (r) => `- ${r.title}（${r.category} · ${r.status}）：${r.body}`);
      section("符箓图鉴", "talisman_atlas", (r) => `- ${r.title}（${r.category} · ${r.status}）：${r.body}`);
      section("丹药图鉴", "pill_atlas", (r) => `- ${r.title}（${r.category} · ${r.status}）：${r.body}`);
      section("传承图鉴", "inheritance_atlas", (r) => {
        const d = parseData(r.data);
        return `- ${r.title}（${r.category} · 完整度：${String(d.grade ?? "")} · 掌握：${String(d.holder ?? "")} · 层级：${String(d.chapter ?? "")}）：${r.body}`;
      });
      section("宗门图鉴", "sect_atlas", (r) => {
        const d = parseData(r.data);
        return `- ${r.title}（${r.category} · ${String(d.grade ?? "")} · 传承：${String(d.origin ?? "")} · 辖境：${String(d.holder ?? "")} · 上属：${String(d.chapter ?? "")}）：${r.body}`;
      });
      docSection("时间线文档", "timeline");
      section("素材库", "material", (r) => `### [${r.category}] ${r.title}\n${r.body}`);
      section("审稿记录", "review", (r) => `- ${r.title}（${r.status}）：${r.body}`);
      section("发布运营", "publish", (r) => `- [${r.category}] ${r.title}：${r.body}`);
      return { filename: `${book.title}-备份.md`, markdown: lines.join("\n") };
    },
  }),


  seedAtlasesAndMap: defineAction({
    description:
      "补齐一本书的六类图鉴：法宝 artifact_atlas、功法 technique_atlas（具体功法，非修炼体系）、植物 plant_atlas、符箓 talisman_atlas、丹药 pill_atlas、传承 inheritance_atlas（修炼体系/传承流派，data.grade=完整度单条残缺/单条完整/多条完整，data.holder=掌握势力，data.chapter=势力层级）、宗门 sect_atlas（玄苍界势力，data.grade=层级/坐镇境界，data.origin=传承条数，data.holder=辖境，data.chapter=上属势力）。世界地图已由试验空间整套合并（九宫格相片地图），地点走地图 API（getMaps/getMap/createFeature/writeChapterState 等），不再种旧标记。按当前小说进度写入缺失条目，已存在的条目不覆盖，可重复调用。后续写到新地点/新条目时，用 createEntity 按同样 kind 增补。",
    request: z.object({ bookId: z.number().int().positive() }),
    response: z.object({
      artifactsAdded: z.number(),
      techniquesAdded: z.number(),
      plantsAdded: z.number(),
      talismansAdded: z.number(),
      pillsAdded: z.number(),
      inheritancesAdded: z.number(),
      sectsAdded: z.number(),
      markersAdded: z.number(),
      markersAligned: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [book] = await db.select().from(schema.books).where(eq(schema.books.id, args.bookId));
      if (!book) throw new Error("这本书不存在");
      const existing = await db.select().from(schema.entities).where(eq(schema.entities.bookId, args.bookId));
      let artifactsAdded = 0;
      let techniquesAdded = 0;
      const markersAdded = 0;
      const markersAligned = 0;

      const seedAtlas = async (kind: string, seeds: AtlasSeed[]) => {
        let added = 0;
        for (const [i, seed] of seeds.entries()) {
          if (existing.some((e) => e.kind === kind && e.title === seed.title)) continue;
          await db.insert(schema.entities).values({
            bookId: args.bookId,
            kind,
            title: seed.title,
            category: seed.category,
            status: seed.status,
            body: seed.body,
            sortOrder: i + 1,
            data: JSON.stringify({
              grade: seed.grade,
              origin: seed.origin,
              holder: seed.holder,
              chapter: seed.chapter,
              glyph: seed.glyph,
            }),
          });
          added += 1;
        }
        return added;
      };
      // 法宝/功法图鉴已有条目（可能已改名去重）时整类跳过，避免近似重复；
      // 新图鉴按标题补缺。
      artifactsAdded = existing.some((e) => e.kind === "artifact_atlas")
        ? 0
        : await seedAtlas("artifact_atlas", ARTIFACT_SEEDS);
      techniquesAdded = existing.some((e) => e.kind === "technique_atlas")
        ? 0
        : await seedAtlas("technique_atlas", TECHNIQUE_SEEDS);
      const plantsAdded = await seedAtlas("plant_atlas", PLANT_SEEDS);
      const talismansAdded = await seedAtlas("talisman_atlas", TALISMAN_SEEDS);
      const pillsAdded = await seedAtlas("pill_atlas", PILL_SEEDS);
      // 功法图鉴只收具体功法：裸体系名条目（刀修/枪修等）迁入传承图鉴，
      // 保留图片与正文，补完整度/掌握势力/层级字段。
      const SYSTEM_TO_INHERITANCE: Record<string, { title: string; category: string; grade: string; holder: string; chapter: string }> = {
        "刀修": { title: "刀道传承（江湖一脉）", category: "刀道传承", grade: "单条残缺（江湖一脉）", holder: "贺三等老刀客", chapter: "江湖散修" },
        "枪修": { title: "枪道传承", category: "枪道传承", grade: "单条残缺（家族守卫一脉）", holder: "晏家等家族守卫", chapter: "上层家族" },
        "棍修": { title: "棍道传承", category: "棍道传承", grade: "单条残缺（护卫一脉）", holder: "万宝楼等势力护卫", chapter: "江湖势力" },
        "鼎修": { title: "鼎道传承（石灵一脉）", category: "鼎道传承", grade: "单条完整（异族）", holder: "岩生、石灵族", chapter: "异族" },
        "塔修": { title: "塔道传承（巫族祭塔一脉）", category: "塔道传承", grade: "上古残响（残塔为证）", holder: "巫九；沈临渊持残塔碎片", chapter: "异族 / 上古" },
      };
      for (const e of existing) {
        const mig = e.kind === "technique_atlas" ? SYSTEM_TO_INHERITANCE[e.title] : undefined;
        if (!mig) continue;
        if (existing.some((x) => x.kind === "inheritance_atlas" && x.title === mig.title)) continue;
        const data = parseData(e.data);
        await db
          .update(schema.entities)
          .set({
            kind: "inheritance_atlas",
            title: mig.title,
            category: mig.category,
            status: ["已登场", "传闻中", "未正式登场", "未登场"].includes(e.status) ? e.status : "已登场",
            data: JSON.stringify({
              ...data,
              grade: typeof data.grade === "string" && data.grade ? data.grade : mig.grade,
              holder: typeof data.holder === "string" && data.holder ? data.holder : mig.holder,
              chapter: typeof data.chapter === "string" && data.chapter ? data.chapter : mig.chapter,
            }),
            updatedAt: new Date(),
          })
          .where(eq(schema.entities.id, e.id));
        e.kind = "inheritance_atlas";
        e.title = mig.title;
        e.category = mig.category;
      }
      // 功法图鉴只收具体功法：流派名条目改名为具体功法（只改标题）。
      const TECHNIQUE_RENAMES: Record<string, string> = {
        "琴修·音律神魂": "《音律神魂曲》",
        "丹炉修·炼丹亦炼人": "《丹炉诀·炼丹亦炼人》",
        "塔修·封镇空间": "《封镇塔印诀》",
        "鼎修·镇压炼化": "《镇山鼎诀》",
        "剑修·沈临渊所修": "《青崖剑诀》·沈临渊所修",
      };
      for (const e of existing) {
        const renamed = e.kind === "technique_atlas" ? TECHNIQUE_RENAMES[e.title] : undefined;
        if (renamed && !existing.some((x) => x.kind === "technique_atlas" && x.title === renamed)) {
          await db.update(schema.entities).set({ title: renamed, updatedAt: new Date() }).where(eq(schema.entities.id, e.id));
          e.title = renamed;
        }
      }
      // 传承去重：迁移条目与种子条目同类并存时，删无图的种子条目。
      for (const [migrated, seedTitle] of [["刀道传承（江湖一脉）", "刀道传承"], ["塔道传承（巫族祭塔一脉）", "塔道传承"], ["鼎道传承（石灵一脉）", "鼎道传承"]] as const) {
        const hasMigrated = existing.some((e) => e.kind === "inheritance_atlas" && e.title === migrated);
        const seedRow = existing.find((e) => e.kind === "inheritance_atlas" && e.title === seedTitle && !e.imageKey);
        if (hasMigrated && seedRow) {
          await db.delete(schema.entities).where(eq(schema.entities.id, seedRow.id));
          seedRow.kind = "__deleted__";
        }
      }
      // 已迁移条目若留着旧状态（如「体系」），对齐为登场状态。
      for (const e of existing) {
        if (e.kind === "inheritance_atlas" && e.status === "体系") {
          await db.update(schema.entities).set({ status: "已登场", updatedAt: new Date() }).where(eq(schema.entities.id, e.id));
          e.status = "已登场";
        }
      }
      // 已有同类传承（如迁移来的刀道传承）时，不再补近似的种子条目。
      const inheritanceSeeds = INHERITANCE_SEEDS.filter(
        (seed) =>
          !["刀道传承", "塔道传承", "鼎道传承"].includes(seed.title) ||
          !existing.some((e) => e.kind === "inheritance_atlas" && e.category === seed.category),
      );
      const inheritancesAdded = await seedAtlas("inheritance_atlas", inheritanceSeeds);
      const sectsAdded = await seedAtlas("sect_atlas", SECT_SEEDS);
      // 宗门层级设定（势力与宗门分类），只补缺失不覆盖。
      if (book.title === "金丹遗府" && !existing.some((e) => e.kind === "setting" && e.title === SECT_HIERARCHY_SETTING.title)) {
        await db.insert(schema.entities).values({
          bookId: args.bookId,
          kind: "setting",
          title: SECT_HIERARCHY_SETTING.title,
          category: SECT_HIERARCHY_SETTING.category,
          status: SECT_HIERARCHY_SETTING.status,
          body: SECT_HIERARCHY_SETTING.body,
          tags: SECT_HIERARCHY_SETTING.tags,
          sortOrder: 3,
          data: JSON.stringify({}),
        });
      }

      await touchBook(ctx, args.bookId);
      ctx.invalidateQueries();
      return { artifactsAdded, techniquesAdded, plantsAdded, talismansAdded, pillsAdded, inheritancesAdded, sectsAdded, markersAdded, markersAligned };
    },
  }),

  renameSettingCategory: defineAction({
    description:
      "改设定二级分类名：该分类下全部设定一起搬到新名；改成已有分类名等于合并。预置分类改名后旧名会被隐藏，不再出现在分类树里。",
    request: z.object({
      bookId: z.number().int().positive(),
      from: z.string().trim().min(1).max(120),
      to: z.string().trim().min(1).max(120),
    }),
    response: z.object({ moved: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.entities).where(eq(schema.entities.bookId, args.bookId));
      let moved = 0;
      for (const r of rows) {
        if (r.kind === "setting" && r.category === args.from) {
          await db
            .update(schema.entities)
            .set({ category: args.to, updatedAt: new Date() })
            .where(eq(schema.entities.id, r.id));
          moved += 1;
        } else if (r.kind === "markdown_doc" && docModuleOf(r) === "setting") {
          const d = parseData(r.data);
          if (d.category === args.from) {
            d.category = args.to;
            await db
              .update(schema.entities)
              .set({ data: JSON.stringify(d), updatedAt: new Date() })
              .where(eq(schema.entities.id, r.id));
            moved += 1;
          }
        }
      }
      const registry = rows.filter((r) => r.kind === "setting_category");
      const fromRow = registry.find((r) => r.title === args.from && parseData(r.data).hidden !== true);
      const toExists =
        SETTING_CATEGORY_PRESETS.includes(args.to) ||
        registry.some((r) => r.title === args.to && parseData(r.data).hidden !== true) ||
        rows.some((r) => (r.kind === "setting" && r.category === args.to) || (r.kind === "markdown_doc" && docModuleOf(r) === "setting" && parseData(r.data).category === args.to));
      if (fromRow) {
        if (toExists) {
          await db.delete(schema.entities).where(eq(schema.entities.id, fromRow.id));
        } else {
          await db
            .update(schema.entities)
            .set({ title: args.to, updatedAt: new Date() })
            .where(eq(schema.entities.id, fromRow.id));
        }
      } else if (!toExists && !SETTING_CATEGORY_PRESETS.includes(args.to)) {
        await db.insert(schema.entities).values({
          bookId: args.bookId,
          kind: "setting_category",
          title: args.to,
          data: JSON.stringify({}),
        });
      }
      // Renaming back onto a hidden preset un-hides it.
      const hiddenTo = registry.find((r) => r.title === args.to && parseData(r.data).hidden === true);
      if (hiddenTo) await db.delete(schema.entities).where(eq(schema.entities.id, hiddenTo.id));
      // A renamed-away preset must not reappear as an empty category.
      if (
        SETTING_CATEGORY_PRESETS.includes(args.from) &&
        !registry.some((r) => r.title === args.from && parseData(r.data).hidden === true)
      ) {
        await db.insert(schema.entities).values({
          bookId: args.bookId,
          kind: "setting_category",
          title: args.from,
          data: JSON.stringify({ hidden: true }),
        });
      }
      await touchBook(ctx, args.bookId);
      ctx.invalidateQueries();
      return { moved };
    },
  }),


  migrateMarkdownDocs: defineAction({
    description:
      "把设定/大纲/伏笔/时间线旧条目一次性迁成 Markdown 文档存储（2026-12-22 Wong 定）：每篇文档 kind=markdown_doc、category=模块名、body=含标题的完整 Markdown 原文、data.module/data.category 标模块与二级分类。伏笔多条合并为《伏笔台账》一篇，短卷纲（正文<300字且≥3篇）合并为《后续卷纲骨架》一篇，内容逐字保留、原创建时间保留。幂等：已迁完再跑是空操作。章节/人物/图鉴/地图/图片登记不动。",
    request: z.object({ bookId: z.number().int().positive().optional() }),
    response: z.object({
      books: z.number(),
      legacyRows: z.number(),
      docsCreated: z.number(),
      removedRows: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const bookRows = args.bookId
        ? await db.select().from(schema.books).where(eq(schema.books.id, args.bookId))
        : await db.select().from(schema.books);
      let legacyRows = 0;
      let docsCreated = 0;
      let removedRows = 0;

      const insertDoc = async (values: {
        bookId: number; title: string; module: string; subcategory: string;
        status: string; body: string; tags: string; sortOrder: number;
        data: Record<string, unknown>; createdAt: Date; updatedAt: Date;
      }) => {
        await db.insert(schema.entities).values({
          bookId: values.bookId,
          kind: "markdown_doc",
          title: values.title,
          category: DOC_MODULE_LABEL[values.module] ?? values.module,
          status: values.status,
          body: values.body,
          tags: values.tags,
          sortOrder: values.sortOrder,
          data: JSON.stringify({ ...values.data, module: values.module, category: values.subcategory }),
          imageKey: null,
          imageId: null,
          createdAt: values.createdAt,
          updatedAt: values.updatedAt,
        });
        docsCreated += 1;
      };
      const docDataOf = (r: EntityRow) => {
        const d = { ...parseData(r.data) };
        delete d.content;
        return { ...d, legacyKind: r.kind, legacyId: r.id };
      };
      const convertSingle = async (r: EntityRow, module: string) => {
        await insertDoc({
          bookId: r.bookId ?? 0,
          title: r.title || "未命名",
          module,
          subcategory: r.category === DOC_MODULE_LABEL[module] ? "" : r.category,
          status: r.status,
          body: composeLegacyDocMarkdown(r, module),
          tags: r.tags,
          sortOrder: r.sortOrder,
          data: docDataOf(r),
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        });
      };

      for (const book of bookRows) {
        const rows = await db
          .select()
          .from(schema.entities)
          .where(eq(schema.entities.bookId, book.id))
          .orderBy(asc(schema.entities.sortOrder), asc(schema.entities.id));
        const legacy = rows.filter((r) => r.kind !== "markdown_doc" && docModuleOf(r) !== null);
        if (!legacy.length) continue;
        legacyRows += legacy.length;
        const byModule = (m: string) => legacy.filter((r) => docModuleOf(r) === m);

        for (const r of byModule("setting")) await convertSingle(r, "setting");
        for (const r of byModule("timeline")) await convertSingle(r, "timeline");

        // 大纲：总纲/章纲/长卷纲各一篇；短卷纲成组时合并为《后续卷纲骨架》。
        const outlines = byModule("outline");
        const shortVolumes = outlines.filter(
          (r) => r.category === "卷纲" && legacyDocBody(r).trim().length < 300,
        );
        const mergeShort = shortVolumes.length >= 3;
        for (const r of outlines) {
          if (mergeShort && shortVolumes.includes(r)) continue;
          await convertSingle(r, "outline");
        }
        if (mergeShort) {
          const sections = shortVolumes.map((r) => {
            const d = parseData(r.data);
            const meta: string[] = [];
            if (typeof d.hook === "string" && d.hook) meta.push(`爽点/钩子：${d.hook}`);
            if (typeof d.cliff === "string" && d.cliff) meta.push(`章末悬念：${d.cliff}`);
            const parts = [`## ${r.title || "未命名"}`];
            if (meta.length) parts.push(`> ${meta.join(" · ")}`);
            const body = legacyDocBody(r).trim();
            if (body) parts.push(body);
            return parts.join("\n\n");
          });
          await insertDoc({
            bookId: book.id,
            title: "后续卷纲骨架",
            module: "outline",
            subcategory: "卷纲",
            status: shortVolumes[0]?.status ?? "未写",
            body: ["# 后续卷纲骨架", "> 分类：卷纲", ...sections].join("\n\n"),
            tags: "",
            sortOrder: shortVolumes[0]?.sortOrder ?? 0,
            data: {
              mergedFrom: shortVolumes.map((r) => r.id),
              mergedTitles: shortVolumes.map((r) => r.title),
            },
            createdAt: new Date(Math.min(...shortVolumes.map((r) => r.createdAt.getTime()))),
            updatedAt: new Date(Math.max(...shortVolumes.map((r) => r.updatedAt.getTime()))),
          });
        }

        // 伏笔：多条合并为《伏笔台账》一篇，每条一个小节（含状态/埋设/回收）。
        const foreshadows = byModule("foreshadow");
        if (foreshadows.length === 1) {
          const only = foreshadows[0];
          if (only) await convertSingle(only, "foreshadow");
        } else if (foreshadows.length > 1) {
          const sections = foreshadows.map((r) => {
            const d = parseData(r.data);
            const meta: string[] = [];
            if (r.status) meta.push(`状态：${r.status}`);
            if (typeof d.plantedChapter === "number" && d.plantedChapter) meta.push(`埋设：第${d.plantedChapter}章`);
            if (typeof d.recoverChapter === "number" && d.recoverChapter) meta.push(`计划回收：第${d.recoverChapter}章`);
            const parts = [`## ${r.title || "未命名"}`];
            if (meta.length) parts.push(`> ${meta.join(" · ")}`);
            const body = legacyDocBody(r).trim();
            if (body) parts.push(body);
            return parts.join("\n\n");
          });
          await insertDoc({
            bookId: book.id,
            title: "伏笔台账",
            module: "foreshadow",
            subcategory: "伏笔",
            status: "",
            body: ["# 伏笔台账", ...sections].join("\n\n"),
            tags: "",
            sortOrder: 0,
            data: {
              mergedFrom: foreshadows.map((r) => r.id),
              mergedTitles: foreshadows.map((r) => r.title),
            },
            createdAt: new Date(Math.min(...foreshadows.map((r) => r.createdAt.getTime()))),
            updatedAt: new Date(Math.max(...foreshadows.map((r) => r.updatedAt.getTime()))),
          });
        }

        for (const r of legacy) {
          await db.delete(schema.entities).where(eq(schema.entities.id, r.id));
          removedRows += 1;
        }
        await touchBook(ctx, book.id);
      }
      ctx.invalidateQueries();
      return { books: bookRows.length, legacyRows, docsCreated, removedRows };
    },
  }),

  organizeSettingsAndSeedCultivation: defineAction({
    description:
      "把一本书的存量设定归入二级分类（修炼体系/世界尺度与距离/势力与宗门/种族与生灵/法宝与功法/地理与秘境/信息与传闻/其他，已归入新分类或自定义分类的条目不动）；若是《金丹遗府》，另补齐修炼体系设定（境界全图扩写、小地方/宗门/大地图三层体系、信息不对等、突破寿元与代价、主角修炼路线），已存在的条目不覆盖，可重复调用。新补条目为草案，等作者审后锁定。",
    request: z.object({ bookId: z.number().int().positive() }),
    response: z.object({
      recategorized: z.number(),
      cultivationAdded: z.number(),
      ladderExpanded: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [book] = await db.select().from(schema.books).where(eq(schema.books.id, args.bookId));
      if (!book) throw new Error("这本书不存在");
      const rows = await db.select().from(schema.entities).where(eq(schema.entities.bookId, args.bookId));
      const settings = rows.filter((r) => r.kind === "setting");
      let recategorized = 0;
      let cultivationAdded = 0;
      let ladderExpanded = false;

      for (const r of settings) {
        if (SETTING_CATEGORY_PRESETS.includes(r.category)) continue;
        const target = SETTING_TITLE_CATEGORY[r.title] ?? SETTING_OLD_CATEGORY_MAP[r.category];
        if (target && target !== r.category) {
          await db
            .update(schema.entities)
            .set({ category: target, updatedAt: new Date() })
            .where(eq(schema.entities.id, r.id));
          r.category = target;
          recategorized += 1;
        }
      }

      // 2026-12-21 设定已合并成大设定后，不再补旧散设定（防复活已合并条目）。
      const alreadyMerged = settings.some((r) => parseData(r.data).merged20261221 === true);
      if (book.title === "金丹遗府" && !alreadyMerged) {
        const ladder = settings.find((r) => r.title === "境界体系");
        if (ladder && ladder.body.startsWith("炼气九层→筑基→金丹→元婴→化神→更高只闻其名")) {
          await db
            .update(schema.entities)
            .set({
              category: "修炼体系",
              status: "草案",
              tags: "修炼体系 境界全图 待审",
              sortOrder: 1,
              body: CULTIVATION_LADDER_BODY,
              updatedAt: new Date(),
            })
            .where(eq(schema.entities.id, ladder.id));
          ladderExpanded = true;
        }
        for (const seed of CULTIVATION_SEEDS) {
          if (settings.some((r) => r.title === seed.title)) continue;
          await db.insert(schema.entities).values({
            bookId: args.bookId,
            kind: "setting",
            title: seed.title,
            category: seed.category,
            status: seed.status,
            body: seed.body,
            tags: seed.tags,
            sortOrder: seed.sortOrder,
            data: JSON.stringify({}),
          });
          cultivationAdded += 1;
        }
      }

      await touchBook(ctx, args.bookId);
      ctx.invalidateQueries();
      return { recategorized, cultivationAdded, ladderExpanded };
    },
  }),

  listInspirations: defineAction({
    description: "列出跨书灵感池（未归属任何书的点子）。",
    request: z.object({}),
    response: z.object({ inspirations: z.array(entityShape) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.entities)
        .where(isNull(schema.entities.bookId))
        .orderBy(desc(schema.entities.id));
      const mine = rows.filter((r) => r.kind === "inspiration");
      const variants = await loadVariants(ctx, mine.map((r) => r.imageKey));
      const inspirations = [];
      for (const r of mine) inspirations.push(await toEntity(ctx, r, variants));
      return { inspirations };
    },
  }),

  listWritingPrompts: defineAction({
    description: "列出书架「写作提示词」库全部条目（怎么写修仙小说，按分类排序；category=分类，data.source=来源标注）。写章前查对应分类。",
    request: z.object({}),
    response: z.object({ prompts: z.array(entityShape) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.entities)
        .where(eq(schema.entities.kind, "writing_prompt"))
        .orderBy(asc(schema.entities.sortOrder), asc(schema.entities.id));
      const variants = await loadVariants(ctx, rows.map((r) => r.imageKey));
      const prompts = [];
      for (const r of rows) prompts.push(await toEntity(ctx, r, variants));
      return { prompts };
    },
  }),

  seedWritingPrompts: defineAction({
    description: "载入预置写作提示词（番茄官方作家课堂公开要点+平台通用教学共识整理）。幂等：已有条目时不重复载入、不覆盖增删改。",
    request: z.object({}),
    response: z.object({ added: z.number(), total: z.number() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select({ id: schema.entities.id })
        .from(schema.entities)
        .where(eq(schema.entities.kind, "writing_prompt"));
      if (existing.length > 0) return { added: 0, total: existing.length };
      let added = 0;
      for (const [i, seed] of WRITING_PROMPT_SEEDS.entries()) {
        await db.insert(schema.entities).values({
          bookId: null,
          kind: "writing_prompt",
          title: seed.title,
          category: seed.category,
          status: "",
          body: seed.body,
          tags: "",
          sortOrder: i + 1,
          data: JSON.stringify({ source: seed.source }),
        });
        added += 1;
      }
      ctx.invalidateQueries();
      return { added, total: added };
    },
  }),
  ...mapActions,
  ...mergeActions,
  ...luoxiaActions,
  ...expandedChapterActions,
  ...imageRegistryActions,
  ...imageRetentionActions,
  ...aiActions,
} satisfies ActionsModule;
