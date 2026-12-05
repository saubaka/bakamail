import type { Directive } from "vue";
import { classText, isPartUnit } from "../cardParts.ts";
import { ENTER_EASING, enterFrames, holdScroll, hostNeedsHold, scrollHostFor } from "../enterMotion.ts";
import { createPageGate } from "./pageGate.ts";

// 后台右侧页面的入场。每个元素的动画沿用主题原有的参数（卡片 900ms 上浮 20px 带模糊、区块 720ms、
// 标题文字按钮字段 560ms 上浮 8px、表格行 420ms），这里只决定「什么时候开始」和「按什么顺序」：
// 1. 新页面等它挂载时发出的读取回来（最多 PAGE_READY_CAP_MS）再显示，期间旧页面留在原处；
// 2. 整页按阅读顺序走一遍：并排的卡片是一排，右边的晚 70ms（统计卡 120ms）；每张卡片底板比它第一行内容早 110ms，
//    里面的标题、文字、输入框、小容器按行从上到下、同一行从左到右依次浮现，小容器里的内容在它之后；
//    下一排的底板在上一排最后一行开始时出来；吸底的条最后出来；
// 3. 首屏以下的内容滚到时才浮现；卡片、小容器和表格行离开屏幕后再滚回来，会重新浮现；
// 4. 之后插进来的内容：所在卡片还在入场就跟着一起入场，已经入场完的轻轻浮现（替换占位时只做透明度），
//    每个元素只入场一次；
// 5. 内容变化推开别的卡片时平滑移动。
export const CARD_SELECTOR = ".admin-panel, .managed-page-card, .baka-overview-stat, .invite-reveal-card, .stat-card";
export const STAT_SELECTOR = ".baka-overview-stat";
const TABLE_WRAP_SELECTOR = ".table-scroll, .admin-users-table-scroll";
const PLACEHOLDER_SELECTOR = ".admin-skeleton, .admin-skeleton-inline";
const SKIP_SELECTOR = "[data-enter='skip'], dialog, .admin-rail, .sr-only, .capsule-feedback-source, [hidden]";
const LATE_SKIP_SELECTOR = "[data-enter='skip'], [data-enter-late='skip'], dialog, .admin-rail, .capsule-feedback-source";

export const CARD_STEP_MS = 70;
export const STAT_STEP_MS = 120;
export const PARTS_START_MS = 110;
export const BOX_PARTS_START_MS = 90;
export const LAYER_STEP_MS = 70;
export const TABLE_ROW_STEP_MS = 45;
export const LAYER_FAST_AFTER = 8;
export const LAYER_FAST_STEP_MS = 35;
export const SAME_ROW_STEP_MS = 25;
export const ROW_AFTER_WIDE_MS = 45;
export const NEXT_BAND_LEAD_MS = 40;
export const AFTER_LEAVE_MS = 90;
export const CROSSFADE_MS = 280;
export const REVEAL_STEP_MS = 50;
export const SHIFT_MS = 420;

export type UnitKind = "card" | "box" | "part" | "row";
export type Unit<T = HTMLElement> = { element: T; kind: UnitKind; owner: Unit<T> | null };
export type Spec = { duration: number; distance: number; blur: boolean; scale: boolean; opacityOnly: boolean; icon: boolean };

// 主题原有的四种入场：卡片、区块、零件（标题、文字、按钮、字段、列表项）、表格行
export function specFor(kind: UnitKind, topLevel: boolean, tag = "", icon = false): Spec {
  if (kind === "row" || tag === "TR") return { duration: 420, distance: 0, blur: false, scale: false, opacityOnly: true, icon: false };
  if (kind === "card") return { duration: 900, distance: 20, blur: true, scale: true, opacityOnly: false, icon: false };
  if (kind === "box" || topLevel) return { duration: 720, distance: 12, blur: false, scale: true, opacityOnly: false, icon: false };
  return { duration: 560, distance: icon ? 6 : 8, blur: false, scale: false, opacityOnly: false, icon };
}

export function framesFor(spec: Spec): Keyframe[] {
  if (spec.opacityOnly) return [{ opacity: 0 }, { opacity: 1 }];
  if (spec.icon) return [{ opacity: 0, transform: "translate3d(0, 6px, 0) scale(.72)" }, { opacity: 1, transform: "none" }];
  if (spec.blur || spec.scale) return enterFrames({ distance: spec.distance, blur: spec.blur, scale: spec.scale });
  return [{ opacity: 0, transform: `translate3d(0, ${spec.distance}px, 0)` }, { opacity: 1, transform: "none" }];
}

export type SweepItem = { top: number; bottom: number; left: number; row?: boolean };

// 一张卡片（或一块）里按阅读顺序排开始时间：
// - 分行：元素的垂直中心落在某一行第一个元素的上下范围内就算同一行（标题旁边的按钮、徽章和标题同一行）；
// - 同一行从左到右相隔 25ms；每行比上一行晚 70ms（表格行 45ms），全页第 8 行以后 35ms；
// - 一行很宽时，等它最后一个出来后再走下一行，下一行不会比上一行的右边先出来。
export function sweepOffsets(items: SweepItem[], fastAfter = LAYER_FAST_AFTER): { offsets: number[]; rows: number; last: number } {
  const order = items.map((item, index) => ({ item, index })).sort((a, b) => a.item.top - b.item.top || a.item.left - b.item.left);
  const rows: { top: number; bottom: number; entries: typeof order }[] = [];
  for (const entry of order) {
    const center = (entry.item.top + entry.item.bottom) / 2;
    const row = rows.slice(-2).find((candidate) => center >= candidate.top && center <= candidate.bottom);
    if (row) row.entries.push(entry);
    else rows.push({ top: entry.item.top, bottom: Math.max(entry.item.bottom, entry.item.top + 1), entries: [entry] });
  }
  const offsets = new Array<number>(items.length).fill(0);
  let rowStart = 0;
  let last = 0;
  rows.forEach((row, r) => {
    if (r > 0) {
      const previous = rows[r - 1]!;
      const width = (previous.entries.length - 1) * SAME_ROW_STEP_MS;
      const fast = r > fastAfter;
      const step = fast ? LAYER_FAST_STEP_MS : row.entries.every((entry) => entry.item.row) ? TABLE_ROW_STEP_MS : LAYER_STEP_MS;
      rowStart += Math.max(step, width + (fast ? LAYER_FAST_STEP_MS : ROW_AFTER_WIDE_MS));
    }
    row.entries.sort((a, b) => a.item.left - b.item.left).forEach((entry, col) => {
      offsets[entry.index] = rowStart + col * SAME_ROW_STEP_MS;
      last = Math.max(last, offsets[entry.index]!);
    });
  });
  return { offsets, rows: rows.length, last };
}

export type BandItem = { top: number; bottom: number; left: number; stat?: boolean };

// 最外层的卡片分成横排：上下有重叠的算同一排。同一排从左到右，右边的晚 70ms（统计卡 120ms），
// 之后各自往下走；下一排的底板在上一排最后一行开始时出来，内容再晚 110ms，
// 所以整页从上到下是一条连续的扫描线，不会出现一排空底板、内容还在后面慢慢填。
export function bandsOf(items: BandItem[]): { band: number; lag: number }[] {
  const order = items.map((item, index) => ({ item, index })).sort((a, b) => a.item.top - b.item.top || a.item.left - b.item.left);
  const out = new Array<{ band: number; lag: number }>(items.length);
  let band = -1;
  let bandBottom = Number.NEGATIVE_INFINITY;
  let members: typeof order = [];
  const close = (): void => {
    members.sort((a, b) => a.item.left - b.item.left).forEach((entry, i) => {
      out[entry.index] = { band, lag: i * (entry.item.stat ? STAT_STEP_MS : CARD_STEP_MS) };
    });
  };
  for (const entry of order) {
    if (band < 0 || entry.item.top >= bandBottom - 8) {
      if (band >= 0) close();
      band += 1;
      members = [];
      bandBottom = entry.item.bottom;
    } else {
      bandBottom = Math.max(bandBottom, entry.item.bottom);
    }
    members.push(entry);
  }
  if (members.length) close();
  return out;
}

export type UnitNode = {
  tagName: string;
  className?: unknown;
  children: ArrayLike<UnitNode>;
  childNodes: ArrayLike<{ nodeType: number; textContent: string | null }>;
  hidden?: boolean;
  matches(selector: string): boolean;
};

const LIST_TAGS = new Set(["UL", "OL", "DL"]);

// 把一棵子树拆成入场单位：卡片、卡片里有底色或边框的小容器（box）、零件、表格行；占位整体算一个零件
// descend：最外层卡片要不要往里拆（首屏以下的卡片先不拆，滚到时再拆，省掉读样式）
export function collectUnits<T extends UnitNode>(roots: T[], rendered: (node: T) => "yes" | "no" | "contents" = () => "yes", boxed: (node: T) => boolean = () => false, descend: (node: T) => boolean = () => true): Unit<T>[] {
  const units: Unit<T>[] = [];
  const visit = (node: T, owner: Unit<T> | null): void => {
    if (node.hidden || node.matches(SKIP_SELECTOR)) return;
    const state = rendered(node);
    if (state === "no") return;
    if (state === "contents") { visitChildren(node, owner); return; }
    const tag = node.tagName.toUpperCase();
    if (node.matches(CARD_SELECTOR)) {
      const card: Unit<T> = { element: node, kind: "card", owner };
      units.push(card);
      if (owner !== null || descend(node)) visitChildren(node, card);
      return;
    }
    if (node.matches(PLACEHOLDER_SELECTOR)) { units.push({ element: node, kind: "part", owner }); return; }
    if (tag === "TR") { units.push({ element: node, kind: "row", owner }); return; }
    if (tag === "TABLE" || tag === "THEAD" || tag === "TBODY" || tag === "TFOOT" || node.matches(TABLE_WRAP_SELECTOR)) { visitChildren(node, owner); return; }
    if (LIST_TAGS.has(tag) && node.children.length > 1) { visitChildren(node, owner); return; }
    if (tag === "LI" || (tag === "DIV" && node.matches("dl > div"))) { units.push({ element: node, kind: "part", owner }); return; }
    if (isPartUnit(node)) { units.push({ element: node, kind: "part", owner }); return; }
    if (boxed(node)) {
      const box: Unit<T> = { element: node, kind: "box", owner };
      units.push(box);
      visitChildren(node, box);
      return;
    }
    visitChildren(node, owner);
  };
  const visitChildren = (node: T, owner: Unit<T> | null): void => {
    for (let i = 0; i < node.children.length; i += 1) visit(node.children[i] as T, owner);
  };
  for (const root of roots) visit(root, null);
  return units;
}

function reducedMotion(): boolean {
  const root = document.documentElement;
  return root.dataset.motion === "reduce" || root.dataset.performance === "low"
    || window.matchMedia("(prefers-reduced-motion: reduce)").matches || !("animate" in Element.prototype);
}

function renderedState(element: HTMLElement): "yes" | "no" | "contents" {
  if (element.getClientRects().length > 0) return "yes";
  return getComputedStyle(element).display === "contents" ? "contents" : "no";
}

const transparent = (color: string): boolean => color === "transparent" || /rgba\([^)]*,\s*0\)$/.test(color);
function hasVisualBox(element: HTMLElement): boolean {
  const style = getComputedStyle(element);
  if (!transparent(style.backgroundColor) || style.boxShadow !== "none" || (style.backdropFilter && style.backdropFilter !== "none")) return true;
  return ["top", "right", "bottom", "left"].some((side) => parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0
    && style.getPropertyValue(`border-${side}-style`) !== "none");
}
const collect = (roots: HTMLElement[], onScreenOnly = false): Unit[] => collectUnits<HTMLElement>(roots, renderedState, hasVisualBox,
  onScreenOnly ? (node) => node.getBoundingClientRect().top < window.innerHeight : () => true) as Unit[];

const ICON_CLASS = /(^|[\s_-])(icon|logo|avatar)([\s_-]|$)/;
function specOf(unit: Unit): Spec {
  return specFor(unit.kind, unit.owner === null, unit.element.tagName, unit.kind === "part" && ICON_CLASS.test(classText(unit.element)));
}

function play(element: HTMLElement, spec: Spec, delay: number, host: HTMLElement | null = null): Animation {
  const animation = element.animate(framesFor(spec), { duration: spec.duration, delay, easing: ENTER_EASING, fill: "backwards" });
  // 表格、日志这类能内部滚动的容器：入场的位移不让它冒出滚动条
  if (host) holdScroll(host, animation);
  return animation;
}

// 读布局阶段：一次找好每个元素要压住的滚动容器
function scrollHosts(units: Unit[]): Map<Unit, HTMLElement> {
  const memo = new Map<Element, HTMLElement | null>();
  const fits = new Map<HTMLElement, boolean>();
  const out = new Map<Unit, HTMLElement>();
  for (const unit of units) {
    const host = scrollHostFor(unit.element, memo);
    if (!host) continue;
    if (!fits.has(host)) fits.set(host, hostNeedsHold(host));
    if (fits.get(host)) out.set(unit, host);
  }
  return out;
}

// 卡片、小容器、表格行离开屏幕再回来时会重新浮现；其余零件只在第一次滚到时浮现
const repeats = (unit: Unit): boolean => unit.kind === "box" || unit.kind === "row" || (unit.kind === "card" && unit.owner === null);

type Info = { unit: Unit; childBase: number; childUntil: number };

type Controller = { dispose(): void };

export function attachEntrance(root: HTMLElement): Controller {
  let disposed = false;
  let mutationObserver: MutationObserver | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let revealObserver: IntersectionObserver | null = null;
  const info = new WeakMap<HTMLElement, Info>();
  const holds = new Map<HTMLElement, { hold: Animation; spec: Spec; repeat: boolean }>();
  const watched = new Map<HTMLElement, { spec: Spec; repeat: boolean }>();
  const unopened = new Set<HTMLElement>();
  const positions = new Map<HTMLElement, number>();
  const observed = new WeakSet<HTMLElement>();
  let trackedWidth = 0;
  root.dataset.entrance = "wait";

  // ---- 滚动时浮现：从下面进来的往上浮，从上面回来的往下落，一起进来的相隔 50ms ----
  const hide = (element: HTMLElement, spec: Spec, repeat: boolean): void => {
    if (holds.has(element)) return;
    holds.set(element, { hold: element.animate([{ opacity: 0 }, { opacity: 0 }], { duration: 1, fill: "forwards" }), spec, repeat });
  };
  const reveal = (entries: IntersectionObserverEntry[]): void => {
    if (disposed) return;
    const coming = entries.filter((entry) => entry.isIntersecting && holds.has(entry.target as HTMLElement))
      .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
    coming.forEach((entry, index) => {
      const element = entry.target as HTMLElement;
      const held = holds.get(element)!;
      holds.delete(element);
      if (unopened.delete(element) && !reducedMotion()) {
        // 第一次滚到的卡片：和首屏一样，底板先出来，里面的标题、文字、输入框、小容器按行依次浮现
        held.hold.cancel();
        show(collect([element]), Math.min(index, 6) * REVEAL_STEP_MS);
        return;
      }
      const spec = held.spec;
      const [from, to] = framesFor(spec) as [Keyframe, Keyframe];
      const fromAbove = entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0) + 1;
      const offset = Math.max(spec.distance, 8) * (fromAbove ? -1 : 1);
      const start = spec.opacityOnly ? from : { ...from, transform: `translate3d(0, ${offset}px, 0)${spec.scale ? " scale(.98)" : ""}` };
      if (spec.blur || spec.scale) start.filter = "blur(4px)";
      if (spec.blur || spec.scale) to.filter = "blur(0px)";
      element.animate([start, to], { duration: Math.min(spec.duration, 720), delay: Math.min(index, 6) * REVEAL_STEP_MS, easing: ENTER_EASING, fill: "backwards" });
      held.hold.cancel();
      if (!held.repeat) { revealObserver?.unobserve(element); watched.delete(element); }
    });
    for (const entry of entries) {
      if (entry.isIntersecting) continue;
      const element = entry.target as HTMLElement;
      const item = watched.get(element);
      if (item?.repeat && !element.contains(document.activeElement)) hide(element, item.spec, true);
    }
  };
  const watch = (element: HTMLElement, spec: Spec, repeat: boolean, hidden: boolean): void => {
    if (typeof IntersectionObserver === "undefined" || watched.has(element)) return;
    revealObserver ??= new IntersectionObserver(reveal, { rootMargin: "0px 0px -4% 0px" });
    if (hidden) hide(element, spec, repeat);
    watched.set(element, { spec, repeat });
    revealObserver.observe(element);
  };

  // ---- 第一次显示：整页按阅读顺序走一遍，卡片底板只比它自己的第一行内容早 110ms ----
  const show = (units: Unit[], base: number): void => {
    const bottom = window.innerHeight;
    const boxes = new Map<Unit, DOMRect>();
    for (const unit of units) boxes.set(unit, unit.element.getBoundingClientRect());
    const hosts = scrollHosts(units);
    const inView = (unit: Unit): boolean => { const box = boxes.get(unit)!; return box.top < bottom && box.bottom > 0; };
    const visible = units.filter(inView);
    const shown = new Set(visible);
    // 屏幕外：自己滚到时浮现；所在的卡片或小容器也在屏幕外时跟着它一起出来（放到最后统一写）
    const offscreen = units.filter((unit) => !shown.has(unit) && (unit.owner === null || shown.has(unit.owner)));
    const hasKids = new Set(units.map((unit) => unit.owner).filter((owner): owner is Unit => owner !== null));
    const children = new Map<Unit, Unit[]>();
    for (const unit of visible) if (unit.owner && shown.has(unit.owner)) {
      const list = children.get(unit.owner) ?? [];
      list.push(unit);
      children.set(unit.owner, list);
    }
    const descendants = (unit: Unit): Unit[] => (children.get(unit) ?? []).flatMap((child) => [child, ...descendants(child)]);
    // 吸底、固定的条（比如 SEO 的保存栏）不参与从上到下的扫描，等页面内容走完再浮上来
    const floating = new Set(visible.filter((unit) => unit.owner === null && /^(sticky|fixed)$/.test(getComputedStyle(unit.element).position)));
    const tops = visible.filter((unit) => unit.owner === null && !floating.has(unit));
    const bands = bandsOf(tops.map((unit) => { const box = boxes.get(unit)!; return { top: box.top, bottom: Math.min(box.bottom, bottom), left: box.left, stat: unit.element.matches(STAT_SELECTOR) }; }));
    const times = new Map<Unit, number>();
    let bandStart = 0;
    let rowsSoFar = 0;
    const bandCount = Math.max(0, ...bands.map((entry) => entry.band + 1));
    const lanes: { units: Unit[]; lags: number[] }[] = [];
    for (let band = 0; band < bandCount; band += 1) {
      const lane = { units: [] as Unit[], lags: [] as number[] };
      tops.forEach((top, i) => { if (bands[i]!.band === band) { lane.units.push(top); lane.lags.push(bands[i]!.lag); } });
      lanes.push(lane);
    }
    if (floating.size) lanes.push({ units: [...floating], lags: [...floating].map(() => 0) });
    for (const lane of lanes) {
      let bandEnd = bandStart;
      let bandRows = 0;
      lane.units.forEach((top, i) => {
        const start = bandStart + lane.lags[i]!;
        times.set(top, start);
        const inner = descendants(top);
        const leaves = inner.filter((unit) => !children.has(unit));
        if (!leaves.length) { bandEnd = Math.max(bandEnd, start); return; }
        const first = start + (top.kind === "card" ? PARTS_START_MS : BOX_PARTS_START_MS);
        const sweep = sweepOffsets(leaves.map((unit) => { const box = boxes.get(unit)!; return { top: box.top, bottom: box.bottom, left: box.left, row: unit.kind === "row" }; }), Math.max(0, LAYER_FAST_AFTER - rowsSoFar));
        leaves.forEach((unit, j) => times.set(unit, first + sweep.offsets[j]!));
        bandRows = Math.max(bandRows, sweep.rows);
        bandEnd = Math.max(bandEnd, first + sweep.last);
        // 卡片里的小容器：比它里面最早的内容早 90ms，从最里层往外算
        const boxesInside = inner.filter((unit) => children.has(unit));
        const depth = (unit: Unit): number => (unit.owner ? depth(unit.owner) + 1 : 0);
        boxesInside.sort((a, b) => depth(b) - depth(a));
        for (const box of boxesInside) {
          const earliest = Math.min(...(children.get(box) ?? []).map((child) => times.get(child) ?? first));
          times.set(box, Math.max(start + 20, earliest - BOX_PARTS_START_MS));
        }
      });
      rowsSoFar += bandRows;
      bandStart = Math.max(bandStart + CARD_STEP_MS, bandEnd - NEXT_BAND_LEAD_MS);
    }
    const now = performance.now();
    for (const unit of offscreen) {
      if (unit.kind === "card" && unit.owner === null && !hasKids.has(unit)) unopened.add(unit.element);
      watch(unit.element, specOf(unit), repeats(unit), true);
    }
    for (const unit of visible) {
      const start = base + (times.get(unit) ?? 0);
      const spec = specOf(unit);
      play(unit.element, spec, start, hosts.get(unit) ?? null);
      if (unit.kind === "card" || unit.kind === "box") {
        const kids = descendants(unit);
        const last = kids.length ? base + Math.max(...kids.map((child) => times.get(child) ?? 0)) : start + PARTS_START_MS;
        info.set(unit.element, { unit, childBase: now + start + (unit.kind === "card" ? PARTS_START_MS : BOX_PARTS_START_MS), childUntil: now + last + 560 });
      }
      if (repeats(unit)) watch(unit.element, spec, true, false);
    }
  };

  // ---- 之后插进来的内容 ----
  const ownerOf = (element: HTMLElement): Info | null => {
    for (let node = element.parentElement; node && node !== root; node = node.parentElement) {
      const found = info.get(node);
      if (found) return found;
    }
    return null;
  };
  const hiddenAncestor = (element: HTMLElement): boolean => {
    for (let node = element.parentElement; node && node !== root; node = node.parentElement) if (holds.has(node)) return true;
    return false;
  };
  const onMutations = (records: MutationRecord[]): void => {
    if (disposed) return;
    const added: HTMLElement[] = [];
    let replacedPlaceholder = false;
    for (const record of records) {
      for (const node of record.removedNodes) {
        if (node instanceof HTMLElement && (node.matches(PLACEHOLDER_SELECTOR) || node.querySelector(PLACEHOLDER_SELECTOR))) replacedPlaceholder = true;
      }
      for (const node of record.addedNodes) {
        if (!(node instanceof HTMLElement) || !node.isConnected || node.closest(LATE_SKIP_SELECTOR)) continue;
        added.push(node);
      }
    }
    const roots = added.filter((element) => !added.some((other) => other !== element && other.contains(element)));
    if (!roots.length || reducedMotion()) return;
    const now = performance.now();
    const bottom = window.innerHeight;
    const entries = roots.map((element) => ({ element, owner: ownerOf(element), units: [] as Unit[], box: null as DOMRect | null }));
    for (const entry of entries) {
      if (hiddenAncestor(entry.element)) continue; // 所在的块还藏着，等它浮现时一起出来
      entry.units = collect([entry.element]);
      entry.box = entry.element.getBoundingClientRect();
    }
    for (const { element, owner, units, box } of entries) {
      if (!units.length || !box) continue;
      const outer = units.filter((unit) => unit.owner === null || !units.includes(unit.owner));
      const withOwner = (unit: Unit): Unit => ({ ...unit, owner: unit.owner ?? owner?.unit ?? null });
      if (box.top >= bottom || box.bottom <= 0) {
        for (const unit of outer) watch(unit.element, specOf(withOwner(unit)), repeats(withOwner(unit)), true);
        continue;
      }
      const rects = outer.map((unit) => { const r = unit.element.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, row: unit.kind === "row" }; });
      const offsets = sweepOffsets(rects).offsets;
      const hosts = scrollHosts(outer);
      if (owner && now < owner.childUntil) {
        // 所在的卡片还在入场：跟着它的节奏一起出来
        const wait = Math.max(0, owner.childBase - now);
        outer.forEach((unit, i) => play(unit.element, specOf(withOwner(unit)), wait + offsets[i]!, hosts.get(unit) ?? null));
      } else if (replacedPlaceholder) {
        // 数据换掉占位：原位只做透明度过渡，不再入场一次
        element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: CROSSFADE_MS, easing: ENTER_EASING, fill: "backwards" });
      } else {
        outer.forEach((unit, i) => play(unit.element, specOf(withOwner(unit)), Math.min(offsets[i]!, 280), hosts.get(unit) ?? null));
      }
      for (const unit of outer) if (repeats(withOwner(unit))) watch(unit.element, specOf(withOwner(unit)), true, false);
    }
  };

  // ---- 被推开时平滑移动 ----
  const tracked = (): HTMLElement[] => {
    const set = new Set<HTMLElement>();
    for (const card of root.querySelectorAll<HTMLElement>(CARD_SELECTOR)) {
      if (card.parentElement?.closest(CARD_SELECTOR)) continue;
      set.add(card);
      for (const sibling of card.parentElement?.children ?? []) set.add(sibling as HTMLElement);
      for (const child of card.children) set.add(child as HTMLElement);
    }
    return [...set].filter((element) => element.isConnected && element.offsetParent !== null && !element.matches(SKIP_SELECTOR)
      && !/^(sticky|fixed|absolute)$/.test(getComputedStyle(element).position));
  };
  const observeCards = (elements: Iterable<HTMLElement>): void => {
    if (!resizeObserver) return;
    for (const element of elements) {
      if (observed.has(element) || !element.matches(CARD_SELECTOR)) continue;
      observed.add(element);
      resizeObserver.observe(element);
    }
  };
  const docTop = (element: HTMLElement): number => {
    let top = 0;
    for (let node: HTMLElement | null = element; node; node = node.offsetParent as HTMLElement | null) top += node.offsetTop;
    return top;
  };
  const snapshot = (elements: HTMLElement[]): Map<HTMLElement, number> => new Map(elements.map((element) => [element, docTop(element)]));
  const shift = (): void => {
    if (disposed) return;
    const elements = tracked();
    const next = snapshot(elements);
    const widthChanged = Math.abs(root.clientWidth - trackedWidth) > 24;
    trackedWidth = root.clientWidth;
    if (!widthChanged && !reducedMotion()) {
      const moves: [HTMLElement, number][] = [];
      for (const element of elements) {
        const before = positions.get(element);
        if (before === undefined || holds.has(element)) continue;
        let ancestorDelta = 0;
        for (let node = element.parentElement; node && node !== root; node = node.parentElement) {
          if (next.has(node)) { ancestorDelta = positions.has(node) ? positions.get(node)! - next.get(node)! : 0; break; }
        }
        const delta = before - next.get(element)! - ancestorDelta;
        if (Math.abs(delta) < 2) continue;
        const box = element.getBoundingClientRect();
        const seen = (top: number, bottom: number): boolean => bottom > 0 && top < window.innerHeight;
        if (seen(box.top, box.bottom) || seen(box.top + delta, box.bottom + delta)) moves.push([element, delta]);
      }
      for (const [element, delta] of moves) element.animate([{ transform: `translate3d(0, ${delta}px, 0)` }, { transform: "none" }], { duration: SHIFT_MS, easing: ENTER_EASING, composite: "add" });
    }
    positions.clear();
    for (const [element, top] of next) positions.set(element, top);
    observeCards(elements);
  };

  const release = (): void => {
    if (disposed) return;
    // 先把位置、样式都读完，再一次性开始播放，播放过程中不再读布局
    delete root.dataset.entrance;
    trackedWidth = root.clientWidth;
    for (const [element, top] of snapshot(tracked())) positions.set(element, top);
    const units = reducedMotion() ? [] : collect([root], true);
    const base = document.querySelector(".admin-route-panel[data-leaving]") ? AFTER_LEAVE_MS : 0;
    if (units.length) show(units, base);
    if (typeof MutationObserver !== "undefined") {
      mutationObserver = new MutationObserver(onMutations);
      mutationObserver.observe(root, { childList: true, subtree: true });
    }
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => shift());
      resizeObserver.observe(root);
      observeCards(positions.keys());
    }
    root.dispatchEvent(new CustomEvent("admin-entrance", { bubbles: true }));
  };

  const gate = createPageGate(() => release());
  return {
    dispose(): void {
      if (disposed) return;
      disposed = true;
      gate.dispose();
      mutationObserver?.disconnect();
      resizeObserver?.disconnect();
      revealObserver?.disconnect();
      for (const { hold } of holds.values()) hold.cancel();
      holds.clear();
      watched.clear();
      unopened.clear();
      positions.clear();
    },
  };
}

// 页面是否已经显示（入场闸门已放行）；图表等自带动画的组件据此决定何时开始画
export function entranceReleased(element: Element): boolean {
  return !element.closest("[data-entrance='wait']");
}

export function whenEntranceReleased(element: Element, callback: () => void): () => void {
  const panel = element.closest<HTMLElement>("[data-entrance='wait']");
  if (!panel) { callback(); return () => {}; }
  const listener = (): void => callback();
  panel.addEventListener("admin-entrance", listener, { once: true });
  return () => panel.removeEventListener("admin-entrance", listener);
}

const controllers = new WeakMap<HTMLElement, Controller>();
export function freezeEntrance(element: Element): void {
  controllers.get(element as HTMLElement)?.dispose();
}

export const adminEntranceDirective: Directive<HTMLElement> = {
  // 在子组件 onMounted 发出读取之前就开始收集，所以用 created 而不是 mounted
  created(element) { controllers.set(element, attachEntrance(element)); },
  unmounted(element) { controllers.get(element)?.dispose(); controllers.delete(element); },
};
