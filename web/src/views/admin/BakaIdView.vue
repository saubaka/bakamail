<template>
  <div class="admin-system-grid bi">
    <section v-motion="{ kind: 'feature' }" class="admin-panel is-wide" :aria-busy="loading || working">
      <div class="panel-heading">
        <div>
          <span class="eyebrow">登录方式</span>
          <h2>接入设置</h2>
          <p>让用户用 Baka ID 登录邮箱，管理员也可以用它登录后台。本站只保存 Baka ID 给出的账号标识，不保存 Baka ID 的密码或令牌。</p>
        </div>
        <span class="badge" :class="[badge.tone, { 'is-pending': !state && !error }]">{{ badge.label }}</span>
      </div>
      <AdminSkeleton v-if="!state && !error" variant="block" height="var(--bi-skeleton-h)" label="正在读取 Baka ID 设置…" />
      <p v-if="error" v-capsule-notice class="form-error" role="alert">{{ error }} <button class="button button--soft" type="button" :disabled="loading" @click="load">重试</button></p>

      <template v-if="state">
        <div class="bi-section">
          <h3>1. 在 Baka ID 登记这个网站</h3>
          <ol class="bi-steps">
            <li>在 Baka ID 的<a :href="`${state.issuer}/developer/new`" target="_blank" rel="noopener noreferrer">注册应用</a>里选择「网站」类型，名称写本站的名字。</li>
            <li>回调地址填下面这一个，逐字一致：</li>
          </ol>
          <div class="bi-copy">
            <code>{{ state.callbackUrl }}</code>
            <button class="button button--soft" type="button" @click="copy(state.callbackUrl, '回调地址已复制')">复制</button>
          </div>
          <ol class="bi-steps" start="3">
            <li>获取的信息：「用户名」与「显示名称」设为可选或必需，用途写「显示在邮箱设置里，方便认出连接的是哪个账号」。本站不需要邮箱等其他信息。</li>
            <li>可选：在应用的「连接设置」里把发起登录地址填为下面这个，用户在 Baka ID 的应用页点「连接」时会直接进入本站的 Baka ID 登录。</li>
          </ol>
          <div class="bi-copy">
            <code>{{ state.startUrl }}</code>
            <button class="button button--soft" type="button" @click="copy(state.startUrl, '发起登录地址已复制')">复制</button>
          </div>
          <p v-if="!state.originConfigured" class="bi-warn" role="status">这两个地址按你现在打开后台的网址生成。正式使用前，请在「SEO 管理」里填写规范网址（或在服务器环境里设置 PUBLIC_ORIGIN），避免用别的网址打开时地址对不上。</p>
        </div>

        <div class="bi-section">
          <h3>2. 填写应用信息</h3>
          <form class="form-grid" @submit.prevent="saveApp">
            <label class="field field--wide">
              <span class="field__label">Baka ID 地址</span>
              <input v-model.trim="issuer" spellcheck="false" autocomplete="off" maxlength="200" :placeholder="state.defaultIssuer" :disabled="working" />
            </label>
            <label class="field">
              <span class="field__label">应用 ID</span>
              <input v-model.trim="clientId" spellcheck="false" autocomplete="off" maxlength="128" placeholder="app_…" :disabled="working" />
            </label>
            <PasswordField v-model="secret" label="应用密钥" autocomplete="off" :wide="false" :placeholder="state.hasSecret ? '已保存，留空则不修改' : 'bid_cs_…'" :disabled="working" />
            <div class="bi-actions field--wide">
              <button v-press-feedback="'submit'" class="button button--primary" type="submit" :disabled="working || !canSave">{{ busy === "save" ? "正在保存…" : "保存" }}</button>
              <button class="button button--soft" type="button" :disabled="working || dirty || !state.clientId || !state.hasSecret" @click="check">{{ busy === "check" ? "正在检查…" : "检查连接" }}</button>
              <span v-if="state.verified" class="bi-inline is-good">连接正常{{ state.verifiedAt ? `（${formatTime(state.verifiedAt)}）` : "" }}</span>
              <span v-else-if="state.clientId && state.hasSecret && !dirty" class="bi-inline">保存后请检查连接</span>
            </div>
          </form>
          <p class="bi-inline bi-foot">检查连接会读取 Baka ID 的发现文件与公钥，并确认应用 ID 和密钥能被认可，不会产生任何登录。密钥加密保存，之后不会再显示。</p>
        </div>

        <div class="bi-section">
          <div class="bi-section__head">
            <h3>3. 开启</h3>
          </div>
          <ul class="bi-rows">
            <li>
              <span><strong>邮箱登录</strong><small>登录页显示「使用 Baka ID 登录」，用户可以在邮箱设置里连接</small></span>
              <label class="bi-switch" :class="{ 'is-locked': !state.verified && !state.enabled }">
                <input type="checkbox" :checked="state.enabled" :disabled="working || (!state.verified && !state.enabled)" aria-label="开启 Baka ID 登录" @change="toggle('enabled', ($event.target as HTMLInputElement).checked)" />
                <span class="bi-switch__track" aria-hidden="true"></span>
              </label>
            </li>
            <li>
              <span><strong>后台登录</strong><small>后台登录页也显示，只有在「安全中心」连接过的管理员可以用；开启二步验证的仍要动态码</small></span>
              <label class="bi-switch">
                <input type="checkbox" :checked="state.adminLogin" :disabled="working" aria-label="后台也可以用 Baka ID 登录" @change="toggle('adminLogin', ($event.target as HTMLInputElement).checked)" />
                <span class="bi-switch__track" aria-hidden="true"></span>
              </label>
            </li>
          </ul>
          <p v-if="state.enabled && !state.verified" class="bi-warn" role="status">应用信息改过，Baka ID 登录已暂停。重新检查连接通过后自动恢复。</p>
          <p v-else-if="!state.verified" class="bi-inline">检查连接通过后才能开启。</p>
        </div>
      </template>
    </section>

    <section v-if="state || !error" v-motion="{ kind: 'compact', delay: 60 }" class="admin-panel is-wide" aria-labelledby="bi-usage-title">
      <div class="panel-heading">
        <div>
          <span class="eyebrow">使用情况</span>
          <h2 id="bi-usage-title">已连接的账号</h2>
        </div>
      </div>
      <dl class="detail-grid">
        <div><dt>邮箱</dt><dd><template v-if="state">{{ state.links.mailboxes }} 个</template><i v-else class="admin-skeleton-inline" aria-hidden="true"></i></dd></div>
        <div><dt>管理员</dt><dd><template v-if="state">{{ state.links.admins }} 个</template><i v-else class="admin-skeleton-inline" aria-hidden="true"></i></dd></div>
      </dl>
      <p class="bi-inline bi-foot">每个邮箱的连接情况在「邮箱账号」里，可以替用户断开。连接邮箱时，用户的邮箱密码会加密保存在本站，断开时删除；管理员重置邮箱密码后，用户要先用新密码登录一次。</p>
      <p v-if="state?.links.otherIssuer" class="bi-warn" role="status">另有 {{ state.links.otherIssuer }} 个连接来自之前设置的 Baka ID 地址，在改回那个地址之前不能使用。</p>
      <div class="bi-actions">
        <button class="button button--danger" type="button" :disabled="working || !state || (!state.clientId && !state.hasSecret)" @click="clearAll">{{ busy === "clear" ? "正在清除…" : "清除设置" }}</button>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ApiError, toast } from "../../api";
import { checkBakaIdSettings, clearBakaIdSettings, loadBakaIdSettings, saveBakaIdSettings, type BakaIdSettings } from "../../api/bakaid";
import PasswordField from "../../components/PasswordField.vue";
import AdminSkeleton from "../../components/admin/AdminSkeleton.vue";
import { confirmDialog } from "../../dialog";

const state = ref<BakaIdSettings | null>(null);
const loading = ref(false);
const busy = ref<"" | "save" | "check" | "toggle" | "clear">("");
const working = computed(() => busy.value !== "");
const error = ref("");
const issuer = ref("");
const clientId = ref("");
const secret = ref("");

const dirty = computed(() => Boolean(state.value) && (issuer.value !== state.value!.issuer || clientId.value !== state.value!.clientId || secret.value !== ""));
const canSave = computed(() => dirty.value && Boolean(issuer.value) && /^[A-Za-z0-9_-]{4,128}$/.test(clientId.value) && (secret.value !== "" || Boolean(state.value?.hasSecret)));
const formatTime = (value: string) => value ? new Date(value).toLocaleString("zh-CN") : "";

const badge = computed(() => {
  const s = state.value;
  if (!s) return { label: error.value ? "未读取" : "读取中", tone: "badge--gray" };
  if (s.active) return { label: s.adminLogin ? "已开启（含后台）" : "已开启", tone: "badge--mint" };
  if (s.enabled) return { label: "已暂停", tone: "badge--gray" };
  if (s.verified) return { label: "连接正常，未开启", tone: "badge--blue" };
  return { label: s.clientId ? "未通过检查" : "未设置", tone: "badge--gray" };
});

function apply(next: BakaIdSettings): void {
  state.value = next;
  issuer.value = next.issuer;
  clientId.value = next.clientId;
  secret.value = "";
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = "";
  try { apply(await loadBakaIdSettings()); }
  catch (reason) { error.value = reason instanceof ApiError ? reason.message : "读取失败，请重试"; }
  finally { loading.value = false; }
}

async function run(kind: typeof busy.value, task: () => Promise<BakaIdSettings>, done = ""): Promise<boolean> {
  busy.value = kind;
  error.value = "";
  try {
    apply(await task());
    if (done) toast(done);
    return true;
  } catch (reason) {
    error.value = reason instanceof ApiError ? reason.message : "操作失败，请稍后再试";
    if (kind === "check") await load();
    return false;
  } finally {
    busy.value = "";
  }
}

async function saveApp(): Promise<void> {
  const body: Parameters<typeof saveBakaIdSettings>[0] = { issuer: issuer.value, clientId: clientId.value };
  if (secret.value) body.secret = secret.value;
  await run("save", () => saveBakaIdSettings(body), "已保存，请检查连接");
}

async function check(): Promise<void> {
  await run("check", () => checkBakaIdSettings(), "连接正常");
}

async function toggle(key: "enabled" | "adminLogin", value: boolean): Promise<void> {
  const ok = await run("toggle", () => saveBakaIdSettings({ [key]: value }), value ? "已开启" : "已关闭");
  if (!ok && state.value) state.value = { ...state.value };
}

async function clearAll(): Promise<void> {
  if (!(await confirmDialog({ title: "清除 Baka ID 设置", message: "清除后 Baka ID 登录立即停止，地址、应用 ID 和密钥都会删除。已有的连接会保留，重新填写同一个应用后可以继续使用。", confirmLabel: "清除", tone: "danger" }))) return;
  await run("clear", () => clearBakaIdSettings(), "已清除");
}

async function copy(text: string, message: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); toast(message); }
  catch { toast("无法复制，请手动选择文字复制"); }
}

onMounted(load);
</script>

<style scoped>
/* 占位高度与读取后三个分区的实际高度一致（桌面约 910px，窄屏约 1380px） */
.bi { --bi-skeleton-h: 910px; }
@media (max-width: 700px) { .bi { --bi-skeleton-h: 1380px; } }
.bi h3 { margin: 0; font-size: 14px; font-weight: 650; }
.bi-section { margin-top: 22px; padding-top: 20px; border-top: 1px solid var(--line); }
.bi-section > h3 { margin-bottom: 12px; }
.bi-section__head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
.bi-steps { margin: 0 0 10px; padding-left: 20px; color: var(--ink-2); font-size: 13.5px; line-height: 1.8; }
.bi-steps a { color: var(--ink); font-weight: 600; }
.bi-copy { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin: 0 0 14px; padding: 10px 12px; border-radius: var(--r-m); background: var(--surface-2); box-shadow: inset 0 0 0 1px var(--line); }
.bi-copy code { flex: 1 1 240px; min-width: 0; color: var(--ink); font-size: 13px; overflow-wrap: anywhere; }
.bi-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-top: 4px; }
.bi-inline { color: var(--ink-2); font-size: 12.5px; line-height: 1.6; overflow-wrap: anywhere; }
.bi-inline.is-good { color: var(--ink); }
.bi-inline.is-good::before { content: ""; display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 50%; background: var(--blue-500); vertical-align: 1px; }
.bi-foot { margin: 12px 0 0; }
.bi-warn { margin: 12px 0 0; padding: 10px 14px; border-radius: var(--r-m); background: var(--warn-bg); color: var(--ink); font-size: 13px; line-height: 1.7; }
.bi-rows { margin: 0; padding: 0; list-style: none; }
.bi-rows li { display: grid; grid-template-columns: minmax(0, 1fr) 46px; align-items: center; gap: 16px; min-height: 60px; padding: 8px; border-radius: var(--r-m); transition: background-color .35s var(--ease); }
.bi-rows li + li { box-shadow: 0 -1px 0 var(--line); }
.bi-rows li:hover { background: var(--surface-2); }
.bi-rows strong { display: block; font-size: 14px; font-weight: 600; }
.bi-rows small { display: block; margin-top: 2px; color: var(--ink-3); font-size: 12.5px; line-height: 1.6; }
.bi-switch { position: relative; display: inline-flex; align-items: center; cursor: pointer; }
.bi-switch.is-locked { opacity: .6; cursor: not-allowed; }
.bi-switch > input { position: absolute !important; width: 1px !important; height: 1px !important; margin: 0 !important; padding: 0 !important; opacity: 0 !important; pointer-events: none !important; }
.bi-switch__track { position: relative; flex: 0 0 auto; width: 46px; height: 28px; border-radius: var(--r-pill); background: var(--chip); box-shadow: inset 0 0 0 1px var(--line-2); transition: background-color var(--t-std) var(--ease), box-shadow var(--t-std) var(--ease); }
.bi-switch__track::after { content: ""; position: absolute; top: 3px; left: 3px; width: 22px; height: 22px; border-radius: 50%; background: var(--surface); box-shadow: var(--shadow-press); transition: transform .5s var(--spring); }
.bi-switch > input:checked + .bi-switch__track { background: var(--blue-400); box-shadow: inset 0 0 0 1px var(--blue-400); }
.bi-switch > input:checked + .bi-switch__track::after { transform: translateX(18px); }
.bi-switch > input:focus-visible + .bi-switch__track { outline: 2px solid var(--blue-400); outline-offset: 3px; }
.bi-switch > input:disabled + .bi-switch__track { opacity: .6; }
.bi .detail-grid { margin-top: 4px; }
@media (max-width: 700px) { .bi-actions .button { flex: 1 1 auto; } }
@media (prefers-reduced-motion: reduce) { .bi-switch__track, .bi-switch__track::after, .bi-rows li { transition: none; } }
</style>
