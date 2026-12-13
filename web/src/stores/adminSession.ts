import { defineStore } from "pinia";
import { ApiError, api, setCsrfToken } from "../api.ts";
import { SessionRequests } from "../auth/sessionRequests.ts";

export type AdminMe = {
  id?: number;
  username: string;
  displayName: string;
  mailbox?: string;
  role: "superadmin" | "admin" | "auditor";
  permissions: string[];
  csrfToken: string;
  runner: string;
  statsAvailable: boolean;
};

const requests = new WeakMap<object, SessionRequests<AdminMe>>();
function runtime(store: object): SessionRequests<AdminMe> {
  let value = requests.get(store);
  if (!value) { value = new SessionRequests(); requests.set(store, value); }
  return value;
}

export const useAdminSessionStore = defineStore("admin-session", {
  state: () => ({
    me: null as AdminMe | null,
    initialized: false,
    loading: false,
    verifiedAt: 0,
  }),
  getters: {
    can: (state) => (permission: string): boolean =>
      Boolean(state.me?.permissions.includes("*") || state.me?.permissions.includes(permission)),
  },
  actions: {
    async restore(force = false): Promise<AdminMe> {
      const request = runtime(this);
      if (this.me && !force && !request.pending) return this.me;
      this.loading = true;
      return request.run((signal) => api<AdminMe>("/api/admin/auth/me", { signal }), (me) => {
        this.me = me;
        this.initialized = true;
        this.verifiedAt = Date.now();
        setCsrfToken(me.csrfToken, "admin");
      }, () => {
        this.loading = false;
        this.initialized = true;
      }, force);
    },
    // 后台内切换页面时在后台复核会话，不阻塞导航；quiet 请求不计入页面读取，不会拖住入场
    async revalidate(): Promise<AdminMe> {
      return runtime(this).run((signal) => api<AdminMe>("/api/admin/auth/me", { signal, quiet: true }), (me) => {
        this.me = me;
        this.initialized = true;
        this.verifiedAt = Date.now();
        setCsrfToken(me.csrfToken, "admin");
      }, () => {
        this.initialized = true;
      }, true);
    },
    clear(): void {
      runtime(this).invalidate();
      this.me = null;
      this.initialized = true;
      this.loading = false;
      this.verifiedAt = 0;
      setCsrfToken("", "admin");
    },
    async logout(): Promise<void> {
      const generation = runtime(this).generation;
      try {
        await api("/api/admin/auth/logout", { method: "POST" });
      } catch (error) {
        if (!(error instanceof ApiError && (error.status === 401 || error.status === 403))) throw error;
      }
      if (runtime(this).generation === generation) {
        setCsrfToken("");
        this.clear();
      }
    },
  },
});
