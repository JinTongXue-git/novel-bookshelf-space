// 人物关系图：二维网格画布自由缩放拖动（借地图画布技术，只换显示层，数据不变）。
import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { api } from "./api";
import {
RELATION_COLORS, RELATION_TYPES, TIERS, dnum, dstr, type Entity,
} from "./lib";
import { Avatar, Empty, Field, Modal, btnCls, chipCls, inputCls, primaryBtnCls, useMut, useToast } from "./ui";
import { defaultPortraitSet } from "./art";
import { entityImageSet, pickUrl } from "./images";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();

/* ================= 人物关系图 =================
   与「人物」页绑定：有多少人物，画布上就有多少个节点（头像只加载压缩小图）。
   位置不靠手动摆：力导向算法按关系自动排布——连上关系的两个人被弹簧拉到
   固定距离、所有人互相弹开防重叠、同势力弱聚拢；连新关系或点「刷新排列」
   后节点会动画弹开到新位置。画布铺满页面，按钮全部浮在画布上。
   2026-12-22 借世界地图的二维画布技术提升显示：网格画布底（随缩放拖动）、
   上下半透明渐变浮层、毛玻璃药丸控件；只借技术，不搬地图功能，节点与关系数据不变。 */

type Pt = { x: number; y: number };

function tierOf(c: Entity): string {
  const t = dstr(c, "tier");
  if (TIERS.includes(t)) return t;
  if (TIERS.includes(c.status)) return c.status;
  return "次要";
}
function factionOf(c: Entity): string {
  return dstr(c, "faction") || c.category || "";
}
function radiusOf(c: Entity): number {
  const t = tierOf(c);
  return t === "主角" ? 27 : t === "重要配角" ? 23 : t === "龙套" ? 16 : 19;
}

/* ---------- deterministic force layout ---------- */

function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface LayoutNode { id: number; r: number; faction: string }
interface LayoutEdge { a: number; b: number; closeness: number }

/**
 * Fruchterman–Reingold style simulation, run synchronously to rest:
 * - every pair repels (nodes弹开, labels don't overlap: collision floor)
 * - each relationship is a spring with a fixed rest length
 *   (亲疏越高 rest 越短, 连上关系就被拉到固定距离)
 * - weak gravity to centre + weak pull to the faction centroid,
 *   so unconnected characters still gather near their own people
 * Deterministic for a given seed, so reopening the page shows the same graph;
 * 「刷新排列」 bumps the seed and re-rolls the arrangement.
 */
function computeLayout(nodes: LayoutNode[], edges: LayoutEdge[], seedKey: string, aspect: number): Map<number, Pt> {
  const out = new Map<number, Pt>();
  const n = nodes.length;
  if (n === 0) return out;
  if (n === 1) {
    out.set(nodes[0]?.id ?? 0, { x: 0, y: 0 });
    return out;
  }
  const rand = mulberry32(hashSeed(seedKey));
  const index = new Map(nodes.map((nd, i) => [nd.id, i]));
  const startRadius = Math.max(170, Math.sqrt(n) * 78);
  const pos: Pt[] = nodes.map((_, i) => {
    const angle = (i / n) * Math.PI * 2 + rand() * 0.6;
    const radius = startRadius * (0.55 + rand() * 0.5);
    return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
  });
  const vel: Pt[] = nodes.map(() => ({ x: 0, y: 0 }));
  const links = edges
    .map((e) => ({ a: index.get(e.a) ?? -1, b: index.get(e.b) ?? -1, rest: 203 - Math.min(5, Math.max(1, e.closeness)) * 17 }))
    .filter((e) => e.a >= 0 && e.b >= 0 && e.a !== e.b);
  const iterations = n > 160 ? 220 : n > 80 ? 300 : 380;
  const alphaDecay = 1 - Math.pow(0.001, 1 / iterations);
  let alpha = 1;

  for (let iter = 0; iter < iterations; iter++) {
    alpha += (0 - alpha) * alphaDecay;

    // faction centroids (weak clustering)
    const cent = new Map<string, { x: number; y: number; n: number }>();
    nodes.forEach((nd, i) => {
      if (!nd.faction) return;
      const p = pos[i] as Pt;
      const c = cent.get(nd.faction) ?? { x: 0, y: 0, n: 0 };
      c.x += p.x; c.y += p.y; c.n += 1;
      cent.set(nd.faction, c);
    });

    for (let i = 0; i < n; i++) {
      const pi = pos[i] as Pt;
      const vi = vel[i] as Pt;
      // weak gravity to centre
      vi.x += -pi.x * 0.0016 * alpha;
      vi.y += -pi.y * 0.0016 * alpha;
      // weak pull toward own faction
      const f = nodes[i]?.faction ?? "";
      const c = f ? cent.get(f) : undefined;
      if (c && c.n > 1) {
        vi.x += (c.x / c.n - pi.x) * 0.0012 * alpha;
        vi.y += (c.y / c.n - pi.y) * 0.0012 * alpha;
      }
      // every pair repels: nodes弹开 instead of stacking
      for (let j = i + 1; j < n; j++) {
        const pj = pos[j] as Pt;
        const vj = vel[j] as Pt;
        let dx = pi.x - pj.x;
        let dy = pi.y - pj.y;
        let dist = Math.hypot(dx, dy);
        if (dist < 0.01) {
          dx = rand() - 0.5; dy = rand() - 0.5;
          dist = Math.hypot(dx, dy) || 0.01;
        }
        const force = (14 * alpha) / Math.max(dist, 30);
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        vi.x += fx; vi.y += fy;
        vj.x -= fx; vj.y -= fy;
      }
    }
    // relationship springs: pulled to a fixed rest length per closeness
    for (const e of links) {
      const pa = pos[e.a] as Pt;
      const pb = pos[e.b] as Pt;
      const va = vel[e.a] as Pt;
      const vb = vel[e.b] as Pt;
      const dx = pa.x - pb.x;
      const dy = pa.y - pb.y;
      const dist = Math.max(0.01, Math.hypot(dx, dy));
      const force = (dist - e.rest) * 0.02 * alpha;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      va.x -= fx; va.y -= fy;
      vb.x += fx; vb.y += fy;
    }
    for (let i = 0; i < n; i++) {
      const v = vel[i] as Pt;
      const p = pos[i] as Pt;
      v.x *= 0.62; v.y *= 0.62;
      const speed = Math.hypot(v.x, v.y);
      if (speed > 28) {
        v.x = (v.x / speed) * 28;
        v.y = (v.y / speed) * 28;
      }
      p.x += v.x;
      p.y += v.y;
    }
    // collision floor: avatar + name label never overlap
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const pi = pos[i] as Pt;
        const pj = pos[j] as Pt;
        const dx = pi.x - pj.x;
        const dy = pi.y - pj.y;
        const dist = Math.max(0.01, Math.hypot(dx, dy));
        const minDist = (nodes[i]?.r ?? 19) + (nodes[j]?.r ?? 19) + 46;
        if (dist < minDist) {
          const push = ((minDist - dist) / 2) * 0.8;
          const ux = dx / dist;
          const uy = dy / dist;
          pi.x += ux * push; pi.y += uy * push;
          pj.x -= ux * push; pj.y -= uy * push;
        }
      }
    }
  }

  // centre on origin, then stretch to the canvas aspect so the graph
  // fills a portrait phone or a wide desktop instead of a square island
  let cx = 0, cy = 0;
  for (const p of pos) { cx += p.x; cy += p.y; }
  cx /= n; cy /= n;
  const stretch = Math.sqrt(Math.min(1.9, Math.max(0.55, aspect)));
  nodes.forEach((nd, i) => {
    const p = pos[i] as Pt;
    out.set(nd.id, { x: (p.x - cx) * stretch, y: (p.y - cy) / stretch });
  });
  return out;
}

function boundsOf(positions: Map<number, Pt>, nodes: LayoutNode[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const nd of nodes) {
    const p = positions.get(nd.id);
    if (!p) continue;
    const pad = nd.r + 34;
    minX = Math.min(minX, p.x - pad); maxX = Math.max(maxX, p.x + pad);
    minY = Math.min(minY, p.y - pad - 8); maxY = Math.max(maxY, p.y + pad + 26);
  }
  if (!Number.isFinite(minX)) return { minX: -300, minY: -300, maxX: 300, maxY: 300 };
  return { minX, minY, maxX, maxY };
}

/* ---------- component ---------- */

const overlayBtn = "rounded-full border border-white/15 bg-[#14161c]/70 px-3.5 py-1.5 text-sm text-[var(--text)] shadow-lg backdrop-blur-md transition hover:bg-[#14161c]/85";
const overlaySelect = "w-auto rounded-full border border-white/15 bg-[#14161c]/70 px-3.5 py-1.5 text-sm text-[var(--text)] shadow-lg backdrop-blur-md";

export function RelationshipGraph({
  bookId, characters, relationships, onEditCharacter,
}: {
  bookId: number;
  characters: Entity[];
  relationships: Entity[];
  onEditCharacter: (c: Entity) => void;
}) {
  const toast = useToast();
  const [selected, setSelected] = useState<number | null>(null);
  const [tierFilter, setTierFilter] = useState("全部");
  const [factionFilter, setFactionFilter] = useState("全部");
  const [typeFilter, setTypeFilter] = useState("全部");
  const [editingRel, setEditingRel] = useState<Entity | null | "new">(null);
  const [showAll, setShowAll] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 });
  const [displayPos, setDisplayPos] = useState<Map<number, Pt>>(new Map());
  const [dragOverride, setDragOverride] = useState<{ key: string; pos: Map<number, Pt> }>({ key: "", pos: new Map() });

  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const displayRef = useRef<Map<number, Pt>>(new Map());
  const pointersRef = useRef(new Map<number, Pt>());
  const dragRef = useRef<{
    mode: "node" | "pan" | "pinch";
    id?: number;
    startClient: Pt;
    origWorld: Pt;
    origView: { scale: number; x: number; y: number };
    moved: boolean;
    pinchDist: number;
    pinchCenter: Pt;
  } | null>(null);

  const delRel = useMut((id: number) => api.deleteEntity({ id }), { success: "关系已删除" });

  const factions = useMemo(
    () => [...new Set(characters.map(factionOf).filter(Boolean))],
    [characters],
  );
  const visible = useMemo(
    () => characters.filter(
      (c) =>
        (tierFilter === "全部" || tierOf(c) === tierFilter) &&
        (factionFilter === "全部" || factionOf(c) === factionFilter),
    ),
    [characters, tierFilter, factionFilter],
  );
  const visibleIds = useMemo(() => new Set(visible.map((c) => c.id)), [visible]);
  const layoutEdges = useMemo<LayoutEdge[]>(
    () => relationships
      .filter((r) => visibleIds.has(dnum(r, "fromId", -1)) && visibleIds.has(dnum(r, "toId", -1)))
      .map((r) => ({ a: dnum(r, "fromId", -1), b: dnum(r, "toId", -1), closeness: dnum(r, "closeness", 3) })),
    [relationships, visibleIds],
  );
  const edges = useMemo(
    () => relationships.filter(
      (r) =>
        visibleIds.has(dnum(r, "fromId", -1)) &&
        visibleIds.has(dnum(r, "toId", -1)) &&
        (typeFilter === "全部" || r.category === typeFilter),
    ),
    [relationships, visibleIds, typeFilter],
  );

  const aspectBucket = size.w > 0 && size.h > 0 ? Math.round((size.w / size.h) * 4) / 4 : 1.4;
  const layoutKey = useMemo(
    () => [
      visible.map((c) => c.id).join(","),
      layoutEdges.map((e) => `${e.a}-${e.b}:${e.closeness}`).join(","),
      nonce,
      aspectBucket,
    ].join("|"),
    [visible, layoutEdges, nonce, aspectBucket],
  );
  const layout = useMemo(() => {
    const nodes: LayoutNode[] = visible.map((c) => ({ id: c.id, r: radiusOf(c), faction: factionOf(c) }));
    return computeLayout(nodes, layoutEdges, layoutKey, aspectBucket);
    // layoutKey captures every input that should re-roll the arrangement
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutKey]);

  /* measure canvas */
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) setSize({ w: rect.width, h: rect.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /* animate nodes弹开 to their computed positions */
  useEffect(() => {
    const from = new Map(displayRef.current);
    // first appearance: start from a tight circle so the弹开 is visible
    for (const c of visible) {
      if (!from.has(c.id)) {
        const i = visible.indexOf(c);
        const angle = (i / Math.max(1, visible.length)) * Math.PI * 2;
        from.set(c.id, { x: Math.cos(angle) * 90, y: Math.sin(angle) * 90 });
      }
    }
    let raf = 0;
    // Use the rAF clock for both ends: performance.now() and the rAF
    // timestamp are not guaranteed to share a base in every webview,
    // and mixing them flings nodes to ±tens of millions of pixels.
    let t0: number | null = null;
    const duration = 680;
    const tick = (now: number) => {
      if (t0 == null) t0 = now;
      const t = Math.min(1, Math.max(0, (now - t0) / duration));
      const ease = 1 - Math.pow(1 - t, 3);
      const next = new Map<number, Pt>();
      for (const [id, target] of layout) {
        const start = from.get(id) ?? target;
        next.set(id, { x: start.x + (target.x - start.x) * ease, y: start.y + (target.y - start.y) * ease });
      }
      displayRef.current = next;
      setDisplayPos(next);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout]);

  const fitView = () => {
    if (size.w === 0 || size.h === 0) return;
    const nodes: LayoutNode[] = visible.map((c) => ({ id: c.id, r: radiusOf(c), faction: factionOf(c) }));
    const b = boundsOf(layout, nodes);
    const bw = Math.max(1, b.maxX - b.minX);
    const bh = Math.max(1, b.maxY - b.minY);
    // leave room for the floating title/buttons (top) and filters (bottom);
    // on phones both wrap to two rows, so reserve more
    const topInset = size.w < 640 ? 104 : 76;
    const bottomInset = size.w < 640 ? 116 : 64;
    const scale = Math.min((size.w - 24) / bw, (size.h - topInset - bottomInset) / bh, 1.15);
    setView({
      scale,
      x: size.w / 2 - ((b.minX + b.maxX) / 2) * scale,
      y: topInset + (size.h - topInset - bottomInset) / 2 - ((b.minY + b.maxY) / 2) * scale,
    });
  };

  /* Fit whenever the arrangement is re-rolled or the canvas size settles
     (the first ResizeObserver measurement can carry a bogus height, and
     mobile dvh changes as browser chrome shows/hides). Manual pan/zoom
     does not change either dependency, so it is never overridden. */
  useEffect(() => {
    if (size.w === 0 || size.h === 0) return;
    fitView();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutKey, size.w, size.h]);

  const posOf = (id: number): Pt => {
    if (dragOverride.key === layoutKey) {
      const o = dragOverride.pos.get(id);
      if (o) return o;
    }
    return displayPos.get(id) ?? layout.get(id) ?? { x: 0, y: 0 };
  };

  const neighbors = useMemo(() => {
    if (selected == null) return null;
    const set = new Set<number>([selected]);
    for (const r of relationships) {
      const a = dnum(r, "fromId", -1);
      const b = dnum(r, "toId", -1);
      if (a === selected) set.add(b);
      if (b === selected) set.add(a);
    }
    return set;
  }, [selected, relationships]);

  const selectedChar = characters.find((c) => c.id === selected) ?? null;
  const selectedRels = selected == null
    ? []
    : relationships.filter((r) => dnum(r, "fromId", -1) === selected || dnum(r, "toId", -1) === selected);
  const nameOf = (id: number) => characters.find((c) => c.id === id)?.title ?? "?";

  /* ---------- pointer interaction: drag node / pan / pinch / wheel ---------- */
  const toLocal = (clientX: number, clientY: number): Pt => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  function zoomAt(local: Pt, factor: number) {
    setView((v) => {
      const scale = Math.min(3, Math.max(0.12, v.scale * factor));
      const world = { x: (local.x - v.x) / v.scale, y: (local.y - v.y) / v.scale };
      return { scale, x: local.x - world.x * scale, y: local.y - world.y * scale };
    });
  }

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      zoomAt({ x: e.clientX - rect.left, y: e.clientY - rect.top }, e.deltaY < 0 ? 1.1 : 0.91);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.w]);

  function onNodeDown(e: RPointerEvent, c: Entity) {
    e.stopPropagation();
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    svgRef.current?.setPointerCapture?.(e.pointerId);
    dragRef.current = {
      mode: "node", id: c.id,
      startClient: { x: e.clientX, y: e.clientY },
      origWorld: posOf(c.id),
      origView: view, moved: false, pinchDist: 0, pinchCenter: { x: 0, y: 0 },
    };
  }
  function onBgDown(e: RPointerEvent) {
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    svgRef.current?.setPointerCapture?.(e.pointerId);
    if (pointersRef.current.size === 2) {
      const pts = [...pointersRef.current.values()];
      const a = pts[0] as Pt;
      const b = pts[1] as Pt;
      dragRef.current = {
        mode: "pinch", startClient: { x: e.clientX, y: e.clientY },
        origWorld: { x: 0, y: 0 }, origView: view, moved: true,
        pinchDist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        pinchCenter: toLocal((a.x + b.x) / 2, (a.y + b.y) / 2),
      };
      return;
    }
    dragRef.current = {
      mode: "pan", startClient: { x: e.clientX, y: e.clientY },
      origWorld: { x: 0, y: 0 }, origView: view, moved: false, pinchDist: 0, pinchCenter: { x: 0, y: 0 },
    };
  }
  function onMove(e: RPointerEvent) {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const d = dragRef.current;
    if (!d) return;
    if (pointersRef.current.size === 2 && d.mode !== "pinch") {
      // second finger landed mid-drag: switch to pinch
      const pts = [...pointersRef.current.values()];
      const a = pts[0] as Pt;
      const b = pts[1] as Pt;
      dragRef.current = {
        mode: "pinch", startClient: { x: e.clientX, y: e.clientY },
        origWorld: { x: 0, y: 0 }, origView: view, moved: true,
        pinchDist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        pinchCenter: toLocal((a.x + b.x) / 2, (a.y + b.y) / 2),
      };
      return;
    }
    if (d.mode === "pinch") {
      const pts = [...pointersRef.current.values()];
      if (pts.length < 2) return;
      const a = pts[0] as Pt;
      const b = pts[1] as Pt;
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const center = toLocal((a.x + b.x) / 2, (a.y + b.y) / 2);
      const scale = Math.min(3, Math.max(0.12, d.origView.scale * (dist / d.pinchDist)));
      const world = {
        x: (d.pinchCenter.x - d.origView.x) / d.origView.scale,
        y: (d.pinchCenter.y - d.origView.y) / d.origView.scale,
      };
      setView({ scale, x: center.x - world.x * scale, y: center.y - world.y * scale });
      return;
    }
    const dx = e.clientX - d.startClient.x;
    const dy = e.clientY - d.startClient.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) d.moved = true;
    if (d.mode === "pan") {
      setView({ ...d.origView, x: d.origView.x + dx, y: d.origView.y + dy });
    } else if (d.mode === "node" && d.id != null) {
      const id = d.id;
      const next = {
        x: d.origWorld.x + dx / view.scale,
        y: d.origWorld.y + dy / view.scale,
      };
      setDragOverride((prev) => {
        const pos = new Map(prev.key === layoutKey ? prev.pos : []);
        pos.set(id, next);
        return { key: layoutKey, pos };
      });
    }
  }
  function onUp(e: RPointerEvent) {
    pointersRef.current.delete(e.pointerId);
    const d = dragRef.current;
    if (pointersRef.current.size > 0) return;
    dragRef.current = null;
    if (!d) return;
    if (d.mode === "node" && d.id != null && !d.moved) {
      setSelected(selected === d.id ? null : d.id);
    } else if (d.mode === "pan" && !d.moved) {
      setSelected(null);
    }
  }

  if (characters.length === 0) {
    return <Empty text="还没有人物。先去「人物」模块建几个人物，关系图会自动把他们摆上画布。" />;
  }

  /* parallel edges between the same pair get bent apart */
  const pairCounts = new Map<string, number>();
  for (const r of edges) {
    const key = [dnum(r, "fromId", -1), dnum(r, "toId", -1)].sort((x, y) => x - y).join("-");
    pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
  }
  const pairSeen = new Map<string, number>();

  return (
    <div
      ref={wrapRef}
      className="relative -mx-3 -mt-4 h-[calc(100dvh-9.75rem)] min-h-[430px] overflow-hidden bg-[var(--bg)] sm:-mx-5 md:-mb-12 md:-mt-6 md:h-[100dvh]"
    >
      <svg
        ref={svgRef}
        className="block h-full w-full touch-none select-none"
        role="img"
        aria-label={`人物关系图画布，共 ${visible.length} 个人物、${edges.length} 条关系`}
        onPointerDown={onBgDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        <defs>
          <pattern id="relgrid-minor" width="32" height="32" patternUnits="userSpaceOnUse"
            patternTransform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
            <path d="M 32 0 H 0 V 32" fill="none" stroke="rgba(201,163,92,0.10)" strokeWidth={1 / Math.max(view.scale, 0.2)} />
          </pattern>
          <pattern id="relgrid-major" width="160" height="160" patternUnits="userSpaceOnUse"
            patternTransform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
            <path d="M 160 0 H 0 V 160" fill="none" stroke="rgba(201,163,92,0.20)" strokeWidth={1 / Math.max(view.scale, 0.2)} />
          </pattern>
          {visible.map((c) => (
            <clipPath key={c.id} id={`relclip-${c.id}`}>
              <circle cx={0} cy={0} r={radiusOf(c)} />
            </clipPath>
          ))}
        </defs>
        <rect x={0} y={0} width={size.w} height={size.h} fill="var(--bg-2)" />
        <rect x={0} y={0} width={size.w} height={size.h} fill="url(#relgrid-minor)" />
        <rect x={0} y={0} width={size.w} height={size.h} fill="url(#relgrid-major)" />
        <g transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
          {edges.map((r) => {
            const fromId = dnum(r, "fromId", -1);
            const toId = dnum(r, "toId", -1);
            const a = posOf(fromId);
            const b = posOf(toId);
            const key = [fromId, toId].sort((x, y) => x - y).join("-");
            const idx = pairSeen.get(key) ?? 0;
            pairSeen.set(key, idx + 1);
            const count = pairCounts.get(key) ?? 1;
            const bend = (idx - (count - 1) / 2) * 44;
            const mx = (a.x + b.x) / 2;
            const my = (a.y + b.y) / 2;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const len = Math.hypot(dx, dy) || 1;
            const cxp = mx + (-dy / len) * bend;
            const cyp = my + (dx / len) * bend;
            const labelX = (a.x + 2 * cxp + b.x) / 4;
            const labelY = (a.y + 2 * cyp + b.y) / 4;
            const involved = selected != null && (fromId === selected || toId === selected);
            const dim = neighbors != null && !involved;
            const closeness = Math.min(5, Math.max(1, dnum(r, "closeness", 3)));
            const color = RELATION_COLORS[r.category] ?? "#a39c8d";
            const showLabel = edges.length <= 36 || involved;
            return (
              <g key={r.id} opacity={dim ? 0.1 : involved ? 1 : 0.82}>
                <path
                  d={`M ${a.x} ${a.y} Q ${cxp} ${cyp} ${b.x} ${b.y}`}
                  fill="none"
                  stroke={color}
                  strokeWidth={(involved ? 1.6 : 1) + closeness * 0.55}
                  strokeLinecap="round"
                />
                {showLabel ? (
                  <text
                    x={labelX}
                    y={labelY - 5}
                    textAnchor="middle"
                    fontSize="12.5"
                    fill={color}
                    style={{ paintOrder: "stroke", stroke: "var(--bg-2)", strokeWidth: 4 }}
                  >
                    {r.title || r.category}
                  </text>
                ) : null}
              </g>
            );
          })}
          {visible.map((c) => {
            const p = posOf(c.id);
            const dim = neighbors != null && !neighbors.has(c.id);
            const r = radiusOf(c);
            const dead = c.status === "已死亡";
            const thumb = pickUrl(entityImageSet(c, defaultPortraitSet(c.title)), "thumb");
            return (
              <g
                key={c.id}
                transform={`translate(${p.x} ${p.y})`}
                opacity={dim ? 0.22 : dead && selected !== c.id ? 0.78 : 1}
                className="cursor-grab active:cursor-grabbing"
                role="button"
                tabIndex={0}
                aria-label={`${c.title}，${tierOf(c)}${factionOf(c) ? `，${factionOf(c)}` : ""}，点开看他的关系`}
                onPointerDown={(e) => onNodeDown(e, c)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setSelected(selected === c.id ? null : c.id);
                  }
                }}
              >
                <circle
                  cx={0} cy={0} r={r + 2.5}
                  fill="var(--surface)"
                  stroke={selected === c.id ? "var(--accent)" : "var(--gold)"}
                  strokeWidth={selected === c.id ? 3 : 1.6}
                />
                {thumb ? (
                  <image
                    href={thumb}
                    x={-r} y={-r} width={r * 2} height={r * 2}
                    preserveAspectRatio="xMidYMid slice"
                    clipPath={`url(#relclip-${c.id})`}
                    style={dead ? { filter: "grayscale(65%)" } : undefined}
                  />
                ) : (
                  <text x={0} y={r * 0.38} textAnchor="middle" fontSize={r * 0.95} fill="var(--gold)" className="font-serif-cn" fontWeight="bold">
                    {c.title.slice(0, 1)}
                  </text>
                )}
                <text
                  x={0} y={r + 17} textAnchor="middle" fontSize="13.5" fontWeight="600" fill="var(--text)"
                  style={{ paintOrder: "stroke", stroke: "var(--bg-2)", strokeWidth: 4 }}
                >
                  {c.title}
                </text>
                {factionOf(c) ? (
                  <text
                    x={0} y={r + 32} textAnchor="middle" fontSize="11" fill="var(--dim)"
                    style={{ paintOrder: "stroke", stroke: "var(--bg-2)", strokeWidth: 4 }}
                  >
                    {factionOf(c)}
                  </text>
                ) : null}
              </g>
            );
          })}
        </g>
      </svg>

      {/* ---- floating controls, bound to the canvas corners ---- */}
      <div className="pointer-events-none absolute inset-0">
        <div aria-hidden className="absolute inset-x-0 top-0 h-24 bg-[linear-gradient(180deg,rgba(10,11,15,0.72),transparent)]" />
        <div aria-hidden className="absolute inset-x-0 bottom-0 h-24 bg-[linear-gradient(0deg,rgba(10,11,15,0.72),transparent)]" />
        <div className="absolute left-3 top-3 max-w-[calc(100%-1.5rem)] sm:max-w-[55%]">
          <h2 className="font-serif-cn text-xl font-bold [text-shadow:0_1px_8px_var(--bg)]">
            关系图
            <span className="ml-2 text-sm font-normal text-[var(--dim)]">
              {visible.length} 人 · {edges.length} 条关系
            </span>
          </h2>
          <p className="mt-0.5 hidden text-xs leading-relaxed text-[var(--faint)] sm:block">
            与「人物」页绑定，有多少人就有多少个节点；连上关系后自动弹开排布，可拖动微调、滚轮或双指缩放，点一个人高亮他的全部关系。
          </p>
        </div>

        <div className="pointer-events-auto absolute left-3 right-3 top-12 flex flex-wrap gap-1.5 sm:left-auto sm:top-3 sm:justify-end">
          <button type="button" className={`${primaryBtnCls} shadow-lg`} onClick={() => setEditingRel("new")}>＋ 连一条关系</button>
          <button
            type="button"
            aria-label="刷新排列，按关系自动重新布局"
            className={overlayBtn}
            onClick={() => {
              setNonce((n) => n + 1);
              toast("已按关系重新排列");
            }}
          >
            ↻ 刷新排列
          </button>
          <button
            type="button"
            aria-pressed={showAll}
            className={`${overlayBtn} ${showAll ? "border-[var(--gold)] text-[var(--gold)]" : ""}`}
            onClick={() => setShowAll((s) => !s)}
          >
            全部关系（{relationships.length}）
          </button>
        </div>

        <div className="pointer-events-auto absolute bottom-3 left-3 flex max-w-[calc(100%-7.5rem)] flex-wrap gap-1.5">
          <select aria-label="按分层筛选" className={overlaySelect} value={tierFilter} onChange={(e) => setTierFilter(e.target.value)}>
            <option value="全部">全部分层</option>
            {TIERS.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          <select aria-label="按势力筛选" className={overlaySelect} value={factionFilter} onChange={(e) => setFactionFilter(e.target.value)}>
            <option value="全部">全部势力</option>
            {factions.map((f) => <option key={f} value={f}>{f}</option>)}
          </select>
          <select aria-label="按关系类型筛选" className={overlaySelect} value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
            <option value="全部">全部关系</option>
            {RELATION_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>

        <div className="pointer-events-auto absolute bottom-3 right-3 flex gap-1.5">
          <button type="button" aria-label="缩小关系图" className={overlayBtn} onClick={() => zoomAt({ x: size.w / 2, y: size.h / 2 }, 0.82)}>－</button>
          <button type="button" aria-label="适应画布，显示全部人物" className={overlayBtn} onClick={() => fitView()}>适应</button>
          <button type="button" aria-label="放大关系图" className={overlayBtn} onClick={() => zoomAt({ x: size.w / 2, y: size.h / 2 }, 1.22)}>＋</button>
        </div>

        {selectedChar ? (
          <div className="fade-in pointer-events-auto absolute bottom-28 left-3 sm:bottom-16 max-h-[52%] w-[calc(100%-1.5rem)] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface)]/95 p-4 shadow-2xl backdrop-blur sm:w-96">
            <div className="flex flex-wrap items-center gap-3">
              <Avatar name={selectedChar.title} url={pickUrl(entityImageSet(selectedChar, defaultPortraitSet(selectedChar.title)), "thumb")} size={46} />
              <div className="min-w-0 flex-1">
                <h3 className="font-serif-cn text-lg font-bold">{selectedChar.title}</h3>
                <p className="text-sm text-[var(--dim)]">
                  {tierOf(selectedChar)}
                  {factionOf(selectedChar) ? ` · ${factionOf(selectedChar)}` : ""}
                  {selectedChar.status && !TIERS.includes(selectedChar.status) ? ` · ${selectedChar.status}` : ""}
                  {dstr(selectedChar, "identity") ? ` · ${dstr(selectedChar, "identity")}` : ""}
                  {dstr(selectedChar, "location") ? ` · 现在在 ${dstr(selectedChar, "location")}` : ""}
                </p>
              </div>
              <button type="button" aria-label="关闭人物详情" className={btnCls} onClick={() => setSelected(null)}>×</button>
            </div>
            {selectedRels.length ? (
              <ul className="mt-3 flex flex-col gap-1.5">
                {selectedRels.map((r) => {
                  const other = dnum(r, "fromId", -1) === selected ? dnum(r, "toId", -1) : dnum(r, "fromId", -1);
                  return (
                    <li key={r.id} className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: RELATION_COLORS[r.category] ?? "#a39c8d" }} />
                      <span>与 <b>{nameOf(other)}</b>：{r.title || r.category}（亲疏 {dnum(r, "closeness", 3)}/5）</span>
                      {r.body ? <span className="text-[var(--dim)]">{r.body}</span> : null}
                      <button type="button" className="text-[var(--gold)] underline" onClick={() => setEditingRel(r)}>改</button>
                      <button type="button" className="text-[var(--accent)] underline" onClick={() => delRel.mutate(r.id)}>删</button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-[var(--dim)]">他还没有任何关系记录，点右上角「连一条关系」给他连上，连上后会自动弹开排布。</p>
            )}
            <div className="mt-3 flex gap-2">
              <button type="button" className={btnCls} onClick={() => onEditCharacter(selectedChar)}>编辑人物</button>
              <button type="button" className={btnCls} onClick={() => setSelected(null)}>取消高亮</button>
            </div>
          </div>
        ) : null}

        {showAll ? (
          <div className="fade-in pointer-events-auto absolute right-3 top-28 sm:top-16 max-h-[calc(100%-8.5rem)] w-[calc(100%-1.5rem)] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface)]/95 p-4 shadow-2xl backdrop-blur sm:w-96">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="font-serif-cn font-bold">全部关系（{relationships.length}）</h3>
              <button type="button" aria-label="关闭全部关系" className={btnCls} onClick={() => setShowAll(false)}>×</button>
            </div>
            <div className="mb-3 flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--dim)]">
              {RELATION_TYPES.map((t) => (
                <span key={t} className="inline-flex items-center gap-1">
                  <span className="inline-block h-2 w-2 rounded-full" style={{ background: RELATION_COLORS[t] ?? "#a39c8d" }} />
                  {t}
                </span>
              ))}
            </div>
            {relationships.length === 0 ? (
              <p className="text-sm text-[var(--dim)]">还没有关系记录。点「连一条关系」，连上后画布会自动重新排布。</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {relationships.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm">
                    <b>{nameOf(dnum(r, "fromId", -1))}</b>
                    <span className={chipCls}>{r.title || r.category}</span>
                    <b>{nameOf(dnum(r, "toId", -1))}</b>
                    <span className="text-[var(--faint)]">亲疏 {dnum(r, "closeness", 3)}/5</span>
                    <span className="ml-auto flex gap-2">
                      <button type="button" className="text-[var(--gold)] underline" onClick={() => setEditingRel(r)}>改</button>
                      <button type="button" className="text-[var(--accent)] underline" onClick={() => delRel.mutate(r.id)}>删</button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </div>

      {editingRel !== null ? (
        <RelationshipEditor
          bookId={bookId}
          characters={characters}
          rel={editingRel === "new" ? null : editingRel}
          onClose={() => setEditingRel(null)}
        />
      ) : null}
    </div>
  );
}

function RelationshipEditor({
  bookId, characters, rel, onClose,
}: {
  bookId: number;
  characters: Entity[];
  rel: Entity | null;
  onClose: () => void;
}) {
  const [fromId, setFromId] = useState(rel ? dnum(rel, "fromId", 0) : characters[0]?.id ?? 0);
  const [toId, setToId] = useState(rel ? dnum(rel, "toId", 0) : characters[1]?.id ?? characters[0]?.id ?? 0);
  const [type, setType] = useState(rel?.category ?? "同门/同伴");
  const [label, setLabel] = useState(rel?.title ?? "");
  const [closeness, setCloseness] = useState(rel ? dnum(rel, "closeness", 3) : 3);
  const [note, setNote] = useState(rel?.body ?? "");
  const [error, setError] = useState("");

  const save = useMut(
    async () => {
      const payload = {
        bookId, kind: "relationship",
        title: label.trim() || type, category: type, status: "", body: note, tags: "",
        sortOrder: 0, data: { fromId, toId, closeness }, imageKey: null,
      };
      if (rel) return await api.updateEntity({ id: rel.id, ...payload });
      return await api.createEntity(payload);
    },
    { success: rel ? "关系已保存，画布已重新排布" : "关系已连上，画布已重新排布", onSuccess: onClose },
  );

  const charSelect = (labelText: string, value: number, set: (n: number) => void) => (
    <Field label={labelText}>
      <select aria-label={labelText} className={inputCls} value={value} onChange={(e) => set(Number(e.target.value))}>
        {characters.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
      </select>
    </Field>
  );

  return (
    <Modal title={rel ? "编辑关系" : "连一条关系"} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-3">
          {charSelect("人物 A", fromId, setFromId)}
          {charSelect("人物 B", toId, setToId)}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="关系类型">
            <select aria-label="关系类型" className={inputCls} value={type} onChange={(e) => setType(e.target.value)}>
              {RELATION_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </Field>
          <Field label="线上标注（可细化）">
            <input {...FIELDS.createEntity.title} aria-label="关系标注" className={inputCls} placeholder="如：名义师徒，实为父子" value={label} onChange={(e) => setLabel(e.target.value)} />
          </Field>
        </div>
        <Field label={`亲疏程度：${closeness} / 5`} hint="数字越大线越粗、两个人被拉得越近；保存后画布自动重新排布，不用手动摆。">
          <input aria-label="亲疏程度" type="range" min={1} max={5} step={1} value={closeness} onChange={(e) => setCloseness(Number(e.target.value))} className="w-full accent-[var(--accent)]" />
        </Field>
        <Field label="关系备注 / 变化记录">
          <textarea {...FIELDS.createEntity.body} aria-label="关系备注" className={inputCls} rows={3} placeholder="这段关系怎么来的、之后会怎么变" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {error ? <p role="alert" className="text-sm text-[var(--accent)]">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <button type="button" className={btnCls} onClick={onClose}>取消</button>
          <button
            type="button"
            className={primaryBtnCls}
            disabled={save.isPending}
            onClick={() => {
              if (!fromId || !toId) { setError("先选两个人"); return; }
              if (fromId === toId) { setError("不能和自己连关系，选两个不同的人"); return; }
              setError("");
              save.mutate(undefined as never);
            }}
          >
            {save.isPending ? "保存中…" : "保存关系"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
