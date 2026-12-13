import { NavigationFailureType, createRouter, createWebHistory, isNavigationFailure } from "vue-router";
import { beginAdminNavigation, clearAdminNavigation } from "./admin/navigationState";
import { useAdminSessionStore } from "./stores/adminSession";
import { pinia } from "./stores/pinia";
import { useSessionStore } from "./stores/session";
import { checkMailEntry } from "./auth/entryGate";
import { adminRoutes } from "./auth/adminRoutes";
import { adminNotFoundDestination, adminSessionExpiredDestination, checkAdminEntry } from "./auth/adminEntryGate";
import { SessionSupersededError } from "./auth/sessionRequests";
import { ApiError } from "./api/client";
import { readInstallation } from "./auth/installation";
import { pageTitleFor } from "./siteInfo";
import { isChunkLoadFailure, reportFatal } from "./errorState";

let installationReady = false;

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", name: "intro", component: () => import("./views/IntroView.vue") },
    { path: "/login", name: "login", component: () => import("./views/LoginView.vue") },
    { path: "/register", name: "register", component: () => import("./views/RegisterView.vue") },
    { path: "/password-reset", name: "password-reset", component: () => import("./views/PasswordResetView.vue") },
    { path: "/privacy", name: "privacy", component: () => import("./views/PrivacyView.vue") },
    { path: "/unavailable", name: "unavailable", component: () => import("./views/ServiceUnavailableView.vue") },
    { path: "/setup", name: "setup", component: () => import("./views/SetupView.vue") },
    { path: "/mail", meta: { auth: "mail" }, component: () => import("./components/MailWorkspace.vue"), children: [
      { path: "", name: "mail", component: () => import("./views/MailView.vue") },
      { path: "search", name: "mail-search", component: () => import("./views/SearchView.vue") },
      { path: "drafts", name: "mail-drafts", component: () => import("./views/DraftsView.vue") },
      { path: "contacts", name: "mail-contacts", component: () => import("./views/ContactsView.vue") },
      { path: "settings", name: "mail-settings", component: () => import("./views/SettingsView.vue") },
    ] },
    ...adminRoutes,
    { path: "/:pathMatch(.*)*", name: "not-found", component: () => import("./views/NotFoundView.vue") },
  ],
});

export function finishInstallation(): void {
  installationReady = true;
}

router.beforeEach((to, from) => {
  if ((to.meta.auth === "admin" || to.meta.auth === "mail") && to.fullPath !== from.fullPath) beginAdminNavigation(to.name, to.fullPath);
  return true;
});

router.beforeEach(async (to, from) => {
  if (to.name !== "unavailable" && (!installationReady || to.name === "setup")) {
    try {
      const status = await readInstallation(AbortSignal.timeout(15_000));
      if (!status.initialized) return to.name === "setup" ? true : { name: "setup", replace: true };
      installationReady = true;
      if (to.name === "setup") return { name: "intro", replace: true };
    } catch {
      return { name: "unavailable", query: { redirect: to.fullPath }, replace: true };
    }
  }
  if (to.meta.auth === "mail" || to.name === "intro") {
    const session = useSessionStore(pinia);
    const result = await checkMailEntry(() => session.restore(true), () => session.clear(), to.name === "intro", to.fullPath);
    if (result !== true) return result;
  }
  if (to.meta.auth === "admin") {
    const adminSession = useAdminSessionStore(pinia);
    const fromAdmin = from.meta.auth === "admin";
    // 已在后台里切换页面：会话刚确认过，立即切换，在后台复核；每个接口的服务端权限检查不变
    if (fromAdmin && adminSession.me) {
      revalidateAdminSession();
      return true;
    }
    const mailSession = useSessionStore(pinia);
    try {
      await mailSession.restore(!mailSession.ready);
    } catch (error) {
      if (error instanceof SessionSupersededError) return false;
      if (error instanceof ApiError && error.status === 401) {
        mailSession.clear();
        return fromAdmin ? adminSessionExpiredDestination() : adminNotFoundDestination(to.fullPath);
      }
      return { name: "unavailable", query: { redirect: to.fullPath } };
    }
    if (!mailSession.isAdmin) {
      adminSession.clear();
      return adminNotFoundDestination(to.fullPath);
    }
    return checkAdminEntry(() => adminSession.restore(true), () => adminSession.clear(), fromAdmin, to.fullPath);
  }
  return true;
});

const ADMIN_RECHECK_MS = 30_000;
function revalidateAdminSession(): void {
  const adminSession = useAdminSessionStore(pinia);
  if (Date.now() - adminSession.verifiedAt < ADMIN_RECHECK_MS) return;
  void adminSession.revalidate().catch(async (error: unknown) => {
    if (error instanceof SessionSupersededError) return;
    if (!(error instanceof ApiError) || (error.status !== 401 && error.status !== 403)) return;
    const mailSession = useSessionStore(pinia);
    adminSession.clear();
    const current = router.currentRoute.value;
    if (current.meta.auth !== "admin") return;
    if (error.status === 401) {
      mailSession.clear();
      await router.replace(adminSessionExpiredDestination());
      return;
    }
    await mailSession.restore(true).catch(() => undefined);
    await router.replace({ name: "mail" });
  });
}

router.onError((error) => {
  clearAdminNavigation();
  if (isChunkLoadFailure(error)) reportFatal("route chunk load failed");
});

router.afterEach((_to, _from, failure) => {
  if (!failure || !isNavigationFailure(failure, NavigationFailureType.cancelled)) clearAdminNavigation();
});

router.afterEach((to) => {
  document.title = pageTitleFor(to.name);
  scheduleSessionCheck();
});

let sessionTimer: ReturnType<typeof setTimeout> | undefined;
async function recheckSession(): Promise<void> {
  const current = router.currentRoute.value;
  if (current.meta.auth !== "mail") return;
  const session = useSessionStore(pinia);
  const result = await checkMailEntry(() => session.restore(true), () => session.clear(), false, current.fullPath);
  if (router.currentRoute.value !== current || result === false) return;
  if (result !== true) await router.replace(result);
  else scheduleSessionCheck();
}
function scheduleSessionCheck(): void {
  clearTimeout(sessionTimer);
  if (router.currentRoute.value.meta.auth !== "mail") return;
  const expires = Date.parse(useSessionStore(pinia).expiresAt);
  const delay = Number.isFinite(expires) ? Math.max(1000, Math.min(30_000, expires - Date.now() + 100)) : 30_000;
  sessionTimer = setTimeout(() => { void recheckSession(); }, delay);
}
if (typeof window !== "undefined") {
  window.addEventListener("focus", () => { void recheckSession(); });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void recheckSession();
  });
}
