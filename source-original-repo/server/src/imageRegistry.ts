// 图片统一登记 + 整本书包导出/导入（2026-12-21 Wong 批准改造）。
//
// 结构：每本书自包含。图片本体存 blobs，`images` 登记表统一管理
// 编号/所属书/文件名/尺寸/用途/三档变体（原图+thumb+medium）；
// 记录（books.cover_image_id / entities.image_id）只存图片编号，不存链接。
// 一键导出整本书 = 数据（book/entities/maps）+ images/ 全部照片本体 +
// images-manifest 对照表；导入原样恢复、编号不变、引用自动对上。

import { defineAction, z, type Ctx } from "@hatch/space-sdk";
import { asc, eq } from "drizzle-orm";
import * as schema from "./schema";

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
 * 解析记录的图片引用：优先图片编号（登记表），兼容旧 imageKey（自动收编登记）。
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
      if (row.bookId !== args.bookId || row.ownerId !== args.ownerId || row.purpose !== args.purpose) {
        await db
          .update(schema.images)
          .set({ bookId: args.bookId, ownerKind: args.ownerKind, ownerId: args.ownerId, purpose: args.purpose, updatedAt: new Date() })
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

/** 一本书当前被引用的图片登记行（封面 + 全部条目，按编号引用；旧 key 引用也算）。 */
export async function referencedImages(ctx: Ctx, bookId: number): Promise<ImageRow[]> {
  const db = ctx.db<typeof schema>();
  const [book] = await db.select().from(schema.books).where(eq(schema.books.id, bookId));
  const entities = await db.select().from(schema.entities).where(eq(schema.entities.bookId, bookId));
  const ids = new Set<string>();
  const keys = new Set<string>();
  if (book?.coverImageId) ids.add(book.coverImageId);
  if (book?.coverKey) keys.add(book.coverKey);
  for (const e of entities) {
    if (e.imageId) ids.add(e.imageId);
    if (e.imageKey) keys.add(e.imageKey);
  }
  const rows = await db.select().from(schema.images).where(eq(schema.images.bookId, bookId));
  return rows.filter((r) => ids.has(r.id) || keys.has(r.blobKey));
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
});

async function imageEntryWithUrls(ctx: Ctx, row: ImageRow) {
  return {
    ...imageEntry(row),
    originalUrl: await blobUrl(ctx, row.blobKey),
    thumbUrl: await blobUrl(ctx, row.thumbKey),
    mediumUrl: await blobUrl(ctx, row.mediumKey),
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

function snapshotKey(mapId: number, index: number): string {
  return mapId === 1 ? `snapshot-cell-${index}` : `snapshot-${mapId}-cell-${index}`;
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
      const images = [];
      for (const row of rows) images.push(await imageEntryWithUrls(ctx, row));
      return { total: rows.length, referenced: referenced.length, images };
    },
  }),

  auditImages: defineAction({
    description:
      "逐张核对一本书被引用图片的本体是否存在（原图/thumb/medium 三档 head 检查），返回引用数、登记数、三档齐全数与缺失清单。",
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
      for (const row of rows) {
        const tiers: [string, string][] = [
          ["original", row.blobKey],
          ["thumb", row.thumbKey],
          ["medium", row.mediumKey],
        ];
        for (const [tier, key] of tiers) {
          if (!key) {
            missing.push({ id: row.id, filename: row.filename, tier, blobKey: "" });
            continue;
          }
          const head = await ctx.blobs.head(key).catch(() => null);
          if (!head) missing.push({ id: row.id, filename: row.filename, tier, blobKey: key });
          else if (tier === "original") originalsPresent += 1;
          else if (tier === "thumb") thumbsPresent += 1;
          else mediumsPresent += 1;
        }
      }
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
      "导出整本书包清单（自包含）：书 + 全部条目 + 世界地图全表 + 图片登记表（编号/文件名/尺寸/用途/三档变体与本体 URL）。页面据此打包 zip（数据 + images/ 全部照片本体 + images-manifest 对照表）；agent 可用 getImageBody 逐张取本体组装文件夹。",
    request: z.object({ bookId: z.number().int().positive() }),
    response: z.object({
      packageId: z.string(),
      version: z.number(),
      exportedAt: z.string(),
      title: z.string(),
      book: z.record(z.string(), z.unknown()),
      entities: z.array(z.record(z.string(), z.unknown())),
      maps: z.record(z.string(), z.unknown()),
      images: z.array(imageEntryShape),
      counts: z.record(z.string(), z.number()),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [book] = await db.select().from(schema.books).where(eq(schema.books.id, args.bookId));
      if (!book) throw new Error("这本书不存在");
      const entities = await db
        .select()
        .from(schema.entities)
        .where(eq(schema.entities.bookId, args.bookId))
        .orderBy(asc(schema.entities.sortOrder), asc(schema.entities.id));
      const imageRows = await referencedImages(ctx, args.bookId);
      const images = [];
      for (const row of imageRows) images.push(await imageEntryWithUrls(ctx, row));

      const mapRows = await db.select().from(schema.maps).where(eq(schema.maps.bookId, args.bookId)).orderBy(asc(schema.maps.id));
      const mapIds = new Set(mapRows.map((m) => m.id));
      const features = (await db.select().from(schema.mapFeatures).orderBy(asc(schema.mapFeatures.id))).filter((f) => mapIds.has(f.mapId));
      const chapters = (await db.select().from(schema.mapChapters).orderBy(asc(schema.mapChapters.id))).filter((c) => mapIds.has(c.mapId));
      const points = (await db.select().from(schema.chapterPoints).orderBy(asc(schema.chapterPoints.id))).filter((p) => mapIds.has(p.mapId));
      const links = (await db.select().from(schema.chapterLinks).orderBy(asc(schema.chapterLinks.id))).filter((l) => mapIds.has(l.mapId));
      const changes = (await db.select().from(schema.featureStateChanges).orderBy(asc(schema.featureStateChanges.id))).filter((c) => mapIds.has(c.mapId));
      const snapshotMeta = (await db.select().from(schema.mapSnapshot)).filter((s) => mapIds.has(s.mapId));
      const snapshotImages: Record<string, unknown>[] = [];
      for (const m of mapRows) {
        const cells = m.kind === "world" ? 9 : 1;
        for (let i = 0; i < cells; i++) {
          const key = snapshotKey(m.id, i);
          const head = await ctx.blobs.head(key).catch(() => null);
          if (head) {
            snapshotImages.push({
              mapId: m.id, index: i, blobKey: key,
              filename: `snapshot-map${m.id}-cell${i}.jpg`,
              bytes: head.sizeBytes, mimeType: head.contentType,
              url: await blobUrl(ctx, key),
            });
          }
        }
      }

      return {
        packageId: crypto.randomUUID(),
        version: 1,
        exportedAt: new Date().toISOString(),
        title: book.title,
        book: {
          id: book.id, title: book.title, genre: book.genre, status: book.status,
          platform: book.platform, targetWords: book.targetWords, pitch: book.pitch,
          coreSetting: book.coreSetting, audience: book.audience, ending: book.ending,
          endingLocked: book.endingLocked === 1, coverKey: book.coverKey,
          coverImageId: book.coverImageId, archived: book.archived === 1,
        },
        entities: entities.map((e) => ({
          id: e.id, kind: e.kind, title: e.title, category: e.category, status: e.status,
          body: e.body, tags: e.tags, sortOrder: e.sortOrder, data: parseData(e.data),
          imageKey: e.imageKey, imageId: e.imageId,
        })),
        maps: {
          maps: mapRows.map((m) => ({ id: m.id, name: m.name, kind: m.kind, description: m.description })),
          features: features.map((f) => ({ ...f, createdAt: undefined })),
          chapters: chapters.map((c) => ({ ...c, createdAt: undefined })),
          chapterPoints: points,
          chapterLinks: links.map((l) => ({ ...l, createdAt: undefined })),
          stateChanges: changes,
          snapshotMeta: snapshotMeta.map((s) => ({ mapId: s.mapId, savedAt: s.savedAt.toISOString() })),
          snapshotImages,
        },
        images,
        counts: {
          entities: entities.length,
          images: images.length,
          maps: mapRows.length,
          mapFeatures: features.length,
          snapshotImages: snapshotImages.length,
          imageBytes: images.reduce((s, i) => s + i.bytes, 0),
        },
      };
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
      const url = await ctx.blobs.getUrl(key);
      let res: Response;
      try {
        res = await fetch(url);
      } catch {
        throw new Error("服务端取不到图片本体字节（blob URL 为相对路径）；请用页面「导出整本书包（含照片）」一键打包，或按 exportBookPackage 清单里的 URL 在页面内抓取本体");
      }
      if (!res.ok) throw new Error(`图片本体读取失败（${res.status}）：${row.filename}`);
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
      "导入书包时逐张存入图片本体（按登记表 blobKey 原样存回，编号不变）；也用于地图快照本体。存后 head 核对字节。",
    request: z.object({
      blobKey: z.string().min(1).max(300),
      mimeType: z.string().max(60).default("image/webp"),
      dataBase64: z.string().min(1).max(14_000_000),
    }),
    response: z.object({ blobKey: z.string(), bytes: z.number(), contentHash: z.string() }),
    async handler(ctx, args) {
      const bytes = Buffer.from(args.dataBase64, "base64");
      if (!bytes.length) throw new Error("图片本体为空");
      await ctx.blobs.put(args.blobKey, bytes, { contentType: args.mimeType });
      const head = await ctx.blobs.head(args.blobKey).catch(() => null);
      return { blobKey: args.blobKey, bytes: head?.sizeBytes ?? bytes.length, contentHash: head?.etag ?? "" };
    },
  }),

  importBookPackage: defineAction({
    description:
      "导入整本书包（exportBookPackage 的 manifest）：原样恢复书/条目/世界地图/图片登记表，图片编号不变、引用自动对上；图片本体须先用 putImageBody 逐张存入（页面导入 zip 时自动完成）。按 packageId 幂等，重复导入不重复建书。返回新书 id 与核对计数、缺本体清单。",
    request: z.object({
      manifest: z.record(z.string(), z.unknown()),
    }),
    response: z.object({
      bookId: z.number(),
      alreadyImported: z.boolean(),
      entities: z.number(),
      images: z.number(),
      imagesPresent: z.number(),
      missingImages: z.array(z.string()),
      maps: z.number(),
      mapFeatures: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const m = args.manifest;
      const packageId = typeof m.packageId === "string" ? m.packageId : "";
      const bookIn = (m.book ?? {}) as Record<string, unknown>;
      const entitiesIn = Array.isArray(m.entities) ? (m.entities as Record<string, unknown>[]) : [];
      const imagesIn = Array.isArray(m.images) ? (m.images as Record<string, unknown>[]) : [];
      const mapsIn = (m.maps ?? {}) as Record<string, unknown>;
      const str = (v: unknown, d = "") => (typeof v === "string" ? v : d);
      const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
      const nullableStr = (v: unknown) => (typeof v === "string" && v ? v : null);

      if (packageId) {
        const [existing] = await db.select().from(schema.books).where(eq(schema.books.sourcePackageId, packageId));
        if (existing) {
          const rows = await referencedImages(ctx, existing.id);
          return {
            bookId: existing.id, alreadyImported: true,
            entities: entitiesIn.length, images: rows.length, imagesPresent: rows.length,
            missingImages: [], maps: 0, mapFeatures: 0,
          };
        }
      }

      const now = new Date();
      const [book] = await db
        .insert(schema.books)
        .values({
          title: str(bookIn.title, "未命名"),
          genre: str(bookIn.genre),
          status: str(bookIn.status, "构思中"),
          platform: str(bookIn.platform),
          targetWords: num(bookIn.targetWords),
          pitch: str(bookIn.pitch),
          coreSetting: str(bookIn.coreSetting),
          audience: str(bookIn.audience),
          ending: str(bookIn.ending),
          endingLocked: bookIn.endingLocked === true ? 1 : 0,
          coverKey: nullableStr(bookIn.coverKey),
          coverImageId: nullableStr(bookIn.coverImageId),
          sourcePackageId: packageId || null,
          archived: bookIn.archived === true ? 1 : 0,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      if (!book) throw new Error("导入建书失败");

      // 条目：先全量插入记旧→新 id，再回填 data 里的引用字段。
      const idMap = new Map<number, number>();
      for (const e of entitiesIn) {
        const [ins] = await db
          .insert(schema.entities)
          .values({
            bookId: book.id,
            kind: str(e.kind, "material"),
            title: str(e.title),
            category: str(e.category),
            status: str(e.status),
            body: str(e.body),
            tags: str(e.tags),
            sortOrder: num(e.sortOrder),
            data: JSON.stringify((e.data ?? {}) as Record<string, unknown>),
            imageKey: nullableStr(e.imageKey),
            imageId: nullableStr(e.imageId),
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        if (ins && typeof e.id === "number") idMap.set(e.id, ins.id);
      }
      const REF_FIELDS = ["fromId", "toId", "characterId", "parentId", "chapterId", "locationId"];
      for (const e of entitiesIn) {
        const data = { ...((e.data ?? {}) as Record<string, unknown>) };
        let changed = false;
        for (const field of REF_FIELDS) {
          const v = data[field];
          if (typeof v === "number" && idMap.has(v)) {
            data[field] = idMap.get(v);
            changed = true;
          }
        }
        const newId = typeof e.id === "number" ? idMap.get(e.id) : undefined;
        if (changed && newId != null) {
          await db.update(schema.entities).set({ data: JSON.stringify(data) }).where(eq(schema.entities.id, newId));
        }
      }

      // 图片登记表：编号不变，所属书/主人改指新书/新条目；逐张 head 核对本体。
      const missingImages: string[] = [];
      let imagesPresent = 0;
      for (const img of imagesIn) {
        const id = str(img.id);
        const blobKey = str(img.blobKey);
        if (!id || !blobKey) continue;
        const ownerKind = str(img.ownerKind);
        const ownerOld = typeof img.ownerId === "number" ? img.ownerId : null;
        const ownerId = ownerKind === "book" ? book.id : ownerOld != null ? (idMap.get(ownerOld) ?? null) : null;
        const values = {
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
          thumbKey: str(img.thumbKey),
          mediumKey: str(img.mediumKey),
          thumbBytes: num(img.thumbBytes),
          mediumBytes: num(img.mediumBytes),
          blurData: str(img.blurData),
          source: str(img.source, "package"),
          updatedAt: now,
        };
        const [existingRow] = await db.select().from(schema.images).where(eq(schema.images.id, id));
        if (existingRow) await db.update(schema.images).set(values).where(eq(schema.images.id, id));
        else await db.insert(schema.images).values({ id, ...values, createdAt: now });
        if (values.thumbKey && values.mediumKey) {
          const variantValues = {
            originalKey: blobKey,
            thumbKey: values.thumbKey,
            mediumKey: values.mediumKey,
            width: values.width,
            height: values.height,
            originalBytes: values.bytes,
            thumbBytes: values.thumbBytes,
            mediumBytes: values.mediumBytes,
            blurData: values.blurData,
            updatedAt: now,
          };
          await db
            .insert(schema.imageVariants)
            .values({ ...variantValues, createdAt: now })
            .onConflictDoUpdate({ target: schema.imageVariants.originalKey, set: variantValues });
        }
        const head = await ctx.blobs.head(blobKey).catch(() => null);
        if (head) imagesPresent += 1;
        else missingImages.push(id);
      }

      // 世界地图：地图/地点/章节/位置/连线/三态，id 全部重映射；快照本体按新地图 id 复制。
      const mapsList = Array.isArray(mapsIn.maps) ? (mapsIn.maps as Record<string, unknown>[]) : [];
      const mapIdMap = new Map<number, number>();
      for (const mp of mapsList) {
        const kindRaw = str(mp.kind, "custom");
        const kind = (["world", "secret", "upper", "custom"].includes(kindRaw) ? kindRaw : "custom") as "world" | "secret" | "upper" | "custom";
        const [ins] = await db
          .insert(schema.maps)
          .values({ bookId: book.id, name: str(mp.name, "地图"), kind, description: str(mp.description), createdAt: now })
          .returning();
        if (ins && typeof mp.id === "number") mapIdMap.set(mp.id, ins.id);
      }
      const featureIdMap = new Map<number, number>();
      const featuresIn = Array.isArray(mapsIn.features) ? (mapsIn.features as Record<string, unknown>[]) : [];
      for (const f of featuresIn) {
        const mapId = typeof f.mapId === "number" ? mapIdMap.get(f.mapId) : undefined;
        if (mapId == null) continue;
        const stateRaw = str(f.state, "lit");
        const state = (["lit", "rumor", "dark"].includes(stateRaw) ? stateRaw : "lit") as "lit" | "rumor" | "dark";
        const [ins] = await db
          .insert(schema.mapFeatures)
          .values({
            mapId, material: str(f.material), name: str(f.name),
            x: num(f.x), y: num(f.y), scale: num(f.scale, 1), flip: num(f.flip),
            state, chapter: num(f.chapter, 1), faction: str(f.faction),
            note: str(f.note), zOrder: num(f.zOrder), createdAt: now,
          })
          .returning();
        if (ins && typeof f.id === "number") featureIdMap.set(f.id, ins.id);
      }
      const chaptersIn = Array.isArray(mapsIn.chapters) ? (mapsIn.chapters as Record<string, unknown>[]) : [];
      for (const c of chaptersIn) {
        const mapId = typeof c.mapId === "number" ? mapIdMap.get(c.mapId) : undefined;
        if (mapId == null) continue;
        await db.insert(schema.mapChapters).values({
          mapId, chapter: num(c.chapter), title: str(c.title), note: str(c.note), createdAt: now,
        });
      }
      const pointsIn = Array.isArray(mapsIn.chapterPoints) ? (mapsIn.chapterPoints as Record<string, unknown>[]) : [];
      for (const p of pointsIn) {
        const mapId = typeof p.mapId === "number" ? mapIdMap.get(p.mapId) : undefined;
        if (mapId == null) continue;
        await db.insert(schema.chapterPoints).values({
          mapId, chapter: num(p.chapter), character: str(p.character),
          featureId: typeof p.featureId === "number" ? (featureIdMap.get(p.featureId) ?? null) : null,
          featureName: str(p.featureName), x: num(p.x), y: num(p.y), note: str(p.note),
        });
      }
      const linksIn = Array.isArray(mapsIn.chapterLinks) ? (mapsIn.chapterLinks as Record<string, unknown>[]) : [];
      for (const l of linksIn) {
        const mapId = typeof l.mapId === "number" ? mapIdMap.get(l.mapId) : undefined;
        const fromId = typeof l.fromFeatureId === "number" ? featureIdMap.get(l.fromFeatureId) : undefined;
        const toId = typeof l.toFeatureId === "number" ? featureIdMap.get(l.toFeatureId) : undefined;
        if (mapId == null || fromId == null || toId == null) continue;
        await db.insert(schema.chapterLinks).values({
          mapId, chapter: num(l.chapter), fromFeatureId: fromId, toFeatureId: toId,
          fromName: str(l.fromName), toName: str(l.toName), label: str(l.label), createdAt: now,
        });
      }
      const changesIn = Array.isArray(mapsIn.stateChanges) ? (mapsIn.stateChanges as Record<string, unknown>[]) : [];
      for (const c of changesIn) {
        const mapId = typeof c.mapId === "number" ? mapIdMap.get(c.mapId) : undefined;
        const featureId = typeof c.featureId === "number" ? featureIdMap.get(c.featureId) : undefined;
        if (mapId == null || featureId == null) continue;
        const stateRaw = str(c.state, "lit");
        const state = (["lit", "rumor", "dark"].includes(stateRaw) ? stateRaw : "lit") as "lit" | "rumor" | "dark";
        await db.insert(schema.featureStateChanges).values({ mapId, chapter: num(c.chapter), featureId, state });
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
      // 快照本体：包内按旧 key 存入，复制到新地图 id 对应的 key。
      const snapshotImagesIn = Array.isArray(mapsIn.snapshotImages) ? (mapsIn.snapshotImages as Record<string, unknown>[]) : [];
      for (const s of snapshotImagesIn) {
        const oldMapId = typeof s.mapId === "number" ? s.mapId : null;
        const newMapId = oldMapId != null ? mapIdMap.get(oldMapId) : undefined;
        const index = num(s.index);
        const oldKey = str(s.blobKey);
        if (newMapId == null || !oldKey) continue;
        const newKey = snapshotKey(newMapId, index);
        if (newKey === oldKey) continue;
        try {
          const url = await ctx.blobs.getUrl(oldKey);
          const res = await fetch(url);
          if (res.ok) await ctx.blobs.put(newKey, await res.arrayBuffer(), { contentType: "image/jpeg" });
        } catch {
          /* 快照本体缺失不阻断导入，地图页可重新渲染保存 */
        }
      }

      ctx.invalidateQueries();
      return {
        bookId: book.id,
        alreadyImported: false,
        entities: entitiesIn.length,
        images: imagesIn.length,
        imagesPresent,
        missingImages,
        maps: mapsList.length,
        mapFeatures: featuresIn.length,
      };
    },
  }),
};
