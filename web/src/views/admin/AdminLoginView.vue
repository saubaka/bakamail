<template>
  <div class="login-page">
    <main id="main-content" class="login-main" tabindex="-1">
      <section v-motion="{ kind: 'feature', reversible: false }" class="login-card card" aria-labelledby="admin-login-title">
        <header class="login-heading">
          <AppLogo class="login-logo" />
          <span class="login-product-name">{{ siteInfo.siteName }}</span>
          <h1 id="admin-login-title">登录后台</h1>
          <p>{{ step === "totp" ? (viaBakaId ? "Baka ID 已确认身份，请再输入验证器应用里的 6 位数字。" : "密码已通过，请再输入验证器应用里的 6 位数字。") : "请使用管理员账号登录。" }}</p>
        </header>
        <form class="form-grid auth-form login-form" novalidate @submit.prevent="submit">
          <template v-if="step === 'password'">
            <label class="field field--wide">
              <span class="field__label">管理员账号</span>
              <input v-model="username" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="请输入管理员账号" />
            </label>
            <PasswordField v-model="password" />
            <HumanCheck
              v-if="humanVisible"
              ref="humanRef"
              v-model:nonce="humanNonce"
              v-model:answer="humanAnswer"
              admin
            />
          </template>
          <template v-else>
            <label class="field field--wide">
              <span class="field__label">二步验证码</span>
              <input v-model="totpCode" autocomplete="one-time-code" inputmode="text" autocapitalize="none" spellcheck="false" maxlength="20" placeholder="6 位数字，或一个恢复码" />
              <small>手机上的验证器应用每 30 秒换一次数字。设备不在身边时，可以输入一个还没用过的恢复码。</small>
            </label>
            <button class="button button--soft field--wide" type="button" :disabled="busy" @click="backToPassword">重新输入账号和密码</button>
          </template>
          <p v-if="hint" v-capsule-notice class="field-error field--wide" role="alert">{{ hint }}</p>
          <p v-if="lockedSeconds > 0" class="hint-line field--wide">请等待冷却结束。验证码不能提前解除冷却。</p>
          <button v-press-feedback="'submit'" class="button login-submit action-submit field--wide" type="submit" :disabled="submission.disabled" :aria-busy="busy">
            <span class="action-submit__spinner" aria-hidden="true" /><span>{{ busy ? "正在登录…" : lockedSeconds > 0 ? `${lockedSeconds} 秒后可重试` : step === "totp" ? "确认登录" : "登录后台" }}</span>
          </button>
        </form>
        <div v-if="bakaidAdmin && step === 'password'" class="login-alt">
          <span class="login-alt__or" aria-hidden="true">或</span>
          <BakaIdButton :busy="bakaidBusy" :disabled="busy" @click="startBakaId" />
        </div>
        <nav class="login-secondary-nav" aria-label="其他入口">
          <router-link to="/login">返回邮箱登录</router-link>
          <router-link to="/">了解 {{ siteInfo.siteName }}</router-link>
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
import AppLogo from "../../components/AppLogo.vue";
import RepositoryNote from "../../components/RepositoryNote.vue";
import { probeLoginSession } from "../../auth/sessionProbe";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import HumanCheck from "../../components/HumanCheck.vue";
import PasswordField from "../../components/PasswordField.vue";
import { ApiError, api, setCsrfToken, toast } from "../../api";
import { loginSubmissionState } from "../../auth/loginState";
import { useAdminSessionStore } from "../../stores/adminSession";
import { ADMIN_LOGIN_PATH, safeAdminDestination } from "../../../../shared/adminPaths";
import BakaIdButton from "../../components/BakaIdButton.vue";
import { BAKAID_RESULTS, BAKAID_TOAST_TONE, loadBakaIdConfig, startAdminBakaIdLogin } from "../../api/bakaid";
import { goToBakaId, takeBakaIdTicket } from "../../auth/bakaidNavigation";
import { siteInfo } from "../../siteInfo";

const router = useRouter();
const route = useRoute();
const session = useAdminSessionStore();
const year = new Date().getFullYear();
const username = ref("");
const password = ref("");
const humanNonce = ref("");
const humanAnswer = ref("");
const humanVisible = ref(true);
const step = ref<"password" | "totp">("password");
const ticket = ref("");
const totpCode = ref("");
const hint = ref("");
const busy = ref(false);
const humanRef = ref<InstanceType<typeof HumanCheck> | null>(null);
const retryUntil = ref(0);
const tick = ref(Date.now());
const lockedSeconds = computed(() => Math.max(0, Math.ceil((retryUntil.value - tick.value) / 1000)));
const submission = computed(() => {
  const base = loginSubmissionState(busy.value, lockedSeconds.value, step.value === "password" && humanVisible.value, humanNonce.value, humanAnswer.value);
  return step.value === "totp" ? { ...base, disabled: base.disabled || totpCode.value.trim().length < 6 } : base;
});
const bakaidAdmin = ref(false);
const bakaidBusy = ref(false);
const viaBakaId = ref(false);
const bakaidResult = ref(String(route.query.bakaid ?? ""));
const bakaidNote = computed(() => {
  const key = bakaidResult.value;
  if (!key || key === "totp") return null;
  if (key === "unlinked") return { tone: "info" as const, text: "这个 Baka ID 没有连接后台账号。请先用密码登录后台，在「安全中心」里连接" };
  return BAKAID_RESULTS[key] ?? BAKAID_RESULTS.failed!;
});
let timer = 0;
watch(lockedSeconds, (seconds, previous) => {
  if (!seconds && previous > 0 && !humanNonce.value) humanRef.value?.refresh();
});

async function startBakaId(): Promise<void> {
  bakaidBusy.value = true;
  hint.value = "";
  try {
    const { url } = await startAdminBakaIdLogin(ADMIN_LOGIN_PATH);
    goToBakaId(url);
  } catch (error) {
    hint.value = error instanceof ApiError ? error.message : "暂时无法前往 Baka ID，请稍后再试";
    bakaidBusy.value = false;
  }
}

/** Baka ID 确认身份后，开启了二步验证的管理员带着票据回到这里 */
function resumeFromBakaId(): void {
  const value = takeBakaIdTicket();
  if (!value) return;
  ticket.value = value;
  step.value = "totp";
  viaBakaId.value = true;
  humanVisible.value = false;
  totpCode.value = "";
}

function backToPassword(): void {
  viaBakaId.value = false;
  step.value = "password";
  ticket.value = "";
  totpCode.value = "";
  password.value = "";
  humanNonce.value = "";
  humanAnswer.value = "";
  humanVisible.value = true;
}

async function finishLogin(data: { csrfToken: string }): Promise<void> {
  session.clear();
  setCsrfToken(data.csrfToken, "admin");
  await router.push(safeAdminDestination(route.query.redirect));
}

async function submit(): Promise<void> {
  if (submission.value.disabled) return;
  busy.value = true;
  hint.value = "";
  try {
    if (step.value === "totp") {
      await finishLogin(await api<{ csrfToken: string; role: string }>("/api/admin/auth/login/totp", {
        method: "POST",
        body: { ticket: ticket.value, code: totpCode.value.trim() },
      }));
      return;
    }
    const data = await api<{ csrfToken: string; role: string } & { totpRequired?: boolean; ticket?: string }>("/api/admin/auth/login", {
      method: "POST",
      body: {
        username: username.value,
        password: password.value,
        humanNonce: humanNonce.value,
        humanAnswer: humanAnswer.value,
      },
    });
    if (data.totpRequired && data.ticket) {
      ticket.value = data.ticket;
      step.value = "totp";
      password.value = "";
      humanNonce.value = "";
      humanAnswer.value = "";
      humanVisible.value = false;
      totpCode.value = "";
      return;
    }
    await finishLogin(data);
  } catch (error) {
    if (error instanceof ApiError) {
      hint.value = error.message;
      const payload = error.data as { requireHuman?: boolean; humanNonce?: string; retryAfterSeconds?: number } | null;
      const seconds = error.retryAfterSeconds ?? payload?.retryAfterSeconds ?? 0;
      if (seconds > 0) retryUntil.value = Date.now() + seconds * 1000;
      if (step.value === "totp") {
        totpCode.value = "";
        if (error.status === 401 && /超时|失效|不可用/.test(error.message)) backToPassword();
        return;
      }
      humanNonce.value = "";
      humanAnswer.value = "";
      humanRef.value?.invalidate();
      if (!seconds && error.code !== "source_blocked") humanRef.value?.refresh();
    } else {
      hint.value = "登录失败，请稍后再试";
    }
  } finally {
    busy.value = false;
  }
}

onMounted(async () => {
  timer = window.setInterval(() => { tick.value = Date.now(); }, 1000);
  // 地址里的 ?bakaid=… 弹一条胶囊通知后去掉（和邮箱登录页一样）；# 后面的一次性票据已在读取时去掉
  resumeFromBakaId();
  const note = bakaidNote.value;
  if (note) {
    toast(note.text, BAKAID_TOAST_TONE[note.tone]);
    void router.replace({ query: { ...route.query, bakaid: undefined } });
  }
  void loadBakaIdConfig().then((config) => { bakaidAdmin.value = config.adminLogin; }, () => { bakaidAdmin.value = false; });
  try {
    if (await probeLoginSession("admin")) await router.replace(safeAdminDestination(route.query.redirect));
  } catch {
    await router.replace({ name: "unavailable", query: { redirect: route.fullPath } });
  }
});

onBeforeUnmount(() => window.clearInterval(timer));
</script>

<style scoped>
.hint-line { margin: 14px 0 0; color: var(--ink-3); font-size: 12.5px; text-align: center; }
</style>
