import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, desc, eq, inArray, isNull } from "drizzle-orm";
import * as schema from "./schema";
import { mapActions } from "./mapActions";
import { packageActions } from "./packageActions";

const bookShape = z.object({
  id: z.number(),
  uuid: z.string(),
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
  coverUrl: z.string().nullable(),
  coverThumbUrl: z.string().nullable(),
  coverMediumUrl: z.string().nullable(),
  coverBlur: z.string().nullable(),
  archived: z.boolean(),
  wordCount: z.number(),
  chapterCount: z.number(),
  pendingReviews: z.number(),
  openForeshadows: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const entityShape = z.object({
  id: z.number(),
  uuid: z.string(),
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
/** 设定二级分类预置名（只是分类名，不是书的内容；可另建自定义分类）。 */
const SETTING_CATEGORY_PRESETS = [
  "主角", "修炼体系", "世界尺度与距离", "势力与宗门", "种族与生灵",
  "法宝与功法", "地理与秘境", "信息与传闻", "其他",
];

const ATLAS_KINDS = [
  "artifact_atlas", "technique_atlas", "plant_atlas",
  "talisman_atlas", "pill_atlas", "inheritance_atlas", "sect_atlas",
] as const;

function dataStr(data: Record<string, unknown>, key: string): string {
  const v = data[key];
  return typeof v === "string" ? v : v == null ? "" : String(v);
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
  stats?: { words: number; chapters: number; reviews: number; foreshadows: number },
  variants?: Map<string, VariantRow>,
) {
  const coverV = await variantUrls(ctx, row.coverKey ? variants?.get(row.coverKey) : undefined);
  return {
    id: row.id,
    uuid: row.uuid,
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
    coverUrl: await blobUrl(ctx, row.coverKey),
    coverThumbUrl: coverV.thumbUrl,
    coverMediumUrl: coverV.mediumUrl,
    coverBlur: coverV.blur,
    archived: row.archived === 1,
    wordCount: stats?.words ?? 0,
    chapterCount: stats?.chapters ?? 0,
    pendingReviews: stats?.reviews ?? 0,
    openForeshadows: stats?.foreshadows ?? 0,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function toEntity(ctx: Ctx, row: EntityRow, variants?: Map<string, VariantRow>) {
  const data = parseData(row.data);
  const imgV = await variantUrls(ctx, row.imageKey ? variants?.get(row.imageKey) : undefined);
  return {
    id: row.id,
    uuid: row.uuid,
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
});

/** API 目录数据：全部 action 的用途、参数与返回（侧边栏「API 目录」页与 apiCatalog 共用）。 */
const API_CATALOG: { name: string; group: string; purpose: string; params: string; returns: string }[] = [
  { name: "searchAtlas", group: "快速查询（省 token）", purpose: "图鉴/人物快速搜索：按书、图鉴种类、关键词、品阶、分类、归档状态查名字+简短简介。默认只查未归档，不返回图片与全文，查图鉴先用这个。", params: "bookId?、kind?（七图鉴或 character）、keyword、grade、category、archived=active/archived/all、limit", returns: "total + items[{id,kind,title,category,group,grade,status,archived,hasImage,summary}]" },
  { name: "apiCatalog", group: "快速查询（省 token）", purpose: "列出全部 API 及各自控制/能快速查询的内容，就是本目录。", params: "无", returns: "apis[{name,group,purpose,params,returns}]" },
  { name: "listBooks", group: "快速查询（省 token）", purpose: "书架全部书（封面、字数、待办统计）与跨书灵感池。", params: "无", returns: "books[]、inspirations[]" },
  { name: "listInspirations", group: "快速查询（省 token）", purpose: "跨书灵感池（未归属任何书的点子）。", params: "无", returns: "inspirations[]" },
  { name: "getBook", group: "快速查询（省 token）", purpose: "一本书全部模块数据全量（设定/人物/图鉴/章节正文等）。量大吃 token，只查图鉴/人物请用 searchAtlas。", params: "bookId", returns: "book + entities[]" },
  { name: "getImagePipeline", group: "快速查询（省 token）", purpose: "图片三级压缩管线状态：原图/thumb/medium 数量与字节、缺派生图清单。", params: "无", returns: "referenced、optimized、missing[]、各档字节" },
  { name: "setArchived", group: "归档", purpose: "归档/取消归档一条图鉴或人物：归档只是隐藏不删除，页面默认不显示、searchAtlas 默认不查。", params: "id、archived=true/false", returns: "{id, archived}" },
  { name: "createEntity", group: "条目增删改", purpose: "在某模块新建一条记录（kind 决定模块：character 人物、setting 设定、七图鉴 artifact_atlas 等…；data.grade=品阶、data.group=合并分组、data.archived=归档）。", params: "bookId、kind、title、category、status、body、tags、sortOrder、data、imageKey", returns: "新建 entity" },
  { name: "updateEntity", group: "条目增删改", purpose: "更新一条记录（全字段覆盖，改前先读原值；锁定设定改动自动留版本）。", params: "id + 同 createEntity 字段", returns: "更新后 entity" },
  { name: "deleteEntity", group: "条目增删改", purpose: "删除一条记录（删章节连带批注版本并自动补齐章号）。不可恢复，归档请用 setArchived。", params: "id", returns: "删除结果" },
  { name: "bulkCreateCharacters", group: "条目增删改", purpose: "批量新建人物（每行一个名字，统一分层与势力）。", params: "bookId、names[]、tier、faction", returns: "创建数量" },
  { name: "moveInspiration", group: "条目增删改", purpose: "把灵感池一条点子挪进某本书素材库。", params: "id、bookId", returns: "移动后 entity" },
  { name: "createBook", group: "书架", purpose: "在书架新建一本书。", params: "title、genre、status、platform、targetWords、pitch 等", returns: "新建 book" },
  { name: "updateBook", group: "书架", purpose: "更新书的信息、封面、状态或归档标记。", params: "id + 书字段", returns: "更新后 book" },
  { name: "duplicateBook", group: "书架", purpose: "复制一本书及全部模块数据作模板。", params: "id", returns: "新 book" },
  { name: "deleteBook", group: "书架", purpose: "删除一本书及全部数据，不可恢复。", params: "id", returns: "删除结果" },
  { name: "writeChapter", group: "章节", purpose: "写/改一章正文（Muse 写书用）：新建或插入章号、改已有章，字数自动统计，改前正文自动存版本。", params: "bookId、title、content、no?、id?、status、summary、reviewNote", returns: "章节 entity" },
  { name: "reorderChapters", group: "章节", purpose: "按 id 顺序重排全书章节，章号自动重编 1..N。", params: "bookId、orderedIds[]", returns: "重排结果" },
  { name: "saveReadingProgress", group: "章节", purpose: "保存阅读进度（读到哪章、章内位置），下次打开续读。", params: "bookId、chapterId、chapterNo、ratio", returns: "进度记录" },
  { name: "generateImage", group: "图片", purpose: "按描述 AI 生成一张图（封面/人物/图鉴），存入空间返回 key；页面自动派生 thumb/medium 小图。", params: "prompt、orientation=portrait/landscape/square", returns: "{key, url}" },
  { name: "uploadImage", group: "图片", purpose: "上传本地图片存入空间返回 key。", params: "dataBase64、mimeType", returns: "{key, url}" },
  { name: "registerImageVariants", group: "图片", purpose: "登记原图的 thumb/medium 派生图与模糊占位（页面上传/生成后自动调用，幂等）。", params: "originalKey、thumb、medium、blurData 等", returns: "派生图 URL 与字节" },
  { name: "exportBook", group: "导出备份", purpose: "整本书导出 Markdown（设定+人物+大纲+章节+伏笔等）备份。", params: "bookId", returns: "{filename, markdown}" },
  { name: "exportManuscript", group: "导出备份", purpose: "只导出正文（章节标题+正文）txt/markdown，发平台用；onlyApproved 只导已通过/已发布。", params: "bookId、format、onlyApproved", returns: "{filename, text}" },
  { name: "renameSettingCategory", group: "维护补齐", purpose: "改设定二级分类名（该分类下全部设定一起搬，改成已有名等于合并）。", params: "bookId、from、to", returns: "改名结果" },
  { name: "listWritingPrompts", group: "快速查询（省 token）", purpose: "书架「写作提示词」库全部条目（书架层数据，随 exportShelf/importShelf 迁移，软件不预置），写章前先查对应分类。", params: "无", returns: "prompts[]（category=分类、data.source=来源标注）" },
  { name: "getMaps", group: "世界地图", purpose: "一本书的地图清单（主世界/秘境/上层/自定义多地图）；没有地图时返回空清单，不预置任何地点。", params: "bookId", returns: "maps[{id,bookId,name,kind,description,featureCount}]" },
  { name: "createMap", group: "世界地图", purpose: "新建一张地图（秘境/上层世界/自定义），独立地点、章节、人物位置、连线与快照。", params: "bookId、name、kind=world/secret/upper/custom、description", returns: "{map}" },
  { name: "getMap", group: "世界地图", purpose: "一张地图全部数据：地点（含三态 lit去过/rumor听闻/dark未知）、现有章节、每章人物位置与连线、三态逐章变化。改地图前先读这个。", params: "mapId", returns: "map、features[]、chapters[]、chapterPoints[]、chapterLinks[]、stateChanges[]" },
  { name: "createFeature / updateFeature / deleteFeature", group: "世界地图", purpose: "新建/更新/删除地图地点（地点图 material + 中文名 + 坐标 + 三态 + 势力备注）。", params: "create: mapId、material、name、x、y、scale、flip、state、chapter、faction、note、zOrder；update: id+patch；delete: id", returns: "{feature} / {ok}" },
  { name: "writeChapterState", group: "世界地图", purpose: "整章一次写入地图状态（主角/同伴位置、地点三态变化）：章号不得超过小说已写章数（进度条与小说绑定），先全量校验地点存在且属于该地图、三态只进不退，校验不过整章不写；进秘境写到秘境地图、离开写回主世界，进度条自动切图。", params: "mapId、chapter、heroFeatureId?、companions[]、stateChanges[]", returns: "{ok, hero, appliedStateChanges, checks[]核对清单}" },
  { name: "createChapter / deleteChapter / getChapterRoute / getMapTimeline", group: "世界地图", purpose: "地图章节登记/删除与路线读取；getMapTimeline 跨全部地图返回人物位置、连线、地点索引与小说已写最大章号（进度条上限与小说绑定，拉到第N章显示截至该章位置与路线、自动切秘境/主世界）。", params: "mapId、chapter / bookId", returns: "chapter / 删除计数 / novelMaxChapter+maps+points+links+features" },
  { name: "setChapterCharacterPosition / deleteChapterCharacterPosition", group: "世界地图", purpose: "把人物（character 标识，hero 为主角）放到某章指定地点或任意坐标；delete 为从该章起隐藏小人（Alt+点击走此接口，之前章节不受影响，重新放置恢复）。", params: "mapId、chapter、character、featureId 或 x/y、note", returns: "{point} / {ok}" },
  { name: "createChapterLink / updateChapterLink / deleteChapterLink", group: "世界地图", purpose: "某章两个地点间连带顺序号的虚线（行程第几段；两端须不同且属于该地图，重复不重建）/ 编辑连线章节与备注 / 删除连线。", params: "mapId、chapter、fromFeatureId、toFeatureId、label / id、chapter?、label? / id", returns: "{link,created} / {link} / {ok}" },
  { name: "getMaterialUsage / recordMaterialUse", group: "世界地图", purpose: "地点图/人物图素材使用记录：浮窗里常用、最近用的排前面；拖放成功后记录一次。", params: "bookId / bookId、kind=place/figure、materialKey", returns: "{usage[]} / {ok,useCount}" },
  { name: "getSnapshot / saveSnapshotCell", group: "世界地图", purpose: "SVG 快照：读取已保存快照图与保存时间 / 逐格保存手动刷新渲染的快照（覆盖上一版同格）。打开直接加载，不被动重渲染。", params: "mapId / mapId、index、total、image", returns: "{urls,savedAt} / {ok,savedAt}" },
  { name: "createBackup / addBackupSnapshotImage / listBackups / getBackup / restoreBackup / deleteBackup", group: "世界地图", purpose: "地图版本化备份：生成带时间戳备份（不覆盖旧的，含地点/章节/人物/连线/三态/快照副本与SVG素材清单）、逐张存快照图、列清单、下载数据包、恢复、删除。", params: "bookId、label、clientManifest / backupId、mapId、index、image / bookId / id", returns: "备份 id 与 manifest / 快照地址 / 恢复计数" },
  { name: "resetMap", group: "世界地图", purpose: "清空一张地图的地点/章节/位置/连线/三态（不预置空章节）。慎用，先备份。", params: "mapId", returns: "{features}" },
  { name: "exportBookPackage", group: "数据包（软件与数据分离）", purpose: "导出一本书的完整数据包 JSON：manifest（schemaVersion/bookUuid/导出时间/各类数量/图片缺失清单）、book、entities 全部模块记录、maps（地图/地点/章节位置/连线/三态/快照引用）、images 清单与 base64 本体。书架软件不承载书数据，书即数据包。", params: "bookId、includeImageData?=true", returns: "{package}" },
  { name: "importBookPackage", group: "数据包（软件与数据分离）", purpose: "把数据包导入成一本新书：uuid 保留、数字 id 重新分配并做旧→新映射，人物关系/章节连线/地点与图片引用按映射改写；同 uuid 已存在时拒绝覆盖并报告冲突。返回各类数量核对结果。", params: "package（exportBookPackage 导出的 JSON）", returns: "{ok, conflict?, bookId?, counts, manifestCounts, imagesRestored, imagesMissing[]}" },
  { name: "exportShelf / importShelf", group: "数据包（软件与数据分离）", purpose: "书架层数据（灵感池、通用写作提示词）单独导出/导入，不混进书包；导入按 uuid 去重，已有条目跳过不覆盖。", params: "export: 无；import: package", returns: "{package} / {ok, added, skipped, counts}" },
  { name: "exportBookImage / importBookImage", group: "数据包（软件与数据分离）", purpose: "逐张导出/导入图片本体（base64）与三级映射：大书图片上百 MB 时分片迁移，先导不含本体的书包拿清单，再按 key 逐张搬。", params: "export: key；import: image", returns: "{found,image} / {ok,key,imagesMissing}" },
  { name: "getImageUrls", group: "数据包（软件与数据分离）", purpose: "按 key 批量返回图片 blob URL，导出组装时客户端凭此取图片本体注入数据包。", params: "keys[]", returns: "urls[{key,url}]" },
  { name: "listMapAssets", group: "世界地图", purpose: "一本书的地图素材定义（kind=map_asset）：SVG 元数据（散布/锚点/素材定义，data.svgMeta）、地图相片底图引用（data.role=base_plate、data.mapId、imageKey）、地点素材定义（data.role=material_def）。全部存服务端、随书包导出导入，不写死在客户端。增删改用 createEntity/updateEntity/deleteEntity（kind=map_asset）。", params: "bookId", returns: "assets[]" },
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
              foreshadows: mine.filter((e) => e.kind === "foreshadow" && e.status === "未回收").length,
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
          coverKey: args.coverKey,
          archived: args.archived ? 1 : 0,
        })
        .returning();
      if (!row) throw new Error("建书失败，请重试");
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
          coverKey: args.coverKey,
          archived: args.archived ? 1 : 0,
          updatedAt: new Date(),
        })
        .where(eq(schema.books.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  duplicateBook: defineAction({
    description: "复制一本书及其全部模块数据，作为新书的模板。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [src] = await db.select().from(schema.books).where(eq(schema.books.id, args.id));
      if (!src) throw new Error("这本书不存在");
      const [copy] = await db
        .insert(schema.books)
        .values({
          title: `${src.title}（副本）`,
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
          archived: 0,
        })
        .returning();
      if (!copy) throw new Error("复制失败，请重试");
      const rows = await db.select().from(schema.entities).where(eq(schema.entities.bookId, args.id));
      const idMap = new Map<number, number>();
      // First pass: insert everything, remembering old -> new ids so that
      // relationships / markers / character images can be re-pointed.
      for (const r of rows) {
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
            data: r.data,
            imageKey: r.imageKey,
          })
          .returning();
        if (ins) idMap.set(r.id, ins.id);
      }
      for (const r of rows) {
        const data = parseData(r.data);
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
      ctx.invalidateQueries();
      return { id: copy.id };
    },
  }),

  deleteBook: defineAction({
    description: "删除一本书及其全部模块数据（不可恢复）。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const bookMaps = await db.select({ id: schema.maps.id }).from(schema.maps).where(eq(schema.maps.bookId, args.id));
      for (const m of bookMaps) {
        await db.delete(schema.chapterLinks).where(eq(schema.chapterLinks.mapId, m.id));
        await db.delete(schema.chapterPoints).where(eq(schema.chapterPoints.mapId, m.id));
        await db.delete(schema.featureStateChanges).where(eq(schema.featureStateChanges.mapId, m.id));
        await db.delete(schema.mapChapters).where(eq(schema.mapChapters.mapId, m.id));
        await db.delete(schema.mapFeatures).where(eq(schema.mapFeatures.mapId, m.id));
        await db.delete(schema.mapSnapshot).where(eq(schema.mapSnapshot.mapId, m.id));
      }
      await db.delete(schema.maps).where(eq(schema.maps.bookId, args.id));
      await db.delete(schema.mapBackups).where(eq(schema.mapBackups.bookId, args.id));
      await db.delete(schema.mapMaterialUsage).where(eq(schema.mapMaterialUsage.bookId, args.id));
      await db.delete(schema.entities).where(eq(schema.entities.bookId, args.id));
      await db.delete(schema.books).where(eq(schema.books.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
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
          foreshadows: rows.filter((e) => e.kind === "foreshadow" && e.status === "未回收").length,
        },
        variants,
      );
      return { book, entities };
    },
  }),

  createEntity: defineAction({
    description: "在某个模块里新建一条记录（设定 setting，category 为二级分类：修炼体系/世界尺度与距离/势力与宗门/种族与生灵/法宝与功法/地理与秘境/信息与传闻/其他或自定义分类名，status 为草案/已锁定/人物 character/法宝图鉴 artifact_atlas/功法图鉴 technique_atlas（具体功法，data.grade 标品阶·完整度·能修到的境界，品阶体系按本书设定）/植物图鉴 plant_atlas/符箓图鉴 talisman_atlas/丹药图鉴 pill_atlas/传承图鉴 inheritance_atlas（修炼体系与传承流派，data.grade=完整度，data.holder=掌握势力，data.chapter=势力层级）/宗门图鉴 sect_atlas（data.grade=层级/坐镇境界，data.origin=传承条数，data.holder=辖境，data.chapter=上属势力）/大纲/章节/伏笔/素材/审稿等），bookId 为空表示跨书灵感池。图鉴条目：title=中文名称，category=形制或体系，status=已登场/传闻中/未登场，data={grade品阶,origin来历,holder持有者或修炼者,chapter出现章节,glyph图鉴汉字}，图片用 imageKey。地图地点不要用本接口，世界地图走地图 API（createFeature/updateFeature/writeChapterState）。写章节正文请优先用 writeChapter；用本接口建章节时正文放 content 字段、章号放 data.no，字数自动统计。",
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
        })
        .returning();
      if (!row) throw new Error("保存失败，请重试");
      await touchBook(ctx, args.bookId);
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  updateEntity: defineAction({
    description: "更新一条模块记录；已锁定的设定被改动时会自动留版本记录。改章节正文请优先用 writeChapter；用本接口时正文放 content 字段（不传则保留原正文），改动前正文会自动存为章节版本。",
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
      if (prev.kind === "setting" && prev.status === "已锁定" && (prev.body !== args.body || prev.title !== args.title)) {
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
          imageKey: args.imageKey,
          updatedAt: new Date(),
        })
        .where(eq(schema.entities.id, args.id));
      await touchBook(ctx, args.bookId);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteEntity: defineAction({
    description: "删除一条模块记录。删章节会连带删它的批注与版本，并把后续章节号自动前移补齐。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [prev] = await db.select().from(schema.entities).where(eq(schema.entities.id, args.id));
      await db.delete(schema.entities).where(eq(schema.entities.id, args.id));
      if (prev?.kind === "chapter" && prev.bookId != null) {
        const siblings = await db.select().from(schema.entities).where(eq(schema.entities.bookId, prev.bookId));
        for (const s of siblings) {
          if ((s.kind === "annotation" || s.kind === "chapter_version") && parseData(s.data).chapterId === prev.id) {
            await db.delete(schema.entities).where(eq(schema.entities.id, s.id));
          }
        }
        const remaining = await listChapters(ctx, prev.bookId);
        await renumberChapters(ctx, prev.bookId, remaining.map((c) => c.id));
      }
      if (prev) await touchBook(ctx, prev.bookId);
      ctx.invalidateQueries();
      return { ok: true };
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
    description: "上传一张本地图片（封面/人物图/地图底图），存入空间并返回可保存的图片 key。",
    request: z.object({
      dataBase64: z.string().min(1).max(14_000_000),
      mimeType: z.string().max(60),
    }),
    response: z.object({ key: z.string(), url: z.string() }),
    async handler(ctx, args) {
      if (!args.mimeType.startsWith("image/")) throw new Error("只能上传图片文件");
      const bytes = Buffer.from(args.dataBase64, "base64");
      if (bytes.length === 0) throw new Error("图片读取失败，请换一张试试");
      if (bytes.length > 10 * 1024 * 1024) throw new Error("图片太大了，请压缩到 10MB 以内");
      const ext = args.mimeType.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "png";
      const key = `uploads/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${ext}`;
      await ctx.blobs.put(key, bytes, { contentType: args.mimeType });
      const url = await ctx.blobs.getUrl(key);
      return { key, url };
    },
  }),

  generateImage: defineAction({
    description: "按文字描述生成一张图片（封面/人物图/地图底图），存入空间并返回可保存的图片 key。原图约几百KB，页面会在生成后自动派生 thumb/medium 小图并登记映射；若由 agent 直接调用生成，下次打开页面时会自动回填压缩，列表页只加载小图。",
    request: z.object({
      prompt: z.string().trim().min(1, "先写一句想要的画面").max(2000),
      orientation: z.enum(["square", "landscape", "portrait"]).default("portrait"),
    }),
    response: z.object({ key: z.string(), url: z.string() }),
    async handler(ctx, args) {
      const media = await ctx.tool.generate_media(args.prompt, { orientation: args.orientation });
      return { key: media.blobKey, url: media.url };
    },
  }),
  registerImageVariants: defineAction({
    description:
      "登记一张原图的压缩派生图（thumb 约320px / medium 约800px，WebP 优先）与模糊占位，写入元数据映射；列表页只加载小图、点开大图才加载原图。幂等：同一原图重复登记会覆盖同一组派生图。页面上传/生成图片后自动调用，存量回填也走这里。",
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
      "图片压缩管线状态：全部被引用的原图数量与总字节、已生成 thumb/medium 的数量与总字节、还缺派生图的原图清单（供页面一次性回填压缩）。可重复调用查看回填进度与压缩前后对比。",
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
      section("设定圣经", "setting", (r) => `### [${r.category}] ${r.title}（${r.status}）\n${r.body}`);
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
      section("大纲", "outline", (r) => `### [${r.category}] ${r.title}（${r.status}）\n${r.body}`);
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
      section("伏笔台账", "foreshadow", (r) => {
        const d = parseData(r.data);
        return `- ${r.title}（埋于第${String(d.plantedChapter ?? "?")}章，计划第${String(d.recoverChapter ?? "?")}章回收，${r.status}）${r.body ? `：${r.body}` : ""}`;
      });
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
      section("时间线", "timeline", (r) => `- [${r.category}] ${r.title}：${r.body}`);
      section("素材库", "material", (r) => `### [${r.category}] ${r.title}\n${r.body}`);
      section("审稿记录", "review", (r) => `- ${r.title}（${r.status}）：${r.body}`);
      section("发布运营", "publish", (r) => `- [${r.category}] ${r.title}：${r.body}`);
      return { filename: `${book.title}-备份.md`, markdown: lines.join("\n") };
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
        }
      }
      const registry = rows.filter((r) => r.kind === "setting_category");
      const fromRow = registry.find((r) => r.title === args.from && parseData(r.data).hidden !== true);
      const toExists =
        SETTING_CATEGORY_PRESETS.includes(args.to) ||
        registry.some((r) => r.title === args.to && parseData(r.data).hidden !== true) ||
        rows.some((r) => r.kind === "setting" && r.category === args.to);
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


  listMapAssets: defineAction({
    description:
      "列出一本书的地图素材定义（kind=map_asset）：SVG 元数据、地图底图引用、地点素材定义，全部存服务端并随书包迁移。增删改用 createEntity/updateEntity/deleteEntity 并指定 kind=map_asset，data.role=svg_meta/base_plate/material_def，data.mapId 归属地图。",
    request: z.object({ bookId: z.number().int().positive() }),
    response: z.object({ assets: z.array(entityShape) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.entities)
        .where(eq(schema.entities.bookId, args.bookId))
        .orderBy(asc(schema.entities.sortOrder), asc(schema.entities.id));
      const mine = rows.filter((r) => r.kind === "map_asset");
      const variants = await loadVariants(ctx, mine.map((r) => r.imageKey));
      const assets = [];
      for (const r of mine) assets.push(await toEntity(ctx, r, variants));
      return { assets };
    },
  }),

  ...packageActions,
  ...mapActions,
} satisfies ActionsModule;