import assert from "node:assert/strict";
import test from "node:test";
import { createPinia, setActivePinia } from "pinia";
import { api, onPageRequest, type PageRequestEvent } from "../src/api/client.ts";
import { createPageGate, PAGE_READY_CAP_MS, type GateScheduler } from "../src/admin/pageGate.ts";
import { ADMIN_LOADER_OPTIONS, createLoader, loaderGate, type LoaderTimers } from "../src/admin/loader.ts";
import { useAdminSessionStore } from "../src/stores/adminSession.ts";

function fakeScheduler() {
  let clock = 0;
  let next = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  const frames = new Map<number, () => void>();
  const listeners = new Set<(event: PageRequestEvent) => void>();
  const scheduler: GateScheduler = {
    setTimer(run, ms) { const id = next++; timers.set(id, { at: clock + ms, run }); return id; },
    clearTimer(id) { timers.delete(id); },
    frame(run) { const id = next++; frames.set(id, run); return id; },
    cancelFrame(id) { frames.delete(id); },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
  return {
    scheduler,
    emit: (event: PageRequestEvent) => { for (const listener of [...listeners]) listener(event); },
    listeners,
    // 下一帧
    frame() { const due = [...frames.entries()]; frames.clear(); for (const [, run] of due) run(); },
    advance(ms: number) {
      clock += ms;
      for (const [id, item] of [...timers.entries()].sort((a, b) => a[1].at - b[1].at)) if (item.at <= clock) { timers.delete(id); item.run(); }
    },
  };
}

test("入场闸门：等挂载时发出的读取都回来、再等一帧渲染完才放行；接力发出的读取也等", () => {
  const fake = fakeScheduler();
  const released: string[] = [];
  const gate = createPageGate((reason) => released.push(reason), fake.scheduler);
  fake.emit({ id: 1, phase: "start" });
  fake.emit({ id: 2, phase: "start" });
  fake.frame();
  assert.deepEqual(released, [], "读取未回来时不放行");
  fake.emit({ id: 1, phase: "end" });
  fake.frame();
  assert.deepEqual(released, []);
  fake.emit({ id: 2, phase: "end" });
  fake.emit({ id: 3, phase: "start" });
  fake.frame();
  assert.deepEqual(released, [], "第一批回来后又接着读，继续等");
  fake.emit({ id: 3, phase: "end" });
  assert.deepEqual(released, [], "读取结束后还要等一帧，让数据写进界面");
  fake.frame();
  assert.deepEqual(released, ["ready"]);
  assert.equal(gate.released, true);
  assert.equal(fake.listeners.size, 0, "放行后不再监听");
  fake.emit({ id: 9, phase: "end" });
  fake.frame();
  assert.deepEqual(released, ["ready"], "只放行一次");
});

test("入场闸门：读取很慢时到上限就放行（用占位），没有读取的页面下一帧放行，闸门建立前开始的读取不算，离开页面后不再放行", () => {
  const slow = fakeScheduler();
  const reasons: string[] = [];
  createPageGate((reason) => reasons.push(reason), slow.scheduler);
  slow.emit({ id: 1, phase: "start" });
  slow.advance(PAGE_READY_CAP_MS - 1);
  assert.deepEqual(reasons, []);
  slow.advance(1);
  assert.deepEqual(reasons, ["cap"]);
  assert.ok(PAGE_READY_CAP_MS >= 1000 && PAGE_READY_CAP_MS <= 1500, "线上常见的接口延迟都在上限以内，避免先出占位再入场一次");

  const empty = fakeScheduler();
  const quick: string[] = [];
  createPageGate((reason) => quick.push(reason), empty.scheduler);
  empty.emit({ id: 7, phase: "end" });
  empty.frame();
  assert.deepEqual(quick, ["ready"], "别的页面留下的读取结束不影响，也不会卡住");

  const left = fakeScheduler();
  const never: string[] = [];
  const gate = createPageGate((reason) => never.push(reason), left.scheduler);
  left.emit({ id: 1, phase: "start" });
  gate.dispose();
  left.emit({ id: 1, phase: "end" });
  left.frame();
  left.advance(PAGE_READY_CAP_MS * 2);
  assert.deepEqual(never, []);
});

test("页面读取事件：只有非 quiet 的 GET 计入，结束在响应体解析完之后；写操作和后台复核不计入", async () => {
  const originalFetch = globalThis.fetch;
  const events: string[] = [];
  const stop = onPageRequest((event) => events.push(`${event.phase}`));
  try {
    globalThis.fetch = (async () => Response.json({ ok: true, data: { value: 1 }, error: "" })) as typeof fetch;
    await api("/api/admin/overview");
    assert.deepEqual(events, ["start", "end"]);
    events.length = 0;
    await api("/api/admin/nav-badges", { quiet: true });
    await api("/api/admin/accounts", { method: "POST", body: {} });
    assert.deepEqual(events, []);
    globalThis.fetch = (async () => { throw new TypeError("offline"); }) as typeof fetch;
    await assert.rejects(api("/api/admin/overview"));
    assert.deepEqual(events, ["start", "end"], "失败也会结束，闸门不会卡住");
  } finally {
    stop();
    globalThis.fetch = originalFetch;
  }
});

test("后台会话后台复核：quiet 请求、刷新确认时间，失败不影响当前会话", async () => {
  const originalFetch = globalThis.fetch;
  setActivePinia(createPinia());
  const session = useAdminSessionStore();
  const events: string[] = [];
  const stop = onPageRequest((event) => events.push(event.phase));
  const me = { username: "qa", displayName: "", role: "superadmin" as const, permissions: ["*"], csrfToken: "t", runner: "disabled", statsAvailable: false };
  try {
    globalThis.fetch = (async () => Response.json({ ok: true, data: me, error: "" })) as typeof fetch;
    assert.equal(session.verifiedAt, 0);
    await session.revalidate();
    assert.ok(session.verifiedAt > 0);
    assert.equal(session.me?.username, "qa");
    assert.deepEqual(events, [], "不计入页面读取，不会拖住新页面入场");
    session.clear();
    assert.equal(session.verifiedAt, 0);
  } finally {
    stop();
    globalThis.fetch = originalFetch;
  }
});

test("后台加载圆环：等 300ms 才出现、不压住内容（不动入场闸门），邮箱工作区默认行为不变", () => {
  let clock = 0;
  let nextId = 1;
  const pending = new Map<number, { at: number; run: () => void }>();
  const timers: LoaderTimers = { now: () => clock, set(run, ms) { const id = nextId++; pending.set(id, { at: clock + ms, run }); return id; }, clear(id) { pending.delete(id); } };
  const advance = (ms: number) => { clock += ms; for (const [id, item] of [...pending.entries()].sort((a, b) => a[1].at - b[1].at)) if (item.at <= clock) { pending.delete(id); item.run(); } };
  const events: boolean[] = [];
  loaderGate.reset();
  const loader = createLoader((visible) => events.push(visible), timers, ADMIN_LOADER_OPTIONS);
  assert.equal(ADMIN_LOADER_OPTIONS.gate, false);
  assert.ok((ADMIN_LOADER_OPTIONS.startDelay ?? 0) >= 300);
  loader.setBusy(true); advance(299); loader.setBusy(false); advance(1000);
  assert.deepEqual(events, [], "300ms 内完成不出现");
  loader.setBusy(true); advance(301);
  assert.deepEqual(events, [true]);
  assert.equal(loaderGate.delay(clock), 0, "显示期间也不推迟内容");
  loader.setBusy(false); advance(1000);
  assert.deepEqual(events, [true, false]);
  assert.equal(loaderGate.delay(clock), 0);
  loader.dispose();
});
