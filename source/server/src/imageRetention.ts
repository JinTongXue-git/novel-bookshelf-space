// 相片保留档与统一上传（2026-12-22 Wong 定，梳理确认后开工）
//
// 保留规则：
// - 第一类（人物 + 全部图鉴 + 素材等）：只保留 thumb 档（宽 320 WebP q72），
//   原图与 medium 删除，放大查看也看 thumb。
// - 封面单独保留 800 档（宽 800 WebP q80，书架/总览显示大）；
// - 地图类要放大看的相片保留 medium 档（宽 800 WebP q80）；
// - 透明地点图（256/128 带透明）与 SVG 是代码内置素材，不走这套管线、不动。
//
// 上传统一走 uploadBookImage：页面/AI 生成后先按分类压到保留档，
// 接口把本体存到书专属 key 并登记编号绑定到书（images 登记表），
// 导出整书包按登记打包，相片不飞走。旧 uploadImage/registerImageVariants
// 散落路径页面不再使用。
//
// 删原图不可逆：pruneImageTiers 要求传入 backupExportedAt（页面先导出
// 整书包含原图留底后才调用），执行前把留底记录写入
// image_registry_backups；保留档本体核对存在后才删其他档，
// 且只删全局无其他引用（别的书/副本登记、条目镜像）的本体。

import { defineAction, z, type Ctx } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";
import { bookImageBodyKey, filenameFor, newImageId, referencedImages, type ImageRow } from "./imageRegistry";

export const IMAGE_CATEGORIES = ["cover", "character", "atlas", "map", "material", "other"] as const;
export type ImageCategory = (typeof IMAGE_CATEGORIES)[number];

/** 分类 → 保留档宽度。封面与地图类 800，其余 320。 */
export function retainWidthFor(category: string): number {
  return category === "cover" || category === "map" ? 800 : 320;
}

function categoryOf(row: ImageRow, coverImageId: string | null): ImageCategory {
  if (row.id === coverImageId || row.purpose === "cover" || row.ownerKind === "book") return "cover";
  if (row.purpose === "character" || row.purpose === "char_image") return "character";
  if (row.purpose.endsWith("_atlas")) return "atlas";
  if (row.purpose.includes("map")) return "map";
  if (row.purpose === "material" || row.purpose === "inspiration") return "material";
  return "other";
}

async function blobUrl(ctx: Ctx, key: string | null | undefined): Promise<string | null> {
  if (!key) return null;
  try {
    return await ctx.blobs.getUrl(key);
  } catch {
    return null;
  }
}

const retainedImageInput = z.object({
  dataBase64: z.string().min(1).max(3_000_000),
  mimeType: z.string().max(60),
  width: z.number().int().min(0).max(100_000).default(0),
  height: z.number().int().min(0).max(100_000).default(0),
});

function checkRetainedBytes(category: string, bytes: number) {
  const width = retainWidthFor(category);
  const limit = width === 800 ? 2 * 1024 * 1024 : 400 * 1024;
  if (bytes > limit) {
    throw new Error(
      width === 800
        ? "800 档相片太大了，请压到 2MB 以内（宽 800 WebP q80）"
        : "320 档相片太大了，请压到 400KB 以内（宽 320 WebP q72）",
    );
  }
}

export const imageRetentionActions = {
  uploadBookImage: defineAction({
    description:
      "统一相片上传接口（手动上传与 AI 生成后都走这里）：调用方先按分类把相片压到保留档——封面/地图类宽800 WebP q80，人物/图鉴/素材宽320 WebP q72——接口把本体存到书专属位置、登记相片编号并绑定到书，返回 imageId/key/url，记录保存时存 imageId。导出整书包按登记打包防相片飞走。AI 生成流程：generateImage 生成 → 页面压缩 → 本接口登记 → discardTempImage 删临时原图。",
    request: z.object({
      bookId: z.number().int().positive().nullable().default(null),
      category: z.enum(IMAGE_CATEGORIES).default("other"),
      purpose: z.string().max(60).default(""),
      ownerKind: z.string().max(60).default(""),
      ownerId: z.number().int().positive().nullable().default(null),
      source: z.string().max(60).default("upload"),
      image: retainedImageInput,
      blurData: z.string().max(8_000).default(""),
    }),
    response: z.object({ imageId: z.string(), key: z.string(), url: z.string() }),
    async handler(ctx, args) {
      if (!["image/webp", "image/jpeg", "image/png"].includes(args.image.mimeType)) {
        throw new Error(`相片格式不支持：${args.image.mimeType}（请转 WebP/JPEG/PNG）`);
      }
      const bytes = Buffer.from(args.image.dataBase64, "base64");
      if (!bytes.length) throw new Error("相片数据为空");
      checkRetainedBytes(args.category, bytes.length);
      const imageId = newImageId();
      const key = args.bookId
        ? bookImageBodyKey(args.bookId, imageId, "original", args.image.mimeType, "")
        : `uploads/${imageId}.${args.image.mimeType === "image/png" ? "png" : args.image.mimeType === "image/jpeg" ? "jpg" : "webp"}`;
      await ctx.blobs.put(key, bytes, { contentType: args.image.mimeType });
      const head = await ctx.blobs.head(key).catch(() => null);
      const now = new Date();
      await ctx.db<typeof schema>().insert(schema.images).values({
        id: imageId,
        bookId: args.bookId,
        filename: filenameFor(imageId, args.image.mimeType, key),
        mimeType: args.image.mimeType,
        width: args.image.width,
        height: args.image.height,
        bytes: bytes.length,
        contentHash: head?.etag ?? "",
        purpose: args.purpose || args.category,
        ownerKind: args.ownerKind,
        ownerId: args.ownerId,
        blobKey: key,
        thumbKey: "",
        mediumKey: "",
        thumbBytes: 0,
        mediumBytes: 0,
        blurData: args.blurData.startsWith("data:image/") ? args.blurData : "",
        source: args.source,
        createdAt: now,
        updatedAt: now,
      });
      return { imageId, key, url: (await blobUrl(ctx, key)) ?? "" };
    },
  }),

  discardTempImage: defineAction({
    description:
      "删除一张临时相片（AI 生成的未压缩原图在走完 uploadBookImage 压缩登记后调用）：仅当登记行未被任何书/条目引用时才删登记与本体，已被引用的拒绝删除。",
    request: z.object({
      key: z.string().min(1).max(300),
      imageId: z.string().max(120).default(""),
    }),
    response: z.object({ deleted: z.boolean(), reason: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [books, entities, images] = await Promise.all([
        db.select().from(schema.books),
        db.select().from(schema.entities),
        db.select().from(schema.images),
      ]);
      const referenced =
        books.some((b) => b.coverKey === args.key || (args.imageId && b.coverImageId === args.imageId)) ||
        entities.some((e) => e.imageKey === args.key || (args.imageId && e.imageId === args.imageId));
      if (referenced) return { deleted: false, reason: "这张图已被引用，不删" };
      const rows = images.filter((r) => r.blobKey === args.key || (args.imageId && r.id === args.imageId));
      for (const row of rows) {
        await db.delete(schema.images).where(eq(schema.images.id, row.id));
      }
      await db.delete(schema.imageVariants).where(eq(schema.imageVariants.originalKey, args.key));
      await ctx.blobs.delete(args.key).catch(() => undefined);
      return { deleted: true, reason: "" };
    },
  }),

  getImagePrunePlan: defineAction({
    description:
      "相片保留档清理计划：一本书被引用相片逐张列出分类、保留档（封面/地图800、其余320）、现有三档字节、是否已只剩保留档、还可释放多少。执行删除前先导出整书包（含原图）留底，再调 pruneImageTiers。",
    request: z.object({ bookId: z.number().int().positive() }),
    response: z.object({
      total: z.number(),
      alreadyPruned: z.number(),
      pending: z.number(),
      currentBytes: z.number(),
      retainedBytes: z.number(),
      releasableBytes: z.number(),
      items: z.array(z.object({
        imageId: z.string(),
        title: z.string(),
        category: z.string(),
        retainWidth: z.number(),
        alreadyPruned: z.boolean(),
        needsUpload: z.boolean(),
        sourceUrl: z.string().nullable(),
        originalBytes: z.number(),
        thumbBytes: z.number(),
        mediumBytes: z.number(),
      })),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [book] = await db.select().from(schema.books).where(eq(schema.books.id, args.bookId));
      if (!book) throw new Error("这本书不存在");
      const rows = await referencedImages(ctx, args.bookId);
      const entities = await db.select().from(schema.entities).where(eq(schema.entities.bookId, args.bookId));
      const titleOf = (row: ImageRow) => {
        if (row.id === book.coverImageId) return `《${book.title}》封面`;
        return entities.find((e) => e.imageId === row.id)?.title ?? row.filename ?? row.id;
      };
      const items = [];
      let currentBytes = 0;
      let retainedBytes = 0;
      for (const row of rows) {
        const category = categoryOf(row, book.coverImageId);
        const width = retainWidthFor(category);
        const retainedKey = width === 800 ? row.mediumKey : row.thumbKey;
        const retained = width === 800 ? row.mediumBytes : row.thumbBytes;
        const alreadyPruned = !row.thumbKey && !row.mediumKey;
        const total = row.bytes + row.thumbBytes + row.mediumBytes;
        currentBytes += total;
        retainedBytes += alreadyPruned ? row.bytes : retained;
        items.push({
          imageId: row.id,
          title: titleOf(row),
          category,
          retainWidth: width,
          alreadyPruned,
          needsUpload: !alreadyPruned && !retainedKey,
          sourceUrl: alreadyPruned || retainedKey ? null : await blobUrl(ctx, row.blobKey),
          originalBytes: row.bytes,
          thumbBytes: row.thumbBytes,
          mediumBytes: row.mediumBytes,
        });
      }
      return {
        total: rows.length,
        alreadyPruned: items.filter((i) => i.alreadyPruned).length,
        pending: items.filter((i) => !i.alreadyPruned).length,
        currentBytes,
        retainedBytes,
        releasableBytes: Math.max(0, currentBytes - retainedBytes),
        items,
      };
    },
  }),

  pruneImageTiers: defineAction({
    description:
      "执行相片保留档清理（不可逆）：封面/地图类只留800档、人物/图鉴/素材只留320档，删除原图与多余档位本体，登记与引用改指保留档。必须先导出整书包（含原图）留底并传 backupExportedAt；缺保留档的相片由页面先压缩后随 retainedUploads 传入。只删全局无其他引用的本体，别的书/副本共用的本体保留。幂等：已清理的跳过。",
    request: z.object({
      bookId: z.number().int().positive(),
      backupExportedAt: z.string().min(1).max(60),
      imageIds: z.array(z.string().min(1).max(120)).max(200).default([]),
      retainedUploads: z.array(z.object({
        imageId: z.string().min(1).max(120),
        image: retainedImageInput,
        blurData: z.string().max(8_000).default(""),
      })).max(50).default([]),
    }),
    response: z.object({
      pruned: z.number(),
      skipped: z.number(),
      deletedBlobs: z.number(),
      freedBytes: z.number(),
      keptSharedBlobs: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [book] = await db.select().from(schema.books).where(eq(schema.books.id, args.bookId));
      if (!book) throw new Error("这本书不存在");
      const rows = await referencedImages(ctx, args.bookId);
      const wanted = args.imageIds.length ? rows.filter((r) => args.imageIds.includes(r.id)) : rows;
      const uploads = new Map(args.retainedUploads.map((u) => [u.imageId, u]));

      // 留底记录：先落一条备份清单，再动任何本体。
      await db.insert(schema.imageRegistryBackups).values({
        bookId: args.bookId,
        label: `相片保留档清理前整书包留底 ${args.backupExportedAt}`,
        manifest: JSON.stringify({
          type: "prune-backup-export",
          backupExportedAt: args.backupExportedAt,
          images: wanted.map((r) => ({
            id: r.id, blobKey: r.blobKey, thumbKey: r.thumbKey, mediumKey: r.mediumKey,
            bytes: r.bytes, thumbBytes: r.thumbBytes, mediumBytes: r.mediumBytes,
          })),
        }),
      });

      let pruned = 0;
      let skipped = 0;
      let deletedBlobs = 0;
      let freedBytes = 0;
      let keptSharedBlobs = 0;

      for (const row of wanted) {
        if (!row.thumbKey && !row.mediumKey) {
          skipped += 1;
          continue;
        }
        const category = categoryOf(row, book.coverImageId);
        const width = retainWidthFor(category);
        let retainedKey = width === 800 ? row.mediumKey : row.thumbKey;
        let retainedBytes = width === 800 ? row.mediumBytes : row.thumbBytes;
        let retainedWidth = 0;
        let retainedHeight = 0;
        let retainedMime = "image/webp";
        let blurData = row.blurData;

        const upload = uploads.get(row.id);
        if (!retainedKey && upload) {
          const bytes = Buffer.from(upload.image.dataBase64, "base64");
          if (!bytes.length) throw new Error(`相片 ${row.id} 保留档数据为空`);
          checkRetainedBytes(category, bytes.length);
          retainedKey = bookImageBodyKey(args.bookId, row.id, "original", upload.image.mimeType, "");
          await ctx.blobs.put(retainedKey, bytes, { contentType: upload.image.mimeType });
          retainedBytes = bytes.length;
          retainedWidth = upload.image.width;
          retainedHeight = upload.image.height;
          retainedMime = upload.image.mimeType;
          if (upload.blurData.startsWith("data:image/")) blurData = upload.blurData;
        }
        if (!retainedKey) {
          skipped += 1;
          continue;
        }
        // 保留档本体必须真实存在，才允许删其他档。
        const head = await ctx.blobs.head(retainedKey).catch(() => null);
        if (!head) {
          skipped += 1;
          continue;
        }
        if (!retainedBytes) retainedBytes = head.sizeBytes ?? 0;
        if (head.contentType) retainedMime = head.contentType;

        const oldKeys = [row.blobKey, row.thumbKey, row.mediumKey].filter(
          (k) => k && k !== retainedKey,
        );
        // 登记与引用改指保留档（只动本书的行与引用）。
        await db.update(schema.images).set({
          blobKey: retainedKey,
          thumbKey: "",
          mediumKey: "",
          bytes: retainedBytes,
          thumbBytes: 0,
          mediumBytes: 0,
          mimeType: retainedMime,
          filename: filenameFor(row.id, retainedMime, retainedKey),
          width: retainedWidth || Math.min(row.width || width, width),
          height: retainedHeight || (row.width > width ? Math.round((row.height * width) / row.width) : row.height),
          blurData,
          updatedAt: new Date(),
        }).where(eq(schema.images.id, row.id));
        const entities = await db.select().from(schema.entities).where(eq(schema.entities.bookId, args.bookId));
        for (const e of entities) {
          if (e.imageId === row.id && e.imageKey !== retainedKey) {
            await db.update(schema.entities).set({ imageKey: retainedKey }).where(eq(schema.entities.id, e.id));
          }
        }
        if (book.coverImageId === row.id && book.coverKey !== retainedKey) {
          await db.update(schema.books).set({ coverKey: retainedKey }).where(eq(schema.books.id, book.id));
        }
        // 变体映射改指保留档（保留 blur 占位），旧原图映射删掉。
        await db.delete(schema.imageVariants).where(eq(schema.imageVariants.originalKey, row.blobKey));
        const now = new Date();
        const variantValues = {
          originalKey: retainedKey,
          thumbKey: "",
          mediumKey: "",
          width: retainedWidth || Math.min(row.width || width, width),
          height: retainedHeight || (row.width > width ? Math.round((row.height * width) / row.width) : row.height),
          originalBytes: retainedBytes,
          thumbBytes: 0,
          mediumBytes: 0,
          blurData,
          updatedAt: now,
        };
        await db.insert(schema.imageVariants).values({ ...variantValues, createdAt: now })
          .onConflictDoUpdate({ target: schema.imageVariants.originalKey, set: variantValues });

        // 删多余档本体：全局仍有引用（别的书/副本）就保留。
        const [allImages, allEntities, allBooks, allVariants] = await Promise.all([
          db.select().from(schema.images),
          db.select().from(schema.entities),
          db.select().from(schema.books),
          db.select().from(schema.imageVariants),
        ]);
        const stillReferenced = (key: string) =>
          allImages.some((r) => r.blobKey === key || r.thumbKey === key || r.mediumKey === key) ||
          allEntities.some((e) => e.imageKey === key) ||
          allBooks.some((b) => b.coverKey === key) ||
          allVariants.some((v) => v.originalKey === key || v.thumbKey === key || v.mediumKey === key);
        for (const key of oldKeys) {
          if (stillReferenced(key)) {
            keptSharedBlobs += 1;
            continue;
          }
          const before = await ctx.blobs.head(key).catch(() => null);
          await ctx.blobs.delete(key).catch(() => undefined);
          deletedBlobs += 1;
          freedBytes += before?.sizeBytes ?? 0;
        }
        pruned += 1;
      }

      ctx.invalidateQueries();
      return { pruned, skipped, deletedBlobs, freedBytes, keptSharedBlobs };
    },
  }),
};
