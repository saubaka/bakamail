<template>
  <div class="login-page">
    <main id="main-content" class="login-main" tabindex="-1">
      <section v-if="ready" v-motion="{ kind: 'feature', reversible: false }" class="login-card card" aria-labelledby="login-title">
        <header class="login-heading">
          <AppLogo class="login-logo" />
          <span class="login-product-name">{{ siteInfo.siteName }}</span>
          <h1 id="login-title">登录邮箱</h1>
          <p>{{ pending ? `登录后会连接 ${pendingLabel}` : "输入账号和密码，进入你的邮箱。" }}</p>
        </header>
        <form class="form-grid auth-form login-form" novalidate @submit.prevent="submit">
        <label class="field field--wide">
          <span class="field__label">账号名或完整邮箱</span>
          <input
            v-model="account"
            autocomplete="username"
            autocapitalize="none"
            spellcheck="false"
            placeholder="邮箱账号名或完整邮箱地址"
          />
        </label>
        <div class="login-password-group field--wide">
          <PasswordField v-model="password" />
          <router-link class="login-forgot" to="/password-reset">忘记密码</router-link>
        </div>
        <HumanCheck
          v-if="humanVisible"
          ref="humanRef"
          v-model:nonce="humanNonce"
          v-model:answer="humanAnswer"
          purpose="login"
        />
        <p v-if="hint" v-capsule-notice class="field-error field--wide" role="alert">{{ hint }}</p>
        <p v-if="lockedSeconds > 0" class="hint-line field--wide">请等待冷却结束。验证码不能提前解除冷却。</p>
        <button v-press-feedback="'submit'" class="button login-submit action-submit field--wide" type="submit" :disabled="submission.disabled" :aria-busy="busy">
          <span class="action-submit__spinner" aria-hidden="true" /><span>{{ busy ? "正在登录…" : lockedSeconds > 0 ? `${lockedSeconds} 秒后可重试` : "登录" }}</span>
        </button>
        </form>
        <div v-if="bakaidLogin && !pending" class="login-alt">
          <span class="login-alt__or" aria-hidden="true">或</span>
          <BakaIdButton :href="bakaIdStartUrl(String(route.query.redirect ?? ''))" />
        </div>
        <p v-if="pending" class="login-text-actions"><button class="login-text-action" type="button" :disabled="busy" @click="dropPending">不连接这个 Baka ID</button></p>
        <div class="login-invitation">
          <span>{{ registration.mode === "bakaid" ? "还没有邮箱？" : "收到邀请码？" }}</span>
          <router-link to="/register">{{ registration.mode === "bakaid" ? "用 Baka ID 开通邮箱" : "用邀请码开通邮箱" }}<span aria-hidden="true">↗</span></router-link>
        </div>
        <nav class="login-secondary-nav" aria-label="其他入口">
          <router-link to="/">了解 {{ siteInfo.siteName }}</router-link>
          <router-link to="/privacy">隐私条款</router-link>
        </nav>
      </section>
    </main>
    <footer class="login-footer">
      <p>© {{ year }} saubaka · BakaMail</p>
      <RepositoryNote />
    </footer>
  </div>
</template>

<script setup lang="ts">
import AppLogo from "../components/AppLogo.vue";
import RepositoryNote from "../components/RepositoryNote.vue";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import HumanCheck from "../components/HumanCheck.vue";
import PasswordField from "../components/PasswordField.vue";
import { ApiError, api, setCsrfToken, toast } from "../api";
import { useSessionStore } from "../stores/session";
import { siteInfo } from "../siteInfo";
import { loginSubmissionState } from "../auth/loginState";
import { probeLoginSession } from "../auth/sessionProbe";
import { safeMailDestination } from "../auth/entryGate";
import BakaIdButton from "../components/BakaIdButton.vue";
import { registration } from "../registration";
import { BAKAID_RESULTS, BAKAID_TOAST_TONE, bakaIdStartUrl, clearBakaIdPending, loadBakaIdConfig, loadBakaIdPending, type BakaIdPending } from "../api/bakaid";

const router = useRouter();
const route = useRoute();
const session = useSessionStore();
const year = new Date().getFullYear();
const account = ref("");
const password = ref("");
const humanNonce = ref("");
const humanAnswer = ref("");
const humanVisible = ref(false);
const busy = ref(false);
const hint = ref("");
const humanRef = ref<InstanceType<typeof HumanCheck> | null>(null);
const retryUntil = ref(0);
const tick = ref(Date.now());
const lockedSeconds = computed(() => Math.max(0, Math.ceil((retryUntil.value - tick.value) / 1000)));
const submission = computed(() => loginSubmissionState(busy.value, lockedSeconds.value, humanVisible.value, humanNonce.value, humanAnswer.value));
const bakaidLogin = ref(false);
const pending = ref<BakaIdPending | null>(null);
const pendingLabel = computed(() => pending.value ? (pending.value.username ? `Baka ID @${pending.value.username}` : "Baka ID") : "");
// 从 Baka ID 回来（还没连接邮箱）时，先读出这个身份再显示卡片：说明行只出现一次，不先写一种再换成另一种
const ready = ref(route.query.bakaid !== "unlinked");
let timer = 0;
watch(lockedSeconds, (seconds, previous) => {
  if (!seconds && previous > 0 && humanVisible.value && !humanNonce.value) humanRef.value?.refresh();
});

async function submit(): Promise<void> {
  if (submission.value.disabled) return;
  busy.value = true;
  hint.value = "";
  try {
    const data = await api<{ mailbox: string; csrfToken: string; bakaidLinked?: { username: string } | null; bakaidTaken?: boolean }>("/api/auth/login", {
      method: "POST",
      body: {
        account: account.value,
        password: password.value,
        humanNonce: humanNonce.value,
        humanAnswer: humanAnswer.value,
      },
    });
    session.clear();
    setCsrfToken(data.csrfToken);
    // 只弹一条：连接 Baka ID 的结果并进登录成功的提示里
    if (data.bakaidLinked) toast("已登录，并连接了 Baka ID");
    else if (data.bakaidTaken) toast("已登录；这个 Baka ID 已连接其他邮箱");
    else toast(`已登录 ${data.mailbox}`);
    const redirect = String(route.query.redirect ?? "");
    await router.push(safeMailDestination(redirect));
  } catch (error) {
    if (error instanceof ApiError) {
      hint.value = error.message;
      const data = error.data as
        | { requireHuman?: boolean; humanNonce?: string; humanImage?: string; retryAfterSeconds?: number }
        | null;
      const wasVisible = humanVisible.value;
      const seconds = error.retryAfterSeconds ?? data?.retryAfterSeconds ?? 0;
      if (seconds > 0) retryUntil.value = Date.now() + seconds * 1000;
      if (data?.requireHuman) {
        humanVisible.value = true;
      }
      if (humanVisible.value) {
        humanRef.value?.invalidate();
        humanNonce.value = "";
        humanAnswer.value = "";
        if (wasVisible && !seconds) humanRef.value?.refresh();
      }
    } else {
      hint.value = "登录失败，请稍后再试";
    }
  } finally {
    busy.value = false;
  }
}

async function dropPending(): Promise<void> {
  pending.value = null;
  try { await clearBakaIdPending(); } catch { }
}

/** 地址里带的结果：出错或需要说明时弹一条胶囊通知，不在卡片里放提示框；读完把参数去掉 */
async function announceResult(): Promise<void> {
  const key = String(route.query.bakaid ?? "");
  if (!key) return;
  if (!(key === "unlinked" && pending.value)) {
    const note = BAKAID_RESULTS[key] ?? BAKAID_RESULTS.failed!;
    toast(note.text, BAKAID_TOAST_TONE[note.tone]);
  }
  await router.replace({ query: { ...route.query, bakaid: undefined } });
}

async function loadBakaId(): Promise<void> {
  const config = loadBakaIdConfig().then((value) => { bakaidLogin.value = value.login; }, () => { bakaidLogin.value = false; });
  if (route.query.bakaid === "unlinked") {
    const cap = new Promise((resolve) => window.setTimeout(resolve, 1200));
    await Promise.race([Promise.all([config, loadBakaIdPending().then((value) => { pending.value = value.pending; }, () => { pending.value = null; })]), cap]);
    ready.value = true;
  }
  await config;
  await announceResult();
}

onMounted(async () => {
  timer = window.setInterval(() => { tick.value = Date.now(); }, 1000);
  void loadBakaId();
  try {
    if (await probeLoginSession("mail")) await router.replace(safeMailDestination(route.query.redirect));
  } catch {
    await router.replace({ name: "unavailable", query: { redirect: route.fullPath } });
  }
});

onBeforeUnmount(() => window.clearInterval(timer));
</script>
