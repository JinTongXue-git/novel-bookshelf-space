// 条目通用编辑器（人物/图鉴/素材/灵感等表单 + 配图选择/生成）。
import { useState } from "react";
import { api } from "./api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import type { Entity } from "./lib";
import { dnum, dstr } from "./lib";
import { Field, ImagePicker, Modal, btnCls, inputCls, primaryBtnCls, useMut, type ImageValue } from "./ui";

const FIELDS = actionFields<typeof Actions>();


function fieldAttrs(key: string) {
  switch (key) {
    case "title": return FIELDS.createEntity.title;
    case "category": return FIELDS.createEntity.category;
    case "status": return FIELDS.createEntity.status;
    case "body": return FIELDS.createEntity.body;
    case "tags": return FIELDS.createEntity.tags;
    case "sortOrder": return FIELDS.createEntity.sortOrder;
    default: return {};
  }
}

export interface FieldSpec {
  /** title | category | status | body | tags | data.<key> */
  key: string;
  label: string;
  type?: "text" | "textarea" | "select" | "combo" | "number" | "date";
  options?: string[];
  placeholder?: string;
  rows?: number;
  required?: boolean;
  hint?: string;
}

export interface EntityDraft {
  title: string;
  category: string;
  status: string;
  body: string;
  tags: string;
  sortOrder: number;
  data: Record<string, unknown>;
  imageKey: string | null;
  imageId: string | null;
}

export function draftFrom(e: Entity | null, defaults?: Partial<EntityDraft>): EntityDraft {
  return {
    title: e?.title ?? defaults?.title ?? "",
    category: e?.category ?? defaults?.category ?? "",
    status: e?.status ?? defaults?.status ?? "",
    body: e?.body ?? defaults?.body ?? "",
    tags: e?.tags ?? defaults?.tags ?? "",
    sortOrder: e?.sortOrder ?? defaults?.sortOrder ?? 0,
    data: { ...(defaults?.data ?? {}), ...(e?.data ?? {}) },
    imageKey: e?.imageKey ?? defaults?.imageKey ?? null,
    imageId: e?.imageId ?? defaults?.imageId ?? null,
  };
}

function getField(d: EntityDraft, key: string): string {
  if (key.startsWith("data.")) {
    const v = d.data[key.slice(5)];
    return v == null ? "" : String(v);
  }
  const v = d[key as keyof EntityDraft];
  return v == null ? "" : String(v);
}

function setField(d: EntityDraft, key: string, value: string, type?: string): EntityDraft {
  if (key.startsWith("data.")) {
    const k = key.slice(5);
    const parsed = type === "number" ? (value === "" ? "" : Number(value)) : value;
    return { ...d, data: { ...d.data, [k]: parsed } };
  }
  if (key === "sortOrder") return { ...d, sortOrder: Number(value) || 0 };
  return { ...d, [key]: value };
}

/**
 * Config-driven editor for every module row. `transform` lets a module adjust
 * the draft right before saving (e.g. auto-count chapter words).
 */
export function EntityEditor({
  heading, bookId, kind, entity, defaults, fields, image, onClose, transform, extra,
}: {
  heading: string;
  bookId: number | null;
  kind: string;
  entity: Entity | null;
  defaults?: Partial<EntityDraft>;
  fields: FieldSpec[];
  image?: { label: string; orientation?: "square" | "landscape" | "portrait"; genPlaceholder: string; aspect?: string };
  onClose: () => void;
  transform?: (d: EntityDraft) => EntityDraft;
  extra?: React.ReactNode;
}) {
  const [draft, setDraft] = useState<EntityDraft>(() => draftFrom(entity, defaults));
  const [img, setImg] = useState<ImageValue>({ key: entity?.imageKey ?? null, url: entity?.imageMediumUrl ?? entity?.imageUrl ?? null, imageId: entity?.imageId ?? null });
  const [error, setError] = useState("");

  const save = useMut(
    async (d: EntityDraft) => {
      const payload = { ...d, bookId, kind, imageKey: img.key, imageId: img.imageId ?? null };
      if (entity) return await api.updateEntity({ id: entity.id, ...payload });
      return await api.createEntity(payload);
    },
    { success: entity ? "已保存" : "已添加", onSuccess: onClose },
  );

  function submit() {
    const missing = fields.find((f) => f.required && !getField(draft, f.key).trim());
    if (missing) {
      setError(`「${missing.label}」还没填`);
      return;
    }
    setError("");
    save.mutate(transform ? transform(draft) : draft);
  }

  const history = entity && Array.isArray(entity.data.history) ? entity.data.history : [];

  return (
    <Modal title={heading} onClose={onClose} wide={fields.some((f) => (f.rows ?? 0) >= 8)}>
      <div className="flex flex-col gap-4">
        {image ? (
          <ImagePicker
            label={image.label}
            value={img}
            onChange={setImg}
            orientation={image.orientation}
            genPlaceholder={image.genPlaceholder}
            aspect={image.aspect}
            bookId={bookId}
            category={kind.endsWith("_atlas") ? "atlas" : kind === "material" || kind === "inspiration" ? "material" : kind === "character" ? "character" : "other"}
            purpose={kind}
          />
        ) : null}
        {fields.map((f) => {
          const value = getField(draft, f.key);
          const onChange = (v: string) => setDraft((d) => setField(d, f.key, v, f.type));
          return (
            <Field key={f.key} label={f.label} hint={f.hint}>
              {f.type === "textarea" ? (
                <textarea {...fieldAttrs(f.key)} aria-label={f.label} className={inputCls} rows={f.rows ?? 4} placeholder={f.placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
              ) : f.type === "select" ? (
                <select {...fieldAttrs(f.key)} aria-label={f.label} className={inputCls} value={value} onChange={(e) => onChange(e.target.value)}>
                  <option value="">（未选）</option>
                  {(f.options ?? []).map((o) => (
                    <option key={o} value={o}>{o}</option>
                  ))}
                  {value && !(f.options ?? []).includes(value) ? <option value={value}>{value}</option> : null}
                </select>
              ) : f.type === "combo" ? (
                <>
                  <input
                    {...fieldAttrs(f.key)}
                    aria-label={f.label}
                    className={inputCls}
                    type="text"
                    list={`combo-${f.key}`}
                    placeholder={f.placeholder ?? "选已有分类，或直接输入新分类名"}
                    value={value}
                    onChange={(e) => onChange(e.target.value)}
                  />
                  <datalist id={`combo-${f.key}`}>
                    {(f.options ?? []).map((o) => (
                      <option key={o} value={o} />
                    ))}
                  </datalist>
                </>
              ) : (
                <input
                  {...fieldAttrs(f.key)}
                  aria-label={f.label}
                  className={inputCls}
                  type={f.type === "number" ? "number" : f.type === "date" ? "date" : "text"}
                  placeholder={f.placeholder}
                  value={value}
                  onChange={(e) => onChange(e.target.value)}
                />
              )}
            </Field>
          );
        })}
        {extra}
        {history.length ? (
          <details className="rounded-lg border border-[var(--border)] bg-[var(--bg-2)] px-3 py-2">
            <summary className="cursor-pointer text-sm text-[var(--dim)]">锁定后的修改记录（{history.length} 次）</summary>
            <div className="mt-2 flex flex-col gap-3">
              {history.map((h, i) => {
                const rec = h as { at?: string; title?: string; body?: string };
                return (
                  <div key={i} className="text-sm">
                    <div className="text-[var(--faint)]">{rec.at ? new Date(rec.at).toLocaleString("zh-CN") : ""} · 改动前版本</div>
                    <div className="font-medium">{rec.title}</div>
                    <div className="whitespace-pre-wrap text-[var(--dim)]">{rec.body}</div>
                  </div>
                );
              })}
            </div>
          </details>
        ) : null}
        {error ? <p role="alert" className="text-sm text-[var(--accent)]">{error}</p> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={btnCls} onClick={onClose}>取消</button>
          <button type="button" className={primaryBtnCls} disabled={save.isPending} onClick={submit}>
            {save.isPending ? "保存中…" : entity ? "保存修改" : "添加"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export { dnum, dstr };
