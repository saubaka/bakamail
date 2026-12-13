<template>
  <section v-if="state && (state.available || state.link)" v-motion="{ kind: 'compact', delay: 60 }" class="admin-panel mail-tool-panel bakaid-card" :aria-busy="busy" aria-labelledby="bakaid-card-title">
    <div class="section-heading mail-tool-heading">
      <div>
        <span class="eyebrow">BAKA ID</span>
        <h2 id="bakaid-card-title">Baka ID 登录</h2>
        <p>连接后，可以在登录页直接用 Baka ID 登录这个邮箱，不用再输入邮箱密码。</p>
      </div>
      <span class="badge" :class="state.link ? 'badge--blue' : 'badge--gray'">{{ state.link ? "已连接" : "未连接" }}</span>
    </div>

    <template v-if="state.link">
      <dl class="detail-grid">
        <div><dt>Baka ID</dt><dd>{{ state.link.username ? `@${state.link.username}` : "已连接" }}<template v-if="state.link.name"> · {{ state.link.name }}</template></dd></div>
        <div><dt>连接时间</dt><dd>{{ formatTime(state.link.linkedAt) }}</dd></div>
        <div><dt>最近一次用它登录</dt><dd>{{ state.link.lastLoginAt ? formatTime(state.link.lastLoginAt) : "还没有" }}</dd></div>
      </dl>
      <p v-if="state.link.passwordState === 'stale'" class="bakaid-card__note is-warn" role="status">邮箱密码改过之后还没有用新密码登录，暂时不能用 Baka ID 登录。用新密码登录一次即可恢复。</p>
      <p v-if="!state.available" class="bakaid-card__note" role="status">管理员暂时关闭了 Baka ID 登录，连接会保留。</p>
      <div class="danger-zone">
        <div><strong>断开 Baka ID</strong><p>断开后只能用邮箱密码登录，服务器上保存的邮箱密码会立即删除。</p></div>
        <button class="button button--danger" type="button" :disabled="busy" @click="unlink">{{ busy ? "正在断开…" : "断开" }}</button>
      </div>
    </template>

    <template v-else>
      <p class="bakaid-card__note">连接时需要再输入一次邮箱密码。BakaMail 会把它加密保存在服务器上，用 Baka ID 登录时由服务器代你登录邮局；断开连接时立即删除。</p>
      <div class="bakaid-card__action">
        <BakaIdButton label="连接 Baka ID" busy-label="正在前往 Baka ID…" :busy="busy" @click="link" />
      </div>
    </template>
    <p v-if="error" v-capsule-notice class="field-error" role="alert">{{ error }}</p>
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ApiError, toast } from "../api";
import { BAKAID_RESULTS, loadMailboxBakaId, startMailboxBakaIdLink, unlinkMailboxBakaId, type MailboxBakaIdLink } from "../api/bakaid";
import { confirmDialog, promptDialog } from "../dialog";
import BakaIdButton from "./BakaIdButton.vue";
import { goToBakaId } from "../auth/bakaidNavigation";
import { useSessionStore } from "../stores/session";

const route = useRoute();
const router = useRouter();
const session = useSessionStore();
const state = ref<{ available: boolean; link: MailboxBakaIdLink | null } | null>(null);
const busy = ref(false);
const error = ref("");

const formatTime = (value: string) => value ? new Date(value).toLocaleString("zh-CN") : "—";

async function load(): Promise<void> {
  try { state.value = await loadMailboxBakaId(); } catch { state.value = null; }
}

async function link(): Promise<void> {
  const password = await promptDialog({
    title: "连接 Baka ID",
    message: "请输入这个邮箱的密码，确认是你本人。接下来会转到 Baka ID，在那里确认后回到这里。",
    fieldLabel: "邮箱密码",
    inputType: "password",
    confirmLabel: "继续",
    validate: (value) => value ? "" : "请输入邮箱密码",
  });
  if (password === null) return;
  busy.value = true;
  error.value = "";
  try {
    const { url } = await startMailboxBakaIdLink(password);
    goToBakaId(url);
  } catch (reason) {
    error.value = reason instanceof ApiError ? reason.message : "暂时无法连接 Baka ID，请稍后再试";
    busy.value = false;
  }
}

async function unlink(): Promise<void> {
  const confirmed = await confirmDialog({
    title: "断开 Baka ID",
    message: "断开后不能再用 Baka ID 登录这个邮箱，服务器上保存的邮箱密码会立即删除。之后可以随时重新连接。",
    confirmLabel: "断开",
    tone: "danger",
  });
  if (!confirmed) return;
  busy.value = true;
  error.value = "";
  try {
    await unlinkMailboxBakaId();
    toast("已断开 Baka ID");
    await Promise.all([load(), session.restore(true).catch(() => undefined)]);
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
  if (result === "linked") await session.restore(true).catch(() => undefined);
  const note = BAKAID_RESULTS[result] ?? BAKAID_RESULTS.failed!;
  if (note.tone === "bad") error.value = note.text;
  else toast(note.text);
  await router.replace({ query: { ...route.query, bakaid: undefined } });
});
</script>

<style scoped>
.bakaid-card__note { margin: 14px 0 0; color: var(--ink-2); font-size: 13px; line-height: 1.7; }
.bakaid-card__note.is-warn { padding: 10px 14px; border-radius: var(--r-m); background: var(--warn-bg); color: var(--ink); }
.bakaid-card__action { max-width: 320px; margin-top: 16px; }
.bakaid-card .detail-grid { margin-top: 16px; }
.bakaid-card .danger-zone { margin-top: 18px; }
.bakaid-card .field-error { margin-top: 12px; }
</style>
