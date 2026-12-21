import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { defaultPortraitSet } from "./art";
import { ensureVariants, entityImageSet } from "./images";
import {
ARTIFACT_CATEGORIES, GRADE_FILTER_KEYWORDS, INHERITANCE_CATEGORIES, PILL_CATEGORIES,
PLANT_CATEGORIES, SECT_CATEGORIES, TALISMAN_CATEGORIES, TECHNIQUE_CATEGORIES,
archiveViewMatch, dstr, entityArchived, entityPayload, type ArchiveView, type Entity,
} from "./lib";
import { ArchiveIcon, ArchiveToggle, ConfirmModal, Empty, Modal, SmartImg, btnCls, chipCls, inputCls, primaryBtnCls, useIncremental, useMut, useToast } from "./ui";
import { EntityEditor } from "./editor";

/**
 * 图鉴卡片墙：法宝 / 功法（具体功法，非修炼体系）/ 植物 / 符箓 / 丹药 /
 * 传承（修炼体系与传承流派，含完整度与势力层级）。
 * category=形制/体系/类别（登场状态标记已清除，书重写后不再标注），
 * data={grade 品阶（传承为完整度）, origin 来历/源流, holder 持有者/修炼者/掌握势力,
 * chapter 出现章节（传承为层级）, glyph 图鉴汉字}。
 */
export type AtlasKind =
  | "artifact_atlas" | "technique_atlas" | "plant_atlas"
  | "talisman_atlas" | "pill_atlas" | "inheritance_atlas" | "sect_atlas";

interface AtlasConfig {
  categories: string[];
  intro: string;
  addLabel: string;
  searchLabel: string;
  searchPlaceholder: string;
  categoryLabel: string;
  allCategories: string;
  holderLabel: string;
  holderVerb: string;
  gradeLabel: string;
  originLabel: string;
  chapterLabel: string;
  titleLabel: string;
  titlePlaceholder: string;
  gradePlaceholder: string;
  originPlaceholder: string;
  holderPlaceholder: string;
  chapterPlaceholder: string;
  bodyLabel: string;
  bodyPlaceholder: string;
  emptyText: string;
  emptyAction: string;
  defaultCategory: string;
  imageLabel: string;
  genPlaceholder: string;
}

const ATLAS_CONFIG: Record<AtlasKind, AtlasConfig> = {
  artifact_atlas: {
    categories: ARTIFACT_CATEGORIES,
    intro: "刀枪棍剑弓、鼎塔丹炉扇琴皆可载道——各形制法宝都收在这里，同类相邻摊开，写到哪件补哪件。",
    addLabel: "收一件法宝", searchLabel: "搜索法宝", searchPlaceholder: "搜法宝名、持有者、来历…",
    categoryLabel: "形制", allCategories: "全部形制", holderLabel: "持有者", holderVerb: "持有",
    gradeLabel: "品阶", originLabel: "来历", chapterLabel: "出现",
    titleLabel: "法宝名称（中文）", titlePlaceholder: "如：九层残塔碎片",
    gradePlaceholder: "如：凡铁剑 / 品阶不明，疑似上古法宝残片", originPlaceholder: "从哪来、谁炼的、哪一脉传承",
    holderPlaceholder: "现在在谁手里", chapterPlaceholder: "如：第6章得碎片",
    bodyLabel: "图鉴介绍", bodyPlaceholder: "威力、限制、代价、与剧情的牵连",
    emptyText: "法宝图鉴还是空的。第一件登场的法宝收进来，品阶、来历、持有者写清。",
    emptyAction: "收第一件法宝", defaultCategory: "剑",
    imageLabel: "法宝图", genPlaceholder: "描述法宝画面，如：裂纹的九层青铜残塔，雾中悬浮",
  },
  technique_atlas: {
    categories: TECHNIQUE_CATEGORIES,
    intro: "各种具体功法与修炼书籍——功法是招式与法门，不是修炼体系；体系与流派去传承图鉴。各体系皆可与大道争锋，不存在剑修独强。功法品阶走天梯：黄阶最低，玄、地、天、仙阶往上，帝阶最高，每阶分下/中/上品；玄苍界上限天阶下品，大界域上限仙阶中品，真仙界才补全到帝阶，另有世界初开孕育、与帝阶同级的界生功法。品阶、能修到的境界、完整度（残篇/完整/圆满）三样分开标。",
    addLabel: "收一门功法", searchLabel: "搜索功法", searchPlaceholder: "搜功法名、修炼者、体系…",
    categoryLabel: "体系", allCategories: "全部体系", holderLabel: "修炼者", holderVerb: "修炼",
    gradeLabel: "品阶", originLabel: "来历", chapterLabel: "出现",
    titleLabel: "功法 / 修炼书籍名称（中文）", titlePlaceholder: "如：《青崖剑诀》",
    gradePlaceholder: "天梯品阶·完整度·境界，如：黄阶下品·残篇·只到炼气（玄苍界上限天阶下品）", originPlaceholder: "哪一脉传下来的",
    holderPlaceholder: "谁在练这一门", chapterPlaceholder: "如：第1章",
    bodyLabel: "图鉴介绍", bodyPlaceholder: "练法、威力、限制、代价",
    emptyText: "功法图鉴还是空的。第一本修炼书籍、第一门功法收进来。",
    emptyAction: "收第一门功法", defaultCategory: "修炼书籍",
    imageLabel: "功法图（书籍/异象）", genPlaceholder: "描述功法画面，如：古旧剑诀书册与长剑",
  },
  plant_atlas: {
    categories: PLANT_CATEGORIES,
    intro: "灵药灵植、毒草灵木：长在哪里、什么时节采、入药还是入毒，都收在这里。药材是小地方修士的命，也是结怨的起点。",
    addLabel: "收一株灵植", searchLabel: "搜索植物", searchPlaceholder: "搜植物名、产地、用途…",
    categoryLabel: "类别", allCategories: "全部类别", holderLabel: "产地 / 采药人", holderVerb: "产于",
    gradeLabel: "品阶", originLabel: "来历", chapterLabel: "出现",
    titleLabel: "植物名称（中文）", titlePlaceholder: "如：赤髓芝",
    gradePlaceholder: "如：疗伤灵药 / 百年火候", originPlaceholder: "长在哪里、谁采谁卖",
    holderPlaceholder: "产地，或现在谁手里", chapterPlaceholder: "如：第3章药铺",
    bodyLabel: "图鉴介绍", bodyPlaceholder: "药性、采摘讲究、副作用、与剧情的牵连",
    emptyText: "植物图鉴还是空的。第一株登场的灵药收进来，产地与药性写清。",
    emptyAction: "收第一株灵植", defaultCategory: "疗伤灵药",
    imageLabel: "植物图", genPlaceholder: "描述植物画面，如：赤红灵芝生于雾中青崖石缝",
  },
  talisman_atlas: {
    categories: TALISMAN_CATEGORIES,
    intro: "符箓是把法术封进一张纸里：画符的人、用的砂墨、能封几分威力，决定一张符值多少灵石。小地方的符多是坊市货，宗门的符才是真东西。",
    addLabel: "收一张符箓", searchLabel: "搜索符箓", searchPlaceholder: "搜符名、画符人、用途…",
    categoryLabel: "类别", allCategories: "全部类别", holderLabel: "持有者", holderVerb: "持有",
    gradeLabel: "品阶", originLabel: "来历", chapterLabel: "出现",
    titleLabel: "符箓名称（中文）", titlePlaceholder: "如：护身符",
    gradePlaceholder: "如：坊市黄纸符 / 宗门玉符", originPlaceholder: "谁画的、哪一脉符法",
    holderPlaceholder: "现在谁手里", chapterPlaceholder: "如：第4章坊市购得",
    bodyLabel: "图鉴介绍", bodyPlaceholder: "激发方式、威力、次数、失效条件",
    emptyText: "符箓图鉴还是空的。第一张登场的符收进来，画符人与威力写清。",
    emptyAction: "收第一张符箓", defaultCategory: "护身符",
    imageLabel: "符箓图", genPlaceholder: "描述符箓画面，如：黄纸朱砂符悬于雾中，符纹微光",
  },
  pill_atlas: {
    categories: PILL_CATEGORIES,
    intro: "丹药是把灵植的药性锁进一丸里：丹方、火候、丹毒，缺一不可。筑基丹一颗能买一条命，延寿丹只在传闻里。",
    addLabel: "收一味丹药", searchLabel: "搜索丹药", searchPlaceholder: "搜丹名、炼丹人、功效…",
    categoryLabel: "类别", allCategories: "全部类别", holderLabel: "炼制 / 持有", holderVerb: "出自",
    gradeLabel: "品阶", originLabel: "丹方来历", chapterLabel: "出现",
    titleLabel: "丹药名称（中文）", titlePlaceholder: "如：筑基丹",
    gradePlaceholder: "如：下品疗伤丹 / 丹成九品", originPlaceholder: "丹方从哪来、谁炼的",
    holderPlaceholder: "谁炼的，或现在谁手里", chapterPlaceholder: "如：第2章听风墙告示",
    bodyLabel: "图鉴介绍", bodyPlaceholder: "功效、丹毒、服用讲究、价格行情",
    emptyText: "丹药图鉴还是空的。第一味登场的丹收进来，功效与丹毒写清。",
    emptyAction: "收第一味丹药", defaultCategory: "疗伤丹",
    imageLabel: "丹药图", genPlaceholder: "描述丹药画面，如：青玉瓶旁一丸赤色丹药，丹炉余烟",
  },
  inheritance_atlas: {
    categories: INHERITANCE_CATEGORIES,
    intro: "传承是修炼体系与流派的源流：小家族小宗门通常只有单条传承，还多半残缺；大宗门才有多条完整传承并行。完整度决定一个势力能走多远。",
    addLabel: "收一条传承", searchLabel: "搜索传承", searchPlaceholder: "搜传承名、势力、完整度…",
    categoryLabel: "传承类别", allCategories: "全部传承", holderLabel: "掌握势力", holderVerb: "掌握",
    gradeLabel: "完整度", originLabel: "源流", chapterLabel: "势力层级",
    titleLabel: "传承名称（中文）", titlePlaceholder: "如：青崖沈氏剑道传承",
    gradePlaceholder: "如：单条残缺（只到炼气）/ 单条完整（至金丹）/ 多条完整（至化神）",
    originPlaceholder: "源头在哪、怎么传下来的、断过没有",
    holderPlaceholder: "哪个家族/宗门/族群掌握", chapterPlaceholder: "如：边缘家族 / 上层家族 / 大宗门",
    bodyLabel: "图鉴介绍", bodyPlaceholder: "这条传承包含什么、缺什么、保密分层、与剧情的牵连",
    emptyText: "传承图鉴还是空的。先收主角所在势力的单条传承，再往大宗门的多脉传承补。",
    emptyAction: "收第一条传承", defaultCategory: "剑道传承",
    imageLabel: "传承图（信物/祖地/异象）", genPlaceholder: "描述传承画面，如：祖祠中供奉的古剑与剑诀玉简",
  },
  sect_atlas: {
    categories: SECT_CATEGORIES,
    intro: "只论玄苍界：宗门按坐镇境界与传承条数分级——家族筑基坐镇、功法残缺，小宗门金丹坐镇、单条传承，中型宗门元婴坐镇、数条传承，大宗门化神坐镇、多条完整传承，圣地大教只留传说。",
    addLabel: "收一个势力", searchLabel: "搜索宗门势力", searchPlaceholder: "搜势力名、层级、辖境…",
    categoryLabel: "势力类别", allCategories: "全部势力", holderLabel: "辖境", holderVerb: "辖",
    gradeLabel: "层级 / 坐镇境界", originLabel: "传承条数", chapterLabel: "上属势力",
    titleLabel: "宗门 / 势力名称（中文）", titlePlaceholder: "如：玄衡宗",
    gradePlaceholder: "如：大宗门 · 化神坐镇（只闻其名）", originPlaceholder: "如：多条完整传承（剑/扇/琴/丹/符/阵）",
    holderPlaceholder: "如：辖境数千里，青崖镇在其西南极边缘", chapterPlaceholder: "如：名义上属玄衡宗，听调不听宣",
    bodyLabel: "图鉴介绍", bodyPlaceholder: "与上下层的关系、纳贡名分、传承干涉、与剧情的牵连",
    emptyText: "宗门图鉴还是空的。先收主角所在的家族，再往上宗、大宗门补。",
    emptyAction: "收第一个势力", defaultCategory: "修仙家族",
    imageLabel: "势力图（山门/驻地）", genPlaceholder: "描述势力画面，如：云雾中的宗门山门与石阶",
  },
};

export function AtlasModule({
  bookId, kind, items,
}: {
  bookId: number;
  kind: AtlasKind;
  items: Entity[];
}) {
  const cfg = ATLAS_CONFIG[kind];
  const categories = cfg.categories;
  const toast = useToast();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [catFilter, setCatFilter] = useState("全部");
  const [gradeFilter, setGradeFilter] = useState("全部");
  const [archiveView, setArchiveView] = useState<ArchiveView>("active");
  const [editing, setEditing] = useState<Entity | null | "new">(null);
  const [deleting, setDeleting] = useState<Entity | null>(null);
  const [detail, setDetail] = useState<Entity | null>(null);
  const [genProgress, setGenProgress] = useState("");
  const [viewMode, setViewMode] = useState<"compact" | "large">(() => {
    try {
      return localStorage.getItem("atlas-view-mode") === "large" ? "large" : "compact";
    } catch {
      return "compact";
    }
  });
  function switchViewMode(m: "compact" | "large") {
    setViewMode(m);
    try {
      localStorage.setItem("atlas-view-mode", m);
    } catch {
      /* storage unavailable */
    }
  }

  const del = useMut((id: number) => api.deleteEntity({ id }), {
    success: "图鉴条目已删除",
    onSuccess: () => { setDeleting(null); setDetail(null); },
  });
  const archiveMut = useMut(
    (args: { id: number; archived: boolean }) => api.setArchived(args),
    {
      onSuccess: (_res, args) => {
        toast(args.archived ? "已归档，默认不再显示（切「归档」可找回）" : "已取消归档");
        if (args.archived) setDetail(null);
      },
    },
  );

  const presentCats = useMemo(() => {
    const present = [...new Set(items.map((e) => e.category).filter(Boolean))];
    return [...categories.filter((c) => present.includes(c)), ...present.filter((c) => !categories.includes(c))];
  }, [categories, items]);
  const presentGrades = useMemo(
    () => GRADE_FILTER_KEYWORDS.filter((kw) => items.some((e) => dstr(e, "grade").includes(kw))),
    [items],
  );
  const hasUngraded = items.some((e) => !dstr(e, "grade").trim());
  const archivedCount = items.filter(entityArchived).length;
  const activeCount = items.length - archivedCount;
  const visible = items.filter((e) => {
    if (!archiveViewMatch(archiveView, e)) return false;
    if (catFilter !== "全部" && e.category !== catFilter) return false;
    if (gradeFilter === "__none" && dstr(e, "grade").trim()) return false;
    if (gradeFilter !== "全部" && gradeFilter !== "__none" && !dstr(e, "grade").includes(gradeFilter)) return false;
    if (!search.trim()) return true;
    const hay = [e.title, e.category, e.body, dstr(e, "grade"), dstr(e, "group"), dstr(e, "origin"), dstr(e, "holder")].join(" ");
    return hay.includes(search.trim());
  });
  const groupKey = (e: Entity) => dstr(e, "group").trim() || e.category || "未分类";
  const groupRank = new Map<string, number>();
  for (const e of visible) {
    const k = groupKey(e);
    const cur = groupRank.get(k);
    if (cur === undefined || e.sortOrder < cur) groupRank.set(k, e.sortOrder);
  }
  const sorted = [...visible].sort(
    (a, b) =>
      (groupRank.get(groupKey(a)) ?? 0) - (groupRank.get(groupKey(b)) ?? 0) ||
      groupKey(a).localeCompare(groupKey(b), "zh-CN") ||
      a.sortOrder - b.sortOrder ||
      a.id - b.id,
  );
  const wall = useIncremental(sorted.length, `${search}|${catFilter}|${gradeFilter}|${archiveView}`);
  const shown = sorted.slice(0, wall.count);
  const sections: { key: string; items: Entity[] }[] = [];
  for (const e of shown) {
    const k = groupKey(e);
    const last = sections[sections.length - 1];
    if (last && last.key === k) last.items.push(e);
    else sections.push({ key: k, items: [e] });
  }
  const missingImage = items.filter((e) => !e.imageKey && !defaultPortraitSet(e.title) && !entityArchived(e));
  const pendingRegen = items.filter((e) => dstr(e, "imgStyle") !== "bright2").length;

  async function batchGenerate() {
    if (!missingImage.length) return;
    let done = 0;
    for (const e of missingImage) {
      setGenProgress(`正在生成图鉴图 ${done + 1}/${missingImage.length}：${e.title}`);
      try {
        const res = await api.generateImage({
          prompt: `中国玄幻彩色插画：${e.title}（${e.category}${dstr(e, "grade") ? `，品阶：${dstr(e, "grade")}` : ""}）。${e.body.replace(/\s+/g, "").slice(0, 80)}。色彩鲜亮鲜艳、阳光明亮通透，不要灰暗水墨；外观独一无二。无人物特写、无文字、无水印，竖版构图。`,
          orientation: "portrait",
        });
        try {
          await ensureVariants(res.key, res.url);
        } catch {
          /* variants backfill on next open */
        }
        await api.updateEntity(entityPayload(e, { imageKey: res.key, imageId: res.imageId }));
        done += 1;
      } catch {
        toast(`${e.title} 的图片生成失败，跳过`);
      }
    }
    setGenProgress("");
    toast(`批量补图完成：${done}/${missingImage.length} 张`);
    void qc.invalidateQueries({ queryKey: ["book"] });
    void qc.invalidateQueries({ queryKey: ["books"] });
  }

  async function regenerateAll() {
    let remaining = pendingRegen;
    let guard = 0;
    while (remaining > 0 && guard < 60) {
      guard += 1;
      setGenProgress(`正在重生图片（鲜亮版），还剩 ${remaining} 条…`);
      try {
        const res = await api.regenerateAtlasImages({ bookId, kind, maxImages: 8 });
        remaining = res.remaining;
        void qc.invalidateQueries({ queryKey: ["book"] });
        if (res.generated === 0) break;
      } catch {
        toast("图片重生中断，已生成的保留，稍后再点继续");
        break;
      }
    }
    setGenProgress("");
    if (remaining === 0) toast("本图鉴图片已全部重生为鲜亮版");
    void qc.invalidateQueries({ queryKey: ["book"] });
    void qc.invalidateQueries({ queryKey: ["books"] });
  }

  function renderCard(e: Entity) {
    const img = entityImageSet(e, defaultPortraitSet(e.title));
    const archived = entityArchived(e);
    return (
      <article
        key={e.id}
        className={`relative h-full overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] ${archived ? "opacity-75" : ""}`}
      >
        <button
          type="button"
          aria-label={`查看图鉴 ${e.title}`}
          className="block h-full w-full text-left"
          onClick={() => setDetail(e)}
        >
          <div className="relative aspect-[2/3] w-full bg-[var(--bg-2)]">
            {img ? (
              <SmartImg
                set={img}
                alt={`${e.title}图鉴图`}
                tier="thumb"
                sizes="(min-width: 1024px) 280px, (min-width: 640px) 33vw, 50vw"
                className={`h-full w-full object-cover ${archived ? "opacity-70 saturate-50" : ""}`}
              />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-1 bg-[radial-gradient(circle_at_50%_35%,var(--surface-2),var(--bg-2))]">
                <span aria-hidden className="font-serif-cn text-6xl font-black text-[var(--gold)]">
                  {dstr(e, "glyph") || e.category.slice(0, 1) || "宝"}
                </span>
                <span className="text-xs text-[var(--faint)]">{e.category}</span>
              </div>
            )}
            {archived ? (
              <span className="absolute left-2 top-2 rounded-full bg-black/60 px-2 py-0.5 text-xs font-semibold text-[var(--dim)]">已归档</span>
            ) : null}
          </div>
          <div className="p-3">
            <h3 className="font-serif-cn truncate text-lg font-bold">{e.title}</h3>
            <div className="mt-1 flex flex-wrap gap-1.5">
              <span className={chipCls}>{e.category}</span>
              {dstr(e, "grade") ? <span className={chipCls}>{dstr(e, "grade")}</span> : null}
            </div>
            {dstr(e, "holder") ? (
              <p className="mt-1.5 truncate text-sm text-[var(--dim)]">
                {cfg.holderVerb}：{dstr(e, "holder")}
              </p>
            ) : null}
            {e.body ? <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-[var(--dim)]">{e.body}</p> : null}
          </div>
        </button>
        <button
          type="button"
          aria-label={`${archived ? "取消归档" : "归档"}图鉴 ${e.title}`}
          title={archived ? "取消归档" : "归档（隐藏不删除）"}
          className="absolute right-2 top-2 flex h-9 w-9 items-center justify-center rounded-full bg-black/55 text-[#fff7ee] backdrop-blur-sm transition hover:bg-[var(--gold)] hover:text-black"
          onClick={() => archiveMut.mutate({ id: e.id, archived: !archived })}
        >
          <ArchiveIcon />
        </button>
      </article>
    );
  }

  function renderCompactCard(e: Entity) {
    const img = entityImageSet(e, defaultPortraitSet(e.title));
    const archived = entityArchived(e);
    const iconBtn = "flex h-8 w-8 items-center justify-center rounded-full bg-black/55 text-[#fff7ee] backdrop-blur-sm transition hover:bg-[var(--gold)] hover:text-black";
    return (
      <article
        key={e.id}
        className={`relative flex h-full flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] ${archived ? "opacity-75" : ""}`}
      >
        <div className="relative aspect-[2/3] w-full shrink-0 bg-[var(--bg-2)]">
          <button
            type="button"
            aria-label={`查看图鉴 ${e.title}`}
            className="absolute inset-0 block h-full w-full"
            onClick={() => setDetail(e)}
          >
            {img ? (
              <SmartImg
                set={img}
                alt={`${e.title}图鉴图`}
                tier="thumb"
                sizes="(min-width: 1280px) 220px, (min-width: 640px) 33vw, 50vw"
                className={`h-full w-full object-cover ${archived ? "opacity-70 saturate-50" : ""}`}
              />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-1 bg-[radial-gradient(circle_at_50%_35%,var(--surface-2),var(--bg-2))]">
                <span aria-hidden className="font-serif-cn text-5xl font-black text-[var(--gold)]">
                  {dstr(e, "glyph") || e.category.slice(0, 1) || "宝"}
                </span>
                <span className="text-xs text-[var(--faint)]">{e.category}</span>
              </div>
            )}
          </button>
          <span className="font-serif-cn pointer-events-none absolute left-2 top-2 max-w-[70%] truncate rounded-md bg-black/55 px-2 py-0.5 text-sm font-bold text-white backdrop-blur-sm">
            {e.title}
          </span>
          {archived ? (
            <span className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-2 py-0.5 text-xs font-semibold text-[var(--dim)]">已归档</span>
          ) : null}
          <button
            type="button"
            aria-label={`删除图鉴 ${e.title}`}
            title="删除（会确认）"
            className={`${iconBtn} absolute right-2 top-2`}
            onClick={() => setDeleting(e)}
          >
            <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M19 6l-1 14H6L5 6" /><path d="M10 11v6M14 11v6" />
            </svg>
          </button>
          <button
            type="button"
            aria-label={`${archived ? "取消归档" : "归档"}图鉴 ${e.title}`}
            title={archived ? "取消归档" : "归档（隐藏不删除）"}
            className={`${iconBtn} absolute bottom-2 left-2`}
            onClick={() => archiveMut.mutate({ id: e.id, archived: !archived })}
          >
            <ArchiveIcon size={14} />
          </button>
          <button
            type="button"
            aria-label={`编辑图鉴 ${e.title}`}
            title="编辑"
            className={`${iconBtn} absolute bottom-2 right-2`}
            onClick={() => setEditing(e)}
          >
            <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
            </svg>
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col p-2.5">
          <p className="truncate text-[13px] font-medium text-[var(--gold)]">
            {[dstr(e, "grade"), e.category].filter(Boolean).join(" · ")}
          </p>
          {dstr(e, "holder") ? (
            <p className="truncate text-[13px] text-[var(--dim)]">{cfg.holderVerb}：{dstr(e, "holder")}</p>
          ) : null}
          {e.body ? (
            <p className="mt-0.5 line-clamp-3 text-[13px] leading-snug text-[var(--dim)]">{e.body}</p>
          ) : null}
        </div>
      </article>
    );
  }

  return (
    <div>
      <p className="mb-3 text-sm text-[var(--dim)]">
        {cfg.intro}
        <span className="ml-1 text-[var(--faint)]">
          共 {items.length} 条 · 未归档 {activeCount} · 已归档 {archivedCount} · 同类相邻摊开，点卡片看详情
        </span>
      </p>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <ArchiveToggle view={archiveView} onChange={setArchiveView} activeCount={activeCount} archivedCount={archivedCount} />
        <input
          aria-label={cfg.searchLabel}
          className={`${inputCls} min-w-36 flex-1`}
          placeholder={cfg.searchPlaceholder}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select aria-label={`按${cfg.categoryLabel}筛选`} className={`${inputCls} w-auto`} value={catFilter} onChange={(e) => setCatFilter(e.target.value)}>
          <option value="全部">{cfg.allCategories}</option>
          {presentCats.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select aria-label={`按${cfg.gradeLabel}筛选`} className={`${inputCls} w-auto`} value={gradeFilter} onChange={(e) => setGradeFilter(e.target.value)}>
          <option value="全部">全部{cfg.gradeLabel}</option>
          {presentGrades.map((g) => <option key={g} value={g}>{g}</option>)}
          {hasUngraded ? <option value="__none">未标注{cfg.gradeLabel}</option> : null}
        </select>
        <div className="flex overflow-hidden rounded-lg border border-[var(--border-2)]" role="group" aria-label="图鉴显示方式">
          {([
            ["compact", "紧凑卡片"],
            ["large", "大图摊开"],
          ] as const).map(([m, label]) => (
            <button
              key={m}
              type="button"
              aria-pressed={viewMode === m}
              className={`px-3 py-2 text-sm transition ${viewMode === m ? "bg-[var(--gold-soft)] font-semibold text-[var(--gold)]" : "bg-[var(--surface)] text-[var(--dim)] hover:text-[var(--text)]"}`}
              onClick={() => switchViewMode(m)}
            >
              {label}
            </button>
          ))}
        </div>
        {missingImage.length ? (
          <button type="button" className={btnCls} disabled={genProgress !== ""} onClick={() => void batchGenerate()}>
            {genProgress || `为 ${missingImage.length} 条缺图生成图片`}
          </button>
        ) : pendingRegen > 0 ? (
          <button type="button" className={btnCls} disabled={genProgress !== ""} onClick={() => void regenerateAll()}>
            {genProgress || `重生本图鉴图片 · 鲜亮版（剩 ${pendingRegen} 条）`}
          </button>
        ) : null}
        <button type="button" className={primaryBtnCls} onClick={() => setEditing("new")}>
          ＋ {cfg.addLabel}
        </button>
      </div>

      {sorted.length === 0 ? (
        <Empty
          text={
            items.length === 0
              ? cfg.emptyText
              : archiveView === "archived" && archivedCount === 0
                ? "还没有归档条目。卡片右上角的归档图标可以把暂时用不上的条目收起来，默认不再显示。"
                : archiveView === "active" && activeCount === 0
                  ? "未归档条目是空的，条目都在归档里——切到「归档」或「全部显示」查看。"
                  : "没有符合筛选的条目。"
          }
          action={items.length === 0
            ? <button type="button" className={primaryBtnCls} onClick={() => setEditing("new")}>＋ {cfg.emptyAction}</button>
            : undefined}
        />
      ) : (
        viewMode === "compact" ? (
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {shown.map((e) => renderCompactCard(e))}
          </div>
        ) : (
          <div className="flex flex-col gap-5">
            {sections.map((sec) => (
              <section key={sec.key} aria-label={`分组 ${sec.key}`}>
                <div className="mb-2 flex items-baseline gap-2">
                  <h3 className="font-serif-cn text-base font-bold text-[var(--gold)]">{sec.key}</h3>
                  <span className="text-xs text-[var(--faint)]">{sec.items.length} 条</span>
                  <span aria-hidden className="h-px flex-1 bg-[var(--border)]" />
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                  {sec.items.map((e) => renderCard(e))}
                </div>
              </section>
            ))}
          </div>
        )
      )}

      {wall.hasMore ? (
        <div ref={wall.sentinelRef} className="mt-5 flex justify-center">
          <button type="button" className={btnCls} onClick={wall.showMore}>
            显示更多图鉴（已显示 {wall.count} / {sorted.length} 条）
          </button>
        </div>
      ) : null}

      {detail ? (
        <Modal title={detail.title} wide onClose={() => setDetail(null)}>
          <div className="flex flex-wrap items-start gap-4">
            {entityImageSet(detail, defaultPortraitSet(detail.title)) ? (
              <div className="w-44 shrink-0 sm:w-56">
                <SmartImg
                  set={entityImageSet(detail, defaultPortraitSet(detail.title)) as NonNullable<ReturnType<typeof entityImageSet>>}
                  alt={`${detail.title}图鉴图`}
                  tier="medium"
                  sizes="(min-width: 640px) 224px, 176px"
                  zoomable
                  className="aspect-[3/4] w-full rounded-lg border border-[var(--border)] object-cover"
                />
              </div>
            ) : (
              <div aria-hidden className="font-serif-cn flex aspect-[3/4] w-44 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--bg-2)] text-7xl font-black text-[var(--gold)] sm:w-56">
                {dstr(detail, "glyph") || detail.category.slice(0, 1)}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap gap-1.5">
                <span className={chipCls}>{detail.category}</span>
                {entityArchived(detail) ? <span className={chipCls}>已归档</span> : null}
                {dstr(detail, "group") ? <span className={chipCls}>分组：{dstr(detail, "group")}</span> : null}
                {dstr(detail, "chapter") ? <span className={chipCls}>{dstr(detail, "chapter")}</span> : null}
              </div>
              <dl className="mt-3 grid gap-1.5 text-sm sm:grid-cols-2">
                {([
                  [cfg.gradeLabel, dstr(detail, "grade")],
                  [cfg.originLabel, dstr(detail, "origin")],
                  [cfg.holderLabel, dstr(detail, "holder")],
                  [cfg.chapterLabel, dstr(detail, "chapter")],
                ] as const).filter(([, v]) => v).map(([k, v]) => (
                  <div key={k}><dt className="inline font-semibold text-[var(--gold)]">{k}：</dt><dd className="inline text-[var(--dim)]">{v}</dd></div>
                ))}
              </dl>
              {detail.body ? <p className="mt-3 whitespace-pre-wrap leading-relaxed text-[var(--dim)]">{detail.body}</p> : null}
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" className={btnCls} onClick={() => { setEditing(detail); }}>编辑这条</button>
                <button
                  type="button"
                  className={btnCls}
                  onClick={() => archiveMut.mutate({ id: detail.id, archived: !entityArchived(detail) })}
                >
                  {entityArchived(detail) ? "取消归档" : "归档这条"}
                </button>
                <button type="button" className={btnCls} onClick={() => setDeleting(detail)}>删除</button>
                <button type="button" className={btnCls} onClick={() => setDetail(null)}>关闭</button>
              </div>
            </div>
          </div>
        </Modal>
      ) : null}

      {editing !== null ? (
        <EntityEditor
          heading={editing === "new" ? cfg.addLabel : `编辑图鉴 · ${editing.title}`}
          bookId={bookId}
          kind={kind}
          entity={editing === "new" ? null : editing}
          defaults={{ category: cfg.defaultCategory }}
          fields={[
            { key: "title", label: cfg.titleLabel, required: true, placeholder: cfg.titlePlaceholder },
            { key: "category", label: cfg.categoryLabel, type: "select", options: categories, required: true },
            { key: "data.grade", label: cfg.gradeLabel, placeholder: cfg.gradePlaceholder },
            { key: "data.origin", label: cfg.originLabel, placeholder: cfg.originPlaceholder },
            { key: "data.holder", label: cfg.holderLabel, placeholder: cfg.holderPlaceholder },
            { key: "data.chapter", label: cfg.chapterLabel, placeholder: cfg.chapterPlaceholder },
            { key: "data.group", label: "分组（同类相邻）", placeholder: "留空按类别分组，如：传讯法宝", hint: "同分组的条目在图鉴墙相邻摊开、归在同一小节下；留空则按类别分组。" },
            { key: "data.glyph", label: "图鉴汉字（无图时显示）", placeholder: "一个字，如：塔" },
            { key: "body", label: cfg.bodyLabel, type: "textarea", rows: 5, placeholder: cfg.bodyPlaceholder },
            { key: "tags", label: "标签", placeholder: "用空格分隔" },
          ]}
          image={{
            label: cfg.imageLabel,
            orientation: "portrait",
            genPlaceholder: cfg.genPlaceholder,
            aspect: "aspect-[3/4]",
          }}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {deleting ? (
        <ConfirmModal
          title="删除这条图鉴？"
          body={`「${deleting.title}」会从图鉴里删除，不能恢复。`}
          confirmLabel="确认删除"
          pending={del.isPending}
          onCancel={() => setDeleting(null)}
          onConfirm={() => del.mutate(deleting.id)}
        />
      ) : null}
    </div>
  );
}
