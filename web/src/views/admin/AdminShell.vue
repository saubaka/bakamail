<template>
  <div class="admin-shell has-rail" :class="{ 'is-collapsed': railCollapsed }" :inert="paletteOpen">
    <button
      class="admin-drawer-backdrop"
      :class="{ 'is-open': menuOpen }"
      type="button"
      tabindex="-1"
      aria-label="关闭后台导航"
      @click="closeMenu()"
    ></button>
    <AdminLoader :active="busy || panelWaiting" :options="ADMIN_LOADER_OPTIONS" :hold-content="false" />
    <AdminRail
      ref="railElement"
      :sections="sections"
      :current="String(route.name ?? '')"
      :pending="navigationState.pending"
      :badges="badges"
      :collapsed="railCollapsed"
      :open="menuOpen"
      :compact="isCompact"
      :username="username"
      :role-label="roleLabel"
      :initial="initial"
      :logout-busy="logoutBusy"
      @toggle-collapse="toggleCollapsed"
      @palette="openPalette"
      @logout="logout"
      @navigate="onRailNavigate"
    />
    <div class="admin-workspace" :inert="menuOpen && isCompact">
      <header class="admin-topbar">
        <button
          ref="menuButton"
          class="icon-button admin-menu-button"
          type="button"
          aria-controls="admin-sidebar"
          :aria-expanded="menuOpen ? 'true' : 'false'"
          aria-label="打开后台导航"
          @click="openMenu"
        >
          <AdminIcon name="panel" :size="20" />
        </button>
        <div class="admin-topbar__title">
          <span class="eyebrow">BAKAMAIL ADMIN</span>
          <h1 :key="currentTitle" class="admin-topbar__heading">{{ currentTitle }}</h1>
        </div>
        <div class="admin-topbar__actions">
          <router-link class="button button--soft" to="/mail">返回邮箱</router-link>
        </div>
      </header>
      <main id="main-content" class="admin-main" tabindex="-1" :aria-busy="busy || panelWaiting ? 'true' : 'false'" @admin-entrance="onPanelReady">
        <p v-if="logoutError" ref="logoutErrorElement" class="mail-notice admin-logout-error" role="alert" tabindex="-1">
          {{ logoutError }}
          <button class="button button--soft" type="button" :disabled="logoutBusy" @click="logout">重试退出</button>
        </p>
        <p v-if="loading" class="sr-only" role="status" aria-live="polite">正在恢复管理员会话…</p>
        <section v-else-if="permissionDenied" class="managed-page-card admin-access-denied" role="alert">
          <div>
            <h2>当前角色没有此页面权限</h2>
            <p>导航已按权限隐藏不可用功能；如果角色刚刚发生变化，请重新登录后台。</p>
            <router-link class="button button--primary" :to="firstRoute">返回可用页面</router-link>
          </div>
        </section>
        <router-view v-else v-slot="{ Component, route: childRoute }">
          <transition :css="false" @enter="onPanelEnter" @leave="onPanelLeave" @after-enter="focusPanel">
            <div :key="String(childRoute.name)" v-admin-entrance data-entrance-owner class="admin-route-panel"><component :is="Component" /></div>
          </transition>
        </router-view>
      </main>
    </div>
    <AdminCommandPalette v-model:open="paletteOpen" :entries="paletteEntries" @run="runPaletteEntry" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ApiError } from "../../api";
import { SessionSupersededError } from "../../auth/sessionRequests";
import { useAdminSessionStore } from "../../stores/adminSession";
import { useSessionStore } from "../../stores/session";
import { adminNotFoundDestination, adminSessionExpiredDestination } from "../../auth/adminEntryGate";
import AdminRail from "../../components/admin/AdminRail.vue";
import AdminIcon from "../../components/admin/AdminIcon.vue";
import AdminLoader from "../../components/admin/AdminLoader.vue";
import AdminCommandPalette, { type PaletteEntry } from "../../components/admin/AdminCommandPalette.vue";
import { PAGE_TITLES, RAIL_SECTIONS, railSections } from "../../admin/navModel";
import { resolveShortcut } from "../../admin/shortcuts";
import { decideSwipe } from "../../admin/railSwipe";
import { useRailBadges } from "../../admin/useRailBadges";
import { navigationState } from "../../admin/navigationState";
import { adminEntranceDirective as vAdminEntrance, freezeEntrance } from "../../admin/entrance.ts";
import { ADMIN_LOADER_OPTIONS } from "../../admin/loader.ts";

const router = useRouter();
const route = useRoute();
const session = useAdminSessionStore();
const mailSession = useSessionStore();
const menuOpen = ref(false);
const paletteOpen = ref(false);
const logoutBusy = ref(false);
const logoutError = ref("");
const isCompact = ref(false);
const collapsed = ref(readCollapsed());
const menuButton = ref<HTMLButtonElement | null>(null);
const railElement = ref<InstanceType<typeof AdminRail> | null>(null);
const logoutErrorElement = ref<HTMLElement | null>(null);
let compactQuery: MediaQueryList | null = null;
let armedUntil = 0;
let touchStart: { x: number; y: number } | null = null;
const { badges, start: startBadges, refresh: refreshBadges } = useRailBadges();
const loading = computed(() => !session.initialized || !session.me);
const busy = computed(() => Boolean(navigationState.pending) || loading.value);
const username = computed(() => session.me?.displayName || session.me?.username || "管理员");
const role = computed(() => session.me?.role ?? "auditor");
const initial = computed(() => (username.value[0] ?? "?").toUpperCase());
const roleLabel = computed(
  () => ({ superadmin: "超级管理员", admin: "管理员", auditor: "只读审计" })[role.value] ?? role.value,
);

const sections = computed(() => railSections((permission) => session.can(permission)));
const flatItems = computed(() => sections.value.flatMap((section) => section.items));
const railCollapsed = computed(() => collapsed.value && !isCompact.value);

const paletteEntries = computed<PaletteEntry[]>(() => {
  const labelOf = (key: string) => RAIL_SECTIONS.find((section) => section.key === key)?.label ?? "";
  const entries: PaletteEntry[] = flatItems.value.map((item) => ({
    id: `page:${item.name}`,
    label: item.label,
    icon: item.icon,
    keywords: item.keywords,
    group: labelOf(item.section),
    shortcut: `g ${item.shortcut}`,
  }));
  entries.push({ id: "action:mail", label: "返回邮箱", icon: "mail", keywords: "fhyx mail inbox back 邮件 收件箱" });
  if (!isCompact.value) entries.push({ id: "action:rail", label: collapsed.value ? "展开侧栏" : "收起侧栏", icon: "panel", keywords: "cl sidebar rail collapse expand 菜单 折叠" });
  entries.push({ id: "action:logout", label: "退出登录", icon: "logout", keywords: "tcdl logout signout 退出 注销", danger: true });
  return entries;
});

const currentTitle = computed(() => PAGE_TITLES[String(route.name)] ?? "后台");
const requiredPermission = computed(() => String(route.meta.permission ?? ""));
const permissionDenied = computed(
  () => Boolean(requiredPermission.value && session.initialized && !session.can(requiredPermission.value)),
);
const firstRoute = computed(() => {
  const first = flatItems.value[0]?.name;
  return first ? { name: first } : { name: "mail" };
});

function readCollapsed(): boolean {
  try { return localStorage.getItem("bakamail-admin-rail") === "collapsed"; } catch { return false; }
}
function toggleCollapsed(): void {
  collapsed.value = !collapsed.value;
  try { localStorage.setItem("bakamail-admin-rail", collapsed.value ? "collapsed" : "expanded"); } catch { }
}

async function logout(): Promise<void> {
  if (logoutBusy.value) return;
  logoutBusy.value = true;
  logoutError.value = "";
  try {
    await session.logout();
    mailSession.clear();
    await router.replace("/");
  } catch (error) {
    logoutError.value = error instanceof ApiError
      ? `退出失败：${error.message}。管理员会话仍保留，请重试。`
      : "退出失败，管理员会话仍保留，请重试。";
    await nextTick();
    logoutErrorElement.value?.focus();
  } finally {
    logoutBusy.value = false;
  }
}

function syncCompact(event: MediaQueryListEvent | MediaQueryList): void {
  isCompact.value = event.matches;
  if (!event.matches) menuOpen.value = false;
}

async function openMenu(): Promise<void> {
  menuOpen.value = true;
  await nextTick();
  railElement.value?.focusFirst();
}

async function closeMenu(returnFocus = true): Promise<void> {
  if (!menuOpen.value) return;
  menuOpen.value = false;
  await nextTick();
  if (returnFocus) menuButton.value?.focus();
}

function onRailNavigate(): void {
  if (isCompact.value) void closeMenu(false);
}

function openPalette(): void {
  menuOpen.value = false;
  paletteOpen.value = true;
}

function runPaletteEntry(id: string): void {
  if (id.startsWith("page:")) { void router.push({ name: id.slice(5) }); return; }
  if (id === "action:mail") void router.push("/mail");
  else if (id === "action:rail") toggleCollapsed();
  else if (id === "action:logout") void logout();
}

function modalOpen(): boolean {
  return Boolean(document.querySelector("dialog[open], .modal[open]"));
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape" && menuOpen.value) { void closeMenu(); return; }
  if (loading.value || permissionDenied.value || paletteOpen.value || modalOpen()) return;
  const result = resolveShortcut(event, (permission) => session.can(permission), armedUntil, Date.now());
  armedUntil = result.armedUntil;
  if (result.type === "palette") { event.preventDefault(); openPalette(); }
  else if (result.type === "go") {
    event.preventDefault();
    if (route.name !== result.name) void router.push({ name: result.name });
  }
}

function onTouchStart(event: TouchEvent): void {
  const point = event.touches[0];
  touchStart = isCompact.value && event.touches.length === 1 && point ? { x: point.clientX, y: point.clientY } : null;
}
function onTouchEnd(event: TouchEvent): void {
  const start = touchStart;
  touchStart = null;
  const point = event.changedTouches[0];
  if (!start || !point || paletteOpen.value) return;
  const decision = decideSwipe(start, { x: point.clientX, y: point.clientY }, menuOpen.value);
  if (decision === "open") void openMenu();
  else if (decision === "close") void closeMenu(false);
}

// 换页：新页面立刻挂载并开始读取，但先不显示；旧页面钉在原来的屏幕位置上、不能点，等新页面准备好
// （数据回来，最多 1.2 秒）再按主题原来的方式淡出（140ms，上移、缩小、模糊），新页面接着入场——
// 中间不留空白，也不会先出占位再入场一次。等得久时旧页面变淡，中间出现加载圆环。
const panelWaiting = ref(false);
let enteringPanel: HTMLElement | null = null;
const leaveWaiters: (() => void)[] = [];
function flushLeaves(): void {
  for (const resume of leaveWaiters.splice(0)) resume();
}
function onPanelEnter(element: Element, done: () => void): void {
  const panel = element as HTMLElement;
  enteringPanel = panel;
  panelWaiting.value = panel.dataset.entrance === "wait";
  if (!panelWaiting.value) flushLeaves();
  done();
}
function onPanelReady(event: Event): void {
  if (event.target !== enteringPanel) return;
  panelWaiting.value = false;
  flushLeaves();
}
// 只写终点：等待时已经变淡的旧页面从当前的样子接着淡出，不会先跳回不透明
const LEAVE_FRAMES: Keyframe[] = [{ opacity: 0, transform: "translate3d(0, -6px, 0) scale(.97)", filter: "blur(4px)" }];
function onPanelLeave(element: Element, done: () => void): void {
  const panel = element as HTMLElement;
  panel.inert = true;
  freezeEntrance(panel);
  // 还没显示过的页面（连续点了好几下）直接拿掉
  if (panel.dataset.entrance === "wait" || reducedMotion()) { done(); return; }
  const box = panel.getBoundingClientRect();
  Object.assign(panel.style, { position: "fixed", top: `${box.top}px`, left: `${box.left}px`, width: `${box.width}px`, margin: "0" });
  panel.dataset.leaving = "";
  if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: "instant" });
  let finished = false;
  const dim = window.setTimeout(() => panel.classList.add("is-waiting"), 300);
  const go = (): void => {
    if (finished) return;
    finished = true;
    window.clearTimeout(dim);
    window.clearTimeout(safety);
    const animation = panel.animate(LEAVE_FRAMES, { duration: 140, easing: "cubic-bezier(.4, 0, .2, 1)", fill: "forwards" });
    animation.finished.then(done, done);
  };
  const safety = window.setTimeout(go, 2500);
  leaveWaiters.push(go);
  // 离场先于新页面的进场钩子执行；等进场钩子记下新页面是否还在等数据之后再决定
  queueMicrotask(() => { if (!panelWaiting.value) flushLeaves(); });
}
function reducedMotion(): boolean {
  const root = document.documentElement;
  return root.dataset.motion === "reduce" || root.dataset.performance === "low" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
function focusPanel(element: Element): void {
  if (element.isConnected) document.getElementById('main-content')?.focus({ preventScroll: true });
}

watch(
  () => route.name,
  () => {
    const wasOpen = menuOpen.value;
    menuOpen.value = false;
    void refreshBadges();
    if (wasOpen) void nextTick(() => document.getElementById("main-content")?.focus());
  },
);

watch(() => session.me, (me) => { if (me) startBadges(); }, { immediate: true });

watch(() => menuOpen.value && isCompact.value, (locked) => document.body.classList.toggle("admin-rail-open", locked));

onMounted(async () => {
  document.body.classList.add("admin-body");
  window.addEventListener("keydown", onKeydown);
  window.addEventListener("touchstart", onTouchStart, { passive: true });
  window.addEventListener("touchend", onTouchEnd, { passive: true });
  compactQuery = window.matchMedia("(max-width: 900px)");
  syncCompact(compactQuery);
  compactQuery.addEventListener("change", syncCompact);
  try {
    await session.restore();
  } catch (reason) {
    if (reason instanceof SessionSupersededError) return;
    if (reason instanceof ApiError && reason.status === 401) {
      mailSession.clear();
      session.clear();
      await router.replace(adminSessionExpiredDestination());
    } else if (reason instanceof ApiError && reason.status === 403) {
      session.clear();
      await router.replace(adminNotFoundDestination(route.fullPath));
    } else {
      await router.replace({ name: "unavailable", query: { redirect: route.fullPath } });
    }
  }
});

onBeforeUnmount(() => {
  document.body.classList.remove("admin-body", "admin-rail-open");
  window.removeEventListener("keydown", onKeydown);
  window.removeEventListener("touchstart", onTouchStart);
  window.removeEventListener("touchend", onTouchEnd);
  compactQuery?.removeEventListener("change", syncCompact);
});
</script>
