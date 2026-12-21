// 《金丹遗府》第一卷扩充版章节导入（2026-12-21）：第 7/8/9/11/12/13/14/15/16 章
// 用扩充版正文逐章替换对应章号（title/summary/reviewNote 按扩充清单，status 保持待审），
// 其余章节（1–6、10）、地图、图鉴一律不动。替换前正文自动存为章节版本可恢复。
// 幂等：每章 data.expandedVol1_20261221 标记，导入过的章不再重复替换，
// 不覆盖之后的手改；导入前全量校验 9 章都在且每章字数 3200–4000，不过则整批不写。
import { defineAction, z, type Ctx } from "@hatch/space-sdk";
import { asc, eq } from "drizzle-orm";
import * as schema from "./schema";
import { EXPANDED_CHAPTERS_VOL1 } from "./expandedChaptersVol1";

type EntityRow = typeof schema.entities.$inferSelect;

function parseData(raw: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function countWords(text: string): number {
  return text.replace(/\s/g, "").length;
}

const MAX_CHAPTER_VERSIONS = 15;

async function snapshotPrevious(
  ctx: Ctx,
  bookId: number,
  chapter: EntityRow,
  no: number,
  prevContent: string,
) {
  if (!prevContent.trim()) return;
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.entities)
    .where(eq(schema.entities.bookId, bookId))
    .orderBy(asc(schema.entities.id));
  const versions = rows.filter(
    (r) => r.kind === "chapter_version" && parseData(r.data).chapterId === chapter.id,
  );
  const latest = versions[versions.length - 1];
  if (latest && latest.body === prevContent) return;
  await db.insert(schema.entities).values({
    bookId,
    kind: "chapter_version",
    title: chapter.title,
    body: prevContent,
    data: JSON.stringify({
      chapterId: chapter.id,
      chapterNo: no,
      words: countWords(prevContent),
      note: "扩充版导入前版本",
    }),
  });
  const excess = versions.length + 1 - MAX_CHAPTER_VERSIONS;
  for (let i = 0; i < excess; i += 1) {
    const old = versions[i];
    if (old) await db.delete(schema.entities).where(eq(schema.entities.id, old.id));
  }
}

const chapterWordsShape = z.object({ no: z.number(), title: z.string(), words: z.number() });

export const expandedChapterActions = {
  importExpandedChaptersVol1: defineAction({
    description:
      "导入《金丹遗府》第一卷扩充版章节（幂等）：第7/8/9/11/12/13/14/15/16章用扩充版正文逐章替换对应章号，title/summary/reviewNote 按扩充清单，status 保持待审，替换前正文自动存章节版本；其余章节、地图、图鉴不动。导入过的章以标记跳过，不覆盖之后手改。返回每章字数与全书总字数。",
    request: z.object({ bookId: z.number().int().positive().default(1) }),
    response: z.object({
      replaced: z.array(chapterWordsShape),
      skipped: z.array(z.number()),
      chapterCount: z.number(),
      totalWords: z.number(),
      allChapters: z.array(chapterWordsShape),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [book] = await db.select().from(schema.books).where(eq(schema.books.id, args.bookId));
      if (!book) throw new Error("这本书不存在");

      // 全量预校验：9 章扩充版字数都在 3200–4000，且对应章号都存在，不过整批不写。
      for (const entry of EXPANDED_CHAPTERS_VOL1) {
        const words = countWords(entry.content);
        if (words < 3200 || words > 4000) {
          throw new Error(`第${entry.no}章扩充版字数 ${words} 不在 3200–4000，未导入`);
        }
      }
      const rows = await db
        .select()
        .from(schema.entities)
        .where(eq(schema.entities.bookId, args.bookId))
        .orderBy(asc(schema.entities.id));
      const chapters = rows.filter((r) => r.kind === "chapter");
      const byNo = new Map<number, EntityRow>();
      chapters.forEach((c, i) => {
        const no = parseData(c.data).no;
        byNo.set(typeof no === "number" ? no : i + 1, c);
      });
      for (const entry of EXPANDED_CHAPTERS_VOL1) {
        if (!byNo.has(entry.no)) throw new Error(`空间里没有第${entry.no}章，未导入`);
      }

      const replaced: { no: number; title: string; words: number }[] = [];
      const skipped: number[] = [];
      for (const entry of EXPANDED_CHAPTERS_VOL1) {
        const prev = byNo.get(entry.no);
        if (!prev) continue;
        const prevData = parseData(prev.data);
        if (prevData.expandedVol1_20261221 === true) {
          skipped.push(entry.no);
          continue;
        }
        const prevContent = typeof prevData.content === "string" ? prevData.content : "";
        if (prevContent && prevContent !== entry.content) {
          await snapshotPrevious(ctx, args.bookId, prev, entry.no, prevContent);
        }
        const words = countWords(entry.content);
        await db
          .update(schema.entities)
          .set({
            title: entry.title,
            status: "待审",
            body: entry.reviewNote,
            sortOrder: entry.no,
            data: JSON.stringify({
              ...prevData,
              no: entry.no,
              content: entry.content,
              summary: entry.summary,
              words,
              expandedVol1_20261221: true,
            }),
            updatedAt: new Date(),
          })
          .where(eq(schema.entities.id, prev.id));
        replaced.push({ no: entry.no, title: entry.title, words });
      }

      if (replaced.length > 0) {
        await db
          .update(schema.books)
          .set({ updatedAt: new Date() })
          .where(eq(schema.books.id, args.bookId));
        ctx.invalidateQueries();
      }

      const after = await db
        .select()
        .from(schema.entities)
        .where(eq(schema.entities.bookId, args.bookId))
        .orderBy(asc(schema.entities.id));
      const allChapters = after
        .filter((r) => r.kind === "chapter")
        .map((c, i) => {
          const data = parseData(c.data);
          const content = typeof data.content === "string" ? data.content : "";
          return {
            no: typeof data.no === "number" ? data.no : i + 1,
            title: c.title,
            words: countWords(content),
          };
        })
        .sort((a, b) => a.no - b.no);
      return {
        replaced,
        skipped,
        chapterCount: allChapters.length,
        totalWords: allChapters.reduce((sum, c) => sum + c.words, 0),
        allChapters,
      };
    },
  }),
};
