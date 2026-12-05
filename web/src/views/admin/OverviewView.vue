<template>
  <div class="baka-overview">
    <section v-motion="{ kind: 'feature' }" class="admin-panel baka-overview__intro" aria-labelledby="overview-title">
      <div>
        <p class="baka-overview__eyebrow">BAKAMAIL · 管理概览</p>
        <h2 id="overview-title">运行摘要</h2>
        <p>从这里查看当前统计、登录防护和常用管理入口。</p>
      </div>
      <button class="button button--soft" type="button" :disabled="loading" @click="loadOverview">
        {{ loading && overview ? "正在刷新…" : "刷新数据" }}
      </button>
    </section>

    <p v-if="error" class="mail-notice baka-overview__error" role="alert">
      {{ error }}<span v-if="overview">下方保留的是上次成功加载的数据。</span>
      <button class="button button--soft" type="button" :disabled="loading" @click="loadOverview">重试</button>
    </p>
    <p v-if="!overview && !error" class="sr-only" role="status">正在读取运行摘要…</p>

    <div v-if="overview || !error" class="baka-overview__stats" aria-label="运行统计" :aria-busy="overview ? 'false' : 'true'">
      <article
        v-for="metric in metrics"
        :key="metric.title"
        class="baka-overview-stat"
        :class="{ 'is-alert': metric.alert, 'is-unavailable': !metric.available }"
      >
        <span class="baka-overview-stat__icon" aria-hidden="true"><AdminIcon :name="metric.icon" :size="20" /></span>
        <div>
          <small>{{ metric.title }}</small>
          <strong><span v-if="overview">{{ metric.available ? metric.value : "未提供" }}</span><i v-else class="admin-skeleton-inline" aria-hidden="true"></i></strong>
          <span class="baka-overview-stat__hint">{{ metric.hint }}</span>
        </div>
      </article>
    </div>

    <div v-if="overview || !error" class="baka-overview__details">
      <section v-motion="{ kind: 'compact', delay: 60 }" class="admin-panel baka-overview-panel" aria-labelledby="overview-system-title">
        <div class="baka-overview-panel__heading">
          <div>
            <p class="baka-overview__eyebrow">系统信息</p>
            <h3 id="overview-system-title">统计与安全</h3>
          </div>
          <span v-if="overview" class="baka-overview__status" :class="{ 'is-alert': alertReached }">
            {{ error ? "上次数据" : alertReached ? "需要关注" : "已更新" }}
          </span>
        </div>
        <div class="baka-overview__system-items">
          <div>
            <span>邮件统计</span>
            <template v-if="overview">
              <strong>{{ overview.statsAvailable ? "可用" : "未提供" }}</strong>
              <small>{{ overview.statsAvailable ? "来自邮局数据目录" : "当前没有挂载邮局数据目录" }}</small>
            </template>
            <template v-else><i class="admin-skeleton-inline" aria-hidden="true"></i><i class="admin-skeleton-inline admin-skeleton-inline--wide" aria-hidden="true"></i></template>
          </div>
          <div>
            <span>邮局操作方式</span>
            <strong v-if="overview">{{ runnerLabel }}</strong>
            <i v-else class="admin-skeleton-inline" aria-hidden="true"></i>
            <small>此项不代表投递健康检查</small>
          </div>
          <div>
            <span>登录防护</span>
            <template v-if="overview">
              <strong>{{ alertReached ? "达到告警阈值" : "未达到告警阈值" }}</strong>
              <small>过去 15 分钟失败 {{ overview.loginFailures15m }} 次，阈值 {{ overview.failureAlertThreshold }} 次</small>
            </template>
            <template v-else><i class="admin-skeleton-inline" aria-hidden="true"></i><i class="admin-skeleton-inline admin-skeleton-inline--wide" aria-hidden="true"></i></template>
          </div>
        </div>
        <p v-if="overview && !overview.statsAvailable" class="mail-notice">统计不可用不代表没有账号或邮件，请到服务器上检查数据目录是否已挂载。</p>
      </section>

      <section v-motion="{ kind: 'compact', delay: 100 }" class="admin-panel baka-overview-panel" aria-labelledby="overview-actions-title">
        <div class="baka-overview-panel__heading">
          <div>
            <p class="baka-overview__eyebrow">快捷操作</p>
            <h3 id="overview-actions-title">前往管理</h3>
          </div>
        </div>
        <div class="baka-overview__quick-actions">
          <router-link v-for="action in quickActions" :key="action.to.name" :to="action.to">
            <AdminIcon :name="action.icon" :size="18" />
            <span class="baka-overview__label">{{ action.label }}</span>
            <span class="baka-overview__arrow" aria-hidden="true"><AdminIcon name="chevron" :size="16" /></span>
          </router-link>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { api } from "../../api";
import { useAdminSessionStore } from "../../stores/adminSession";
import { ADMIN_PAGE_PATHS } from "../../../../shared/adminPaths";
import AdminIcon from "../../components/admin/AdminIcon.vue";
import type { IconName } from "../../admin/navModel";

type Overview = {
  accounts: number;
  messages: number;
  unseen: number;
  queueLength: number;
  recentFailures: number;
  loginFailures15m: number;
  failureAlertThreshold: number;
  statsAvailable: boolean;
  maddyRunner: string;
};

const session = useAdminSessionStore();
const overview = ref<Overview | null>(null);
const error = ref("");
const loading = ref(false);
let mounted = true;

const alertReached = computed(() => Boolean(
  overview.value && overview.value.failureAlertThreshold > 0 &&
  overview.value.loginFailures15m >= overview.value.failureAlertThreshold,
));
const runnerLabel = computed(() => {
  if (overview.value?.maddyRunner === "docker-exec") return "Docker 容器";
  if (overview.value?.maddyRunner === "local") return "本机";
  if (overview.value?.maddyRunner === "disabled") return "未启用";
  return "未说明";
});
type Metric = { title: string; value: number; hint: string; icon: IconName; available: boolean; alert: boolean };
// 读取前也按同样的六格排好（标题、图标、说明是固定的），只有数字先用占位，数据到了原地换上
const PLACEHOLDER: Overview = { accounts: 0, messages: 0, unseen: 0, queueLength: 0, recentFailures: 0, loginFailures15m: 0, failureAlertThreshold: 0, statsAvailable: true, maddyRunner: "" };
const metrics = computed<Metric[]>(() => {
  const data = overview.value ?? PLACEHOLDER;
  return [
    { title: "邮箱账号", value: data.accounts, hint: "账号总数", icon: "accounts", available: data.statsAvailable, alert: false },
    { title: "邮件总数", value: data.messages, hint: "全部文件夹合计", icon: "mail", available: data.statsAvailable, alert: false },
    { title: "未读邮件", value: data.unseen, hint: "所有账号合计", icon: "unread", available: data.statsAvailable, alert: false },
    { title: "出站队列", value: data.queueLength, hint: "待投递任务", icon: "send", available: data.statsAvailable, alert: false },
    { title: "15 分钟失败", value: data.loginFailures15m, hint: overview.value ? `告警阈值 ${data.failureAlertThreshold}` : "告警阈值", icon: "alert", available: true, alert: alertReached.value },
    { title: "24 小时失败", value: data.recentFailures, hint: "登录与注册失败", icon: "clock", available: true, alert: false },
  ];
});
type QuickAction = { to: { name: string }; label: string; icon: IconName; permission: string };
const quickActionList: QuickAction[] = [
  { to: { name: 'admin-accounts' }, label: "邮箱账号", icon: "accounts", permission: "mail.account.read" },
  { to: { name: 'admin-invites' }, label: "邀请码", icon: "invites", permission: "mail.invite.read" },
  { to: { name: 'admin-mail-ops' }, label: "邮件运维", icon: "ops", permission: "mail.queue.read" },
  { to: { name: 'admin-security' }, label: "安全中心", icon: "security", permission: "system.audit.read" },
];
const quickActions = computed(() => quickActionList.filter((action) => session.can(action.permission)));

async function loadOverview(): Promise<void> {
  if (loading.value) return;
  loading.value = true;
  error.value = "";
  try {
    const next = await api<Overview>("/api/admin/overview");
    if (mounted) overview.value = next;
  } catch (caught) {
    if (mounted) error.value = caught instanceof Error ? caught.message : "加载失败";
  } finally {
    if (mounted) loading.value = false;
  }
}

onMounted(() => { void loadOverview(); });
onUnmounted(() => { mounted = false; });
</script>
