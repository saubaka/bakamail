<template>
  <main id="main-content" class="auth-shell">
    <section v-if="ready" v-motion="{ kind: 'feature', reversible: false }" class="auth-card card" aria-labelledby="register-title">
      <header class="login-heading">
        <AppLogo class="login-logo" />
        <span class="login-product-name">{{ siteInfo.siteName }}</span>
        <h1 id="register-title">{{ bakaidMode ? "用 Baka ID 开通邮箱" : "用邀请码开通邮箱" }}</h1>
        <p>{{ bakaidMode ? (pending ? `已用 ${pendingLabel} 验证` : "先用 Baka ID 验证身份，再选账号名和密码。") : "填写邀请码和账号信息，提交后开通你的邮箱。" }}</p>
      </header>

      <template v-if="bakaidMode">
        <div v-if="!pending" class="login-alt">
          <BakaIdButton :href="BAKAID_REGISTER_URL" label="使用 Baka ID 继续" />
        </div>
        <template v-else>
          <form class="form-grid auth-form" novalidate @submit.prevent="submit">
            <label class="field field--wide">
              <span class="field__label">账号名</span>
              <div class="field-inline">
                <input v-model="account" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="3-50 位字母或数字" />
                <span class="field-suffix">@{{ domain }}</span>
              </div>
            </label>
            <PasswordField v-model="password" label="密码" autocomplete="new-password" />
            <ul class="password-rules field--wide" aria-label="密码规则">
              <li :class="{ 'is-valid': password.length >= 10 }">至少 10 位</li>
              <li :class="{ 'is-valid': hasLetter }">包含字母</li>
              <li :class="{ 'is-valid': hasNonLetter }">包含数字或符号</li>
            </ul>
            <label class="honeypot" aria-hidden="true">
              <span>网址</span>
              <input v-model="website" tabindex="-1" autocomplete="off" />
            </label>
            <p v-if="hint && hint !== reasonError" v-capsule-notice class="field-error field--wide">{{ hint }}</p>
            <button class="button button--primary field--wide" type="submit" :disabled="busy || lockedSeconds > 0">
              {{ busy ? "正在开通…" : lockedSeconds > 0 ? `${Math.ceil(lockedSeconds / 60)} 分钟后可重试` : "开通邮箱" }}
            </button>
          </form>
        </template>
      </template>

      <form v-else class="form-grid auth-form" novalidate @submit.prevent="submit">
        <label class="field field--wide">
          <span class="field__label">邀请码</span>
          <input v-model="inviteCode" autocomplete="off" spellcheck="false" />
        </label>
        <label class="field field--wide">
          <span class="field__label">账号名</span>
          <div class="field-inline">
            <input
              v-model="account"
              autocomplete="username"
              autocapitalize="none"
              spellcheck="false"
              placeholder="3-50 位字母或数字"
            />
            <span class="field-suffix">@{{ domain }}</span>
          </div>
        </label>
        <PasswordField v-model="password" label="密码" autocomplete="new-password" />
        <ul class="password-rules field--wide" aria-label="密码规则">
          <li :class="{ 'is-valid': password.length >= 10 }">至少 10 位</li>
          <li :class="{ 'is-valid': hasLetter }">包含字母</li>
          <li :class="{ 'is-valid': hasNonLetter }">包含数字或符号</li>
          <li :class="{ 'is-valid': passwordMatches }">两次输入一致</li>
        </ul>
        <PasswordField v-model="confirmPassword" label="再输一次密码" autocomplete="new-password" />
        <label class="field field--wide">
          <span class="field__label">申请理由（可选）</span>
          <textarea v-model="reason" rows="3" maxlength="500" :disabled="busy" :aria-describedby="reasonError ? 'register-reason-help register-reason-error' : 'register-reason-help'" :aria-invalid="Boolean(reasonError)" />
          <span id="register-reason-help" class="hint-line">{{ reason.length }}/500 字符，最多 2 个链接。请勿填写密码或其他敏感信息。</span>
          <span v-if="reasonError" id="register-reason-error" v-capsule-notice class="field-error" role="alert">{{ reasonError }}</span>
        </label>
        <HumanCheck
          ref="humanRef"
          v-model:nonce="humanNonce"
          v-model:answer="humanAnswer"
          v-model:formToken="formToken"
          v-model:formReadyAt="formReadyAt"
          v-model:domain="domain"
          purpose="register"
        />
        <label class="honeypot" aria-hidden="true">
          <span>网址</span>
          <input v-model="website" tabindex="-1" autocomplete="off" />
        </label>
        <p v-if="hint && hint !== reasonError" v-capsule-notice class="field-error field--wide">{{ hint }}</p>
        <button class="button button--primary field--wide" type="submit" :disabled="busy || lockedSeconds > 0 || !challengeReady">
          {{ busy ? "正在提交…" : lockedSeconds > 0 ? `${Math.ceil(lockedSeconds / 60)} 分钟后可重试` : "提交申请" }}
        </button>
      </form>
      <p class="hint-line">
        <template v-if="bakaidMode && pending"><button class="hint-link" type="button" :disabled="busy" @click="dropPending">换一个 Baka ID</button><span class="hint-dot" aria-hidden="true">·</span></template>
        <router-link to="/login">返回登录</router-link>
        <span class="hint-dot" aria-hidden="true">·</span>
        <router-link to="/privacy">隐私条款</router-link>
      </p>
    </section>
  </main>
</template>

<script setup lang="ts">
import AppLogo from "../components/AppLogo.vue";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { siteInfo } from "../siteInfo";
import HumanCheck from "../components/HumanCheck.vue";
import PasswordField from "../components/PasswordField.vue";
import BakaIdButton from "../components/BakaIdButton.vue";
import { ApiError, api, toast } from "../api";
import { humanCheckReady } from "../auth/loginState";
import { useSessionStore } from "../stores/session";
import { registration, refreshRegistrationMode } from "../registration";
import { BAKAID_REGISTER_URL, BAKAID_RESULTS, BAKAID_TOAST_TONE, clearBakaIdPending, loadBakaIdPending, type BakaIdPending } from "../api/bakaid";

const router = useRouter();
const route = useRoute();
const session = useSessionStore();
const inviteCode = ref("");
const account = ref("");
const password = ref("");
const confirmPassword = ref("");
const humanNonce = ref("");
const humanAnswer = ref("");
const formToken = ref("");
const formReadyAt = ref(0);
const website = ref("");
const reason = ref("");
const reasonError = ref("");
const hint = ref("");
const busy = ref(false);
const domain = ref("");
const humanRef = ref<InstanceType<typeof HumanCheck> | null>(null);
const openedAt = ref(Date.now());
const retryUntil = ref(0);
const tick = ref(Date.now());
const lockedSeconds = computed(() => Math.max(0, Math.ceil((retryUntil.value - tick.value) / 1000)));
let timer = 0;
const hasLetter = computed(() => /[a-z]/i.test(password.value));
const hasNonLetter = computed(() => /[^a-z]/i.test(password.value));
const passwordMatches = computed(() => password.value.length > 0 && password.value === confirmPassword.value);
const challengeReady = computed(() => Boolean(formToken.value) && tick.value >= formReadyAt.value && humanCheckReady(humanNonce.value, humanAnswer.value));

// 仅 Baka ID：先读出这个浏览器里刚验证过的 Baka ID，读到之前不显示卡片（只入场一次，不先出按钮再换成表单）
const bakaidMode = computed(() => registration.mode === "bakaid");
const ready = ref(!bakaidMode.value);
const pending = ref<BakaIdPending | null>(null);
const pendingLabel = computed(() => pending.value?.username ? `Baka ID @${pending.value.username}` : "Baka ID");

/** 从 Baka ID 回来时地址里带的结果：出错时弹一条胶囊通知，不在卡片里占位置；验证成功的写在标题下面那行 */
async function announceResult(): Promise<void> {
  const key = String(route.query.bakaid ?? "");
  if (!key) return;
  if (!pending.value) {
    const note = BAKAID_RESULTS[key] ?? BAKAID_RESULTS.failed!;
    toast(note.text, BAKAID_TOAST_TONE[note.tone]);
  }
  await router.replace({ query: { ...route.query, bakaid: undefined } });
}

async function loadPending(): Promise<void> {
  try { pending.value = (await loadBakaIdPending()).pending; } catch { pending.value = null; }
}
async function loadDomain(): Promise<void> {
  try { domain.value = (await api<{ domain: string }>("/api/auth/registration", { quiet: true })).domain; } catch { }
}
async function dropPending(): Promise<void> {
  pending.value = null;
  hint.value = "";
  try { await clearBakaIdPending(); } catch { }
}

async function submitBakaId(): Promise<void> {
  const data = await api<{ mailbox: string; signedIn?: boolean }>("/api/auth/register", {
    method: "POST",
    body: { account: account.value.trim(), password: password.value, website: website.value },
  });
  if (data.signedIn) {
    session.clear();
    toast(`邮箱已开通：${data.mailbox}`);
    await router.push("/mail");
  } else {
    toast("邮箱已开通，请登录");
    await router.push("/login");
  }
}

async function submit(): Promise<void> {
  if (busy.value || lockedSeconds.value > 0) return;
  if (!bakaidMode.value && !challengeReady.value) return;
  busy.value = true;
  hint.value = "";
  reasonError.value = "";
  try {
    if (bakaidMode.value) {
      await submitBakaId();
      return;
    }
    await api("/api/auth/register", {
      method: "POST",
      body: {
        inviteCode: inviteCode.value.trim(),
        account: account.value.trim(),
        password: password.value,
        confirmPassword: confirmPassword.value,
        humanNonce: humanNonce.value,
        humanAnswer: humanAnswer.value,
        formToken: formToken.value,
        elapsedMs: Date.now() - openedAt.value,
        website: website.value,
        reason: reason.value,
      },
    });
    toast("邮箱已开通，请返回登录");
    await router.push("/login");
  } catch (error) {
    hint.value = error instanceof ApiError ? error.message : "提交失败，请稍后再试";
    if (error instanceof ApiError) {
      const data = error.data as { fieldErrors?: { reason?: string }; retryAfterSeconds?: number } | null;
      reasonError.value = data?.fieldErrors?.reason ?? "";
      const seconds = error.retryAfterSeconds ?? data?.retryAfterSeconds ?? 0;
      if (seconds > 0) retryUntil.value = Date.now() + seconds * 1000;
      if (error.code === "bakaid_required") { pending.value = null; hint.value = ""; toast(BAKAID_RESULTS.verified!.text, "error"); }
    }
    openedAt.value = Date.now();
    if (!bakaidMode.value && !lockedSeconds.value && !(error instanceof ApiError && error.code === "registration_closed")) humanRef.value?.refresh();
  } finally {
    busy.value = false;
  }
}

onMounted(async () => {
  openedAt.value = Date.now();
  timer = window.setInterval(() => { tick.value = Date.now(); }, 1000);
  if (ready.value) { void refreshRegistrationMode(); return; }
  const cap = new Promise((resolve) => window.setTimeout(resolve, 1200));
  await Promise.race([Promise.all([refreshRegistrationMode(), loadPending(), loadDomain()]), cap]);
  ready.value = true;
  void announceResult();
});
onBeforeUnmount(() => window.clearInterval(timer));
</script>

<style scoped>
.field-inline { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; }
.field-inline input { flex: 1 1 140px; min-width: 0; }
.field-suffix { color: var(--ink-2); font-size: 13px; }
.hint-line { margin: 14px 0 0; color: var(--ink-3); font-size: 12.5px; text-align: center; }
.hint-line a, .hint-link { text-decoration: none; }
.hint-line a:hover, .hint-link:hover:not(:disabled) { text-decoration: underline; text-decoration-color: var(--blue-300); text-underline-offset: 4px; }
.hint-link { padding: 0; border: 0; background: none; color: var(--ink-2); font: inherit; cursor: pointer; }
.hint-link:hover:not(:disabled) { color: var(--ink); }
.hint-link:disabled { cursor: default; opacity: .6; }
.hint-dot { margin: 0 8px; }
</style>
