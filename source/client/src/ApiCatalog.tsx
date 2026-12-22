// 页面内 API 目录：数据来自服务端 apiCatalog 接口，与 AI-GUIDE.md 同源维护。
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { btnCls, chipCls, inputCls, primaryBtnCls } from "./ui";

const FIELDS = actionFields<typeof Actions>();

const KIND_LABELS: Record<string, string> = {
  artifact_atlas: "法宝图鉴",
  technique_atlas: "功法图鉴",
  plant_atlas: "植物图鉴",
  talisman_atlas: "符箓图鉴",
  pill_atlas: "丹药图鉴",
  inheritance_atlas: "传承图鉴",
  sect_atlas: "宗门图鉴",
  character: "人物",
};

type SearchKind = "" | keyof typeof KIND_LABELS;
type ArchivedArg = "active" | "archived" | "all";

/**
 * API 目录页（侧边栏最下方）：列出全部 API 及各自控制/能快速查询的内容，
 * 并可直接试查 searchAtlas——只返回名字+简短简介+品阶+分类，不返回图片，
 * 默认只查未归档，省 token。
 */
export function ApiCatalogModule({ bookId }: { bookId: number }) {
  const catalog = useQuery({ queryKey: ["api-catalog"], queryFn: () => api.apiCatalog({}) });
  const [filter, setFilter] = useState("");
  const [keyword, setKeyword] = useState("");
  const [kind, setKind] = useState<SearchKind>("");
  const [grade, setGrade] = useState("");
  const [archived, setArchived] = useState<ArchivedArg>("active");
  const [submitted, setSubmitted] = useState<{ keyword: string; kind: SearchKind; grade: string; archived: ArchivedArg } | null>(null);

  const search = useQuery({
    queryKey: ["atlas-search", bookId, submitted],
    enabled: submitted != null,
    queryFn: () =>
      api.searchAtlas({
        bookId,
        ...(submitted?.kind ? { kind: submitted.kind as never } : {}),
        keyword: submitted?.keyword ?? "",
        grade: submitted?.grade ?? "",
        category: "",
        archived: submitted?.archived ?? "active",
        limit: 50,
      }),
  });

  const apis = catalog.data?.apis ?? [];
  const groups = useMemo(() => {
    const q = filter.trim();
    const visible = apis.filter(
      (a) => !q || [a.name, a.group, a.purpose, a.params].some((s) => s.includes(q)),
    );
    const byGroup = new Map<string, typeof visible>();
    for (const a of visible) {
      const list = byGroup.get(a.group);
      if (list) list.push(a);
      else byGroup.set(a.group, [a]);
    }
    return [...byGroup.entries()];
  }, [apis, filter]);

  return (
    <div>
      <p className="mb-3 text-sm leading-relaxed text-[var(--dim)]">
        这里记录本空间全部 API（底层接口）各自控制什么、能快速查询什么。查图鉴/人物优先用
        <code className="mx-1 rounded bg-[var(--surface-2)] px-1.5 py-0.5 text-[var(--gold)]">searchAtlas</code>
        ：按书/图鉴种类/关键词/品阶/归档状态查，只返回名字+简短简介+品阶+分类，不返回图片内容，
        默认只查未归档——不用翻全量数据，也不吃图片的 token。
      </p>

      <section aria-label="图鉴搜索试查" className="mb-6 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <h3 className="font-serif-cn mb-1 text-lg font-bold">试查 searchAtlas（本书）</h3>
        <p className="mb-3 text-sm text-[var(--dim)]">和 Muse 查图鉴走的是同一个接口，返回的就是下面这些字段。</p>
        <div className="flex flex-wrap items-center gap-2">
          <input
            {...FIELDS.searchAtlas.keyword}
            aria-label="试查关键词"
            className={`${inputCls} min-w-36 flex-1`}
            placeholder="关键词，如：传讯 / 水灵芝 / 沈临渊"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") setSubmitted({ keyword: keyword.trim(), kind, grade: grade.trim(), archived });
            }}
          />
          <select aria-label="试查图鉴种类" className={`${inputCls} w-auto`} value={kind} onChange={(e) => setKind(e.target.value as SearchKind)}>
            <option value="">全部图鉴</option>
            {Object.entries(KIND_LABELS).map(([k, label]) => (
              <option key={k} value={k}>{label}</option>
            ))}
          </select>
          <input
            {...FIELDS.searchAtlas.grade}
            aria-label="试查品阶"
            className={`${inputCls} w-28`}
            placeholder="品阶，如：低阶"
            value={grade}
            onChange={(e) => setGrade(e.target.value)}
          />
          <select aria-label="试查归档状态" className={`${inputCls} w-auto`} value={archived} onChange={(e) => setArchived(e.target.value as ArchivedArg)}>
            <option value="active">未归档（默认）</option>
            <option value="archived">只查归档</option>
            <option value="all">全部</option>
          </select>
          <button
            type="button"
            className={primaryBtnCls}
            onClick={() => setSubmitted({ keyword: keyword.trim(), kind, grade: grade.trim(), archived })}
          >
            查询
          </button>
        </div>
        {submitted ? (
          search.isPending ? (
            <p className="mt-3 text-sm text-[var(--dim)]">查询中…</p>
          ) : search.error ? (
            <p role="alert" className="mt-3 text-sm text-[var(--accent)]">查询失败：{search.error.message}</p>
          ) : (
            <div className="mt-3">
              <p className="mb-2 text-sm text-[var(--dim)]">共 {search.data?.total ?? 0} 条（显示前 {search.data?.items.length ?? 0} 条）</p>
              <ul className="flex flex-col gap-1.5">
                {(search.data?.items ?? []).map((item) => (
                  <li key={item.id} className="rounded-lg border border-[var(--border)] bg-[var(--bg-2)] px-3 py-2 text-sm">
                    <span className="font-serif-cn font-bold">{item.title}</span>
                    <span className="ml-2 inline-flex flex-wrap gap-1.5 align-middle">
                      <span className={chipCls}>{KIND_LABELS[item.kind] ?? item.kind}</span>
                      {item.category ? <span className={chipCls}>{item.category}</span> : null}
                      {item.grade ? <span className={chipCls}>{item.grade}</span> : null}
                      {item.archived ? <span className={chipCls}>已归档</span> : null}
                      <span className={chipCls}>{item.hasImage ? "有图" : "无图"}</span>
                    </span>
                    {item.summary ? <p className="mt-1 line-clamp-2 text-[var(--dim)]">{item.summary}</p> : null}
                  </li>
                ))}
              </ul>
              {(search.data?.total ?? 0) === 0 ? <p className="text-sm text-[var(--dim)]">没查到。归档条目默认不查，切到「只查归档/全部」再试。</p> : null}
            </div>
          )
        ) : null}
      </section>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input
          aria-label="筛选 API 目录"
          className={`${inputCls} min-w-36 flex-1`}
          placeholder="筛选 API：名字、用途、参数…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <span className="text-sm text-[var(--faint)]">共 {apis.length} 个 API</span>
      </div>

      {catalog.isPending ? (
        <p className="text-sm text-[var(--dim)]">正在读取 API 目录…</p>
      ) : catalog.error ? (
        <p role="alert" className="text-sm text-[var(--accent)]">API 目录读取失败：{catalog.error.message}</p>
      ) : groups.length === 0 ? (
        <p className="text-sm text-[var(--dim)]">没有符合筛选的 API。</p>
      ) : (
        groups.map(([group, list]) => (
          <section key={group} aria-label={`API 分组 ${group}`} className="mb-6">
            <h3 className="font-serif-cn mb-2 text-lg font-bold">{group}</h3>
            <div className="grid gap-2 lg:grid-cols-2">
              {list.map((a) => (
                <article key={a.name} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5">
                  <code className="font-mono text-[15px] font-bold text-[var(--gold)]">{a.name}</code>
                  <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">{a.purpose}</p>
                  <dl className="mt-2 grid gap-1 text-[13px] leading-relaxed">
                    <div>
                      <dt className="inline font-semibold text-[var(--faint)]">参数：</dt>
                      <dd className="inline text-[var(--dim)]">{a.params}</dd>
                    </div>
                    <div>
                      <dt className="inline font-semibold text-[var(--faint)]">返回：</dt>
                      <dd className="inline text-[var(--dim)]">{a.returns}</dd>
                    </div>
                  </dl>
                </article>
              ))}
            </div>
          </section>
        ))
      )}
      <p className="text-xs leading-relaxed text-[var(--faint)]">
        说明：归档只是隐藏不删除；searchAtlas 与各图鉴/人物页默认都只显示未归档，要查归档内容显式传 archived=archived（或页面切「归档」）。
        <button type="button" className={`${btnCls} ml-2`} onClick={() => setFilter("")}>显示全部 API</button>
      </p>
    </div>
  );
}
