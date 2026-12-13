<template>
  <div class="admin-page-stack">
    <section v-motion="{ kind: 'feature' }" class="managed-page-card" :aria-busy="loading">
      <header class="admin-users-heading">
        <h2>Baka ID 管理员</h2>
        <button class="button button--soft" type="button" :disabled="loading || busy" @click="load">
          {{ loading && loaded ? "读取中…" : "刷新列表" }}
        </button>
      </header>
      <p class="mail-notice">
        管理员身份直接绑定到 Baka ID，不再设独立后台登录入口或后台密码。对应邮箱登录后，左侧菜单会自动显示「管理后台」入口。
      </p>
      <p v-if="loadError" v-capsule-notice="{ action: { label: '重试读取', run: async () => { await load(); } } }" class="form-error" role="alert">
        {{ loadError }}<span v-if="admins.length">下方保留的是上次成功读取的列表。</span>
        <button class="button button--soft" type="button" :disabled="loading || busy" @click="load">重试</button>
      </p>
      <form v-if="loaded && candidates.length" class="form-grid" @submit.prevent="grant">
        <div class="admin-user-form-row">
          <label class="field">
            <span class="field__label">已连接 Baka ID 的邮箱</span>
            <select v-theme-control v-model="form.mailbox" required :disabled="busy || loading">
              <option value="" disabled>请选择要授权的用户</option>
              <option v-for="item in candidates" :key="item.mailbox" :value="item.mailbox">
                {{ item.username ? `@${item.username}` : item.sub }} · {{ item.mailbox }}
              </option>
            </select>
          </label>
          <label class="field">
            <span class="field__label">角色</span>
            <select v-theme-control v-model="form.role" :disabled="busy || loading">
              <option value="superadmin">超级管理员</option>
              <option value="admin">管理员</option>
              <option value="auditor">只读审计</option>
            </select>
          </label>
          <button class="button button--primary" type="submit" :disabled="busy || loading || !form.mailbox">
            {{ granting ? "授权中…" : "授予管理员" }}
          </button>
        </div>
      </form>
      <p v-else-if="loaded && !loadError" class="admin-page-state">
        暂无其他已连接 Baka ID 的待授权用户；如需新增管理员，请先让目标用户在邮箱「设置」里连接 Baka ID。
      </p>
      <p v-if="hint" v-capsule-notice class="field-error" role="alert">{{ hint }}</p>
      <AdminSkeleton v-if="!loaded && !loadError" variant="rows" :count="3" label="正在读取管理员列表…" />
      <p v-else-if="loaded && !loading && !loadError && !admins.length" class="admin-page-state">尚无已绑定的 Baka ID 管理员。</p>
      <div v-if="admins.length" class="admin-users-table-scroll" role="region" aria-label="管理员列表" tabindex="0">
        <table class="table">
          <thead><tr><th>Baka ID</th><th>关联邮箱</th><th>角色</th><th>状态</th><th>最近登录</th><th><span class="sr-only">操作</span></th></tr></thead>
          <tbody>
            <tr v-for="row in admins" :key="row.id">
              <td>
                <span class="admin-users-cell-label">Baka ID</span>
                <strong>@{{ row.username }}</strong>
                <span v-if="row.display_name && row.display_name !== row.username" class="admin-users-sub"> · {{ row.display_name }}</span>
              </td>
              <td><span class="admin-users-cell-label">关联邮箱</span>{{ row.linked_mailbox || "尚未连接邮箱" }}</td>
              <td><span class="admin-users-cell-label">角色</span>{{ roleName(row.role) }}</td>
              <td><span class="admin-users-cell-label">状态</span>{{ row.is_active ? "启用" : "停用" }}</td>
              <td><span class="admin-users-cell-label">最近登录</span>{{ row.last_login_at ? new Date(row.last_login_at).toLocaleString("zh-CN") : "—" }}</td>
              <td class="table__actions">
                <button class="button button--soft" type="button" :disabled="busy || loading" @click="setRole(row.id, row.role)">
                  改角色
                </button>
                <button class="button button--soft" type="button" :disabled="busy || loading" @click="toggleActive(row.id, !row.is_active)">
                  {{ row.is_active ? "停用" : "启用" }}
                </button>
                <button v-if="row.id !== currentAdminId" class="button button--danger" type="button" :disabled="busy || loading" @click="remove(row)">
                  移除
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
    <section v-motion="{ kind: 'compact', delay: 60 }" class="managed-page-card">
      <h2>我的权限</h2>
      <div class="permission-cloud">
        <span class="badge badge--blue">角色 {{ roleName(me.role) }}</span>
        <span v-for="code in me.permissions" :key="code" class="badge badge--gray">{{ code === "*" ? "全部权限（*）" : code }}</span>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { ApiError, toast } from "../../api";
import {
  changeAdminRole, grantAdminUser, listAdminUsers, removeAdminUser, setAdminUserActive,
  type AdminCandidate, type AdminRole, type AdminRow,
} from "../../api/admin.ts";
import AdminSkeleton from "../../components/admin/AdminSkeleton.vue";
import { roleProblem } from "../../auth/passwordRules.ts";
import { confirmDialog, promptDialog } from "../../dialog";
import { useAdminSessionStore } from "../../stores/adminSession";

const session = useAdminSessionStore();
const admins = ref<AdminRow[]>([]);
const candidates = ref<AdminCandidate[]>([]);
const currentAdminId = ref(0);
const hint = ref("");
const loadError = ref("");
const loading = ref(false);
const loaded = ref(false);
const granting = ref(false);
const actionBusy = ref("");
const busy = computed(() => granting.value || Boolean(actionBusy.value));
const form = reactive<{ mailbox: string; role: AdminRole }>({ mailbox: "", role: "auditor" });
const me = computed(() => session.me ?? { role: "auditor", permissions: [] as string[] });

const ROLE_LABELS: Record<string, string> = { superadmin: "超级管理员", admin: "管理员", auditor: "只读审计" };
const roleName = (value: string) => ROLE_LABELS[value] ?? value;

function isAdminRole(value: string): value is AdminRole {
  return value === "superadmin" || value === "admin" || value === "auditor";
}

async function load(): Promise<void> {
  if (loading.value) return;
  loading.value = true;
  loadError.value = "";
  try {
    const data = await listAdminUsers();
    admins.value = data.admins;
    candidates.value = data.candidates;
    currentAdminId.value = data.currentAdminId;
    if (form.mailbox && !data.candidates.some((item) => item.mailbox === form.mailbox)) form.mailbox = "";
    loaded.value = true;
  } catch (error) {
    loadError.value = error instanceof ApiError ? error.message : "管理员列表读取失败";
  } finally {
    loading.value = false;
  }
}

async function grant(): Promise<void> {
  if (busy.value || loading.value || !form.mailbox) return;
  granting.value = true;
  hint.value = "";
  try {
    await grantAdminUser({ mailbox: form.mailbox, role: form.role });
    form.mailbox = "";
    toast("已授予管理员权限");
    await load();
  } catch (error) {
    hint.value = error instanceof ApiError ? error.message : "授权失败";
  } finally {
    granting.value = false;
  }
}

async function setRole(id: number, current: string): Promise<void> {
  if (busy.value || loading.value) return;
  actionBusy.value = `role:${id}`;
  try {
    const next = await promptDialog({
      title: "修改管理员角色",
      message: "可用角色：superadmin（超级管理员）、admin（管理员）、auditor（只读审计）。",
      fieldLabel: "新角色",
      initialValue: current,
      validate: roleProblem,
      confirmLabel: "更新角色",
    });
    if (!next) return;
    if (!isAdminRole(next)) {
      toast("角色只能是 superadmin、admin 或 auditor", "error");
      return;
    }
    await changeAdminRole(id, next);
    toast("角色已更新");
    await load();
  } catch (error) {
    toast(error instanceof ApiError ? error.message : "角色更新失败", "error");
  } finally {
    actionBusy.value = "";
  }
}

async function toggleActive(id: number, active: boolean): Promise<void> {
  if (busy.value || loading.value) return;
  actionBusy.value = `active:${id}`;
  try {
    if (!active && !(await confirmDialog({
      title: "停用管理员",
      message: "停用后该 Baka ID 将立即失去后台管理权限（邮箱本身可继续正常使用）。",
      confirmLabel: "停用权限",
      tone: "danger",
    }))) return;
    await setAdminUserActive(id, active);
    toast(active ? "已恢复管理员权限" : "已停用管理员权限");
    await load();
  } catch (error) {
    toast(error instanceof ApiError ? error.message : "状态更新失败", "error");
  } finally {
    actionBusy.value = "";
  }
}

async function remove(row: AdminRow): Promise<void> {
  if (busy.value || loading.value) return;
  actionBusy.value = `remove:${row.id}`;
  try {
    if (!(await confirmDialog({
      title: "移除管理员",
      message: `将撤销 @${row.username} 的后台管理权限，不影响其邮箱账号和 Baka ID 连接。`,
      confirmLabel: "确认移除",
      tone: "danger",
    }))) return;
    await removeAdminUser(row.id);
    toast("已移除管理员权限");
    await load();
  } catch (error) {
    toast(error instanceof ApiError ? error.message : "移除失败", "error");
  } finally {
    actionBusy.value = "";
  }
}

onMounted(load);
</script>

<style scoped>
.admin-users-heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
.admin-user-form-row { display: grid; grid-column: 1 / -1; grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr) auto; align-items: end; gap: 10px; width: 100%; }
.admin-user-form-row > * { min-width: 0; }
.admin-users-sub { color: var(--ink-3); font-size: 12px; }
.admin-users-table-scroll { max-width: 100%; overflow-x: auto; }
.table { width: 100%; min-width: 620px; border-collapse: collapse; font-size: 13px; }
.table th, .table td { padding: 12px 10px; border-top: 1px solid var(--line); text-align: left; white-space: nowrap; vertical-align: middle; }
.table td .button { min-height: 32px; padding: 0 14px; font-size: 12.5px; white-space: nowrap; }
.table th { border-top: 0; color: var(--ink-3); font-size: 11.5px; font-weight: 500; }
.table tbody tr { transition: background-color .35s var(--ease); }
.table tbody tr:hover { background: var(--surface-2); }
.admin-users-cell-label { display: none; }
.table__actions { display: flex; gap: 6px; }
@media (max-width: 700px) {
  .admin-user-form-row { grid-template-columns: minmax(0, 1fr); }
  .admin-user-form-row > .button { width: 100%; }
  .admin-users-table-scroll { overflow-x: visible; }
  .table { min-width: 0; }
  .table thead { display: none; }
  .table tbody, .table tr, .table td { display: block; width: 100%; }
  .table tr { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 12px; margin-bottom: 10px; padding: 14px; border: 1px solid var(--line); border-radius: var(--r-l); background: var(--surface-2); }
  .table tbody tr:hover { background: var(--surface-2); }
  .table td { min-width: 0; padding: 0; border: 0; white-space: normal; overflow-wrap: anywhere; }
  .admin-users-cell-label { display: block; margin-bottom: 3px; color: var(--ink-3); font-size: 12px; }
  .table__actions { flex-wrap: wrap; grid-column: 1 / -1; margin-top: 4px; }
}
</style>
