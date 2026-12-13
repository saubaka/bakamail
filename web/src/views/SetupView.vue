<template>
  <main id="main-content" class="auth-shell">
    <BrandMark auth subtitle="首次初始化" />
    <section v-motion="{ kind: 'feature', reversible: false }" class="auth-card card setup-card" aria-labelledby="setup-title">
      <span class="eyebrow">WELCOME</span>
      <h1 id="setup-title">初始化 Baka Mail</h1>
      <p class="hint-line">配置 Baka ID 应用并授权绑定首位超级管理员。初始化完成后不再设独立后台入口，管理员正常登录关联邮箱后即可从侧栏进入后台。</p>
      <div v-if="callbackUrl" class="setup-meta">
        <p>请先在 Baka ID 创建「网站」类型应用，并将回调地址填写为：</p>
        <div class="setup-copy">
          <code>{{ callbackUrl }}</code>
          <button class="button button--soft" type="button" @click="copy(callbackUrl, '回调地址已复制')">复制</button>
        </div>
      </div>
      <form class="form-grid auth-form" @submit.prevent="submit">
        <label class="field field--wide">
          <span class="field__label">初始化密钥</span>
          <input v-model="setupToken" type="password" autocomplete="off" required :disabled="busy" aria-describedby="setup-key-help" />
          <small id="setup-key-help">密钥在服务器数据目录的 setup.key 文件里，初始化完成后自动失效。</small>
        </label>
        <label class="field field--wide">
          <span class="field__label">Baka ID 地址</span>
          <input v-model.trim="issuer" spellcheck="false" autocomplete="off" required maxlength="200" :placeholder="defaultIssuer" :disabled="busy" />
        </label>
        <label class="field field--wide">
          <span class="field__label">应用 ID</span>
          <input v-model.trim="clientId" spellcheck="false" autocomplete="off" required maxlength="128" placeholder="app_…" :disabled="busy" />
        </label>
        <PasswordField v-model="secret" autocomplete="off" label="应用密钥" placeholder="bid_cs_…" required :disabled="busy" />
        <p v-if="hint" v-capsule-notice class="field-error field--wide" role="alert">{{ hint }}</p>
        <button v-press-feedback="'submit'" class="button button--primary action-submit field--wide" type="submit" :disabled="busy" :aria-busy="busy">{{ busy ? "正在连接 Baka ID…" : "前往 Baka ID 绑定超级管理员" }}</button>
      </form>
      <p class="hint-line">邮件服务的连接信息在服务器环境里配置。浏览器只访问本站接口，不会直接连接邮件服务器。</p>
    </section>
    <footer class="auth-copyright">© {{ new Date().getFullYear() }} Baka Mail</footer>
  </main>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import BrandMark from "../components/BrandMark.vue";
import PasswordField from "../components/PasswordField.vue";
import { api, toast } from "../api";
import { BAKAID_RESULTS, BAKAID_TOAST_TONE } from "../api/bakaid";
import { readInstallation } from "../auth/installation";
import { goToBakaId } from "../auth/bakaidNavigation";

const route = useRoute();
const router = useRouter();
const setupToken = ref("");
const defaultIssuer = ref("https://id.baka.ing");
const issuer = ref("https://id.baka.ing");
const clientId = ref("");
const secret = ref("");
const callbackUrl = ref("");
const busy = ref(false);
const hint = ref("");
let active = true;
let controller: AbortController | undefined;

async function copy(text: string, message: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); toast(message); }
  catch { toast("无法复制，请手动选择文字复制", "warning"); }
}

async function submit(): Promise<void> {
  if (busy.value) return;
  hint.value = "";
  if (!setupToken.value.trim()) { toast("请输入初始化密钥", "error"); return; }
  if (!issuer.value.trim() || !clientId.value.trim() || !secret.value.trim()) { toast("请填写完整的 Baka ID 应用信息", "error"); return; }
  busy.value = true;
  controller = new AbortController();
  const timer = setTimeout(() => controller?.abort(), 20_000);
  try {
    const result = await api<{ url: string }>("/api/installation", {
      method: "POST",
      signal: controller.signal,
      body: {
        setupToken: setupToken.value.trim(),
        issuer: issuer.value.trim(),
        clientId: clientId.value.trim(),
        secret: secret.value.trim(),
      },
    });
    if (!active) return;
    secret.value = setupToken.value = "";
    goToBakaId(result.url);
  } catch (error) {
    if (active) {
      hint.value = error instanceof Error ? error.message : "初始化失败，请稍后重试";
      busy.value = false;
    }
  } finally {
    clearTimeout(timer);
  }
}

onMounted(async () => {
  try {
    const status = await readInstallation();
    if (!active) return;
    if (status.defaultIssuer) {
      defaultIssuer.value = status.defaultIssuer;
      issuer.value = status.defaultIssuer;
    }
    if (status.callbackUrl) callbackUrl.value = status.callbackUrl;
  } catch { /* ignore */ }
  const result = String(route.query.bakaid ?? "");
  if (result) {
    const note = BAKAID_RESULTS[result] ?? BAKAID_RESULTS.failed!;
    toast(note.text, BAKAID_TOAST_TONE[note.tone]);
    await router.replace({ query: { ...route.query, bakaid: undefined } });
  }
});

onBeforeUnmount(() => {
  active = false;
  controller?.abort();
  secret.value = setupToken.value = "";
});
</script>

<style scoped>
.setup-card { width: min(100%, 620px); }
.setup-card h1 { margin-block: 14px; font-size: clamp(1.6rem, 3.2vw, 2.05rem); line-height: 1.35; }
.setup-card .auth-form { gap: 16px; }
.setup-card small { line-height: 1.7; overflow-wrap: anywhere; }
.setup-card .hint-line { line-height: 1.75; }
.setup-meta { margin: 12px 0 18px; }
.setup-meta p { margin: 0 0 8px; color: var(--ink-2); font-size: 13px; line-height: 1.7; }
.setup-copy { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 10px 12px; border-radius: var(--r-m); background: var(--surface-2); box-shadow: inset 0 0 0 1px var(--line); }
.setup-copy code { flex: 1 1 220px; min-width: 0; color: var(--ink); font-size: 13px; overflow-wrap: anywhere; }
.auth-copyright { margin-top: 24px; color: var(--ink-3); font-size: 12px; line-height: 1.7; }
</style>
