// 全部表结构（改表先看这里，每张表注明归属与用途）。
// 归属链：books → entities/images/maps/sandbox_maps/map_backups（book_id）；
// maps → map_features/map_chapters/chapter_points/chapter_links/
// feature_state_changes/map_snapshot（map_id）；sandbox_maps → sandbox_elements。
// 删书时 deleteBook 按这条链一次清完；新增带 book_id/map_id 的表必须同步补进
// deleteBook、整书包导出/导入（imageRegistry.ts）与 compareBooks 对照。
// 数据模型与操作手册见仓库根目录 AI-GUIDE.md。
import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const books = sqliteTable("books", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  genre: text("genre").notNull().default(""),
  status: text("status").notNull().default("构思中"),
  platform: text("platform").notNull().default(""),
  targetWords: integer("target_words").notNull().default(0),
  pitch: text("pitch").notNull().default(""),
  coreSetting: text("core_setting").notNull().default(""),
  audience: text("audience").notNull().default(""),
  ending: text("ending").notNull().default(""),
  endingLocked: integer("ending_locked").notNull().default(0),
  coverKey: text("cover_key"),
  // 图片编号（images 登记表 id）：记录只存编号，封面本体由登记表统一管理；
  // coverKey 为兼容旧代码保留的本体 key 镜像，由登记表同步。
  coverImageId: text("cover_image_id"),
  sourcePackageId: text("source_package_id"),
  // 书的稳定身份（整书包 bookUuid）：导出/导入判重用；复制/另存副本换新 uuid。
  bookUuid: text("book_uuid"),
  // 最近一次导出/导入时的内容指纹（规范化内容 SHA-256），判重时与现算指纹对照。
  contentFingerprint: text("content_fingerprint").notNull().default(""),
  archived: integer("archived").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// One flexible table for every per-book module row. `kind` says which module
// owns the row (setting / character / relationship / outline / chapter /
// foreshadow / timeline / material / review / publish / inspiration / map /
// marker / char_image); module-specific fields live in the `data` JSON object.
export const entities = sqliteTable("entities", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  bookId: integer("book_id"),
  kind: text("kind").notNull(),
  title: text("title").notNull().default(""),
  category: text("category").notNull().default(""),
  status: text("status").notNull().default(""),
  body: text("body").notNull().default(""),
  tags: text("tags").notNull().default(""),
  sortOrder: real("sort_order").notNull().default(0),
  data: text("data").notNull().default("{}"),
  imageKey: text("image_key"),
  // 图片编号（images 登记表 id）：记录只存编号不存链接；imageKey 为镜像。
  imageId: text("image_id"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// Metadata mapping for the three-tier image pipeline: every original image
// (AI-generated or uploaded, avg ~600KB) gets a derived thumb (~320px WebP,
// card walls / graph / map avatars) and medium (~800px WebP, detail views);
// the original is only fetched when the user opens the full-size view.
// blurData is a tiny LQIP placeholder (16px, a few hundred bytes) shown
// while the real variant loads.
export const imageVariants = sqliteTable("image_variants", {
  originalKey: text("original_key").primaryKey(),
  thumbKey: text("thumb_key").notNull(),
  mediumKey: text("medium_key").notNull(),
  width: integer("width").notNull().default(0),
  height: integer("height").notNull().default(0),
  originalBytes: integer("original_bytes").notNull().default(0),
  thumbBytes: integer("thumb_bytes").notNull().default(0),
  mediumBytes: integer("medium_bytes").notNull().default(0),
  blurData: text("blur_data").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// 图片统一登记表（2026-12-21 Wong 批准改造）：每本书自包含，图片本体存
// blobs，这里登记编号/所属书/文件名/尺寸/用途/三档变体（原图+thumb+medium）。
// 记录（books.cover_image_id / entities.image_id）只存图片编号，不存链接；
// 导出整本书包 = 数据 + images/ 本体 + images-manifest 对照表，导入编号不变。
export const images = sqliteTable("images", {
  id: text("id").primaryKey(),
  bookId: integer("book_id"),
  filename: text("filename").notNull().default(""),
  mimeType: text("mime_type").notNull().default(""),
  width: integer("width").notNull().default(0),
  height: integer("height").notNull().default(0),
  bytes: integer("bytes").notNull().default(0),
  contentHash: text("content_hash").notNull().default(""),
  purpose: text("purpose").notNull().default(""),
  ownerKind: text("owner_kind").notNull().default(""),
  ownerId: integer("owner_id"),
  blobKey: text("blob_key").notNull(),
  thumbKey: text("thumb_key").notNull().default(""),
  mediumKey: text("medium_key").notNull().default(""),
  thumbBytes: integer("thumb_bytes").notNull().default(0),
  mediumBytes: integer("medium_bytes").notNull().default(0),
  blurData: text("blur_data").notNull().default(""),
  source: text("source").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// 图片登记迁移前备份：收编存量图之前先把当时的引用清单整份存这里，可回溯。
export const imageRegistryBackups = sqliteTable("image_registry_backups", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  bookId: integer("book_id"),
  label: text("label").notNull().default(""),
  manifest: text("manifest").notNull().default("{}"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// ---- 世界地图（2026-12-21 由世界地图试验空间整套合并进来，试验空间保留不动）----
// 多地图体系：主世界九宫格相片地图；秘境 / 上层世界 / 自定义以后按需新建，
// 各自独立地点、章节与快照。maps.bookId 归属到书，其余表经 mapId 归属。
export const maps = sqliteTable("maps", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  bookId: integer("book_id").notNull().default(1),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["world", "secret", "upper", "custom"] }).notNull().default("custom"),
  description: text("description").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// 数据层只保留真正需要的数据：地点坐标、名字、三态状态、章节、势力、备注。
// material = 地点图素材 key（相片/AI 生成的透明底地点图）；区域名用无地点图的素材 key，只显示中文名。
export const mapFeatures = sqliteTable("map_features", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  mapId: integer("map_id").notNull().default(1),
  material: text("material").notNull(),
  name: text("name").notNull().default(""),
  x: real("x").notNull().default(0),
  y: real("y").notNull().default(0),
  scale: real("scale").notNull().default(1),
  flip: integer("flip").notNull().default(0),
  // lit 去过（亮色）/ rumor 听闻（灰蒙点+听闻名）/ dark 未知（灰蒙点+问号）
  state: text("state", { enum: ["lit", "rumor", "dark"] }).notNull().default("lit"),
  chapter: integer("chapter").notNull().default(1),
  faction: text("faction").notNull().default(""),
  note: text("note").notNull().default(""),
  zOrder: integer("z_order").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// 章节本体：允许空章节，章节号可稀疏；滑杆只在现有章节之间切换。
export const mapChapters = sqliteTable("map_chapters", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  mapId: integer("map_id").notNull().default(1),
  chapter: integer("chapter").notNull(),
  title: text("title").notNull().default(""),
  note: text("note").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// 每章人物点位：主角沈临渊（hero）为主，陈枣/娇娇为次要标记。
export const chapterPoints = sqliteTable("chapter_points", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  mapId: integer("map_id").notNull().default(1),
  chapter: integer("chapter").notNull(),
  character: text("character").notNull(),
  featureId: integer("feature_id"),
  featureName: text("feature_name").notNull().default(""),
  x: real("x").notNull().default(0),
  y: real("y").notNull().default(0),
  note: text("note").notNull().default(""),
});

// 每章手动连线：只连接同一地图的两个地点，显示为虚线；地点移动时连线跟随地点。
export const chapterLinks = sqliteTable("chapter_links", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  mapId: integer("map_id").notNull().default(1),
  chapter: integer("chapter").notNull(),
  fromFeatureId: integer("from_feature_id").notNull(),
  toFeatureId: integer("to_feature_id").notNull(),
  fromName: text("from_name").notNull().default(""),
  toName: text("to_name").notNull().default(""),
  label: text("label").notNull().default(""),
  // 连线颜色（2026-12-22 Leaflet 合并新增，右键编辑窗可改；旧连线默认朱红）
  color: text("color").notNull().default("#c8452c"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// ---- 沙盒地图（2026-12-22 Leaflet 合并新增；同日沙盒快照并入）----
// 制图工作台：用 SVG 画地图底 + 摆 SVG 构图素材与地点图素材，导出干净构图
// 辅助 AI 生成相片地图。baseKind=world9 的沙盒带底图构图层（原沙盒快照九宫格
// SVG 构图：九格/散布/边界锚点/原快照图引用，JSON 存 composition，随沙盒走）；
// blank 为空白沙盒。可编辑元素层存 sandbox_elements，每条标明素材归属类型
// materialKind（svg=沙盒构图素材 / place=地点图素材），服务端按归属校验落点。
export const sandboxMaps = sqliteTable("sandbox_maps", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  bookId: integer("book_id").notNull().default(1),
  name: text("name").notNull(),
  baseKind: text("base_kind", { enum: ["blank", "world9"] }).notNull().default("blank"),
  sourceMapId: integer("source_map_id"),
  composition: text("composition").notNull().default("{}"),
  compositionSavedAt: integer("composition_saved_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const sandboxElements = sqliteTable("sandbox_elements", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sandboxId: integer("sandbox_id").notNull(),
  material: text("material").notNull(),
  // 素材归属类型：svg 沙盒构图素材 / place 地点图素材（同 key 靠它区分资产）
  materialKind: text("material_kind", { enum: ["svg", "place"] }).notNull().default("svg"),
  name: text("name").notNull().default(""),
  x: real("x").notNull().default(0),
  y: real("y").notNull().default(0),
  scale: real("scale").notNull().default(1),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// 地点三态的逐章变化记录（状态只进不退：未知→听闻→去过）。
export const featureStateChanges = sqliteTable("feature_state_changes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  mapId: integer("map_id").notNull().default(1),
  chapter: integer("chapter").notNull(),
  featureId: integer("feature_id").notNull(),
  state: text("state", { enum: ["lit", "rumor", "dark"] }).notNull(),
});

// SVG 快照持久化：图片存 blobs（主世界 snapshot-cell-0..8，其余 snapshot-{mapId}-cell-{i}），
// 这里存保存时间，每张地图一行（id = mapId）。
export const mapSnapshot = sqliteTable("map_snapshot", {
  id: integer("id").primaryKey(),
  mapId: integer("map_id").notNull().default(1),
  savedAt: integer("saved_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// 地点图/人物图素材使用记录：浮窗里常用、最近用的排前面（按书统计）。
export const mapMaterialUsage = sqliteTable("map_material_usage", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  bookId: integer("book_id").notNull().default(1),
  kind: text("kind", { enum: ["place", "figure"] }).notNull().default("place"),
  materialKey: text("material_key").notNull(),
  useCount: integer("use_count").notNull().default(0),
  lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// 版本化备份：每次点击新增一份，永不覆盖旧备份。manifest=清单与数量校验，payload=可恢复数据。
export const mapBackups = sqliteTable("map_backups", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  bookId: integer("book_id").notNull().default(1),
  label: text("label").notNull().default(""),
  manifest: text("manifest").notNull().default("{}"),
  payload: text("payload").notNull().default("{}"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

// 大本体分块存入暂存（2026-12-22）：原图单次 base64 存入会确认超时，
// 页面切块逐块传，服务端集齐后拼装存入 blobs 并清掉暂存行。
export const bodyUploadChunks = sqliteTable("body_upload_chunks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  uploadId: text("upload_id").notNull(),
  chunkIndex: integer("chunk_index").notNull(),
  totalChunks: integer("total_chunks").notNull(),
  blobKey: text("blob_key").notNull(),
  mimeType: text("mime_type").notNull().default("image/webp"),
  allowOverwrite: integer("allow_overwrite").notNull().default(0),
  data: text("data").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});
