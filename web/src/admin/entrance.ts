import type { Directive } from "vue";
import { classText, isPartUnit } from "../cardParts.ts";
import { ENTER_EASING, enterFrames, withScrollHold } from "../enterMotion.ts";
import { createPageGate, type PageGate } from "./pageGate.ts";

// 后台右侧页面的入场：
// 1. 新页面先隐藏，等挂载时发出的读取回来（最多 PAGE_READY_CAP_MS）再显示，数据和容器一起出现；
// 2. 显示时按位置排时间：越靠上越早、同一行从左到右，卡片底板和里面的文字、表格行一起由上往下展开；
// 3. 首屏以下的卡片滚到时才入场，不在屏幕外播完；
// 4. 之后再插入的内容（数据晚到、筛选、新提示）一律短淡入，不靠选择器名单；
// 5. 卡片因内容变化被推开或收回时，用位移过渡代替跳动。
export const CARD_SELECTOR = ".admin-panel, .managed-page-card, .baka-overview-stat, .invite-reveal-card, .stat-card";
const TABLE_WRAP_SELECTOR = ".table-scroll, .admin-users-table-scroll";
const SKIP_SELECTOR = "[data-enter='skip'], dialog, .admin-rail, .sr-only, .capsule-feedback-source, [hidden]";
const LATE_SKIP_SELECTOR = "[data-enter='skip'], [data-enter-late='skip'], dialog, .admin-rail, .capsule-feedback-source";

export const WAVE_SPAN_MS = 220;
export const WAVE_ROW_MS = 50;
export const LATE_SPAN_MS = 140;
export const LATE_ROW_MS = 30;
export const CARD_MS = 440;
export const PART_MS = 360;
export const ROW_MS = 320;
export const LATE_CARD_MS = 380;
export const LATE_PART_MS = 300;
export const SHIFT_MS = 380;
export const MAX_ANIMATED = 160;

export type UnitKind = "card" | "box" | "part" | "row";
export type Unit<T = HTMLElement> = { element: T; kind: UnitKind; owner: Unit<T> | null };
export type Box = { top: number; left: number };
export type Frame = { top: number; height: number; left: number; width: number };

// 按位置算延迟：纵向占视口的比例乘 span，横向占容器的比例乘 row；里面的元素不会早于外面的卡片
export function waveDelay(box: Box, frame: Frame, span = WAVE_SPAN_MS, row = WAVE_ROW_MS): number {
  const y = Math.min(1, Math.max(0, (box.top - frame.top) / Math.max(1, frame.height)));
  const x = Math.min(1, Math.max(0, (box.left - frame.left) / Math.max(1, frame.width)));
  return Math.round(y * span + x * row);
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

// 把一棵子树拆成入场单位：卡片（底板）、卡片里的零件（标题、段落、字段、按钮…）、表格行与列表项；
// 不是零件、但自己有底色或边框的容器（保存条、分组框等）算一个小底板，和里面的内容一起入场，不会先露出空框
export function collectUnits<T extends UnitNode>(roots: T[], rendered: (node: T) => "yes" | "no" | "contents" = () => "yes", boxed: (node: T) => boolean = () => false): Unit<T>[] {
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
      visitChildren(node, card);
      return;
    }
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

export function outermost<T>(unit: Unit<T>): Unit<T> {
  let current = unit;
  while (current.owner) current = current.owner;
  return current;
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
  return ["Top", "Right", "Bottom", "Left"].some((side) => parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0
    && style.getPropertyValue(`border-${side.toLowerCase()}-style`) !== "none");
}
const collect = (roots: HTMLElement[]): Unit[] => collectUnits<HTMLElement>(roots, renderedState, hasVisualBox) as Unit[];

function framesFor(unit: Unit, late: boolean): Keyframe[] {
  if (unit.kind === "row") return [{ opacity: 0 }, { opacity: 1 }];
  if (unit.kind === "card") return enterFrames({ distance: late ? 10 : 14, blur: !late, scale: true });
  const scaled = /(^|[\s_-])(icon|logo|avatar)([\s_-]|$)/.test(classText(unit.element));
  return [scaled ? { opacity: 0, transform: "translate3d(0, 5px, 0) scale(.8)" } : { opacity: 0, transform: "translate3d(0, 6px, 0)" }, { opacity: 1, transform: "none" }];
}

function durationFor(unit: Unit, late: boolean): number {
  if (unit.kind === "row") return late ? LATE_PART_MS : ROW_MS;
  if (unit.kind === "card") return late ? LATE_CARD_MS : CARD_MS;
  return late ? LATE_PART_MS : PART_MS;
}

function play(unit: Unit, delay: number, late: boolean): Animation {
  const element = unit.element;
  return withScrollHold(element, () => element.animate(framesFor(unit, late), { duration: durationFor(unit, late), delay, easing: ENTER_EASING, fill: "backwards" }));
}

function viewportFrame(root: HTMLElement): Frame {
  const box = root.getBoundingClientRect();
  const top = Math.max(0, Math.min(box.top, window.innerHeight * 0.5));
  return { top, height: Math.max(1, window.innerHeight - top), left: box.left, width: Math.max(1, box.width) };
}

type Controller = {
  gate: PageGate;
  dispose(): void;
};

export function attachEntrance(root: HTMLElement): Controller {
  let disposed = false;
  let mutationObserver: MutationObserver | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let intersectionObserver: IntersectionObserver | null = null;
  const holds = new Map<HTMLElement, Animation>();
  const positions = new Map<HTMLElement, number>();
  const observed = new WeakSet<HTMLElement>();
  let trackedWidth = 0;
  root.dataset.entrance = "wait";

  // 滚到时按当时的内容重新拆分（期间数据可能已经变了），以卡片顶部为起点排时间
  const playDeferred = (anchor: HTMLElement): void => {
    const hold = holds.get(anchor);
    if (!hold) return;
    holds.delete(anchor);
    intersectionObserver?.unobserve(anchor);
    if (anchor.isConnected && !disposed) {
      const frame: Frame = { top: anchor.getBoundingClientRect().top, height: window.innerHeight, left: root.getBoundingClientRect().left, width: Math.max(1, root.clientWidth) };
      const units = collect([anchor]);
      for (const unit of units.slice(0, MAX_ANIMATED)) play(unit, waveDelay(unit.element.getBoundingClientRect(), frame, LATE_SPAN_MS, LATE_ROW_MS), false);
    }
    hold.cancel();
  };

  // 首屏以下的整块：先用一个不动的透明动画压住，滚到时再入场
  const defer = (anchor: HTMLElement): void => {
    if (holds.has(anchor)) return;
    holds.set(anchor, anchor.animate([{ opacity: 0 }, { opacity: 0 }], { duration: 1, fill: "forwards" }));
    if (!intersectionObserver && "IntersectionObserver" in window) {
      intersectionObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) if (entry.isIntersecting) playDeferred(entry.target as HTMLElement);
      }, { rootMargin: "0px 0px -6% 0px" });
    }
    if (intersectionObserver) intersectionObserver.observe(anchor);
    else queueMicrotask(() => playDeferred(anchor));
  };

  const wave = (roots: HTMLElement[], late: boolean): void => {
    const units = collect(roots);
    if (!units.length) return;
    const frame = viewportFrame(root);
    const bottom = window.innerHeight;
    const boxes = new Map<Unit, DOMRect>();
    for (const unit of units) boxes.set(unit, unit.element.getBoundingClientRect());
    const deferred = new Set<HTMLElement>();
    const now: { unit: Unit; delay: number; top: number }[] = [];
    for (const unit of units) {
      const box = boxes.get(unit)!;
      if (box.bottom <= 0) continue;
      const anchor = outermost(unit);
      if (boxes.get(anchor)!.top >= bottom) {
        // 首次显示时首屏以下的块都等滚到再入场；之后插入的只有整张卡片这样做，零碎内容直接出现
        if (!late || anchor.kind === "card") deferred.add(anchor.element);
        continue;
      }
      if (box.top >= bottom) continue;
      now.push({ unit, top: box.top, delay: late ? waveDelay(box, frame, LATE_SPAN_MS, LATE_ROW_MS) : waveDelay(box, frame) });
    }
    now.sort((a, b) => a.top - b.top);
    for (const item of now.slice(0, MAX_ANIMATED)) play(item.unit, item.delay, late);
    for (const anchor of deferred) defer(anchor);
  };

  // 记录卡片、卡片的同级块和卡片的直接子元素的版面位置（不含动画位移），变化时做位移过渡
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
    // 窗口缩放时整体重排，不做位移过渡；滚动条出现或消失只差十几像素，仍然照常过渡
    const widthChanged = Math.abs(root.clientWidth - trackedWidth) > 24;
    trackedWidth = root.clientWidth;
    if (!widthChanged && !reducedMotion()) {
      const nearestTracked = (element: HTMLElement): HTMLElement | null => {
        for (let node = element.parentElement; node && node !== root; node = node.parentElement) if (next.has(node)) return node;
        return null;
      };
      for (const element of elements) {
        const before = positions.get(element);
        const after = next.get(element)!;
        if (before === undefined || holds.has(element)) continue;
        const ancestor = nearestTracked(element);
        const ancestorDelta = ancestor && positions.has(ancestor) ? positions.get(ancestor)! - next.get(ancestor)! : 0;
        const delta = before - after - ancestorDelta;
        if (Math.abs(delta) < 2) continue;
        // 新旧位置有一个在屏幕里就过渡（从屏幕里被推出去的也要滑走，而不是瞬间消失）
        const box = element.getBoundingClientRect();
        const inView = (top: number, bottom: number): boolean => bottom > 0 && top < window.innerHeight;
        if (!inView(box.top, box.bottom) && !inView(box.top + delta, box.bottom + delta)) continue;
        element.animate([{ transform: `translate3d(0, ${delta}px, 0)` }, { transform: "none" }], { duration: SHIFT_MS, easing: ENTER_EASING, composite: "add" });
      }
    }
    positions.clear();
    for (const [element, top] of next) positions.set(element, top);
    observeCards(elements);
  };

  const onMutations = (records: MutationRecord[]): void => {
    if (disposed) return;
    const added: HTMLElement[] = [];
    for (const record of records) for (const node of record.addedNodes) {
      if (!(node instanceof HTMLElement) || !node.isConnected || node.closest(LATE_SKIP_SELECTOR)) continue;
      added.push(node);
    }
    const roots = added.filter((element) => !added.some((other) => other !== element && other.contains(element)));
    if (roots.length && !reducedMotion()) wave(roots, true);
  };

  const release = (): void => {
    if (disposed) return;
    delete root.dataset.entrance;
    if (!reducedMotion()) wave([root], false);
    if (typeof MutationObserver !== "undefined") {
      mutationObserver = new MutationObserver(onMutations);
      mutationObserver.observe(root, { childList: true, subtree: true });
    }
    trackedWidth = root.clientWidth;
    for (const [element, top] of snapshot(tracked())) positions.set(element, top);
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => shift());
      resizeObserver.observe(root);
      observeCards(positions.keys());
    }
    root.dispatchEvent(new CustomEvent("admin-entrance", { bubbles: false }));
  };

  const gate = createPageGate(() => release());
  return {
    gate,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      gate.dispose();
      mutationObserver?.disconnect();
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();
      for (const hold of holds.values()) hold.cancel();
      holds.clear();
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
  const controller = controllers.get(element as HTMLElement);
  controller?.dispose();
}

export const adminEntranceDirective: Directive<HTMLElement> = {
  // 在子组件 onMounted 发出读取之前就开始收集，所以用 created 而不是 mounted
  created(element) { controllers.set(element, attachEntrance(element)); },
  unmounted(element) { controllers.get(element)?.dispose(); controllers.delete(element); },
};
