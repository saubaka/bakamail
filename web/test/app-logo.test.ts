import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { ERROR_LOGO_SVG, renderErrorDocument } from "../../shared/errorPage.ts";

const source = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

test("站点 logo（云朵）组件只用浅蓝系主题色：没有底板和外框，颜色全部来自样式里的令牌", () => {
  const logo = source("components/AppLogo.vue");
  assert.match(logo, /<svg class="app-logo" :class="\{ 'is-small': small \}" viewBox="0 0 128 128" aria-hidden="true" focusable="false">/);
  assert.doesNotMatch(logo, /#[0-9a-f]{3,6}|fill="|stroke="/i);
  const css = source("styles/theme/primitives.css");
  assert.ok(logo.includes('<path class="app-logo__cloud" d="M36 94A20 20 0 0 1 38 54.5A27 27 0 0 1 89 50A22 22 0 0 1 92 94Z" />'), "一朵线条云");
  assert.match(logo, /<template v-if="!small">\s*<path class="app-logo__glow" d="M46 76Q52 70 60 72" \/>\s*<path class="app-logo__spark" d="M102 18Q103\.5 26\.5 112 28/, "大尺寸有高光和小星星，小尺寸只留云朵");
  assert.doesNotMatch(logo, /app-logo__bg|app-logo__dot|<circle|<rect|width="128" height="128"/, "没有底板、外框和粉色圆点");
  assert.match(css, /\.app-logo :is\(\.app-logo__cloud, \.app-logo__glow\) \{ fill: none;/);
  assert.match(css, /\.app-logo__cloud \{ stroke: var\(--blue-500\); stroke-width: 8; \}/);
  assert.match(css, /\.app-logo__glow \{ stroke: var\(--blue-300\); stroke-width: 6; \}/);
  assert.match(css, /\.app-logo__spark \{ fill: var\(--blue-400\); stroke: var\(--blue-400\);/);
  assert.match(css, /\.app-logo\.is-small \.app-logo__cloud \{ stroke-width: 12; \}/);
  const logoCss = css.split("\n").filter((line) => line.includes("app-logo")).join("\n");
  assert.doesNotMatch(logoCss, /pink|--bad|--warn/, "logo 不引入粉色等其他颜色");
});

test("品牌位都放了 logo：首页/初始化品牌、后台侧栏、邮箱顶栏、四个登录类页面、错误页", () => {
  assert.match(source("components/BrandMark.vue"), /<AppLogo class="site-brand__logo" \/>/);
  assert.match(source("components/admin/AdminRail.vue"), /<AppLogo class="admin-rail__logo" small \/>/);
  assert.match(source("components/MailWorkspace.vue"), /<span class="workspace-brand"><AppLogo class="workspace-brand__logo" small \/><span>\{\{ siteInfo\.siteName \}\}<\/span><\/span>/);
  for (const file of ["views/LoginView.vue", "views/RegisterView.vue", "views/PasswordResetView.vue", "views/admin/AdminLoginView.vue"]) {
    assert.match(source(file), /<AppLogo class="login-logo" \/>/, file);
  }
  assert.match(source("components/ErrorPage.vue"), /<AppLogo class="ep-logo" small \/>/);
});

test("服务端错误页站点名前有同款 logo；服务端与静态错误页的图标都是新 logo", () => {
  assert.match(ERROR_LOGO_SVG, /^<svg class="ep-logo" viewBox="0 0 128 128" aria-hidden="true"/);
  assert.ok(ERROR_LOGO_SVG.includes('<path d="M36 94A20 20 0 0 1 38 54.5A27 27 0 0 1 89 50A22 22 0 0 1 92 94Z" fill="none" stroke="#8cc2ee" stroke-width="12"'), "加粗的云朵");
  assert.doesNotMatch(ERROR_LOGO_SVG, /f0a0ba|eaf4fc|<circle/, "没有粉点和浅蓝底板");
  const html = renderErrorDocument({ status: 404, siteName: "示例站" });
  assert.match(html, /<p class="ep-site"><svg class="ep-logo"[\s\S]*?<\/svg>示例站<\/p>/);
  assert.match(html, /<link rel="icon" href="data:image\/svg\+xml,/);
  const staticPage = readFileSync(new URL("../../deploy/error-pages/404.html", import.meta.url), "utf8");
  assert.ok(staticPage.includes(encodeURIComponent('<path d="M36 94A20 20 0 0 1 38 54.5A27 27 0 0 1 89 50A22 22 0 0 1 92 94Z" fill="none" stroke="#8cc2ee"')), "静态错误页图标为新 logo");
});
