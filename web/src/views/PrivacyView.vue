<template>
  <div class="intro-page privacy-page">
    <a class="skip-link" href="#main-content">跳到正文</a>
    <header class="intro-header">
      <router-link class="intro-brand" to="/" :aria-label="`${siteInfo.siteName} 首页`"><BrandMark :subtitle="siteInfo.tagline" /></router-link>
      <nav class="intro-nav" aria-label="页面导航">
        <router-link to="/">返回首页</router-link>
        <router-link to="/login">登录邮箱</router-link>
      </nav>
    </header>

    <main id="main-content" class="privacy-main" tabindex="-1">
      <header v-intro-reveal class="privacy-head intro-reveal--split" aria-labelledby="privacy-title">
        <span class="intro-project-name intro-stagger" style="--i: 0">{{ siteInfo.siteName }}</span>
        <h1 id="privacy-title" class="intro-stagger" style="--i: 1">隐私条款</h1>
        <p class="privacy-date intro-stagger" style="--i: 2">更新日期：2026 年 12 月 11 日</p>
        <p class="privacy-lead intro-stagger" style="--i: 3">这里说明 {{ siteInfo.siteName }} 实际收集、保存和发送哪些数据，保存多久，以及怎么删除。</p>
      </header>

      <div class="privacy-sections">
        <section v-intro-reveal class="card privacy-section intro-reveal--split" aria-labelledby="p-mail">
          <h2 id="p-mail" class="intro-stagger" style="--i: 0">账号与邮件</h2>
          <ul class="intro-stagger" style="--i: 1">
            <li>邮箱账号、密码与全部邮件正文、附件和文件夹保存在本站对接的自建 Maddy 邮件服务器上，网页端不单独落盘保存你的历史邮件。</li>
            <li>浏览器不会直接连接邮件服务器，所有收发信、搜索和文件夹操作都由本站后端代为通过 IMAP/SMTP 完成。</li>
            <li>登录期间，为了维持邮件服务器连接和代为发信，你的邮箱密码只保存在服务进程内存里；退出登录、会话失效或服务重启后即清除。</li>
            <li>凭邀请码注册时，选填的“申请理由”仅用于提交前的格式校验，不会写入数据库。</li>
          </ul>
        </section>

        <section v-intro-reveal class="card privacy-section intro-reveal--split" aria-labelledby="p-bakaid">
          <h2 id="p-bakaid" class="intro-stagger" style="--i: 0">Baka ID 登录与连接</h2>
          <p class="privacy-note intro-stagger" style="--i: 1">仅在站点开启并使用 Baka ID 登录或注册时涉及以下内容：</p>
          <ul class="intro-stagger" style="--i: 2">
            <li>请求的信息范围为 <code>openid username name</code>：读取 Baka ID 给本应用的唯一标识（<code>sub</code>）、用户名（必需）和显示名称（可选）；不请求邮箱或头像，每次登录按当次返回更新用户名、显示名称与最近登录时间。</li>
            <li>读取身份后，本站会立即向 Baka ID 请求撤销本次访问令牌，不长期保存 Baka ID 令牌。</li>
            <li>由于网页端需要代你登录 IMAP 邮局，把 Baka ID 连接到邮箱时，本站会将邮箱密码经 AES-256-GCM 加密后保存在本地数据库（按邮箱与 Baka ID 身份派生密钥）。如果在别处修改了密码或管理员重置了密码，保存的加密密码会被清空，直到你用新密码登录一次后重新保存。</li>
            <li>流程中还会短暂保存两类临时记录：跳转校验状态（10 分钟有效，用完作废）和刚验证但尚未关联邮箱的待连接身份（30 分钟有效，可随时手动清除）。</li>
          </ul>
        </section>

        <section v-intro-reveal class="card privacy-section intro-reveal--split" aria-labelledby="p-session">
          <h2 id="p-session" class="intro-stagger" style="--i: 0">登录会话与 Cookie</h2>
          <ul class="intro-stagger" style="--i: 1">
            <li><code>bm_session</code>：邮箱网页会话 Cookie（HttpOnly、SameSite=Lax，默认 7 天有效）。数据库只存它的 HMAC-SHA256 散列、CSRF 令牌、邮箱地址、来源指纹（IP 经站点密钥计算的单向 HMAC，不存原始 IP）、浏览器 User-Agent（最多前 200 字符）、创建时间、最近活跃时间与到期时间。</li>
            <li><code>bm_admin</code>：管理后台会话 Cookie（仅管理员使用，默认无操作 30 分钟过期）。</li>
            <li><code>bm_bakaid</code> 与 <code>bm_bakaid_pending</code>：仅在使用 Baka ID 登录、连接或注册时临时下发（HttpOnly、SameSite=Lax，分别最多 10 分钟和 30 分钟）。</li>
            <li>本站没有广告、统计或第三方跟踪 Cookie。</li>
            <li>浏览器本地存储（<code>localStorage</code>）会保存：当前邮箱的文件夹与最近邮件列表摘要缓存（不含正文与附件，最多 7 天且不超过 2 MB，退出登录时清除）、侧栏展开状态以及动效与性能偏好。这些数据只留在你的浏览器里，不会上传给服务器。</li>
          </ul>
        </section>

        <section v-intro-reveal class="card privacy-section intro-reveal--split" aria-labelledby="p-data">
          <h2 id="p-data" class="intro-stagger" style="--i: 0">网页端保存的数据</h2>
          <ul class="intro-stagger" style="--i: 1">
            <li>通讯录：你手动添加或编辑的联系人姓名、邮箱地址和备注。</li>
            <li>草稿：你在网页端暂存的未发送邮件（不含附件，每个邮箱最多 100 封、单封不超过 512 KB）；重置密码时会清空该邮箱的草稿。</li>
            <li>邮箱设置：列表密度、每页条数、时间格式、预览开关、远程图片策略、桌面通知与提示音开关、邮件签名和语言偏好。</li>
            <li>重置密码申请：你填写的账号名会写入审计日志等待管理员核对，页面不会透露账号是否存在。</li>
          </ul>
        </section>

        <section v-intro-reveal class="card privacy-section intro-reveal--split" aria-labelledby="p-logs">
          <h2 id="p-logs" class="intro-stagger" style="--i: 0">安全记录与保留期限</h2>
          <ul class="intro-stagger" style="--i: 1">
            <li>登录、注册与密码重置记录：记录账号名（及哈希）、来源指纹（IP 经站点密钥计算的截断 HMAC，IPv6 按 <code>/64</code> 网段归并，数据库不存原始 IP）、是否成功、原因与时间，用于防暴力破解与限流，保存 90 天后自动清理。</li>
            <li>已退出的登录会话记录：保存 30 天后自动清理。</li>
            <li>审计日志：记录登录、发信（含收件人地址与邮件 ID，不含正文）、文件夹操作、删信数量、Baka ID 连接与断开、密码重置申请及后台管理操作，用于排查与安全审计，不会自动清理。</li>
            <li>人机验证统计（仅开启 Cloudflare Turnstile 时）：只按小时记录通过、拒绝和不可用次数，不含个人身份，保存 35 天后自动清理。</li>
            <li>反向代理与邮件服务器本身也会按服务器运维配置产生访问和投递日志。</li>
          </ul>
        </section>

        <section v-intro-reveal class="card privacy-section intro-reveal--split" aria-labelledby="p-share">
          <h2 id="p-share" class="intro-stagger" style="--i: 0">数据会发给谁</h2>
          <ul class="intro-stagger" style="--i: 1">
            <li>本站对接的 Maddy 邮件服务器及外部收发件邮件服务器：正常收发邮件所必需，发出的邮件与附件会经 SMTP 投递到对方邮件服务器。</li>
            <li>Baka ID（仅在开启并使用 Baka ID 登录或注册时）：用于身份验证、读取授权的用户名与显示名称，以及验证后撤销访问令牌。</li>
            <li>Cloudflare Turnstile（仅在管理员为登录、注册或密码重置开启时）：浏览器会加载 <code>challenges.cloudflare.com</code> 的验证组件，本站后端会将验证令牌与来访 IP 发给 Cloudflare 核验人机身份。</li>
            <li>邮件中的远程图片：阅读邮件时默认在隔离沙箱内禁用脚本并按你的设置拦截远程图片；仅当你允许加载远程图片时，浏览器才会向对应外部图片地址发起请求。</li>
            <li>除此之外不会向第三方发送你的数据，未接入统计或广告服务。</li>
          </ul>
        </section>

        <section v-intro-reveal class="card privacy-section intro-reveal--split" aria-labelledby="p-admin">
          <h2 id="p-admin" class="intro-stagger" style="--i: 0">管理员能看到什么</h2>
          <ul class="intro-stagger" style="--i: 1">
            <li>后台可以查看邮箱账号列表、邀请码使用情况、登录与限流记录、审计日志（含发信收件人、操作记录和密码重置申请）、已连接的 Baka ID 用户名与连接时间，以及在系统备份中导出站内配置和通讯录。</li>
            <li>管理后台没有读取你邮件正文或查看明文密码的功能；管理员可以重置邮箱密码或删除邮箱账号。需要说明的是，能登录服务器的运维人员在技术上仍可访问邮件服务器存储和本地数据库。</li>
          </ul>
        </section>

        <section v-intro-reveal class="card privacy-section intro-reveal--split" aria-labelledby="p-delete">
          <h2 id="p-delete" class="intro-stagger" style="--i: 0">保存多久、怎么删除</h2>
          <p class="privacy-note intro-stagger" style="--i: 1">除上述 30/35/90 天自动清理项与临时验证记录外，邮箱邮件、草稿、通讯录、偏好设置与关联记录会一直保存到你或管理员删除为止。</p>
          <h3 class="intro-stagger" style="--i: 2">你自己可以删除或清除</h3>
          <ul class="intro-stagger" style="--i: 3">
            <li>邮件与文件夹：在邮箱内删除邮件、清空已删除文件夹或删除自定义文件夹。</li>
            <li>草稿与通讯录：在“草稿”和“通讯录”页面逐条删除。</li>
            <li>Baka ID 连接：在邮箱“设置”页点击断开，会立即删除关联记录以及加密保存的邮箱密码。</li>
            <li>登录会话与本地缓存：退出登录或在“设置”页点击“退出所有设备”即可吊销网页会话；清理浏览器站点数据即可清除本地列表缓存和界面偏好。</li>
          </ul>
          <h3 class="intro-stagger" style="--i: 4">需要联系管理员</h3>
          <ul class="intro-stagger" style="--i: 5">
            <li>删除邮箱账号：管理员删除邮箱时，会一并移除邮局账号及本站数据库里该邮箱的草稿、通讯录、设置、会话和 Baka ID 关联记录。</li>
            <li>重置邮箱密码，或处理历史审计日志与服务器日志。</li>
            <li>在 Baka ID 的“已连接应用”里断开连接不会删除本站的邮箱和数据；已登录的会话仍会有效，直到过期或主动退出。</li>
          </ul>
        </section>

        <section v-intro-reveal class="card privacy-section intro-reveal--split" aria-labelledby="p-contact">
          <h2 id="p-contact" class="intro-stagger" style="--i: 0">联系</h2>
          <p class="privacy-note intro-stagger" style="--i: 1">有疑问或需要删除账号与数据，请联系本站管理员，或通过 Baka ID 上对应的应用页联系开发者。</p>
        </section>
      </div>
    </main>

    <footer class="intro-footer"><div class="intro-footer-links"><router-link to="/">项目介绍</router-link><a :href="repositoryUrl" target="_blank" rel="noopener noreferrer">Github</a><router-link to="/password-reset">重置密码</router-link><router-link to="/privacy">隐私条款</router-link></div><p>© {{ year }} saubaka. BakaMail.</p></footer>
  </div>
</template>

<script setup lang="ts">
import BrandMark from "../components/BrandMark.vue";
import { siteInfo } from "../siteInfo";
import { SEO_REPOSITORY_URL } from "../../../shared/seo";
import { introRevealDirective as vIntroReveal } from "../intro/reveal";

const year = new Date().getFullYear();
const repositoryUrl = SEO_REPOSITORY_URL;
</script>

<style scoped>
.privacy-main { width: min(820px, calc(100% - 64px)); margin-inline: auto; padding: 36px 0 72px; }
.privacy-main:focus { outline: none; }
.privacy-head { margin-bottom: 32px; }
.privacy-head h1 { margin: 0 0 12px; font-size: clamp(32px, 4.2vw, 44px); font-weight: 650; line-height: 1.2; letter-spacing: -.02em; }
.privacy-date { margin: 0 0 10px; color: var(--ink-3); font-size: 13px; }
.privacy-lead { margin: 0; color: var(--ink-2); font-size: 15px; line-height: 1.85; }
.privacy-sections { display: grid; gap: 16px; }
.privacy-section { padding: 24px 28px; }
.privacy-section h2 { margin: 0 0 12px; font-size: 18px; font-weight: 650; line-height: 1.4; }
.privacy-section h3 { margin: 16px 0 8px; color: var(--ink); font-size: 14.5px; font-weight: 650; }
.privacy-note { margin: 0 0 10px; color: var(--ink-2); font-size: 14px; line-height: 1.85; }
.privacy-section > :last-child { margin-bottom: 0; }
.privacy-section ul { display: grid; gap: 8px; margin: 0; padding-left: 20px; color: var(--ink-2); font-size: 14px; line-height: 1.85; }
.privacy-section li { overflow-wrap: anywhere; }
.privacy-section code { padding: 2px 7px; border: 1px solid var(--line); border-radius: var(--r-xs); background: var(--surface-2); color: var(--ink); font-family: var(--font-mono); font-size: 12.5px; }
@media (max-width: 620px) {
  .privacy-main { width: calc(100% - 32px); padding: 24px 0 56px; }
  .privacy-section { padding: 20px 18px; }
}
</style>
