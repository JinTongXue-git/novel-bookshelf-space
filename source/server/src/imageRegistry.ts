// 图片统一登记 + 整本书包导出/导入（2026-12-21 Wong 批准改造；
// 2026-12-22 修复同空间导入夺图 + 复制不带地图）。
//
// 结构：每本书自包含。图片本体存 blobs，`images` 登记表统一管理
// 编号/所属书/文件名/尺寸/用途/三档变体（原图+thumb+medium）；
// 记录（books.cover_image_id / entities.image_id）只存图片编号，
// cover_key/image_key 只是登记表 blobKey 的镜像，不再是独立链接。
//
// 隔离铁律（2026-12-22）：
// 1. 登记行只属于一本书。导入/复制时编号冲突一律生成新编号、
//    改写全部引用（封面/条目/data 深层字符串/地图快照），
//    绝不 update 别的书的登记行，原书登记归属纹丝不动。
// 2. 本体不共用：页面导入 zip 时本体逐张存到新 key（putImageBody
//    发现 key 已被登记就自动换新 key 存，绝不覆盖原书本体），
//    导入登记指向新本体；页面复制一本书时按 bodyCopyPlan 把本体
//    逐张复制到新书专属 key 再 rebindImageBodies 换绑。
//    服务端读不到 blob 字节（getUrl 是相对路径），所以纯 action
//    导入/复制先分离登记、共享本体 key，planBookBodyCopy 可查出
//    共享清单，页面补齐复制后换绑，共享数归零。
// 3. 地图随书走：复制/导入都整套复制地图/地点（坐标/三态）/
//    章节/人物位置点/连线/三态变化/快照引用，快照本体由页面
//    按 snapshotTargets 存到新地图 key。
// 一键导出整本书 = 数据（book/entities/maps）+ images/ 全部照片
// 本体 + images-manifest 对照表；导入恢复为一本自包含的新书。

import { defineAction, z, type Ctx } from "@hatch/space-sdk";
import { asc, eq, inArray, or } from "drizzle-orm";
import * as schema from "./schema";
import { materialOwnershipManifest } from "./materialOwnership";
import { MAP_ASSET_BODIES } from "./mapAssetBodies";

export type ImageRow = typeof schema.images.$inferSelect;

export function newImageId(): string {
  return `img-${crypto.randomUUID()}`;
}

function extOf(mimeType: string, blobKey: string): string {
  const fromKey = blobKey.split(".").pop()?.toLowerCase() ?? "";
  if (/^[a-z0-9]{2,5}$/.test(fromKey) && !fromKey.includes("/")) return fromKey;
  if (mimeType === "image/webp") return "webp";
  if (mimeType === "image/png") return "png";
  if (mimeType === "image/gif") return "gif";
  return "jpg";
}

export function filenameFor(id: string, mimeType: string, blobKey: string): string {
  return `${id}.${extOf(mimeType, blobKey)}`;
}

async function blobUrl(ctx: Ctx, key: string | null | undefined): Promise<string | null> {
  if (!key) return null;
  try {
    return await ctx.blobs.getUrl(key);
  } catch {
    return null;
  }
}

/** 并行批量执行（保序）：打包/导出路径上逐张串行 head/getUrl 是慢的主因，
 *  通用管线一律批量并行（所有书共用，不针对某一本书）。 */
async function mapPool<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failure: unknown = null;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      if (failure) return;
      const i = next++;
      if (i >= items.length) return;
      try {
        results[i] = await fn(items[i] as T, i);
      } catch (e) {
        if (!failure) failure = e;
        return;
      }
    }
  });
  await Promise.all(workers);
  if (failure) throw failure;
  return results;
}

/** 新书专属本体 key：本体复制后住在这里，与原书彻底分开。 */
export function bookImageBodyKey(
  bookId: number,
  imageId: string,
  tier: "original" | "thumb" | "medium",
  mimeType: string,
  fromKey: string,
): string {
  const ext = extOf(mimeType, fromKey);
  return tier === "original"
    ? `books/${bookId}/images/${imageId}.${ext}`
    : `books/${bookId}/images/${imageId}.${tier}.${ext}`;
}

export function snapshotKeyFor(mapId: number, index: number): string {
  return mapId === 1 ? `snapshot-cell-${index}` : `snapshot-${mapId}-cell-${index}`;
}

/** 沙盒构图图（刷新保存的干净构图分格图）blob key，与 mapActions 同一规则。 */
export function compositionKeyFor(sandboxId: number, index: number): string {
  return `sandbox-${sandboxId}-composition-cell-${index}`;
}

function isSnapshotKey(key: string): boolean {
  return /^snapshot-(\d+-)?cell-\d+$/.test(key);
}

/** 深层改写 data JSON 里与旧图片编号/旧本体 key 精确相等的字符串引用。 */
export function deepReplaceStrings(value: unknown, map: Map<string, string>): unknown {
  if (typeof value === "string") return map.get(value) ?? value;
  if (Array.isArray(value)) return value.map((v) => deepReplaceStrings(v, map));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = deepReplaceStrings(v, map);
    }
    return out;
  }
  return value;
}

/** 把一张已存入 blobs 的图片登记进统一登记表（幂等：同书同 blobKey 只登记一次）。 */
export async function registerBlobImage(
  ctx: Ctx,
  args: {
    bookId: number | null;
    blobKey: string;
    purpose: string;
    ownerKind: string;
    ownerId: number | null;
    source: string;
    filename?: string;
  },
): Promise<ImageRow> {
  const db = ctx.db<typeof schema>();
  const existing = (await db.select().from(schema.images).where(eq(schema.images.blobKey, args.blobKey)))
    .find((r) => r.bookId === args.bookId);
  const head = await ctx.blobs.head(args.blobKey).catch(() => null);
  const [variant] = await db
    .select()
    .from(schema.imageVariants)
    .where(eq(schema.imageVariants.originalKey, args.blobKey));
  const now = new Date();
  const mimeType = head?.contentType ?? existing?.mimeType ?? "";
  const values = {
    bookId: args.bookId,
    filename: args.filename || existing?.filename || filenameFor(existing?.id ?? "pending", mimeType, args.blobKey),
    mimeType,
    width: variant?.width ?? existing?.width ?? 0,
    height: variant?.height ?? existing?.height ?? 0,
    bytes: head?.sizeBytes ?? variant?.originalBytes ?? existing?.bytes ?? 0,
    contentHash: head?.etag ?? existing?.contentHash ?? "",
    purpose: args.purpose || existing?.purpose || "",
    ownerKind: args.ownerKind || existing?.ownerKind || "",
    ownerId: args.ownerId ?? existing?.ownerId ?? null,
    blobKey: args.blobKey,
    thumbKey: variant?.thumbKey ?? existing?.thumbKey ?? "",
    mediumKey: variant?.mediumKey ?? existing?.mediumKey ?? "",
    thumbBytes: variant?.thumbBytes ?? existing?.thumbBytes ?? 0,
    mediumBytes: variant?.mediumBytes ?? existing?.mediumBytes ?? 0,
    blurData: variant?.blurData ?? existing?.blurData ?? "",
    source: args.source || existing?.source || "",
    updatedAt: now,
  };
  if (existing) {
    await db.update(schema.images).set(values).where(eq(schema.images.id, existing.id));
    return { ...existing, ...values };
  }
  const id = newImageId();
  const row: ImageRow = {
    id,
    ...values,
    filename: args.filename || filenameFor(id, mimeType, args.blobKey),
    createdAt: now,
  };
  await db.insert(schema.images).values(row);
  return row;
}

/**
 * 为另一本书复制一行图片登记：新编号、绑定新书/新主人，
 * 本体 key 默认沿用（页面复制本体后 rebind 换绑），原行不动。
 */
export async function copyImageRegistration(
  ctx: Ctx,
  row: ImageRow,
  args: { bookId: number | null; ownerKind: string; ownerId: number | null; purpose?: string },
): Promise<ImageRow> {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const id = newImageId();
  const copy: ImageRow = {
    ...row,
    id,
    bookId: args.bookId,
    filename: filenameFor(id, row.mimeType, row.blobKey),
    purpose: args.purpose || row.purpose,
    ownerKind: args.ownerKind,
    ownerId: args.ownerId,
    source: "copy",
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(schema.images).values(copy);
  return copy;
}

/**
 * 解析记录的图片引用：优先图片编号（登记表），兼容旧 imageKey（自动收编登记）。
 * 编号属于别的书时复制一行新登记绑到本书，绝不改指原书的登记行。
 * 返回要写进记录的 { imageId, imageKey }（imageKey 为本体 key 镜像）。
 */
export async function resolveImageRef(
  ctx: Ctx,
  args: {
    bookId: number | null;
    imageId?: string | null;
    imageKey?: string | null;
    purpose: string;
    ownerKind: string;
    ownerId: number | null;
  },
): Promise<{ imageId: string | null; imageKey: string | null }> {
  const db = ctx.db<typeof schema>();
  if (args.imageId) {
    const [row] = await db.select().from(schema.images).where(eq(schema.images.id, args.imageId));
    if (row) {
      if (row.bookId !== args.bookId) {
        // 跨书引用：复制登记行绑到本书，原书登记纹丝不动。
        // 本书已有同本体登记则复用，避免重复行。
        const sameBook = (await db.select().from(schema.images).where(eq(schema.images.blobKey, row.blobKey)))
          .find((r) => r.bookId === args.bookId);
        if (sameBook) return { imageId: sameBook.id, imageKey: sameBook.blobKey };
        const copy = await copyImageRegistration(ctx, row, {
          bookId: args.bookId, ownerKind: args.ownerKind, ownerId: args.ownerId, purpose: args.purpose,
        });
        return { imageId: copy.id, imageKey: copy.blobKey };
      }
      if (row.ownerId !== args.ownerId || row.purpose !== args.purpose || row.ownerKind !== args.ownerKind) {
        await db
          .update(schema.images)
          .set({ ownerKind: args.ownerKind, ownerId: args.ownerId, purpose: args.purpose, updatedAt: new Date() })
          .where(eq(schema.images.id, row.id));
      }
      return { imageId: row.id, imageKey: row.blobKey };
    }
    // 编号不存在（例如书包还没导入本体）：保留编号，key 待导入后对上。
    return { imageId: args.imageId, imageKey: args.imageKey ?? null };
  }
  if (args.imageKey) {
    const row = await registerBlobImage(ctx, {
      bookId: args.bookId,
      blobKey: args.imageKey,
      purpose: args.purpose,
      ownerKind: args.ownerKind,
      ownerId: args.ownerId,
      source: "existing",
    });
    return { imageId: row.id, imageKey: row.blobKey };
  }
  return { imageId: null, imageKey: null };
}

export async function syncImageVariantsToRegistry(
  ctx: Ctx,
  originalKey: string,
  v: { thumbKey: string; mediumKey: string; width: number; height: number; originalBytes: number; thumbBytes: number; mediumBytes: number; blurData: string },
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.images).where(eq(schema.images.blobKey, originalKey));
  for (const row of rows) {
    await db
      .update(schema.images)
      .set({
        thumbKey: v.thumbKey,
        mediumKey: v.mediumKey,
        width: v.width || row.width,
        height: v.height || row.height,
        bytes: v.originalBytes || row.bytes,
        thumbBytes: v.thumbBytes,
        mediumBytes: v.mediumBytes,
        blurData: v.blurData || row.blurData,
        updatedAt: new Date(),
      })
      .where(eq(schema.images.id, row.id));
  }
}

/** 一本书的全部图片登记行（封面/人物/图鉴/素材 + 地图相片 map-*，整书包全带走）。 */
export async function referencedImages(ctx: Ctx, bookId: number): Promise<ImageRow[]> {
  const db = ctx.db<typeof schema>();
  return db.select().from(schema.images).where(eq(schema.images.bookId, bookId)).orderBy(asc(schema.images.id));
}

function imageEntry(row: ImageRow) {
  return {
    id: row.id,
    bookId: row.bookId,
    filename: row.filename || filenameFor(row.id, row.mimeType, row.blobKey),
    mimeType: row.mimeType,
    width: row.width,
    height: row.height,
    bytes: row.bytes,
    contentHash: row.contentHash,
    purpose: row.purpose,
    ownerKind: row.ownerKind,
    ownerId: row.ownerId,
    blobKey: row.blobKey,
    thumbKey: row.thumbKey,
    mediumKey: row.mediumKey,
    thumbBytes: row.thumbBytes,
    mediumBytes: row.mediumBytes,
    blurData: row.blurData,
    source: row.source,
  };
}

const imageEntryShape = z.object({
  id: z.string(),
  bookId: z.number().nullable(),
  filename: z.string(),
  mimeType: z.string(),
  width: z.number(),
  height: z.number(),
  bytes: z.number(),
  contentHash: z.string(),
  purpose: z.string(),
  ownerKind: z.string(),
  ownerId: z.number().nullable(),
  blobKey: z.string(),
  thumbKey: z.string(),
  mediumKey: z.string(),
  thumbBytes: z.number(),
  mediumBytes: z.number(),
  blurData: z.string(),
  source: z.string(),
  originalUrl: z.string().nullable(),
  thumbUrl: z.string().nullable(),
  mediumUrl: z.string().nullable(),
  assetId: z.string().default(""),
  category: z.string().default(""),
  path: z.string().default(""),
  referencedBy: z.string().default(""),
  materialKind: z.string().default("photo"),
  scope: z.string().default("book"),
  transparent: z.boolean().default(false),
  hash: z.string().default(""),
  files: z.object({ original: z.string(), thumb: z.string(), medium: z.string() })
    .default({ original: "", thumb: "", medium: "" }),
});

async function imageEntryWithUrls(ctx: Ctx, row: ImageRow) {
  const [originalUrl, thumbUrl, mediumUrl] = await Promise.all([
    blobUrl(ctx, row.blobKey),
    blobUrl(ctx, row.thumbKey),
    blobUrl(ctx, row.mediumKey),
  ]);
  return {
    ...imageEntry(row),
    assetId: row.id, category: "", path: "", referencedBy: "",
    materialKind: "photo", scope: "book", transparent: false, hash: row.contentHash,
    files: { original: "", thumb: "", medium: "" },
    originalUrl, thumbUrl, mediumUrl,
  };
}

/**
 * 已知孤儿图恢复清单：2026-12-21 22:42 导出清单里有 133 张引用，
 * 其中《青崖剑诀》·沈临渊所修（entity 141）的图后来引用被清掉，
 * 本体与派生图仍在 blobs。收编时把这张一并登记并恢复引用，不丢图。
 */
const RECOVERED_ORPHANS: { blobKey: string; ownerTitle: string; purpose: string }[] = [
  {
    blobKey: "generated/9ce93489-0225-418e-9d6b-62d74a94d845.webp",
    ownerTitle: "《青崖剑诀》·沈临渊所修",
    purpose: "technique_atlas",
  },
];

function parseData(raw: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/* ---------- 本体复制计划与换绑（页面执行复制，服务端只管登记） ---------- */

export interface BodyCopyPlanEntry {
  imageId: string;
  tier: "original" | "thumb" | "medium";
  fromKey: string;
  fromUrl: string | null;
  toKey: string;
  mimeType: string;
  alreadyCopied: boolean;
}

/**
 * 查一本书与别的书共享本体 key 的图片，给出复制到新书专属 key 的计划。
 * 页面逐张 fetch fromUrl → putImageBody(toKey) → rebindImageBodies 换绑。
 */
export async function planSharedBodyCopy(
  ctx: Ctx,
  bookId: number,
): Promise<{ sharedImages: number; plan: BodyCopyPlanEntry[] }> {
  const db = ctx.db<typeof schema>();
  const mine = await db.select().from(schema.images).where(eq(schema.images.bookId, bookId));
  // 只取 key 列判共享，不把全表（含 blurData）整份拉回来。
  const all = await db.select({
    bookId: schema.images.bookId, blobKey: schema.images.blobKey,
    thumbKey: schema.images.thumbKey, mediumKey: schema.images.mediumKey,
  }).from(schema.images);
  const otherKeys = new Set<string>();
  for (const r of all) {
    if (r.bookId === bookId) continue;
    if (r.blobKey) otherKeys.add(r.blobKey);
    if (r.thumbKey) otherKeys.add(r.thumbKey);
    if (r.mediumKey) otherKeys.add(r.mediumKey);
  }
  const pending: { imageId: string; tier: BodyCopyPlanEntry["tier"]; key: string; mimeType: string; bytes: number }[] = [];
  let sharedImages = 0;
  for (const row of mine) {
    const tiers: { tier: BodyCopyPlanEntry["tier"]; key: string; mimeType: string; bytes: number }[] = [
      { tier: "original", key: row.blobKey, mimeType: row.mimeType || "image/webp", bytes: row.bytes },
      { tier: "thumb", key: row.thumbKey, mimeType: "image/webp", bytes: row.thumbBytes },
      { tier: "medium", key: row.mediumKey, mimeType: "image/webp", bytes: row.mediumBytes },
    ];
    let shared = false;
    for (const t of tiers) {
      if (!t.key || !otherKeys.has(t.key)) continue;
      shared = true;
      pending.push({ imageId: row.id, ...t });
    }
    if (shared) sharedImages += 1;
  }
  const plan = await mapPool(pending, 16, async (t) => {
    const toKey = bookImageBodyKey(bookId, t.imageId, t.tier, t.mimeType, t.key);
    const [head, fromUrl] = await Promise.all([
      ctx.blobs.head(toKey).catch(() => null),
      blobUrl(ctx, t.key),
    ]);
    return {
      imageId: t.imageId,
      tier: t.tier,
      fromKey: t.key,
      fromUrl,
      toKey,
      mimeType: t.mimeType,
      alreadyCopied: head != null && (t.bytes === 0 || head.sizeBytes === t.bytes),
    };
  });
  return { sharedImages, plan };
}

/**
 * 本体复制完成后换绑：登记行改指新本体 key，封面/条目镜像同步，
 * imageVariants 为新原图 key 建行。只动本书的行，逐张 head 核对新本体。
 */
export async function rebindImageBodies(
  ctx: Ctx,
  bookId: number,
  bindings: { imageId: string; blobKey?: string; thumbKey?: string; mediumKey?: string }[],
): Promise<{ rebound: number; missing: string[] }> {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  let rebound = 0;
  const missing: string[] = [];
  for (const b of bindings) {
    const [row] = await db.select().from(schema.images).where(eq(schema.images.id, b.imageId));
    if (!row || row.bookId !== bookId) {
      missing.push(b.imageId);
      continue;
    }
    const next = {
      blobKey: b.blobKey || row.blobKey,
      thumbKey: b.thumbKey || row.thumbKey,
      mediumKey: b.mediumKey || row.mediumKey,
    };
    let ok = true;
    for (const key of [next.blobKey, next.thumbKey, next.mediumKey]) {
      if (!key) continue;
      const head = await ctx.blobs.head(key).catch(() => null);
      if (!head) ok = false;
    }
    if (!ok) {
      missing.push(b.imageId);
      continue;
    }
    await db.update(schema.images).set({ ...next, updatedAt: now }).where(eq(schema.images.id, row.id));
    const [book] = await db.select().from(schema.books).where(eq(schema.books.id, bookId));
    if (book?.coverImageId === row.id) {
      await db.update(schema.books).set({ coverKey: next.blobKey, updatedAt: now }).where(eq(schema.books.id, bookId));
    }
    const ents = await db.select().from(schema.entities).where(eq(schema.entities.bookId, bookId));
    for (const e of ents) {
      if (e.imageId === row.id && e.imageKey !== next.blobKey) {
        await db.update(schema.entities).set({ imageKey: next.blobKey, updatedAt: now }).where(eq(schema.entities.id, e.id));
      }
    }
    if (next.thumbKey && next.mediumKey) {
      const variantValues = {
        originalKey: next.blobKey,
        thumbKey: next.thumbKey,
        mediumKey: next.mediumKey,
        width: row.width,
        height: row.height,
        originalBytes: row.bytes,
        thumbBytes: row.thumbBytes,
        mediumBytes: row.mediumBytes,
        blurData: row.blurData,
        updatedAt: now,
      };
      await db
        .insert(schema.imageVariants)
        .values({ ...variantValues, createdAt: now })
        .onConflictDoUpdate({ target: schema.imageVariants.originalKey, set: variantValues });
    }
    rebound += 1;
  }
  return { rebound, missing };
}

/* ---------- 地图整套复制/导入 ---------- */

export interface SnapshotTarget {
  mapId: number;
  index: number;
  filename: string;
  fromKey: string;
  fromUrl: string | null;
  toKey: string;
}

export interface CompositionTarget {
  sandboxId: number;
  index: number;
  filename: string;
  fromKey: string;
  fromUrl: string | null;
  toKey: string;
}

export interface MapsCopyResult {
  maps: number;
  mapFeatures: number;
  mapChapters: number;
  chapterPoints: number;
  chapterLinks: number;
  stateChanges: number;
  snapshotTargets: SnapshotTarget[];
  compositionTargets: CompositionTarget[];
  mapIdMap?: Map<number, number>;
}

const str = (v: unknown, d = "") => (typeof v === "string" ? v : d);
const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const nullableStr = (v: unknown) => (typeof v === "string" && v ? v : null);

/**
 * 把书包 maps 数据整套插入到一本书名下：地图/地点/章节/位置点/连线/
 * 三态变化/快照引用，id 全部重映射。快照本体不在服务端复制，
 * 返回 snapshotTargets 供页面把本体存到新地图 key。
 */
export async function insertMapsFromPackage(
  ctx: Ctx,
  bookId: number,
  mapsIn: Record<string, unknown>,
  keyMap: Map<string, string>,
): Promise<MapsCopyResult> {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const mapsList = Array.isArray(mapsIn.maps) ? (mapsIn.maps as Record<string, unknown>[]) : [];
  const mapIdMap = new Map<number, number>();
  for (const mp of mapsList) {
    const kindRaw = str(mp.kind, "custom");
    const kind = (["world", "secret", "upper", "custom"].includes(kindRaw) ? kindRaw : "custom") as "world" | "secret" | "upper" | "custom";
    const [ins] = await db
      .insert(schema.maps)
      .values({ bookId, name: str(mp.name, "地图"), kind, description: str(mp.description), createdAt: now })
      .returning();
    if (ins && typeof mp.id === "number") mapIdMap.set(mp.id, ins.id);
  }
  const featureIdMap = new Map<number, number>();
  const featuresIn = Array.isArray(mapsIn.features) ? (mapsIn.features as Record<string, unknown>[]) : [];
  const featureRows: { oldId: unknown; values: typeof schema.mapFeatures.$inferInsert }[] = [];
  for (const f of featuresIn) {
    const mapId = typeof f.mapId === "number" ? mapIdMap.get(f.mapId) : undefined;
    if (mapId == null) continue;
    const stateRaw = str(f.state, "lit");
    const state = (["lit", "rumor", "dark"].includes(stateRaw) ? stateRaw : "lit") as "lit" | "rumor" | "dark";
    featureRows.push({
      oldId: f.id,
      values: {
        mapId, material: str(f.material), name: str(f.name),
        x: num(f.x), y: num(f.y), scale: num(f.scale, 1), flip: num(f.flip),
        state, chapter: num(f.chapter, 1), faction: str(f.faction),
        note: str(f.note), zOrder: num(f.zOrder), createdAt: now,
      },
    });
  }
  let mapFeatures = 0;
  for (let i = 0; i < featureRows.length; i += 50) {
    const chunk = featureRows.slice(i, i + 50);
    const inserted = await db.insert(schema.mapFeatures)
      .values(chunk.map((r) => r.values)).returning({ id: schema.mapFeatures.id });
    inserted.forEach((ins, j) => {
      mapFeatures += 1;
      const oldId = chunk[j]?.oldId;
      if (typeof oldId === "number") featureIdMap.set(oldId, ins.id);
    });
  }
  const chaptersIn = Array.isArray(mapsIn.chapters) ? (mapsIn.chapters as Record<string, unknown>[]) : [];
  const chapterRows = chaptersIn.flatMap((c) => {
    const mapId = typeof c.mapId === "number" ? mapIdMap.get(c.mapId) : undefined;
    return mapId == null ? [] : [{
      mapId, chapter: num(c.chapter), title: str(c.title), note: str(c.note), createdAt: now,
    }];
  });
  for (let i = 0; i < chapterRows.length; i += 100) {
    await db.insert(schema.mapChapters).values(chapterRows.slice(i, i + 100));
  }
  const mapChapters = chapterRows.length;
  const pointsIn = Array.isArray(mapsIn.chapterPoints) ? (mapsIn.chapterPoints as Record<string, unknown>[]) : [];
  const pointRows = pointsIn.flatMap((p) => {
    const mapId = typeof p.mapId === "number" ? mapIdMap.get(p.mapId) : undefined;
    return mapId == null ? [] : [{
      mapId, chapter: num(p.chapter), character: str(p.character),
      featureId: typeof p.featureId === "number" ? (featureIdMap.get(p.featureId) ?? null) : null,
      featureName: str(p.featureName), x: num(p.x), y: num(p.y), note: str(p.note),
    }];
  });
  for (let i = 0; i < pointRows.length; i += 100) {
    await db.insert(schema.chapterPoints).values(pointRows.slice(i, i + 100));
  }
  const chapterPoints = pointRows.length;
  const linksIn = Array.isArray(mapsIn.chapterLinks) ? (mapsIn.chapterLinks as Record<string, unknown>[]) : [];
  const linkRows = linksIn.flatMap((l) => {
    const mapId = typeof l.mapId === "number" ? mapIdMap.get(l.mapId) : undefined;
    const fromId = typeof l.fromFeatureId === "number" ? featureIdMap.get(l.fromFeatureId) : undefined;
    const toId = typeof l.toFeatureId === "number" ? featureIdMap.get(l.toFeatureId) : undefined;
    return mapId == null || fromId == null || toId == null ? [] : [{
      mapId, chapter: num(l.chapter), fromFeatureId: fromId, toFeatureId: toId,
      fromName: str(l.fromName), toName: str(l.toName), label: str(l.label),
      color: str(l.color, "#c8452c") || "#c8452c", createdAt: now,
    }];
  });
  for (let i = 0; i < linkRows.length; i += 100) {
    await db.insert(schema.chapterLinks).values(linkRows.slice(i, i + 100));
  }
  const chapterLinks = linkRows.length;
  const changesIn = Array.isArray(mapsIn.stateChanges) ? (mapsIn.stateChanges as Record<string, unknown>[]) : [];
  const changeRows = changesIn.flatMap((c) => {
    const mapId = typeof c.mapId === "number" ? mapIdMap.get(c.mapId) : undefined;
    const featureId = typeof c.featureId === "number" ? featureIdMap.get(c.featureId) : undefined;
    if (mapId == null || featureId == null) return [];
    const stateRaw = str(c.state, "lit");
    const state = (["lit", "rumor", "dark"].includes(stateRaw) ? stateRaw : "lit") as "lit" | "rumor" | "dark";
    return [{ mapId, chapter: num(c.chapter), featureId, state }];
  });
  for (let i = 0; i < changeRows.length; i += 100) {
    await db.insert(schema.featureStateChanges).values(changeRows.slice(i, i + 100));
  }
  const stateChanges = changeRows.length;
  // 沙盒地图随书包整套走：底图构图层 composition（原快照九宫格散布锚点）+
  // 可编辑元素（标素材归属 materialKind）；sourceMapId 按地图 id 映射改写。
  const sandboxIn = Array.isArray(mapsIn.sandboxMaps) ? (mapsIn.sandboxMaps as Record<string, unknown>[]) : [];
  const sandboxIdMap = new Map<number, number>();
  for (const sb of sandboxIn) {
    const baseKind = sb.baseKind === "world9" ? "world9" as const : "blank" as const;
    const composition = sb.composition && typeof sb.composition === "object"
      ? JSON.stringify(sb.composition) : "{}";
    const [ins] = await db.insert(schema.sandboxMaps)
      .values({
        bookId, name: str(sb.name, "沙盒"), baseKind,
        sourceMapId: typeof sb.sourceMapId === "number"
          ? (mapIdMap.get(sb.sourceMapId) ?? null) : null,
        composition,
        compositionSavedAt: typeof sb.compositionSavedAt === "string" && sb.compositionSavedAt
          ? new Date(sb.compositionSavedAt) : null,
        createdAt: now,
      }).returning();
    if (!ins) continue;
    if (typeof sb.id === "number") sandboxIdMap.set(sb.id, ins.id);
    const elements = Array.isArray(sb.elements) ? (sb.elements as Record<string, unknown>[]) : [];
    const elementRows = elements.map((el) => ({
      sandboxId: ins.id, material: str(el.material),
      materialKind: el.materialKind === "place" ? "place" as const : "svg" as const,
      name: str(el.name),
      x: num(el.x), y: num(el.y), scale: num(el.scale, 1), createdAt: now,
    }));
    for (let i = 0; i < elementRows.length; i += 100) {
      await db.insert(schema.sandboxElements).values(elementRows.slice(i, i + 100));
    }
  }
  const snapshotMetaIn = Array.isArray(mapsIn.snapshotMeta) ? (mapsIn.snapshotMeta as Record<string, unknown>[]) : [];
  for (const s of snapshotMetaIn) {
    const mapId = typeof s.mapId === "number" ? mapIdMap.get(s.mapId) : undefined;
    if (mapId == null) continue;
    await db
      .insert(schema.mapSnapshot)
      .values({ id: mapId, mapId, savedAt: now })
      .onConflictDoUpdate({ target: schema.mapSnapshot.id, set: { mapId, savedAt: now } });
  }
  // 快照本体：源 key 经 keyMap（页面存入时的实际 key）定位，
  // 目标是新地图 id 对应的 key，页面逐张存过去。
  const snapshotImagesIn = Array.isArray(mapsIn.snapshotImages) ? (mapsIn.snapshotImages as Record<string, unknown>[]) : [];
  const snapshotTargets: SnapshotTarget[] = [];
  for (const s of snapshotImagesIn) {
    const oldMapId = typeof s.mapId === "number" ? s.mapId : null;
    const newMapId = oldMapId != null ? mapIdMap.get(oldMapId) : undefined;
    const index = num(s.index);
    const oldKey = str(s.blobKey);
    if (newMapId == null || !oldKey) continue;
    const fromKey = keyMap.get(oldKey) ?? oldKey;
    const toKey = snapshotKeyFor(newMapId, index);
    if (toKey === fromKey) continue;
    snapshotTargets.push({ mapId: newMapId, index, filename: str(s.filename), fromKey, fromUrl: await blobUrl(ctx, fromKey), toKey });
  }
  // 沙盒构图图本体：目标是新沙盒 id 对应的 key，页面逐张存过去。
  const compositionImagesIn = Array.isArray(mapsIn.compositionImages)
    ? (mapsIn.compositionImages as Record<string, unknown>[]) : [];
  const compositionTargets: CompositionTarget[] = [];
  for (const c of compositionImagesIn) {
    const oldSandboxId = typeof c.sandboxId === "number" ? c.sandboxId : null;
    const newSandboxId = oldSandboxId != null ? sandboxIdMap.get(oldSandboxId) : undefined;
    const index = num(c.index);
    const oldKey = str(c.blobKey);
    if (newSandboxId == null || !oldKey) continue;
    const fromKey = keyMap.get(oldKey) ?? oldKey;
    const toKey = compositionKeyFor(newSandboxId, index);
    if (toKey === fromKey) continue;
    compositionTargets.push({
      sandboxId: newSandboxId, index, filename: str(c.filename),
      fromKey, fromUrl: await blobUrl(ctx, fromKey), toKey,
    });
  }
  const backupsIn = Array.isArray(mapsIn.backups) ? (mapsIn.backups as Record<string, unknown>[]) : [];
  const backupRows = backupsIn.map((b) => ({
    bookId, label: str(b.label),
    manifest: JSON.stringify(b.manifest ?? {}),
    payload: JSON.stringify(b.payload ?? {}),
    createdAt: typeof b.createdAt === "string" && b.createdAt ? new Date(b.createdAt) : now,
  }));
  for (let i = 0; i < backupRows.length; i += 50) {
    await db.insert(schema.mapBackups).values(backupRows.slice(i, i + 50));
  }
  const usageIn = Array.isArray(mapsIn.materialUsage) ? (mapsIn.materialUsage as Record<string, unknown>[]) : [];
  const usageRows = usageIn.map((u) => ({
    bookId, kind: u.kind === "figure" ? "figure" as const : "place" as const,
    materialKey: str(u.materialKey), useCount: num(u.useCount),
    lastUsedAt: typeof u.lastUsedAt === "string" && u.lastUsedAt ? new Date(u.lastUsedAt) : now,
  }));
  for (let i = 0; i < usageRows.length; i += 100) {
    await db.insert(schema.mapMaterialUsage).values(usageRows.slice(i, i + 100));
  }
  return {
    maps: mapsList.length, mapFeatures, mapChapters, chapterPoints, chapterLinks,
    stateChanges, snapshotTargets, compositionTargets, mapIdMap,
  };
}

/** 复制一本书的全部地图到另一本书（duplicateBook 用），含素材使用记录。 */
export async function copyMapsForBook(ctx: Ctx, srcBookId: number, dstBookId: number): Promise<MapsCopyResult> {
  const db = ctx.db<typeof schema>();
  const mapsData = await collectMapsData(ctx, srcBookId);
  const result = await insertMapsFromPackage(ctx, dstBookId, mapsData, new Map());
  const usage = await db.select().from(schema.mapMaterialUsage).where(eq(schema.mapMaterialUsage.bookId, srcBookId));
  for (const u of usage) {
    await db.insert(schema.mapMaterialUsage).values({
      bookId: dstBookId, kind: u.kind, materialKey: u.materialKey,
      useCount: u.useCount, lastUsedAt: u.lastUsedAt,
    });
  }
  return result;
}

/** 收集一本书地图全表数据（书包 maps 段的形状）。 */
export async function collectMapsData(ctx: Ctx, bookId: number): Promise<Record<string, unknown>> {
  const db = ctx.db<typeof schema>();
  const mapRows = await db.select().from(schema.maps).where(eq(schema.maps.bookId, bookId)).orderBy(asc(schema.maps.id));
  const mapIds = mapRows.map((m) => m.id);
  const byMap = async <T extends { mapId: number }>(rows: Promise<T[]>): Promise<T[]> =>
    mapIds.length ? rows : [];
  const [features, chapters, points, links, changes, snapshotMeta] = await Promise.all([
    byMap(db.select().from(schema.mapFeatures).where(inArray(schema.mapFeatures.mapId, mapIds)).orderBy(asc(schema.mapFeatures.id))),
    byMap(db.select().from(schema.mapChapters).where(inArray(schema.mapChapters.mapId, mapIds)).orderBy(asc(schema.mapChapters.id))),
    byMap(db.select().from(schema.chapterPoints).where(inArray(schema.chapterPoints.mapId, mapIds)).orderBy(asc(schema.chapterPoints.id))),
    byMap(db.select().from(schema.chapterLinks).where(inArray(schema.chapterLinks.mapId, mapIds)).orderBy(asc(schema.chapterLinks.id))),
    byMap(db.select().from(schema.featureStateChanges).where(inArray(schema.featureStateChanges.mapId, mapIds)).orderBy(asc(schema.featureStateChanges.id))),
    byMap(db.select().from(schema.mapSnapshot).where(inArray(schema.mapSnapshot.mapId, mapIds))),
  ]);
  const snapshotCandidates = mapRows.flatMap((m) =>
    Array.from({ length: m.kind === "world" ? 9 : 1 }, (_, i) => ({ map: m, index: i, key: snapshotKeyFor(m.id, i) })));
  const snapshotImages = (await mapPool(snapshotCandidates, 16, async (c) => {
    const head = await ctx.blobs.head(c.key).catch(() => null);
    if (!head) return null;
    return {
      mapId: c.map.id, mapName: c.map.name, index: c.index, blobKey: c.key,
      filename: `snapshot-map${c.map.id}-cell${c.index}.jpg`,
      bytes: head.sizeBytes, mimeType: head.contentType,
      url: await blobUrl(ctx, c.key),
    } as Record<string, unknown>;
  })).filter((x): x is Record<string, unknown> => x != null);
  const sandboxRows = await db.select().from(schema.sandboxMaps)
    .where(eq(schema.sandboxMaps.bookId, bookId)).orderBy(asc(schema.sandboxMaps.id));
  const sandboxMaps = await mapPool(sandboxRows, 8, async (sb) => {
    const elements = await db.select().from(schema.sandboxElements)
      .where(eq(schema.sandboxElements.sandboxId, sb.id)).orderBy(asc(schema.sandboxElements.id));
    let composition: unknown = {};
    try { composition = JSON.parse(sb.composition) as unknown; } catch { composition = {}; }
    return {
      id: sb.id, name: sb.name, baseKind: sb.baseKind, sourceMapId: sb.sourceMapId,
      composition,
      compositionSavedAt: sb.compositionSavedAt?.toISOString() ?? "",
      elements: elements.map((e) => ({
        material: e.material, materialKind: e.materialKind,
        name: e.name, x: e.x, y: e.y, scale: e.scale,
      })),
    };
  });
  const compositionCandidates = sandboxRows
    .filter((sb) => sb.compositionSavedAt)
    .flatMap((sb) => Array.from(
      { length: sb.baseKind === "world9" ? 9 : 1 },
      (_, i) => ({ sb, index: i, key: compositionKeyFor(sb.id, i) })));
  const compositionImages = (await mapPool(compositionCandidates, 16, async (c) => {
    const head = await ctx.blobs.head(c.key).catch(() => null);
    if (!head) return null;
    return {
      sandboxId: c.sb.id, sandboxName: c.sb.name, index: c.index, blobKey: c.key,
      filename: `sandbox-composition-${c.sb.id}-cell${c.index}.jpg`,
      bytes: head.sizeBytes, mimeType: head.contentType,
      url: await blobUrl(ctx, c.key),
    } as Record<string, unknown>;
  })).filter((x): x is Record<string, unknown> => x != null);
  const [backupRows, usageRows] = await Promise.all([
    db.select().from(schema.mapBackups)
      .where(eq(schema.mapBackups.bookId, bookId)).orderBy(asc(schema.mapBackups.id)),
    db.select().from(schema.mapMaterialUsage)
      .where(eq(schema.mapMaterialUsage.bookId, bookId)).orderBy(asc(schema.mapMaterialUsage.id)),
  ]);
  return {
    sandboxMaps,
    compositionImages,
    backups: backupRows.map((b) => ({
      label: b.label,
      manifest: parseData(b.manifest),
      payload: parseData(b.payload),
      createdAt: b.createdAt.toISOString(),
    })),
    materialUsage: usageRows.map((u) => ({
      kind: u.kind, materialKey: u.materialKey, useCount: u.useCount,
      lastUsedAt: u.lastUsedAt.toISOString(),
    })),
    maps: mapRows.map((m) => ({ id: m.id, name: m.name, kind: m.kind, description: m.description })),
    features: features.map((f) => ({ ...f, createdAt: undefined })),
    chapters: chapters.map((c) => ({ ...c, createdAt: undefined })),
    chapterPoints: points,
    chapterLinks: links.map((l) => ({ ...l, createdAt: undefined })),
    stateChanges: changes,
    snapshotMeta: snapshotMeta.map((s) => ({ mapId: s.mapId, savedAt: s.savedAt.toISOString() })),
    snapshotImages,
  };
}

/* ---------- 整本书包：导出清单 / 导入（冲突换新编号，绝不夺图） ---------- */


/* ---------- 书身份 / 内容指纹 / 分层路径（整书包格式 v2，2026-12-22） ---------- */


/** 分类注册表（单一真相源）：新分类/新素材类型只加条目，导入导出主逻辑不动。
 *  path 模板 {map}/{atlas} 由上下文填充；manifest 附快照，打开书包不用看代码。 */
export const PACKAGE_CATEGORY_REGISTRY = [
  { category: "cover", folder: "images/cover", label: "封面", materialKind: "photo", scope: "book" },
  { category: "characters", folder: "images/characters", label: "人物图", materialKind: "photo", scope: "book" },
  { category: "atlas/法宝", folder: "images/atlas/法宝", label: "法宝图鉴", materialKind: "photo", scope: "book" },
  { category: "atlas/功法", folder: "images/atlas/功法", label: "功法图鉴", materialKind: "photo", scope: "book" },
  { category: "atlas/植物", folder: "images/atlas/植物", label: "植物图鉴", materialKind: "photo", scope: "book" },
  { category: "atlas/符箓", folder: "images/atlas/符箓", label: "符箓图鉴", materialKind: "photo", scope: "book" },
  { category: "atlas/丹药", folder: "images/atlas/丹药", label: "丹药图鉴", materialKind: "photo", scope: "book" },
  { category: "atlas/传承", folder: "images/atlas/传承", label: "传承图鉴", materialKind: "photo", scope: "book" },
  { category: "atlas/宗门", folder: "images/atlas/宗门", label: "宗门图鉴", materialKind: "photo", scope: "book" },
  { category: "map/{地图名}/底图", folder: "images/map/{地图名}/底图", label: "地图专属底图相片", materialKind: "photo", scope: "book" },
  { category: "map/{地图名}/沙盒构图", folder: "images/map/{地图名}/沙盒构图", label: "沙盒干净构图/快照图", materialKind: "photo", scope: "book" },
  { category: "materials/地点图素材", folder: "images/materials/地点图素材", label: "地点标记素材库（透明精灵，可复用零件，地图引用编号不复制本体）", materialKind: "place", scope: "book" },
  { category: "materials/人物素材", folder: "images/materials/人物素材", label: "人物标记素材库（透明小人）", materialKind: "figure", scope: "book" },
  { category: "materials/SVG构图素材", folder: "images/materials/SVG构图素材", label: "SVG 构图素材库（矢量母版在软件代码，书包记清单）", materialKind: "svg", scope: "software" },
  { category: "materials/其他素材", folder: "images/materials/其他素材", label: "其他/未知分类素材（导入兜底）", materialKind: "photo", scope: "book" },
] as const;

const ATLAS_FOLDER: Record<string, string> = {
  artifact_atlas: "法宝", technique_atlas: "功法", plant_atlas: "植物",
  talisman_atlas: "符箓", pill_atlas: "丹药", inheritance_atlas: "传承", sect_atlas: "宗门",
};

function safeName(v: string): string {
  return (v || "未命名").replace(/[\\/:*?"<>|]/g, "·").trim().slice(0, 40) || "未命名";
}

/** 图片在书包里的分类与分层相对路径（manifest 记路径，导入按 manifest 读）。 */
export function packageImagePath(
  row: ImageRow,
  owner: { kind: string; title: string; category: string } | null,
  mapName: string,
): { category: string; path: string; referencedBy: string; materialKind: string; scope: string; transparent: boolean } {
  const ext = extOf(row.mimeType, row.blobKey);
  const short = row.id.replace(/^img-/, "").slice(0, 8);
  if (row.purpose === "map-plate") {
    const base = row.filename.replace(/\.[a-z0-9]+$/i, "") || row.id;
    return {
      category: `map/${mapName}/底图`,
      path: `images/map/${safeName(mapName)}/底图/${safeName(base)}.${ext}`,
      referencedBy: `地图「${mapName}」底图 ${base}`,
      materialKind: "photo", scope: "book", transparent: false,
    };
  }
  if (row.purpose === "map-marker" || row.purpose === "map-figure") {
    // 素材库是可复用零件：本体只存一份在 materials/，地图上摆的标记引用素材编号。
    const sub = row.purpose === "map-figure" ? "人物素材" : "地点图素材";
    const base = row.filename.replace(/\.[a-z0-9]+$/i, "") || row.id;
    return {
      category: `materials/${sub}`,
      path: `images/materials/${sub}/${safeName(base)}.${ext}`,
      referencedBy: `${sub}库 ${base}（边栏${row.purpose === "map-figure" ? "人物图" : "地点图"}页）`,
      materialKind: row.purpose === "map-figure" ? "figure" : "place",
      scope: "book", transparent: true,
    };
  }
  if (row.ownerKind === "book" || row.purpose === "cover") {
    return { category: "cover", path: `images/cover/封面-${short}.${ext}`, referencedBy: "书封面", materialKind: "photo", scope: "book", transparent: false };
  }
  if (owner?.kind === "character") {
    return {
      category: "characters",
      path: `images/characters/${safeName(owner.title)}-${short}.${ext}`,
      referencedBy: `人物「${owner.title}」`, materialKind: "photo", scope: "book", transparent: false,
    };
  }
  const atlas = owner ? ATLAS_FOLDER[owner.kind] : undefined;
  if (atlas && owner) {
    return {
      category: `atlas/${atlas}`,
      path: `images/atlas/${atlas}/${safeName(owner.title)}-${short}.${ext}`,
      referencedBy: `${atlas}图鉴「${owner.title}」`, materialKind: "photo", scope: "book", transparent: false,
    };
  }
  return {
    category: "materials/其他素材",
    path: `images/materials/其他素材/${safeName(owner?.title || row.purpose || "素材")}-${short}.${ext}`,
    referencedBy: owner ? `条目「${owner.title}」` : row.purpose,
    materialKind: "photo", scope: "book", transparent: false,
  };
}

const REF_NUM_FIELDS = ["fromId", "toId", "characterId", "parentId", "chapterId", "locationId"];

/** 规范化内容（去 id/路径/时间，图片引用换内容哈希，条目引用换 kind:标题），指纹与差异摘要共用。 */
export function canonicalPackageContent(m: Record<string, unknown>): Record<string, unknown> {
  const book = (m.book ?? {}) as Record<string, unknown>;
  const entities = Array.isArray(m.entities) ? (m.entities as Record<string, unknown>[]) : [];
  const images = Array.isArray(m.images) ? (m.images as Record<string, unknown>[]) : [];
  const maps = (m.maps ?? {}) as Record<string, unknown>;
  const hashOfImage = new Map<string, string>();
  for (const img of images) {
    hashOfImage.set(str(img.id), str(img.contentHash) || str(img.filename) || str(img.id));
    if (str(img.blobKey)) hashOfImage.set(str(img.blobKey), str(img.contentHash) || str(img.filename));
  }
  const titleOfEntity = new Map<number, string>();
  for (const e of entities) {
    if (typeof e.id === "number") titleOfEntity.set(e.id, `${str(e.kind)}:${str(e.title)}`);
  }
  const normData = (v: unknown): unknown => {
    if (typeof v === "string") return hashOfImage.get(v) ?? v;
    if (Array.isArray(v)) return v.map(normData);
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (["id", "imageKey", "blobKey", "thumbKey", "mediumKey", "url", "createdAt", "updatedAt"].includes(k)) continue;
        if (REF_NUM_FIELDS.includes(k) && typeof val === "number") {
          out[k] = titleOfEntity.get(val) ?? val;
        } else out[k] = normData(val);
      }
      return out;
    }
    return v;
  };
  const mapNameOf = new Map<number, string>();
  const mapList = Array.isArray(maps.maps) ? (maps.maps as Record<string, unknown>[]) : [];
  for (const mp of mapList) if (typeof mp.id === "number") mapNameOf.set(mp.id, str(mp.name));
  const featureNameOf = new Map<number, string>();
  const features = Array.isArray(maps.features) ? (maps.features as Record<string, unknown>[]) : [];
  for (const f of features) if (typeof f.id === "number") featureNameOf.set(f.id, str(f.name));
  const strip = (rows: unknown, drop: string[]) =>
    (Array.isArray(rows) ? (rows as Record<string, unknown>[]) : []).map((r) => {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(r)) {
        if (drop.includes(k) || k.endsWith("Url") || k === "url") continue;
        if (k === "mapId" && typeof v === "number") out.map = mapNameOf.get(v) ?? v;
        else if ((k === "featureId" || k === "fromFeatureId" || k === "toFeatureId") && typeof v === "number") {
          out[k] = featureNameOf.get(v) ?? v;
        } else out[k] = normData(v);
      }
      return out;
    }).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return {
    book: {
      title: str(book.title), genre: str(book.genre), status: str(book.status) || "构思中",
      platform: str(book.platform), targetWords: num(book.targetWords),
      pitch: str(book.pitch), coreSetting: str(book.coreSetting),
      audience: str(book.audience), ending: str(book.ending),
      endingLocked: book.endingLocked === true,
      cover: hashOfImage.get(str(book.coverImageId)) ?? "",
    },
    entities: entities.map((e) => ({
      kind: str(e.kind), title: str(e.title), category: str(e.category),
      status: str(e.status), body: str(e.body), tags: str(e.tags),
      sortOrder: num(e.sortOrder), data: normData(e.data ?? {}),
      image: hashOfImage.get(str(e.imageId)) ?? "",
    })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    // 素材库资产（map-*）可由软件默认库重建，不进内容指纹：播种前后判重一致。
    images: images.filter((i) => !str(i.purpose).startsWith("map-")).map((i) => ({
      hash: str(i.contentHash) || str(i.filename), purpose: str(i.purpose),
      ownerKind: str(i.ownerKind), bytes: num(i.bytes),
    })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    maps: {
      maps: strip(maps.maps, ["id", "bookId", "createdAt"]),
      features: strip(maps.features, ["id", "createdAt"]),
      chapters: strip(maps.chapters, ["id", "createdAt"]),
      chapterPoints: strip(maps.chapterPoints, ["id"]),
      chapterLinks: strip(maps.chapterLinks, ["id", "createdAt"]),
      stateChanges: strip(maps.stateChanges, ["id"]),
      sandboxMaps: strip(maps.sandboxMaps, ["id", "sourceMapId", "compositionSavedAt"]),
      snapshotImages: strip(maps.snapshotImages, ["blobKey", "filename"]).map((r) => ({ map: r.map, index: r.index, bytes: r.bytes })),
      compositionImages: strip(maps.compositionImages, ["blobKey", "filename", "sandboxId"]).map((r) => ({ index: r.index, bytes: r.bytes })),
      backups: strip(maps.backups, ["createdAt"]),
      materialUsage: strip(maps.materialUsage, ["lastUsedAt"]),
    },
  };
}

/** 纯 TS SHA-256（action 代码不能 import node:crypto）。 */
function sha256Hex(input: string): string {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const padded = new Uint8Array((((bytes.length + 9 + 63) >> 6) << 6));
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 4, bitLen >>> 0);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 2 ** 32));
  let h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h as [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h = h.map((v, i) => (v + [a, b, c, d, e, f, g, hh][i]!) >>> 0);
  }
  return h.map((v) => v.toString(16).padStart(8, "0")).join("");
}

export function packageFingerprint(m: Record<string, unknown>): string {
  return sha256Hex(JSON.stringify(canonicalPackageContent(m)));
}

/** 差异摘要计数（章节/字数/条目/图片/地图地点）。 */
export function packageSummary(m: Record<string, unknown>) {
  const entities = Array.isArray(m.entities) ? (m.entities as Record<string, unknown>[]) : [];
  const images = Array.isArray(m.images) ? (m.images as Record<string, unknown>[]) : [];
  const maps = (m.maps ?? {}) as Record<string, unknown>;
  let chapters = 0;
  let words = 0;
  for (const e of entities) {
    if (e.kind === "chapter") {
      chapters += 1;
      const content = ((e.data ?? {}) as Record<string, unknown>).content;
      if (typeof content === "string") words += content.replace(/\s/g, "").length;
    }
  }
  return {
    chapters, words, entities: entities.length, images: images.length,
    maps: Array.isArray(maps.maps) ? maps.maps.length : 0,
    mapFeatures: Array.isArray(maps.features) ? maps.features.length : 0,
    sandboxes: Array.isArray(maps.sandboxMaps) ? maps.sandboxMaps.length : 0,
  };
}


/** 服务端确保整套地图资产（底图10/地点标记52档/人物标记3）登记绑书：
 *  本体内嵌服务端，缺哪份补哪份（存书专属 key + 登记），不依赖页面播种。
 *  补不齐明确报错列清单，不许静默出包。 */
export async function ensureServerMapAssets(ctx: Ctx, bookId: number): Promise<{ total: number; seeded: number }> {
  const db = ctx.db<typeof schema>();
  const rows = (await db.select().from(schema.images).where(eq(schema.images.bookId, bookId)))
    .filter((r) => r.purpose.startsWith("map-"));
  const byFilename = new Map(rows.map((r) => [r.filename, r]));
  const maps = await db.select().from(schema.maps).where(eq(schema.maps.bookId, bookId));
  let seeded = 0;
  const failed: string[] = [];
  // 先并行核对已登记资产的本体是否都在（热路径：全都在时只剩这一轮并行 head，
  // 不再逐份串行等来回）；缺的再逐份补存登记。
  const present = await mapPool(MAP_ASSET_BODIES, 16, async (def) => {
    const existing = byFilename.get(`${def.assetKey}.webp`);
    if (!existing) return false;
    const head = await ctx.blobs.head(existing.blobKey).catch(() => null);
    return head != null;
  });
  for (let i = 0; i < MAP_ASSET_BODIES.length; i++) {
    if (present[i]) continue;
    const def = MAP_ASSET_BODIES[i] as (typeof MAP_ASSET_BODIES)[number];
    const existing = byFilename.get(`${def.assetKey}.webp`);
    const blobKey = `books/${bookId}/map-assets/${def.assetKey}.webp`;
    try {
      await ctx.blobs.put(blobKey, Buffer.from(def.dataBase64, "base64"), { contentType: "image/webp" });
      const head = await ctx.blobs.head(blobKey).catch(() => null);
      if (!head) throw new Error("本体存入后核对不到");
      const ownerId = maps.find((m) => m.name === def.mapName)?.id ?? maps[0]?.id ?? null;
      const now = new Date();
      if (existing) {
        await db.update(schema.images)
          .set({ blobKey, bytes: head.sizeBytes, width: def.width, height: def.height, updatedAt: now })
          .where(eq(schema.images.id, existing.id));
      } else {
        await db.insert(schema.images).values({
          id: newImageId(), bookId, filename: `${def.assetKey}.webp`, mimeType: "image/webp",
          width: def.width, height: def.height, bytes: head.sizeBytes, contentHash: "",
          purpose: def.purpose, ownerKind: "map", ownerId,
          blobKey, thumbKey: "", mediumKey: "", thumbBytes: 0, mediumBytes: 0,
          blurData: "", source: "map-asset", createdAt: now, updatedAt: now,
        });
      }
      seeded += 1;
    } catch {
      failed.push(def.assetKey);
    }
  }
  if (failed.length) {
    throw new Error(`地图资产绑书不齐，缺 ${failed.length} 份：${failed.slice(0, 8).join("、")}`);
  }
  return { total: MAP_ASSET_BODIES.length, seeded };
}

export async function buildPackageManifest(ctx: Ctx, bookId: number) {
  const db = ctx.db<typeof schema>();
  const [bookRow] = await db.select().from(schema.books).where(eq(schema.books.id, bookId));
  if (!bookRow) throw new Error("这本书不存在");
  // 稳定身份：没有 bookUuid 的书首次导出时生成并落库，之后不变。
  let bookUuid = bookRow.bookUuid;
  if (!bookUuid) {
    bookUuid = crypto.randomUUID();
    await db.update(schema.books).set({ bookUuid }).where(eq(schema.books.id, bookId));
  }
  const book = { ...bookRow, bookUuid };
  // 条目/地图收集与地图资产核对并行；图片登记要等资产补齐后再读。
  const [entities, maps, imageRows] = await Promise.all([
    db.select().from(schema.entities)
      .where(eq(schema.entities.bookId, bookId))
      .orderBy(asc(schema.entities.sortOrder), asc(schema.entities.id)),
    collectMapsData(ctx, bookId),
    ensureServerMapAssets(ctx, bookId).then(() => referencedImages(ctx, bookId)),
  ]);
  const mapList = (Array.isArray(maps.maps) ? maps.maps : []) as { id: number; name: string }[];
  const mapNameOf = new Map(mapList.map((m) => [m.id, m.name]));
  const entityOf = new Map(entities.map((e) => [e.id, e]));
  const images = await mapPool(imageRows, 16, async (row) => {
    const ownerRow = row.ownerId != null ? entityOf.get(row.ownerId) : undefined;
    const mapName = row.ownerKind === "map" && row.ownerId != null
      ? (mapNameOf.get(row.ownerId) ?? "通用")
      : row.filename.startsWith("marker-luoxia-") ? "落霞秘境" : "主世界";
    const { category, path, referencedBy, materialKind, scope, transparent } = packageImagePath(
      row,
      ownerRow ? { kind: ownerRow.kind, title: ownerRow.title, category: ownerRow.category } : null,
      mapName,
    );
    const tierPath = (tier: string, key: string) =>
      key ? path.replace(/(\.[a-z0-9]+)$/i, `.${tier}$1`) : "";
    return {
      ...(await imageEntryWithUrls(ctx, row)),
      assetId: row.id, category, path, referencedBy, materialKind, scope, transparent,
      hash: row.contentHash,
      files: {
        original: path,
        thumb: tierPath("thumb", row.thumbKey),
        medium: tierPath("medium", row.mediumKey),
      },
    };
  });
  const snapshotImages = Array.isArray(maps.snapshotImages) ? maps.snapshotImages : [];
  const features = Array.isArray(maps.features) ? maps.features : [];
  const manifest: Record<string, unknown> = {
    packageId: crypto.randomUUID(),
    format: "novel-book-package",
    formatVersion: 2,
    schemaVersion: 2,
    schemaNote: "v1=旧平铺包（images/ 平铺+thumb/medium 子目录，数据在根目录）；v2=分层包（data/ 数据、images 按分类注册表分层、manifest 记每份资产 id/category/materialKind/scope/路径/hash/字节/尺寸/透明/引用）。导入器同时认 v1 与 v2，未知分类归 materials/其他素材并在导入报告注明。",
    categoryRegistry: PACKAGE_CATEGORY_REGISTRY,
    materialLibrary: materialOwnershipManifest(),
    version: 3,
    bookUuid,
    exportedAt: new Date().toISOString(),
    title: book.title,
    book: {
      id: book.id, title: book.title, genre: book.genre, status: book.status,
      platform: book.platform, targetWords: book.targetWords, pitch: book.pitch,
      coreSetting: book.coreSetting, audience: book.audience, ending: book.ending,
      endingLocked: book.endingLocked === 1, coverKey: book.coverKey,
      coverImageId: book.coverImageId, archived: book.archived === 1,
    } as Record<string, unknown>,
    entities: entities.map((e) => ({
      id: e.id, kind: e.kind, title: e.title, category: e.category, status: e.status,
      body: e.body, tags: e.tags, sortOrder: e.sortOrder, data: parseData(e.data),
      imageKey: e.imageKey, imageId: e.imageId,
    })) as Record<string, unknown>[],
    maps,
    images,
    // 明说不进包的（不许静默漏）：阅读进度是设备本地状态；写作提示词/灵感池是书架层；
    // 派生图登记导入时按三档本体重建；分块上传暂存是传输中间态。
    excluded: [
      { item: "阅读进度", reason: "设备本地阅读状态，不属于书内容" },
      { item: "书架层灵感池与通用写作提示词", reason: "不属于任何一本书，随书架走（shelf 层）" },
      { item: "图片派生图登记（image_variants）", reason: "导入时按三档本体自动重建" },
      { item: "分块上传暂存", reason: "传输中间态，无内容" },
    ],
    counts: {
      entities: entities.length,
      images: images.length,
      mapImages: images.filter((i) => i.purpose.startsWith("map-")).length,
      maps: mapList.length,
      mapFeatures: features.length,
      snapshotImages: snapshotImages.length,
      imageBytes: images.reduce((sum, i) => sum + i.bytes, 0),
    } as Record<string, number>,
  };
  const fingerprint = packageFingerprint(manifest);
  manifest.fingerprint = fingerprint;
  await db.update(schema.books)
    .set({ contentFingerprint: fingerprint })
    .where(eq(schema.books.id, bookId));
  return manifest as typeof manifest & {
    packageId: string; format: string; formatVersion: number; schemaVersion: number;
    schemaNote: string;
    categoryRegistry: { category: string; folder: string; label: string; materialKind: string; scope: string }[];
    materialLibrary: Record<string, unknown>;
    version: number; bookUuid: string;
    fingerprint: string; exportedAt: string; title: string;
    book: Record<string, unknown>; entities: Record<string, unknown>[];
    maps: Record<string, unknown>; images: typeof images;
    excluded: { item: string; reason: string }[]; counts: Record<string, number>;
  };
}

export interface ImportPackageResult {
  bookId: number;
  title: string;
  alreadyImported: boolean;
  entities: number;
  images: number;
  imagesPresent: number;
  missingImages: string[];
  imageIdRemapped: number;
  sharedBlobKeys: number;
  maps: number;
  mapFeatures: number;
  chapterPoints: number;
  chapterLinks: number;
  snapshotTargets: SnapshotTarget[];
  compositionTargets: CompositionTarget[];
  notes: string[];
  backupTitle: string;
}

/**
 * 导入整本书包为一本自包含的新书。
 * - 图片编号与空间现有登记冲突 → 生成新编号，改写封面/条目/data 引用，
 *   原书登记行绝不改动（同空间导入副本不再夺图）。
 * - 本体 key 经 imageKeyMap（页面 putImageBody 实际存入的 key）定位；
 *   没给映射时沿用包内 key（纯 action 导入，本体与原书共享 key，
 *   sharedBlobKeys 如实报数，页面可 planBookBodyCopy 补齐复制）。
 * - 书架已有同名/同一本书 → 不拦截，导入书名后加递增数字（2、3、4…），
 *   可重复导入；重复导入换新 bookUuid，本体独立。
 */
export type ImportMode = "new" | "copy" | "overwrite";

/** 导入前整包校验：结构/计数/引用对不上就整包拒绝，不产生半本书。 */
export function validatePackageManifest(m: Record<string, unknown>): string[] {
  const problems: string[] = [];
  const bookIn = (m.book ?? {}) as Record<string, unknown>;
  if (!str(bookIn.title)) problems.push("manifest 缺 book.title");
  if (!Array.isArray(m.entities)) problems.push("manifest 缺 entities 数组");
  if (!Array.isArray(m.images)) problems.push("manifest 缺 images 数组");
  const entities = Array.isArray(m.entities) ? (m.entities as Record<string, unknown>[]) : [];
  const images = Array.isArray(m.images) ? (m.images as Record<string, unknown>[]) : [];
  const counts = (m.counts ?? {}) as Record<string, unknown>;
  if (typeof counts.entities === "number" && counts.entities !== entities.length) {
    problems.push(`计数对不上：counts.entities=${counts.entities}，实际 ${entities.length}`);
  }
  if (typeof counts.images === "number" && counts.images !== images.length) {
    problems.push(`计数对不上：counts.images=${counts.images}，实际 ${images.length}`);
  }
  const imageIds = new Set(images.map((i) => str(i.id)).filter(Boolean));
  if (imageIds.size !== images.length) problems.push("images 里有重复或缺失的图片编号");
  for (const img of images) {
    if (!str(img.blobKey)) problems.push(`图片 ${str(img.id) || "?"} 缺 blobKey`);
  }
  const missingRefs = new Set<string>();
  for (const e of entities) {
    const ref = str(e.imageId);
    if (ref && !imageIds.has(ref)) missingRefs.add(ref);
  }
  const coverRef = str(bookIn.coverImageId);
  if (coverRef && !imageIds.has(coverRef)) missingRefs.add(coverRef);
  if (missingRefs.size) {
    problems.push(`有 ${missingRefs.size} 个图片引用在登记表里找不到：${[...missingRefs].slice(0, 5).join("、")}`);
  }
  return problems;
}

/** 重复导入/复制的递增编号书名：书架没有同名就用原名；已有同名就在
 *  书名后加递增数字找第一个空位（金丹遗府 → 金丹遗府2 → 金丹遗府3…；
 *  书名本身以数字结尾时递增那个数字）。 */
export function nextNumberedTitle(takenTitles: Iterable<string>, titleIn: string): string {
  const taken = new Set(takenTitles);
  if (!taken.has(titleIn)) return titleIn;
  const m = /^(.*?)(\d+)$/.exec(titleIn);
  const base = m ? (m[1] as string) : titleIn;
  let n = m ? Number(m[2]) + 1 : 2;
  while (taken.has(`${base}${n}`)) n += 1;
  return `${base}${n}`;
}

export async function importPackageManifest(
  ctx: Ctx,
  manifest: Record<string, unknown>,
  opts: { imageKeyMap?: Record<string, string>; forceCopy?: boolean; mode?: ImportMode } = {},
): Promise<ImportPackageResult> {
  const db = ctx.db<typeof schema>();
  const m = manifest;
  const problems = validatePackageManifest(m);
  if (problems.length) throw new Error(`书包校验不过，整包未导入：${problems.join("；")}`);
  const packageId = typeof m.packageId === "string" ? m.packageId : "";
  const bookUuidIn = str(m.bookUuid);
  const fingerprintIn = str(m.fingerprint) || packageFingerprint(m);
  const mode: ImportMode = opts.mode ?? (opts.forceCopy ? "copy" : "new");
  const bookIn = (m.book ?? {}) as Record<string, unknown>;
  const entitiesIn = Array.isArray(m.entities) ? (m.entities as Record<string, unknown>[]) : [];
  const imagesIn = Array.isArray(m.images) ? (m.images as Record<string, unknown>[]) : [];
  const mapsIn = (m.maps ?? {}) as Record<string, unknown>;
  const keyMap = new Map<string, string>(Object.entries(opts.imageKeyMap ?? {}));
  const notes: string[] = [];
  const knownCategories = new Set<string>(PACKAGE_CATEGORY_REGISTRY.map((c) => c.category));
  for (const img of imagesIn) {
    const cat = str(img.category);
    if (cat && !knownCategories.has(cat) && !/^map\/[^/]+\/(底图|沙盒构图)$/.test(cat)) {
      notes.push(`未知分类「${cat}」的图片 ${str(img.id)} 已归入 materials/其他素材`);
    }
  }

  // 判重只为决定身份，不拦截：书架已有同一本书（同 bookUuid 或同
  // packageId）时照常导入成新的一本——换新 bookUuid、书名后加递增
  // 数字（见 nextNumberedTitle），想导几次导几次，原书不动。
  // mode=overwrite 仍是显式覆盖更新；内容不同时页面先让用户选
  // 覆盖/另存，选另存或直接导入都走编号新书。
  let existingByUuid: typeof schema.books.$inferSelect | undefined;
  if (bookUuidIn) {
    [existingByUuid] = await db.select().from(schema.books)
      .where(eq(schema.books.bookUuid, bookUuidIn));
  }
  let repeatImport = mode === "new" && existingByUuid != null;
  if (packageId && mode === "new" && !bookUuidIn) {
    const [existing] = await db.select({ id: schema.books.id }).from(schema.books)
      .where(eq(schema.books.sourcePackageId, packageId));
    if (existing) repeatImport = true;
  }
  if (repeatImport) {
    notes.push("书架已有这本书，本次导入为新的一本，书名后加递增数字区分");
  }

  // 覆盖更新：先把现有书整包清单存成书架层可恢复备份，再清掉旧内容（书行/位置保留）。
  let backupTitle = "";
  let overwriteBookId: number | null = null;
  if (mode === "overwrite") {
    if (!existingByUuid) throw new Error("覆盖更新需要书架里有同 bookUuid 的书");
    const before = await buildPackageManifest(ctx, existingByUuid.id);
    backupTitle = `《${existingByUuid.title}》覆盖前备份 ${new Date().toISOString().slice(0, 16).replace("T", " ")}`;
    await db.insert(schema.entities).values({
      bookId: null, kind: "book_package_backup", title: backupTitle,
      category: "覆盖前备份", status: "可恢复",
      body: JSON.stringify(before), tags: "", sortOrder: 0,
      data: JSON.stringify({ bookUuid: bookUuidIn, fingerprint: before.fingerprint }),
    });
    overwriteBookId = existingByUuid.id;
    const oldMaps = await db.select().from(schema.maps).where(eq(schema.maps.bookId, overwriteBookId));
    for (const mp of oldMaps) {
      await db.delete(schema.mapFeatures).where(eq(schema.mapFeatures.mapId, mp.id));
      await db.delete(schema.mapChapters).where(eq(schema.mapChapters.mapId, mp.id));
      await db.delete(schema.chapterPoints).where(eq(schema.chapterPoints.mapId, mp.id));
      await db.delete(schema.chapterLinks).where(eq(schema.chapterLinks.mapId, mp.id));
      await db.delete(schema.featureStateChanges).where(eq(schema.featureStateChanges.mapId, mp.id));
      await db.delete(schema.mapSnapshot).where(eq(schema.mapSnapshot.mapId, mp.id));
    }
    await db.delete(schema.maps).where(eq(schema.maps.bookId, overwriteBookId));
    const oldSandboxes = await db.select().from(schema.sandboxMaps)
      .where(eq(schema.sandboxMaps.bookId, overwriteBookId));
    for (const sb of oldSandboxes) {
      await db.delete(schema.sandboxElements).where(eq(schema.sandboxElements.sandboxId, sb.id));
    }
    await db.delete(schema.sandboxMaps).where(eq(schema.sandboxMaps.bookId, overwriteBookId));
    await db.delete(schema.mapMaterialUsage).where(eq(schema.mapMaterialUsage.bookId, overwriteBookId));
    await db.delete(schema.mapBackups).where(eq(schema.mapBackups.bookId, overwriteBookId));
    await db.delete(schema.images).where(eq(schema.images.bookId, overwriteBookId));
    await db.delete(schema.entities).where(eq(schema.entities.bookId, overwriteBookId));
    notes.push(`覆盖前已留可恢复备份：${backupTitle}`);
  }

  // 先规划图片编号/本体 key 映射：冲突换新编号，引用改写表一次建好。
  const existingImages = await db.select({
    id: schema.images.id, blobKey: schema.images.blobKey,
    thumbKey: schema.images.thumbKey, mediumKey: schema.images.mediumKey,
  }).from(schema.images);
  const existingIds = new Set(existingImages.map((r) => r.id));
  const otherBookKeys = new Set<string>();
  for (const r of existingImages) {
    if (r.blobKey) otherBookKeys.add(r.blobKey);
    if (r.thumbKey) otherBookKeys.add(r.thumbKey);
    if (r.mediumKey) otherBookKeys.add(r.mediumKey);
  }
  const imageIdMap = new Map<string, string>();
  const refRewrite = new Map<string, string>();
  let imageIdRemapped = 0;
  for (const img of imagesIn) {
    const oldId = str(img.id);
    if (!oldId) continue;
    const finalId = existingIds.has(oldId) ? newImageId() : oldId;
    if (finalId !== oldId) {
      imageIdRemapped += 1;
      refRewrite.set(oldId, finalId);
    }
    imageIdMap.set(oldId, finalId);
    for (const field of ["blobKey", "thumbKey", "mediumKey"] as const) {
      const oldKey = str(img[field]);
      const finalKey = keyMap.get(oldKey);
      if (oldKey && finalKey && finalKey !== oldKey) refRewrite.set(oldKey, finalKey);
    }
  }
  const finalKeyOf = (oldKey: string) => (oldKey ? (keyMap.get(oldKey) ?? oldKey) : "");
  const rewriteRef = (v: string | null) => (v ? (refRewrite.get(v) ?? imageIdMap.get(v) ?? v) : null);

  const now = new Date();
  const titleIn = str(bookIn.title, "未命名");
  const allBooks = await db.select({ title: schema.books.title }).from(schema.books);
  // 同名已在书架（含重复导入同一本书、复制一本）：书名后加递增数字。
  const title = mode === "overwrite"
    ? titleIn
    : nextNumberedTitle(allBooks.map((b) => b.title), titleIn);
  if (title !== titleIn) {
    notes.push(`书架已有同名书，导入书名改为《${title}》`);
  }
  const bookValues = {
      title,
      genre: str(bookIn.genre),
      status: str(bookIn.status, "构思中"),
      platform: str(bookIn.platform),
      targetWords: num(bookIn.targetWords),
      pitch: str(bookIn.pitch),
      coreSetting: str(bookIn.coreSetting),
      audience: str(bookIn.audience),
      ending: str(bookIn.ending),
      endingLocked: bookIn.endingLocked === true ? 1 : 0,
      coverKey: rewriteRef(nullableStr(bookIn.coverKey)),
      coverImageId: rewriteRef(nullableStr(bookIn.coverImageId)),
      sourcePackageId: packageId
        ? (mode === "copy" || repeatImport ? `${packageId}#copy-${crypto.randomUUID()}` : packageId)
        : null,
      bookUuid: mode === "copy" || repeatImport
        ? crypto.randomUUID()
        : (bookUuidIn || crypto.randomUUID()),
      contentFingerprint: fingerprintIn,
      archived: bookIn.archived === true ? 1 : 0,
      createdAt: now,
      updatedAt: now,
  };
  let book: typeof schema.books.$inferSelect | undefined;
  if (overwriteBookId != null) {
    [book] = await db.update(schema.books)
      .set({ ...bookValues, createdAt: existingByUuid?.createdAt ?? now })
      .where(eq(schema.books.id, overwriteBookId)).returning();
  } else {
    [book] = await db.insert(schema.books).values(bookValues).returning();
  }
  if (!book) throw new Error("导入建书失败");

  // 条目：批量插入记旧→新 id（图片引用同步改写），再回填 data 引用字段。
  const idMap = new Map<number, number>();
  const entityRows = entitiesIn.map((e) => {
    const data = deepReplaceStrings((e.data ?? {}) as Record<string, unknown>, refRewrite) as Record<string, unknown>;
    return {
      bookId: book.id,
      kind: str(e.kind, "material"),
      title: str(e.title),
      category: str(e.category),
      status: str(e.status),
      body: str(e.body),
      tags: str(e.tags),
      sortOrder: num(e.sortOrder),
      data: JSON.stringify(data),
      imageKey: rewriteRef(nullableStr(e.imageKey)),
      imageId: rewriteRef(nullableStr(e.imageId)),
      createdAt: now,
      updatedAt: now,
    };
  });
  for (let i = 0; i < entityRows.length; i += 50) {
    const chunk = entityRows.slice(i, i + 50);
    const inserted = await db.insert(schema.entities).values(chunk)
      .returning({ id: schema.entities.id });
    inserted.forEach((ins, j) => {
      const oldId = entitiesIn[i + j]?.id;
      if (typeof oldId === "number") idMap.set(oldId, ins.id);
    });
  }
  const REF_FIELDS = ["fromId", "toId", "characterId", "parentId", "chapterId", "locationId"];
  const refUpdates: { id: number; data: string }[] = [];
  for (const e of entitiesIn) {
    const data = deepReplaceStrings((e.data ?? {}) as Record<string, unknown>, refRewrite) as Record<string, unknown>;
    let changed = false;
    for (const field of REF_FIELDS) {
      const v = data[field];
      if (typeof v === "number" && idMap.has(v)) {
        data[field] = idMap.get(v);
        changed = true;
      }
    }
    const newId = typeof e.id === "number" ? idMap.get(e.id) : undefined;
    if (changed && newId != null) refUpdates.push({ id: newId, data: JSON.stringify(data) });
  }
  await mapPool(refUpdates, 8, async (u) => {
    await db.update(schema.entities).set({ data: u.data }).where(eq(schema.entities.id, u.id));
  });

  // 图片登记表：新书自己的行（冲突已换新编号），绝不 update 现有行。批量插入。
  const missingImages: string[] = [];
  let sharedBlobKeys = 0;
  const imageRows: (typeof schema.images.$inferInsert)[] = [];
  const variantRows: (typeof schema.imageVariants.$inferInsert)[] = [];
  const headChecks: { id: string; blobKey: string }[] = [];
  for (const img of imagesIn) {
    const oldId = str(img.id);
    const oldBlobKey = str(img.blobKey);
    if (!oldId || !oldBlobKey) continue;
    const id = imageIdMap.get(oldId) ?? oldId;
    const blobKey = finalKeyOf(oldBlobKey);
    const thumbKey = finalKeyOf(str(img.thumbKey));
    const mediumKey = finalKeyOf(str(img.mediumKey));
    if (otherBookKeys.has(blobKey)) sharedBlobKeys += 1;
    const ownerKind = str(img.ownerKind);
    const ownerOld = typeof img.ownerId === "number" ? img.ownerId : null;
    const ownerId = ownerKind === "book" ? book.id : ownerKind === "map" ? ownerOld : ownerOld != null ? (idMap.get(ownerOld) ?? null) : null;
    imageRows.push({
      id,
      bookId: book.id,
      filename: str(img.filename, filenameFor(id, str(img.mimeType), blobKey)),
      mimeType: str(img.mimeType),
      width: num(img.width),
      height: num(img.height),
      bytes: num(img.bytes),
      contentHash: str(img.contentHash),
      purpose: str(img.purpose),
      ownerKind,
      ownerId,
      blobKey,
      thumbKey,
      mediumKey,
      thumbBytes: num(img.thumbBytes),
      mediumBytes: num(img.mediumBytes),
      blurData: str(img.blurData),
      source: str(img.source, "package"),
      createdAt: now,
      updatedAt: now,
    });
    if (thumbKey && mediumKey) {
      // 派生图登记只新增不覆盖：共享 key 时原行保持原样。
      variantRows.push({
        originalKey: blobKey, thumbKey, mediumKey,
        width: num(img.width), height: num(img.height),
        originalBytes: num(img.bytes), thumbBytes: num(img.thumbBytes),
        mediumBytes: num(img.mediumBytes), blurData: str(img.blurData),
        createdAt: now, updatedAt: now,
      });
    }
    headChecks.push({ id, blobKey });
  }
  for (let i = 0; i < imageRows.length; i += 50) {
    await db.insert(schema.images).values(imageRows.slice(i, i + 50));
  }
  for (let i = 0; i < variantRows.length; i += 50) {
    await db.insert(schema.imageVariants).values(variantRows.slice(i, i + 50))
      .onConflictDoNothing({ target: schema.imageVariants.originalKey });
  }
  let imagesPresent = 0;
  await mapPool(headChecks, 16, async (c) => {
    const head = await ctx.blobs.head(c.blobKey).catch(() => null);
    if (head) imagesPresent += 1;
    else missingImages.push(c.id);
  });

  const mapsResult = await insertMapsFromPackage(ctx, book.id, mapsIn, keyMap);
  const mapIdMap = mapsResult.mapIdMap;
  if (mapIdMap) {
    const bookImages = await db.select({
      id: schema.images.id, ownerKind: schema.images.ownerKind, ownerId: schema.images.ownerId,
    }).from(schema.images).where(eq(schema.images.bookId, book.id));
    const ownerFixups = bookImages.filter(
      (img) => img.ownerKind === "map" && img.ownerId != null && mapIdMap.has(img.ownerId));
    await mapPool(ownerFixups, 8, async (img) => {
      await db.update(schema.images)
        .set({ ownerId: mapIdMap.get(img.ownerId as number) })
        .where(eq(schema.images.id, img.id));
    });
  }
  if (missingImages.length) notes.push(`缺本体 ${missingImages.length} 张：${missingImages.slice(0, 5).join("、")}`);
  await ensureServerMapAssets(ctx, book.id);

  ctx.invalidateQueries();
  return {
    bookId: book.id,
    title,
    alreadyImported: false,
    entities: entitiesIn.length,
    images: imagesIn.length,
    imagesPresent,
    missingImages,
    imageIdRemapped,
    sharedBlobKeys,
    maps: mapsResult.maps,
    mapFeatures: mapsResult.mapFeatures,
    chapterPoints: mapsResult.chapterPoints,
    chapterLinks: mapsResult.chapterLinks,
    snapshotTargets: mapsResult.snapshotTargets,
    compositionTargets: mapsResult.compositionTargets,
    notes, backupTitle,
  };
}

/* ---------- 两本书逐项对照（验收复制/导入是否完整） ---------- */

async function bookStats(ctx: Ctx, bookId: number) {
  const db = ctx.db<typeof schema>();
  const [book] = await db.select().from(schema.books).where(eq(schema.books.id, bookId));
  const entities = await db.select().from(schema.entities).where(eq(schema.entities.bookId, bookId));
  const byKind: Record<string, number> = {};
  let chapters = 0;
  let words = 0;
  let entitiesWithImage = 0;
  const chapterDigests: { no: number; words: number; hash: string }[] = [];
  for (const e of entities) {
    byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;
    if (e.imageId) entitiesWithImage += 1;
    if (e.kind === "chapter") {
      chapters += 1;
      const data = parseData(e.data);
      const content = typeof data.content === "string" ? data.content : "";
      const w = content.replace(/\s/g, "").length;
      words += w;
      chapterDigests.push({
        no: typeof data.no === "number" ? data.no : chapters,
        words: w, hash: sha256Hex(content).slice(0, 12),
      });
    }
  }
  chapterDigests.sort((a, b) => a.no - b.no);
  const mapsData = await collectMapsData(ctx, bookId);
  const mapList = (mapsData.maps ?? []) as { id: number; name: string; kind: string }[];
  const kindOfMap = new Map(mapList.map((m) => [m.id, m.kind]));
  const features = (mapsData.features ?? []) as Record<string, unknown>[];
  const points = (mapsData.chapterPoints ?? []) as Record<string, unknown>[];
  const links = (mapsData.chapterLinks ?? []) as Record<string, unknown>[];
  const mapChapters = (mapsData.chapters ?? []) as Record<string, unknown>[];
  const stateChanges = (mapsData.stateChanges ?? []) as Record<string, unknown>[];
  const featureSig = features
    .map((f) => `${kindOfMap.get(num(f.mapId))}|${str(f.name)}|${num(f.x)}|${num(f.y)}|${str(f.state)}|${num(f.chapter)}|${str(f.material)}`)
    .sort();
  const pointSig = points
    .map((p) => `${kindOfMap.get(num(p.mapId))}|${num(p.chapter)}|${str(p.character)}|${str(p.featureName)}|${num(p.x)}|${num(p.y)}`)
    .sort();
  const featuresByMap: Record<string, number> = {};
  for (const m of mapList) {
    featuresByMap[`${m.kind}:${m.name}`] = features.filter((f) => f.mapId === m.id).length;
  }
  const sandboxList = (mapsData.sandboxMaps ?? []) as {
    name: string; baseKind?: string;
    composition?: { counts?: { scatter?: number; anchors?: number } };
    elements?: unknown[];
  }[];
  const sandboxElements = sandboxList.reduce((n, sb) => n + (sb.elements?.length ?? 0), 0);
  const compositionScatter = sandboxList.reduce(
    (n, sb) => n + (sb.composition?.counts?.scatter ?? 0), 0);
  const compositionAnchors = sandboxList.reduce(
    (n, sb) => n + (sb.composition?.counts?.anchors ?? 0), 0);
  const imageRows = await db.select().from(schema.images).where(eq(schema.images.bookId, bookId));
  const referenced = await referencedImages(ctx, bookId);
  const entityOf = new Map(entities.map((e) => [e.id, e]));
  const mapNameOf = new Map(mapList.map((m) => [m.id, m.name]));
  const imagesByCategory: Record<string, number> = {};
  let imagesPresent = 0;
  for (const r of imageRows) {
    const ownerRow = r.ownerId != null ? entityOf.get(r.ownerId) : undefined;
    const { category } = packageImagePath(
      r,
      ownerRow ? { kind: ownerRow.kind, title: ownerRow.title, category: ownerRow.category } : null,
      r.ownerKind === "map" && r.ownerId != null ? (mapNameOf.get(r.ownerId) ?? "通用") : "主世界",
    );
    imagesByCategory[category] = (imagesByCategory[category] ?? 0) + 1;
    if (await ctx.blobs.head(r.blobKey).catch(() => null)) imagesPresent += 1;
  }
  return {
    bookId,
    title: book?.title ?? "",
    entities: entities.length,
    byKind,
    chapters,
    words,
    entitiesWithImage,
    coverImageId: book?.coverImageId ?? null,
    maps: mapList.length,
    featuresByMap,
    mapFeatures: features.length,
    mapChapters: mapChapters.length,
    chapterPoints: points.length,
    chapterLinks: links.length,
    stateChanges: stateChanges.length,
    sandboxes: sandboxList.length,
    sandboxElements,
    compositionScatter,
    compositionAnchors,
    featureSig,
    pointSig,
    imagesRegistered: imageRows.length,
    imagesReferenced: referenced.length,
    imagesPresent,
    imagesByCategory,
    markdownDocs: byKind.markdown_doc ?? 0,
    chapterDigests,
    imageIds: imageRows.map((r) => r.id),
    blobKeys: imageRows.map((r) => r.blobKey),
  };
}

export async function compareBooksData(ctx: Ctx, sourceBookId: number, copyBookId: number) {
  const src = await bookStats(ctx, sourceBookId);
  const copy = await bookStats(ctx, copyBookId);
  const mismatches: string[] = [];
  const check = (label: string, a: number, b: number) => {
    if (a !== b) mismatches.push(`${label}：原书 ${a} ≠ 副本 ${b}`);
  };
  check("条目总数", src.entities, copy.entities);
  const kinds = new Set([...Object.keys(src.byKind), ...Object.keys(copy.byKind)]);
  for (const kind of kinds) check(`条目[${kind}]`, src.byKind[kind] ?? 0, copy.byKind[kind] ?? 0);
  check("章节数", src.chapters, copy.chapters);
  check("正文字数", src.words, copy.words);
  check("带图条目", src.entitiesWithImage, copy.entitiesWithImage);
  check("地图数", src.maps, copy.maps);
  check("地点总数", src.mapFeatures, copy.mapFeatures);
  const mapKeys = new Set([...Object.keys(src.featuresByMap), ...Object.keys(copy.featuresByMap)]);
  for (const k of mapKeys) check(`地点[${k}]`, src.featuresByMap[k] ?? 0, copy.featuresByMap[k] ?? 0);
  check("地图章节", src.mapChapters, copy.mapChapters);
  check("人物位置点", src.chapterPoints, copy.chapterPoints);
  check("连线", src.chapterLinks, copy.chapterLinks);
  check("三态变化", src.stateChanges, copy.stateChanges);
  check("沙盒地图", src.sandboxes, copy.sandboxes);
  check("沙盒元素", src.sandboxElements, copy.sandboxElements);
  check("沙盒构图散布", src.compositionScatter, copy.compositionScatter);
  check("沙盒构图锚点", src.compositionAnchors, copy.compositionAnchors);
  check("图片登记", src.imagesRegistered, copy.imagesRegistered);
  check("图片引用", src.imagesReferenced, copy.imagesReferenced);
  check("图片本体存在", src.imagesPresent, copy.imagesPresent);
  check("Markdown文档", src.markdownDocs, copy.markdownDocs);
  const catKeys = new Set([...Object.keys(src.imagesByCategory), ...Object.keys(copy.imagesByCategory)]);
  for (const k of catKeys) check(`图片分类[${k}]`, src.imagesByCategory[k] ?? 0, copy.imagesByCategory[k] ?? 0);
  if (JSON.stringify(src.chapterDigests) !== JSON.stringify(copy.chapterDigests)) {
    const bad = src.chapterDigests.filter((d, i) => JSON.stringify(d) !== JSON.stringify(copy.chapterDigests[i]));
    mismatches.push(`章节正文摘要不一致：第 ${bad.map((d) => d.no).join("、")} 章（字数/hash 对不上）`);
  }
  if (JSON.stringify(src.featureSig) !== JSON.stringify(copy.featureSig)) {
    mismatches.push("地点明细（名字/坐标/三态/素材）不一致");
  }
  if (JSON.stringify(src.pointSig) !== JSON.stringify(copy.pointSig)) {
    mismatches.push("人物位置点明细（章/人物/地点/坐标）不一致");
  }
  const copyIds = new Set(copy.imageIds);
  const sharedImageIds = src.imageIds.filter((id) => copyIds.has(id)).length;
  if (sharedImageIds > 0) mismatches.push(`图片编号与原书共用 ${sharedImageIds} 个（应为 0）`);
  const copyKeys = new Set(copy.blobKeys);
  const sharedBlobKeys = src.blobKeys.filter((k) => copyKeys.has(k)).length;
  if (sharedBlobKeys > 0) {
    mismatches.push(`照片本体仍与原书共享 ${sharedBlobKeys} 张（登记已分离，本体待复制：在书架副本菜单点「补齐照片本体」复制到副本专属位置后归零）`);
  }
  const strip = (s: typeof src) => {
    const { featureSig: _f, pointSig: _p, imageIds: _i, blobKeys: _b, ...rest } = s;
    return rest;
  };
  return {
    source: strip(src),
    copy: strip(copy),
    sharedImageIds,
    sharedBlobKeys,
    mismatches,
    ok: mismatches.length === 0,
  };
}
/** 存入一份本体：key 被占用且不允许覆盖时自动换新 key，绝不覆盖原书本体。 */
async function storeBody(
  ctx: Ctx,
  args: { blobKey: string; mimeType: string; bytes: Buffer; allowOverwrite: boolean },
): Promise<{ blobKey: string; requestedKey: string; remapped: boolean; bytes: number; contentHash: string }> {
  if (!args.bytes.length) throw new Error("图片本体为空");
  let actualKey = args.blobKey;
  let remapped = false;
  if (!args.allowOverwrite) {
    const db = ctx.db<typeof schema>();
    // 定点查占用（旧版每存一张图全表拉一遍登记表，导入几百张就拉几百遍）。
    const [registeredRows, variantRows, snapshotHead] = await Promise.all([
      db.select({ id: schema.images.id }).from(schema.images).where(or(
        eq(schema.images.blobKey, args.blobKey),
        eq(schema.images.thumbKey, args.blobKey),
        eq(schema.images.mediumKey, args.blobKey),
      )).limit(1),
      db.select({ originalKey: schema.imageVariants.originalKey }).from(schema.imageVariants)
        .where(eq(schema.imageVariants.originalKey, args.blobKey)).limit(1),
      isSnapshotKey(args.blobKey)
        ? ctx.blobs.head(args.blobKey).catch(() => null)
        : Promise.resolve(null),
    ]);
    const registered = registeredRows.length > 0;
    const variant = variantRows[0];
    const snapshotTaken = snapshotHead != null;
    if (registered || variant || snapshotTaken) {
      actualKey = `books/imported/${crypto.randomUUID()}.${extOf(args.mimeType, args.blobKey)}`;
      remapped = true;
    }
  }
  await ctx.blobs.put(actualKey, args.bytes, { contentType: args.mimeType });
  const head = await ctx.blobs.head(actualKey).catch(() => null);
  return {
    blobKey: actualKey,
    requestedKey: args.blobKey,
    remapped,
    bytes: head?.sizeBytes ?? args.bytes.length,
    contentHash: head?.etag ?? "",
  };
}

/** 批量存入本体（通用管线）：占用检查整批一次查清，本体并行存入。
 *  防覆盖规则与 storeBody 相同：key 被登记/派生图/已有快照占用且不允许
 *  覆盖时换新 key，绝不覆盖原书本体。导入/复制几百张本体时用它把
 *  几百次请求来回压成十来次。 */
async function storeBodiesBatch(
  ctx: Ctx,
  items: { blobKey: string; mimeType: string; bytes: Buffer; allowOverwrite: boolean }[],
): Promise<{ blobKey: string; requestedKey: string; remapped: boolean; bytes: number }[]> {
  const db = ctx.db<typeof schema>();
  const checkKeys = [...new Set(items.filter((i) => !i.allowOverwrite).map((i) => i.blobKey))];
  const taken = new Set<string>();
  if (checkKeys.length) {
    const [registeredRows, variantRows] = await Promise.all([
      db.select({
        blobKey: schema.images.blobKey, thumbKey: schema.images.thumbKey,
        mediumKey: schema.images.mediumKey,
      }).from(schema.images).where(or(
        inArray(schema.images.blobKey, checkKeys),
        inArray(schema.images.thumbKey, checkKeys),
        inArray(schema.images.mediumKey, checkKeys),
      )),
      db.select({ originalKey: schema.imageVariants.originalKey }).from(schema.imageVariants)
        .where(inArray(schema.imageVariants.originalKey, checkKeys)),
    ]);
    const checkSet = new Set(checkKeys);
    for (const r of registeredRows) {
      for (const k of [r.blobKey, r.thumbKey, r.mediumKey]) if (checkSet.has(k)) taken.add(k);
    }
    for (const r of variantRows) taken.add(r.originalKey);
    const snapshotKeys = checkKeys.filter((k) => isSnapshotKey(k) && !taken.has(k));
    await mapPool(snapshotKeys, 16, async (k) => {
      const head = await ctx.blobs.head(k).catch(() => null);
      if (head) taken.add(k);
    });
  }
  return mapPool(items, 4, async (item) => {
    if (!item.bytes.length) throw new Error(`图片本体为空：${item.blobKey}`);
    const remapped = !item.allowOverwrite && taken.has(item.blobKey);
    const actualKey = remapped
      ? `books/imported/${crypto.randomUUID()}.${extOf(item.mimeType, item.blobKey)}`
      : item.blobKey;
    await ctx.blobs.put(actualKey, item.bytes, { contentType: item.mimeType });
    return { blobKey: actualKey, requestedKey: item.blobKey, remapped, bytes: item.bytes.length };
  });
}

export const imageRegistryActions = {
  registerExistingImages: defineAction({
    description:
      "图片收编迁移（幂等）：先把一本书当前全部图片引用清单备份登记（image_registry_backups），再把封面与全部条目图片逐张登记进统一图片登记表（编号/所属书/文件名/尺寸/用途/三档变体），逐张 head 核对本体存在，记录回填图片编号。已知孤儿图（《青崖剑诀》·沈临渊所修）一并登记并恢复引用。不删任何现有数据和图片。",
    request: z.object({ bookId: z.number().int().positive() }),
    response: z.object({
      backupId: z.number(),
      referencedBefore: z.number(),
      registered: z.number(),
      recovered: z.number(),
      missing: z.array(z.object({ blobKey: z.string(), owner: z.string() })),
      totalBytes: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [book] = await db.select().from(schema.books).where(eq(schema.books.id, args.bookId));
      if (!book) throw new Error("这本书不存在");
      const entities = await db
        .select()
        .from(schema.entities)
        .where(eq(schema.entities.bookId, args.bookId))
        .orderBy(asc(schema.entities.id));

      // 1) 先备份登记：当前引用清单整份存档（迁移前快照，可回溯）。
      const refsBefore: { owner: string; kind: string; ownerId: number; imageKey: string; imageId: string | null }[] = [];
      if (book.coverKey) refsBefore.push({ owner: `《${book.title}》封面`, kind: "cover", ownerId: book.id, imageKey: book.coverKey, imageId: book.coverImageId });
      for (const e of entities) {
        if (e.imageKey) refsBefore.push({ owner: e.title, kind: e.kind, ownerId: e.id, imageKey: e.imageKey, imageId: e.imageId });
      }
      const [backup] = await db
        .insert(schema.imageRegistryBackups)
        .values({
          bookId: args.bookId,
          label: `收编迁移前引用清单 ${new Date().toISOString()}`,
          manifest: JSON.stringify({ bookTitle: book.title, count: refsBefore.length, refs: refsBefore }),
        })
        .returning();

      // 2) 逐张登记 + head 核对本体 + 记录回填编号。
      const missing: { blobKey: string; owner: string }[] = [];
      let registered = 0;
      let totalBytes = 0;
      const registerOne = async (blobKey: string, purpose: string, ownerKind: string, ownerId: number, owner: string) => {
        const head = await ctx.blobs.head(blobKey).catch(() => null);
        if (!head) missing.push({ blobKey, owner });
        const row = await registerBlobImage(ctx, {
          bookId: args.bookId, blobKey, purpose, ownerKind, ownerId, source: "existing",
        });
        registered += 1;
        totalBytes += row.bytes;
        return row;
      };
      if (book.coverKey) {
        const row = await registerOne(book.coverKey, "cover", "book", book.id, `《${book.title}》封面`);
        await db.update(schema.books).set({ coverImageId: row.id }).where(eq(schema.books.id, book.id));
      }
      for (const e of entities) {
        if (!e.imageKey) continue;
        const row = await registerOne(e.imageKey, e.kind, "entity", e.id, e.title);
        if (e.imageId !== row.id) {
          await db.update(schema.entities).set({ imageId: row.id }).where(eq(schema.entities.id, e.id));
        }
      }

      // 3) 已知孤儿图恢复：本体还在、引用被清掉的，登记并把引用接回去。
      let recovered = 0;
      for (const orphan of RECOVERED_ORPHANS) {
        const owner = entities.find((e) => e.title === orphan.ownerTitle && !e.imageKey && !e.imageId);
        if (!owner) continue;
        const head = await ctx.blobs.head(orphan.blobKey).catch(() => null);
        if (!head) {
          missing.push({ blobKey: orphan.blobKey, owner: orphan.ownerTitle });
          continue;
        }
        const row = await registerOne(orphan.blobKey, orphan.purpose, "entity", owner.id, orphan.ownerTitle);
        await db
          .update(schema.entities)
          .set({ imageId: row.id, imageKey: row.blobKey, updatedAt: new Date() })
          .where(eq(schema.entities.id, owner.id));
        recovered += 1;
      }

      ctx.invalidateQueries();
      return {
        backupId: backup?.id ?? 0,
        referencedBefore: refsBefore.length,
        registered,
        recovered,
        missing,
        totalBytes,
      };
    },
  }),

  listImages: defineAction({
    description: "列出一本书图片登记表全部条目（编号/文件名/尺寸/用途/三档变体 key 与 URL）。",
    request: z.object({ bookId: z.number().int().positive() }),
    response: z.object({ total: z.number(), referenced: z.number(), images: z.array(imageEntryShape) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.images)
        .where(eq(schema.images.bookId, args.bookId))
        .orderBy(asc(schema.images.createdAt), asc(schema.images.id));
      const referenced = await referencedImages(ctx, args.bookId);
      const images = await mapPool(rows, 16, (row) => imageEntryWithUrls(ctx, row));
      return { total: rows.length, referenced: referenced.length, images };
    },
  }),

  auditImages: defineAction({
    description:
      "逐张核对一本书被引用相片的保留档本体是否存在（head 检查；已按保留档清理的相片 thumb/medium 为空属正常，不算缺失），返回引用数、登记数、各档存在数与缺失清单。",
    request: z.object({ bookId: z.number().int().positive() }),
    response: z.object({
      referenced: z.number(),
      registered: z.number(),
      originalsPresent: z.number(),
      thumbsPresent: z.number(),
      mediumsPresent: z.number(),
      missing: z.array(z.object({ id: z.string(), filename: z.string(), tier: z.string(), blobKey: z.string() })),
    }),
    async handler(ctx, args) {
      const rows = await referencedImages(ctx, args.bookId);
      const missing: { id: string; filename: string; tier: string; blobKey: string }[] = [];
      let originalsPresent = 0;
      let thumbsPresent = 0;
      let mediumsPresent = 0;
      const checks = rows.flatMap((row) =>
        ([["original", row.blobKey], ["thumb", row.thumbKey], ["medium", row.mediumKey]] as [string, string][])
          .map(([tier, key]) => ({ row, tier, key })));
      await mapPool(checks, 16, async ({ row, tier, key }) => {
        if (!key) {
          // 单档保留后 thumb/medium 为空是正常状态；保留档本体（blobKey）为空才是缺失。
          if (tier === "original") missing.push({ id: row.id, filename: row.filename, tier, blobKey: "" });
          return;
        }
        const head = await ctx.blobs.head(key).catch(() => null);
        if (!head) missing.push({ id: row.id, filename: row.filename, tier, blobKey: key });
        else if (tier === "original") originalsPresent += 1;
        else if (tier === "thumb") thumbsPresent += 1;
        else mediumsPresent += 1;
      });
      return {
        referenced: rows.length,
        registered: rows.length,
        originalsPresent,
        thumbsPresent,
        mediumsPresent,
        missing,
      };
    },
  }),

  exportBookPackage: defineAction({
    description:
      "导出整本书包清单（自包含，格式 v2 分层）：bookUuid+内容指纹 + 书 + 全部条目 + 世界地图全表（含沙盒构图/地图备份/素材使用记录）+ 全部图片登记（含地图相片 map-plate/map-marker/map-figure，带分类/分层路径/被谁引用/三档文件路径与本体 URL）+ excluded 明说不进包项。页面据此打包 zip（manifest.json 在根，data/ 数据，images/cover|characters|atlas/{法宝…}|map/{地图名}/{底图,地点标记,人物标记,沙盒构图}|materials 分层）。",
    request: z.object({ bookId: z.number().int().positive() }),
    response: z.object({
      packageId: z.string(),
      format: z.string(),
      formatVersion: z.number(),
      schemaVersion: z.number(),
      schemaNote: z.string(),
      categoryRegistry: z.array(z.object({
        category: z.string(), folder: z.string(), label: z.string(),
        materialKind: z.string(), scope: z.string(),
      })),
      materialLibrary: z.record(z.string(), z.unknown()),
      version: z.number(),
      bookUuid: z.string(),
      fingerprint: z.string(),
      exportedAt: z.string(),
      title: z.string(),
      book: z.record(z.string(), z.unknown()),
      entities: z.array(z.record(z.string(), z.unknown())),
      maps: z.record(z.string(), z.unknown()),
      images: z.array(imageEntryShape),
      excluded: z.array(z.object({ item: z.string(), reason: z.string() })),
      counts: z.record(z.string(), z.number()),
    }),
    async handler(ctx, args) {
      return buildPackageManifest(ctx, args.bookId);
    },
  }),

  getImageBody: defineAction({
    description: "按图片编号取一张图片本体（原图/thumb/medium 任一档），返回 base64 + 文件名 + 字节，供组装整本书包 images/ 文件夹。",
    request: z.object({
      imageId: z.string().min(1).max(120),
      tier: z.enum(["original", "thumb", "medium"]).default("original"),
    }),
    response: z.object({
      imageId: z.string(),
      tier: z.string(),
      filename: z.string(),
      mimeType: z.string(),
      bytes: z.number(),
      dataBase64: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.images).where(eq(schema.images.id, args.imageId));
      if (!row) throw new Error("登记表里没有这个图片编号");
      const key = args.tier === "original" ? row.blobKey : args.tier === "thumb" ? row.thumbKey : row.mediumKey;
      if (!key) throw new Error(`这张图没有 ${args.tier} 档本体`);
      const candidates = [
        await ctx.blobs.getUrl(key).catch(() => ""),
        await ctx.blobs.getUrl(key, { expiresInSeconds: 600 }).catch(() => ""),
        await ctx.blobs.getUrl(key, { expiresInSeconds: 600, public: true }).catch(() => ""),
      ];
      let res: Response | null = null;
      for (const url of candidates) {
        if (!/^https?:\/\//.test(url)) continue;
        try {
          const r = await fetch(url);
          if (r.ok) { res = r; break; }
        } catch {
          /* 试下一个候选 */
        }
      }
      if (!res) {
        throw new Error("服务端取不到图片本体字节（blob URL 为相对路径）；请用页面「导出整本书包（含照片）」一键打包，或按 exportBookPackage 清单里的 URL 在页面内抓取本体");
      }
      const buf = Buffer.from(await res.arrayBuffer());
      const filename = args.tier === "original"
        ? row.filename || filenameFor(row.id, row.mimeType, row.blobKey)
        : `${row.id}.${args.tier}.${extOf("image/webp", key)}`;
      return {
        imageId: row.id,
        tier: args.tier,
        filename,
        mimeType: res.headers.get("content-type") || row.mimeType || "image/webp",
        bytes: buf.length,
        dataBase64: buf.toString("base64"),
      };
    },
  }),

  putImageBody: defineAction({
    description:
      "导入书包/复制本体时逐张存入图片本体。防覆盖：blobKey 已被任何书的图片登记/派生图占用、或已存在的地图快照 key，一律自动换新 key 存入并返回实际 key（remapped=true），绝不覆盖原书本体；页面把旧→新 key 映射传给 importBookPackage。allowOverwrite=true 只用于往新地图快照 key/新书专属 key 存本体。",
    request: z.object({
      blobKey: z.string().min(1).max(300),
      mimeType: z.string().max(60).default("image/webp"),
      dataBase64: z.string().min(1).max(14_000_000),
      allowOverwrite: z.boolean().default(false),
    }),
    response: z.object({
      blobKey: z.string(),
      requestedKey: z.string(),
      remapped: z.boolean(),
      bytes: z.number(),
      contentHash: z.string(),
    }),
    async handler(ctx, args) {
      return storeBody(ctx, {
        blobKey: args.blobKey,
        mimeType: args.mimeType,
        bytes: Buffer.from(args.dataBase64, "base64"),
        allowOverwrite: args.allowOverwrite,
      });
    },
  }),

  putImageBodiesBatch: defineAction({
    description:
      "批量存入图片本体（通用管线，导入书包/复制一本用）：一次请求存一批（最多 24 份），占用检查整批一次查清、本体并行存入。防覆盖规则同 putImageBody：key 已被登记/派生图/已有快照占用且 allowOverwrite=false 时自动换新 key，绝不覆盖原书本体；返回每份的实际 key 与 remapped，页面据此组 imageKeyMap。",
    request: z.object({
      items: z.array(z.object({
        blobKey: z.string().min(1).max(300),
        mimeType: z.string().max(60).default("image/webp"),
        dataBase64: z.string().min(1).max(2_000_000),
        allowOverwrite: z.boolean().default(false),
      })).min(1).max(24),
    }),
    response: z.object({
      results: z.array(z.object({
        blobKey: z.string(), requestedKey: z.string(),
        remapped: z.boolean(), bytes: z.number(),
      })),
    }),
    async handler(ctx, args) {
      const results = await storeBodiesBatch(ctx, args.items.map((i) => ({
        blobKey: i.blobKey, mimeType: i.mimeType,
        bytes: Buffer.from(i.dataBase64, "base64"),
        allowOverwrite: i.allowOverwrite,
      })));
      return { results };
    },
  }),

  putImageBodyChunk: defineAction({
    description:
      "大图片本体分块存入（单次存入大原图会确认超时）：页面把 base64 切块逐块传（同一 uploadId），服务端暂存，集齐后拼装存入 blobs（防覆盖规则同 putImageBody）并清暂存。返回 complete 与实际 blobKey；未集齐时 complete=false。",
    request: z.object({
      uploadId: z.string().min(1).max(80),
      chunkIndex: z.number().int().min(0).max(200),
      totalChunks: z.number().int().min(1).max(200),
      blobKey: z.string().min(1).max(300),
      mimeType: z.string().max(60).default("image/webp"),
      allowOverwrite: z.boolean().default(false),
      dataBase64: z.string().min(1).max(600_000),
    }),
    response: z.object({
      complete: z.boolean(),
      received: z.number(),
      blobKey: z.string(),
      requestedKey: z.string(),
      remapped: z.boolean(),
      bytes: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.bodyUploadChunks)
        .where(eq(schema.bodyUploadChunks.uploadId, args.uploadId));
      if (!existing.some((c) => c.chunkIndex === args.chunkIndex)) {
        await db.insert(schema.bodyUploadChunks).values({
          uploadId: args.uploadId,
          chunkIndex: args.chunkIndex,
          totalChunks: args.totalChunks,
          blobKey: args.blobKey,
          mimeType: args.mimeType,
          allowOverwrite: args.allowOverwrite ? 1 : 0,
          data: args.dataBase64,
        });
      }
      const chunks = await db
        .select()
        .from(schema.bodyUploadChunks)
        .where(eq(schema.bodyUploadChunks.uploadId, args.uploadId));
      if (chunks.length < args.totalChunks) {
        return {
          complete: false, received: chunks.length,
          blobKey: args.blobKey, requestedKey: args.blobKey, remapped: false, bytes: 0,
        };
      }
      const ordered = [...chunks].sort((a, b) => a.chunkIndex - b.chunkIndex);
      const bytes = Buffer.concat(ordered.map((c) => Buffer.from(c.data, "base64")));
      const stored = await storeBody(ctx, {
        blobKey: args.blobKey, mimeType: args.mimeType, bytes, allowOverwrite: args.allowOverwrite,
      });
      await db.delete(schema.bodyUploadChunks).where(eq(schema.bodyUploadChunks.uploadId, args.uploadId));
      return {
        complete: true, received: chunks.length,
        blobKey: stored.blobKey, requestedKey: stored.requestedKey,
        remapped: stored.remapped, bytes: stored.bytes,
      };
    },
  }),

  checkBookPackageImport: defineAction({
    description:
      "导入书包前判重：按 bookUuid+内容指纹判定——identical 同书且内容完全相同（照常重复导入，书名后加递增数字）、different 同书但内容不同（返回新旧差异摘要：章节/字数/条目/图片/地图计数，页面让用户选覆盖更新/另存为编号新书/取消）、same-title 不同书但同书名（导入书名加递增数字）、new 全新书。校验不过直接报错列清单。",
    request: z.object({ manifest: z.record(z.string(), z.unknown()) }),
    response: z.object({
      status: z.enum(["new", "identical", "different", "same-title"]),
      existingBookId: z.number().nullable(),
      existingTitle: z.string(),
      incomingTitle: z.string(),
      incoming: z.object({
        chapters: z.number(), words: z.number(), entities: z.number(),
        images: z.number(), maps: z.number(), mapFeatures: z.number(), sandboxes: z.number(),
      }),
      existing: z.object({
        chapters: z.number(), words: z.number(), entities: z.number(),
        images: z.number(), maps: z.number(), mapFeatures: z.number(), sandboxes: z.number(),
      }).nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const m = args.manifest;
      const problems = validatePackageManifest(m);
      if (problems.length) throw new Error(`书包校验不过：${problems.join("；")}`);
      const bookUuidIn = str(m.bookUuid);
      const fingerprintIn = str(m.fingerprint) || packageFingerprint(m);
      const incomingTitle = str(((m.book ?? {}) as Record<string, unknown>).title);
      const incoming = packageSummary(m);
      if (bookUuidIn) {
        const [existing] = await db.select().from(schema.books)
          .where(eq(schema.books.bookUuid, bookUuidIn));
        if (existing) {
          const current = await buildPackageManifest(ctx, existing.id);
          return {
            status: current.fingerprint === fingerprintIn ? "identical" as const : "different" as const,
            existingBookId: existing.id, existingTitle: existing.title, incomingTitle,
            incoming, existing: packageSummary(current as unknown as Record<string, unknown>),
          };
        }
      }
      const all = await db.select().from(schema.books);
      const sameTitle = all.find((b) => b.title === incomingTitle);
      return {
        status: sameTitle ? "same-title" as const : "new" as const,
        existingBookId: sameTitle?.id ?? null,
        existingTitle: sameTitle?.title ?? "", incomingTitle, incoming, existing: null,
      };
    },
  }),

  getMapAssets: defineAction({
    description:
      "取一本书登记绑定的地图相片资产（底图 map-plate/地点标记 map-marker/人物标记 map-figure）：assetKey→本体 URL。地图显示优先用书自己的图，软件自带素材只作新建书默认库/兜底。",
    request: z.object({ bookId: z.number().int().positive() }),
    response: z.object({
      assets: z.array(z.object({
        assetKey: z.string(), purpose: z.string(), url: z.string().nullable(),
        imageId: z.string(),
      })),
    }),
    async handler(ctx, args) {
      await ensureServerMapAssets(ctx, args.bookId);
      const db = ctx.db<typeof schema>();
      const rows = (await db.select().from(schema.images)
        .where(eq(schema.images.bookId, args.bookId)))
        .filter((r) => r.purpose.startsWith("map-"));
      const assets = await mapPool(rows, 16, async (r) => ({
        assetKey: r.filename.replace(/\.[a-z0-9]+$/i, ""),
        purpose: r.purpose, url: await blobUrl(ctx, r.blobKey), imageId: r.id,
      }));
      return { assets };
    },
  }),

  seedBookMapAssets: defineAction({
    description:
      "服务端把整套地图相片资产（底图10/地点标记52档/人物标记3）登记绑到书（幂等，缺哪份补哪份），返回总数与新补数。导出书包前也会自动确保。",
    request: z.object({ bookId: z.number().int().positive() }),
    response: z.object({ total: z.number(), seeded: z.number() }),
    async handler(ctx, args) {
      const r = await ensureServerMapAssets(ctx, args.bookId);
      ctx.invalidateQueries();
      return r;
    },
  }),

  registerMapAsset: defineAction({
    description:
      "把一张地图相片本体（页面已用 putImageBody 存入书专属 key）登记绑到书：purpose=map-plate/map-marker/map-figure，filename=资产 key（如 plate-world-nw、marker-town-256、figure-hero），mapName 决定归属地图。幂等：同书同 filename 只登记一次。透明标记保 Alpha 原样存。",
    request: z.object({
      bookId: z.number().int().positive(),
      assetKey: z.string().min(1).max(80),
      purpose: z.enum(["map-plate", "map-marker", "map-figure"]),
      mapName: z.string().max(60).default(""),
      blobKey: z.string().min(1).max(300),
      mimeType: z.string().max(60).default("image/webp"),
    }),
    response: z.object({ imageId: z.string(), alreadyRegistered: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const filename = `${args.assetKey}.${extOf(args.mimeType, args.blobKey)}`;
      const existing = (await db.select().from(schema.images)
        .where(eq(schema.images.bookId, args.bookId)))
        .find((r) => r.filename === filename && r.purpose === args.purpose);
      if (existing) return { imageId: existing.id, alreadyRegistered: true };
      const head = await ctx.blobs.head(args.blobKey).catch(() => null);
      if (!head) throw new Error(`地图相片本体不存在：${args.blobKey}`);
      let ownerId: number | null = null;
      if (args.mapName) {
        const [mp] = await db.select().from(schema.maps)
          .where(eq(schema.maps.bookId, args.bookId));
        const all = await db.select().from(schema.maps).where(eq(schema.maps.bookId, args.bookId));
        ownerId = all.find((x) => x.name === args.mapName)?.id ?? mp?.id ?? null;
      }
      const id = newImageId();
      const now = new Date();
      await db.insert(schema.images).values({
        id, bookId: args.bookId, filename, mimeType: args.mimeType,
        width: 0, height: 0, bytes: head.sizeBytes, contentHash: "",
        purpose: args.purpose, ownerKind: "map", ownerId,
        blobKey: args.blobKey, thumbKey: "", mediumKey: "",
        thumbBytes: 0, mediumBytes: 0, blurData: "", source: "map-asset",
        createdAt: now, updatedAt: now,
      });
      ctx.invalidateQueries();
      return { imageId: id, alreadyRegistered: false };
    },
  }),

  putManifestChunk: defineAction({
    description:
      "整书包清单分块暂存：大书 manifest（章节正文+地图备份+沙盒构图）单次请求过大，页面切块逐块传（同一 uploadId），importBookPackage 传 manifestUploadId 拼装。暂存行导入后清理。",
    request: z.object({
      uploadId: z.string().min(1).max(80),
      chunkIndex: z.number().int().min(0).max(200),
      totalChunks: z.number().int().min(1).max(200),
      data: z.string().max(400000),
    }),
    response: z.object({ received: z.number(), totalChunks: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.insert(schema.bodyUploadChunks).values({
        uploadId: args.uploadId,
        chunkIndex: args.chunkIndex,
        totalChunks: args.totalChunks,
        blobKey: "manifest",
        mimeType: "application/json",
        allowOverwrite: 0,
        data: args.data,
      });
      const rows = await db.select().from(schema.bodyUploadChunks)
        .where(eq(schema.bodyUploadChunks.uploadId, args.uploadId));
      return { received: rows.length, totalChunks: args.totalChunks };
    },
  }),

  importBookPackage: defineAction({
    description:
      "导入整本书包（exportBookPackage 的 manifest，v1 平铺/v2 分层都认）为自包含的书：先整包校验（计数/引用对不上整包拒绝，不产生半本书）。书架已有同一本书/同名书不拦截——mode=new 重复导入成新的一本（新 bookUuid、书名后加递增数字 2/3/4…、本体独立）；mode=overwrite 覆盖更新（保留书架位置，覆盖前自动留可恢复备份）；mode=copy 另存新书（同样编号命名）。未知分类归 materials/其他素材并在 notes 注明。图片编号冲突换新编号改写引用，原书登记绝不被夺走；本体先批量存入，imageKeyMap 传旧→新 key。",
    request: z.object({
      manifest: z.record(z.string(), z.unknown()).optional(),
      manifestUploadId: z.string().max(80).optional(),
      imageKeyMap: z.record(z.string(), z.string()).default({}),
      forceCopy: z.boolean().default(false),
      mode: z.enum(["new", "copy", "overwrite"]).default("new"),
    }),
    response: z.object({
      bookId: z.number(),
      title: z.string(),
      alreadyImported: z.boolean(),
      entities: z.number(),
      images: z.number(),
      imagesPresent: z.number(),
      missingImages: z.array(z.string()),
      imageIdRemapped: z.number(),
      sharedBlobKeys: z.number(),
      maps: z.number(),
      mapFeatures: z.number(),
      chapterPoints: z.number(),
      chapterLinks: z.number(),
      compositionTargets: z.array(z.object({
        sandboxId: z.number(), index: z.number(), filename: z.string(),
        fromKey: z.string(), fromUrl: z.string().nullable(), toKey: z.string(),
      })).default([]),
      snapshotTargets: z.array(z.object({
        mapId: z.number(), index: z.number(), filename: z.string(),
        fromKey: z.string(), fromUrl: z.string().nullable(), toKey: z.string(),
      })),
      notes: z.array(z.string()).default([]),
      backupTitle: z.string().default(""),
    }),
    async handler(ctx, args) {
      let manifest = args.manifest;
      if (!manifest && args.manifestUploadId) {
        const db = ctx.db<typeof schema>();
        const chunks = await db.select().from(schema.bodyUploadChunks)
          .where(eq(schema.bodyUploadChunks.uploadId, args.manifestUploadId));
        if (!chunks.length) throw new Error("书包清单分块未找到，请重新导入");
        const total = chunks[0]?.totalChunks ?? 0;
        if (chunks.length !== total) throw new Error(`书包清单分块不全（${chunks.length}/${total}），请重新导入`);
        const text = chunks.sort((a, b) => a.chunkIndex - b.chunkIndex).map((c) => c.data).join("");
        manifest = JSON.parse(text) as Record<string, unknown>;
        for (const c of chunks) {
          await db.delete(schema.bodyUploadChunks).where(eq(schema.bodyUploadChunks.id, c.id));
        }
      }
      if (!manifest) throw new Error("缺少书包清单");
      return importPackageManifest(ctx, manifest, {
        imageKeyMap: args.imageKeyMap,
        forceCopy: args.forceCopy,
        mode: args.mode,
      });
    },
  }),

  planBookBodyCopy: defineAction({
    description:
      "查一本书与别的书共享本体 key 的图片（纯 action 复制/导入后登记已分离、本体 key 暂共享），返回逐张复制到新书专属 key 的计划（fromUrl→toKey）；页面执行复制后用 rebindImageBodies 换绑，共享归零。",
    request: z.object({ bookId: z.number().int().positive() }),
    response: z.object({
      sharedImages: z.number(),
      plan: z.array(z.object({
        imageId: z.string(),
        tier: z.enum(["original", "thumb", "medium"]),
        fromKey: z.string(),
        fromUrl: z.string().nullable(),
        toKey: z.string(),
        mimeType: z.string(),
        alreadyCopied: z.boolean(),
      })),
    }),
    async handler(ctx, args) {
      return planSharedBodyCopy(ctx, args.bookId);
    },
  }),

  rebindImageBodies: defineAction({
    description:
      "图片本体复制到新书专属 key 后换绑登记：登记行改指新本体，封面/条目镜像与派生图登记同步，只动本书的行，逐张 head 核对新本体存在。",
    request: z.object({
      bookId: z.number().int().positive(),
      bindings: z.array(z.object({
        imageId: z.string().min(1).max(120),
        blobKey: z.string().max(300).optional(),
        thumbKey: z.string().max(300).optional(),
        mediumKey: z.string().max(300).optional(),
      })).max(500),
    }),
    response: z.object({ rebound: z.number(), missing: z.array(z.string()) }),
    async handler(ctx, args) {
      const result = await rebindImageBodies(ctx, args.bookId, args.bindings);
      ctx.invalidateQueries();
      return result;
    },
  }),

  compareBooks: defineAction({
    description:
      "两本书逐项对照（验收复制/导入完整性）：条目按 kind、章节/字数、地图/地点（按图）/位置点/连线/三态、图片登记/引用、地点与位置点明细签名、与原书共用的图片编号数（应为 0）与共享本体 key 数，不一致项列在 mismatches。",
    request: z.object({
      sourceBookId: z.number().int().positive(),
      copyBookId: z.number().int().positive(),
    }),
    response: z.object({
      ok: z.boolean(),
      mismatches: z.array(z.string()),
      sharedImageIds: z.number(),
      sharedBlobKeys: z.number(),
      source: z.record(z.string(), z.unknown()),
      copy: z.record(z.string(), z.unknown()),
    }),
    async handler(ctx, args) {
      const r = await compareBooksData(ctx, args.sourceBookId, args.copyBookId);
      return {
        ok: r.ok,
        mismatches: r.mismatches,
        sharedImageIds: r.sharedImageIds,
        sharedBlobKeys: r.sharedBlobKeys,
        source: r.source as Record<string, unknown>,
        copy: r.copy as Record<string, unknown>,
      };
    },
  }),

  verifyCopyRoundTrip: defineAction({
    description:
      "导出→导入副本→逐项对照自检（幂等）：把一本书导出成整本书包清单，再以副本导入同空间（编号冲突换新编号、地图整套复制、原书不动），然后 compareBooks 对照并复核原书登记未被夺走。副本保留在书架，重复调用只对照已有副本不重复建书。",
    request: z.object({ bookId: z.number().int().positive() }),
    response: z.object({
      ok: z.boolean(),
      alreadyExisted: z.boolean(),
      copyBookId: z.number(),
      copyTitle: z.string(),
      mismatches: z.array(z.string()),
      sharedImageIds: z.number(),
      sharedBlobKeys: z.number(),
      sourceImagesBefore: z.number(),
      sourceImagesAfter: z.number(),
      source: z.record(z.string(), z.unknown()),
      copy: z.record(z.string(), z.unknown()),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const marker = `copy-roundtrip-v2-book${args.bookId}`;
      const sourceBefore = await referencedImages(ctx, args.bookId);
      const [existing] = await db.select().from(schema.books).where(eq(schema.books.sourcePackageId, marker));
      let copyBookId: number;
      let copyTitle: string;
      let alreadyExisted = false;
      if (existing) {
        copyBookId = existing.id;
        copyTitle = existing.title;
        alreadyExisted = true;
      } else {
        const manifest = await buildPackageManifest(ctx, args.bookId);
        const imported = await importPackageManifest(
          ctx,
          { ...manifest, packageId: marker } as unknown as Record<string, unknown>,
          { mode: "copy" },
        );
        copyBookId = imported.bookId;
        copyTitle = imported.title;
      }
      const cmp = await compareBooksData(ctx, args.bookId, copyBookId);
      const sourceAfter = await referencedImages(ctx, args.bookId);
      const mismatches = [...cmp.mismatches];
      if (sourceAfter.length !== sourceBefore.length) {
        mismatches.push(`原书图片登记被动过：导入前 ${sourceBefore.length} → 导入后 ${sourceAfter.length}`);
      }
      return {
        ok: mismatches.length === 0,
        alreadyExisted,
        copyBookId,
        copyTitle,
        mismatches,
        sharedImageIds: cmp.sharedImageIds,
        sharedBlobKeys: cmp.sharedBlobKeys,
        sourceImagesBefore: sourceBefore.length,
        sourceImagesAfter: sourceAfter.length,
        source: cmp.source as Record<string, unknown>,
        copy: cmp.copy as Record<string, unknown>,
      };
    },
  }),
};
