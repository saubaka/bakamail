import { onPageRequest, type PageRequestEvent } from "../api/client.ts";

// 新页面先不显示，等它挂载时发出的读取都回来（或到上限）再一次性按位置入场，
// 避免先出空卡片、再被数据撑开、挤动下面的卡片。
export const PAGE_READY_CAP_MS = 1200;

export type GateScheduler = {
  setTimer(callback: () => void, ms: number): number;
  clearTimer(handle: number): void;
  frame(callback: () => void): number;
  cancelFrame(handle: number): void;
  subscribe(listener: (event: PageRequestEvent) => void): () => void;
};

export const realScheduler: GateScheduler = {
  setTimer: (callback, ms) => window.setTimeout(callback, ms),
  clearTimer: (handle) => window.clearTimeout(handle),
  frame: (callback) => window.requestAnimationFrame(() => callback()),
  cancelFrame: (handle) => window.cancelAnimationFrame(handle),
  subscribe: onPageRequest,
};

export type PageGate = {
  readonly released: boolean;
  release(reason?: "ready" | "cap" | "manual"): void;
  dispose(): void;
};

export function createPageGate(onRelease: (reason: "ready" | "cap" | "manual") => void, scheduler: GateScheduler = realScheduler, capMs = PAGE_READY_CAP_MS): PageGate {
  const pending = new Set<number>();
  let released = false;
  let frameHandle = 0;
  let unsubscribe: (() => void) | null = null;
  const stop = (): void => {
    unsubscribe?.(); unsubscribe = null;
    scheduler.clearTimer(capTimer);
    if (frameHandle) scheduler.cancelFrame(frameHandle);
    frameHandle = 0;
  };
  const release = (reason: "ready" | "cap" | "manual" = "manual"): void => {
    if (released) return;
    released = true;
    stop();
    onRelease(reason);
  };
  // 读取都结束后再等一帧：让调用方把数据写进状态、界面渲染完，再量位置开始入场
  const settle = (): void => {
    if (released || pending.size > 0 || frameHandle) return;
    frameHandle = scheduler.frame(() => {
      frameHandle = 0;
      if (pending.size === 0) release("ready");
    });
  };
  unsubscribe = scheduler.subscribe((event) => {
    if (released) return;
    if (event.phase === "start") {
      pending.add(event.id);
      if (frameHandle) { scheduler.cancelFrame(frameHandle); frameHandle = 0; }
      return;
    }
    if (pending.delete(event.id)) settle();
  });
  const capTimer = scheduler.setTimer(() => release("cap"), capMs);
  // 挂载时一个读取都没有发出的页面，下一帧就放行
  settle();
  return {
    get released() { return released; },
    release,
    dispose: stop,
  };
}
