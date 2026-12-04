<template>
  <section v-if="state && (state.available || state.link)" v-motion="{ kind: 'feature' }" class="managed-page-card bakaid-admin" :aria-busy="busy" aria-labelledby="bakaid-admin-title">
    <div class="panel-heading">
      <div>
        <span class="eyebrow">BAKA ID</span>
        <h2 id="bakaid-admin-title">我的 Baka ID 登录</h2>
        <p>连接后，可以在后台登录页用 Baka ID 登录。开启了二步验证时，用 Baka ID 登录后仍要输入动态码。</p>
      </div>
      <span class="badge" :class="state.link ? 'badge--blue' : 'badge--gray'">{{ state.link ? "已连接" : "未连接" }}</span>
    </div>
    <p v-if="!state.adminLogin" class="bakaid-admin__note" role="status">后台的 Baka ID 登录目前没有开启{{ canSettings ? "，可以在「Baka ID 登录」里开启" : "，需要超级管理员开启" }}；连接会保留，开启后即可使用。</p>

    <template v-if="state.link">
      <dl class="detail-grid">
        <div><dt>Baka ID</dt><dd>{{ state.link.username ? `@${state.link.username}` : "已连接" }}<template v-if="state.link.name"> · {{ state.link.name }}</template></dd></div>
        <div><dt>连接时间</dt><dd>{{ formatTime(state.link.linkedAt) }}</dd></div>
        <div><dt>最近一次用它登录</dt><dd>{{ state.link.lastLoginAt ? formatTime(state.link.lastLoginAt) : "还没有" }}</dd></div>
      </dl>
      <div class="button-row">
        <button class="button button--danger" type="button" :disabled="busy" @click="unlink">{{ busy ? "正在断开…" : "断开 Baka ID" }}</button>
      </div>
    </template>

    <form v-else-if="state.available" class="form-grid" @submit.prevent="link">
      <PasswordField v-model="password" label="后台密码" autocomplete="current-password" :wide="false" :disabled="busy" />
      <label v-if="state.totpRequired" class="field">
        <span class="field__label">验证码或恢复码</span>
        <input v-model="code" autocomplete="one-time-code" maxlength="20" placeholder="6 位数字或恢复码" :disabled="busy" />
      </label>
      <div class="button-row field--wide">
        <button v-press-feedback="'submit'" class="button button--primary" type="submit" :disabled="busy || !password || (state.totpRequired && code.trim().length < 6)">{{ busy ? "正在前往 Baka ID…" : "连接 Baka ID" }}</button>
      </div>
    </form>
    <p v-if="error" v-capsule-notice class="form-error" role="alert">{{ error }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ApiError, toast } from "../../api";
import { BAKAID_RESULTS, loadAdminBakaId, startAdminBakaIdLink, unlinkAdminBakaId, type AdminBakaIdLink } from "../../api/bakaid";
import { confirmDialog } from "../../dialog";
import { useAdminSessionStore } from "../../stores/adminSession";
import PasswordField from "../PasswordField.vue";
import { goToBakaId } from "../../auth/bakaidNavigation";

const route = useRoute();
const router = useRouter();
const session = useAdminSessionStore();
const state = ref<{ available: boolean; adminLogin: boolean; totpRequired: boolean; link: AdminBakaIdLink | null } | null>(null);
const password = ref("");
const code = ref("");
const busy = ref(false);
const error = ref("");
const canSettings = computed(() => session.can("system.bakaid.write"));
const formatTime = (value: string) => value ? new Date(value).toLocaleString("zh-CN") : "—";

async function load(): Promise<void> {
  try { state.value = await loadAdminBakaId(); } catch { state.value = null; }
}

async function link(): Promise<void> {
  busy.value = true;
  error.value = "";
  try {
    const { url } = await startAdminBakaIdLink(password.value, code.value.trim());
    password.value = "";
    goToBakaId(url);
  } catch (reason) {
    error.value = reason instanceof ApiError ? reason.message : "暂时无法连接 Baka ID，请稍后再试";
    busy.value = false;
  }
}

async function unlink(): Promise<void> {
  if (!(await confirmDialog({ title: "断开 Baka ID", message: "断开后，后台只能用账号密码登录。之后可以随时重新连接。", confirmLabel: "断开", tone: "danger" }))) return;
  busy.value = true;
  error.value = "";
  try {
    await unlinkAdminBakaId();
    toast("已断开 Baka ID");
    await load();
  } catch (reason) {
    error.value = reason instanceof ApiError ? reason.message : "暂时无法断开，请稍后再试";
  } finally {
    busy.value = false;
  }
}

onMounted(async () => {
  await load();
  const result = String(route.query.bakaid ?? "");
  if (!result) return;
  const note = BAKAID_RESULTS[result] ?? BAKAID_RESULTS.failed!;
  if (note.tone === "bad") error.value = note.text;
  else toast(note.text);
  await router.replace({ query: { ...route.query, bakaid: undefined } });
});
</script>

<style scoped>
.bakaid-admin__note { margin: 0 0 14px; padding: 10px 14px; border-radius: var(--r-m); background: var(--surface-2); color: var(--ink-2); font-size: 13px; line-height: 1.7; }
.bakaid-admin .detail-grid { margin-bottom: 16px; }
.bakaid-admin .form-error { margin-top: 12px; }
</style>
