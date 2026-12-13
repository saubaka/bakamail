import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PUBLIC_ROUTE_PATHS, isKnownPublicPath } from "../../shared/publicRoutes.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const privacy = read("../src/views/PrivacyView.vue");
const router = read("../src/router.ts");
const template = privacy.slice(0, privacy.indexOf("<script setup"));
const style = privacy.slice(privacy.indexOf("<style scoped>"));

test("隐私条款页登记为公开路由且挂载前端路由，未知地址仍保持 404 规则", () => {
  assert.ok(PUBLIC_ROUTE_PATHS.includes("/privacy"));
  assert.equal(isKnownPublicPath("/privacy"), true);
  assert.equal(isKnownPublicPath("/privacy/"), true);
  assert.equal(isKnownPublicPath("/privacy/extra"), false);
  assert.match(router, /\{\s*path:\s*"\/privacy",\s*name:\s*"privacy",\s*component:\s*\(\)\s*=>\s*import\("\.\/views\/PrivacyView\.vue"\)\s*\}/);
});

test("首页、登录页、注册页都提供隐私条款入口", () => {
  for (const file of ["../src/views/IntroView.vue", "../src/views/LoginView.vue", "../src/views/RegisterView.vue"]) {
    assert.match(read(file), /<router-link to="\/privacy">隐私条款<\/router-link>/, file);
  }
});

test("隐私条款页复用主题令牌、动态站点名与固定版权行，覆盖真实数据与删除方式", () => {
  const withoutFixed = template.replace("© {{ year }} saubaka. BakaMail.", "");
  assert.doesNotMatch(withoutFixed, /BakaMail/, "除固定版权行外使用站点配置名");
  assert.match(template, /\{\{ siteInfo\.siteName \}\}/);
  assert.match(template, /© \{\{ year \}\} saubaka\. BakaMail\./);
  assert.doesNotMatch(style, /#[\da-f]{3,8}\b|\brgba?\(|\bhsla?\(/i, "样式只用主题令牌");
  assert.equal(style.split("{").length, style.split("}").length, "大括号配对");
  for (const fact of ["bm_session", "bm_bakaid", "openid username name", "AES-256-GCM", "90 天", "30 天", "35 天", "Maddy", "Turnstile"]) {
    assert.ok(template.includes(fact), `隐私条款需说明 ${fact}`);
  }
  assert.doesNotMatch(template, /bm_admin/, "隐私条款不再列出已废弃的独立后台会话 Cookie");
});
