import assert from "node:assert/strict";
import test from "node:test";
import { createStagger } from "../src/stagger.ts";
import { aggregate, niceMax, yTicks, monotonePath, resample, lerpValues, xTickIndexes } from "../src/admin/trend.ts";
import { collectUnits, outermost, waveDelay, WAVE_ROW_MS, WAVE_SPAN_MS, type UnitNode } from "../src/admin/entrance.ts";
import { collectCardParts, partOffset, PARTS_START_MS, PARTS_STEP_MS, PARTS_MAX_STEPS, type PartNode } from "../src/cardParts.ts";

test("依次入场：同一批每个晚一步，超过上限不再变长，停一会儿后从头开始", () => {
  const s = createStagger(70, 3, 180);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((i) => s.next(1000 + i)), [0, 70, 140, 210, 210, 210]);
  assert.equal(s.next(1000 + 5 + 181), 0);
  assert.equal(s.next(1000 + 5 + 181 + 50), 70);
  s.reset();
  assert.equal(s.next(0), 0);
});

test("后台入场按位置排时间：越靠下越晚、同一行越靠右越晚，里面的元素不早于外面的卡片，超出范围不再变长", () => {
  const frame = { top: 100, height: 800, left: 280, width: 1000 };
  assert.equal(waveDelay({ top: 100, left: 280 }, frame), 0);
  const card = { top: 300, left: 280 };
  const heading = { top: 324, left: 304 };
  const button = { top: 324, left: 1100 };
  const lower = { top: 700, left: 280 };
  assert.ok(waveDelay(heading, frame) >= waveDelay(card, frame), "卡片里的标题不早于卡片底板");
  assert.ok(waveDelay(button, frame) > waveDelay(heading, frame), "同一行右边的按钮晚于左边的标题");
  assert.ok(waveDelay(lower, frame) > waveDelay(button, frame), "下面一张卡片晚于上面一张卡片里的元素");
  assert.equal(waveDelay({ top: 5000, left: 9000 }, frame), WAVE_SPAN_MS + WAVE_ROW_MS, "首屏以下封顶");
  assert.equal(waveDelay({ top: -400, left: 0 }, frame), 0);
  assert.ok(WAVE_SPAN_MS + WAVE_ROW_MS <= 300, "整页从第一个到最后一个开始，不超过 0.3 秒");
});

const hour = 3_600_000;
const day = new Date(2026, 9, 1, 0, 0, 0).getTime();
const points = Array.from({ length: 48 }, (_, i) => ({ t: day + i * hour, passed: 1, rejected: i % 2, unavailable: 0 }));

test("趋势聚合：24 小时逐小时，7 天每 6 小时，30 天按本地日期，总数不丢", () => {
  const sum = (key: "passed" | "rejected") => (list: { passed: number; rejected: number }[]) => list.reduce((n, b) => n + b[key], 0);
  assert.equal(aggregate(points, "24h").length, 48);
  const six = aggregate(points, "7d");
  assert.equal(six.length, 8);
  assert.equal(sum("passed")(six), 48);
  const days = aggregate(points, "30d");
  assert.equal(days.length, 2);
  assert.equal(sum("rejected")(days), 24);
  assert.equal(days[0]!.end, day + 24 * hour);
});

test("趋势坐标：刻度取整、空数据也有刻度、曲线不冲出范围、补间端点准确", () => {
  assert.equal(niceMax(0), 4);
  assert.equal(niceMax(NaN), 4);
  assert.equal(niceMax(37), 50);
  assert.equal(niceMax(100), 100);
  assert.deepEqual(yTicks(4), [0, 2, 4]);
  assert.deepEqual(yTicks(50), [0, 25, 50]);
  assert.equal(monotonePath([]), "");
  assert.equal(monotonePath([{ x: 1, y: 2 }]), "M1 2");
  const path = monotonePath([{ x: 0, y: 100 }, { x: 10, y: 0 }, { x: 20, y: 100 }, { x: 30, y: 100 }]);
  const ys = [...path.matchAll(/(?:C|,|\s)(-?\d+(?:\.\d+)?)\s(-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[2]));
  assert.ok(ys.every((y) => y >= 0 && y <= 100), `曲线 y 超出范围：${path}`);
  assert.deepEqual(resample([0, 10], 3), [0, 5, 10]);
  assert.deepEqual(lerpValues([0, 10], [10, 20], 0), [0, 10]);
  assert.deepEqual(lerpValues([0, 10], [10, 20], 1), [10, 20]);
  const ticks = xTickIndexes(24, 6);
  assert.ok(ticks.length <= 6 && ticks[0] === 0);
});

type Fake = PartNode & { children: Fake[]; hidden?: boolean };
const el = (tagName: string, className = "", children: Fake[] = [], text = ""): Fake => ({
  tagName, className, children,
  childNodes: [...(text ? [{ nodeType: 3, textContent: text }] : []), ...children.map(() => ({ nodeType: 1, textContent: null }))],
});
const names = (parts: Fake[]) => parts.map((part) => `${part.tagName}${part.className ? "." + part.className : ""}`);

type Node = UnitNode & { tagName: string; className: string; children: Node[]; parentTag?: string; hidden?: boolean };
const matchOne = (node: Node, selector: string): boolean => {
  const part = selector.trim();
  if (part === "dl > div") return node.tagName === "DIV" && node.parentTag === "DL";
  if (part.startsWith(".")) return node.className.split(/\s+/).includes(part.slice(1));
  if (part === "[hidden]") return Boolean(node.hidden);
  if (part.startsWith("[")) return false;
  return node.tagName.toLowerCase() === part.toLowerCase();
};
const node = (tagName: string, className = "", children: Node[] = [], text = ""): Node => {
  const created: Node = {
    tagName, className, children,
    childNodes: [...(text ? [{ nodeType: 3, textContent: text }] : []), ...children.map(() => ({ nodeType: 1, textContent: null }))],
    matches(selector: string) { return selector.split(",").some((part) => matchOne(created, part)); },
  };
  for (const child of children) child.parentTag = tagName;
  return created;
};
const describeUnits = (roots: Node[]) => collectUnits(roots).map((unit) => `${unit.kind}:${unit.element.tagName}${unit.element.className ? "." + unit.element.className.split(" ")[0] : ""}${unit.owner ? `<${unit.owner.element.tagName}` : ""}`);

test("入场单位不靠选择器名单：卡片拆成标题、段落、字段、按钮，表格拆成行，列表拆成项，嵌套卡片自己入场，隐藏和对话框跳过", () => {
  const page = node("DIV", "admin-route-panel", [
    node("SECTION", "managed-page-card", [
      node("DIV", "panel-heading", [node("DIV", "", [node("SPAN", "eyebrow", [], "MAILBOXES"), node("H2", "", [], "全部账号")]), node("BUTTON", "button", [], "刷新")]),
      node("FORM", "form-grid", [node("LABEL", "field", [node("INPUT")], "账号名"), node("DIV", "actions", [node("BUTTON", "button", [], "新建")])]),
      node("DIV", "table-scroll", [node("TABLE", "", [node("THEAD", "", [node("TR")]), node("TBODY", "", [node("TR"), node("TR")])])]),
      node("UL", "hv-routes", [node("LI", "", [], "邮箱登录"), node("LI", "", [], "注册")]),
      node("DIV", "bi-section", [node("H3", "", [], "填写应用信息"), node("DL", "detail-grid", [node("DIV", "", [node("DT", "", [], "邮箱"), node("DD", "", [], "2 个")]), node("DIV", "", [node("DT", "", [], "管理员"), node("DD", "", [], "1 个")])])]),
      node("SECTION", "admin-panel", [node("P", "", [], "嵌套卡片")]),
      Object.assign(node("P", "", [], "隐藏"), { hidden: true }),
      node("DIALOG", "", [node("P", "", [], "对话框")]),
      node("P", "sr-only", [], "读屏文字"),
    ]),
    node("P", "mail-notice", [], "卡片外的提示"),
  ]);
  assert.deepEqual(describeUnits([page]), [
    "card:SECTION.managed-page-card",
    "part:SPAN.eyebrow<SECTION", "part:H2<SECTION", "part:BUTTON.button<SECTION",
    "part:LABEL.field<SECTION", "part:BUTTON.button<SECTION",
    "row:TR<SECTION", "row:TR<SECTION", "row:TR<SECTION",
    "part:LI<SECTION", "part:LI<SECTION",
    "part:H3<SECTION", "part:DIV<SECTION", "part:DIV<SECTION",
    "card:SECTION.admin-panel<SECTION", "part:P<SECTION",
    "part:P.mail-notice",
  ]);
  const units = collectUnits([page]);
  assert.equal(outermost(units.find((unit) => unit.element.tagName === "P" && unit.owner?.element.className === "admin-panel")!).element.className, "managed-page-card");
  assert.equal(collectUnits([page], (candidate) => (candidate.className === "table-scroll" ? "no" : "yes")).filter((unit) => unit.kind === "row").length, 0, "没渲染出来的不算");

  const bar = node("DIV", "admin-page-stack", [node("DIV", "seo-savebar", [node("P", "", [], "有未保存修改"), node("DIV", "actions", [node("BUTTON", "button", [], "保存")])])]);
  assert.deepEqual(collectUnits([bar], () => "yes", (candidate) => candidate.className === "seo-savebar").map((unit) => `${unit.kind}:${unit.element.tagName}${unit.owner ? "<" + unit.owner.kind : ""}`),
    ["box:DIV", "part:P<box", "part:BUTTON<box"], "有底色的容器和里面的内容一起入场，不先露出空框");
});

test("卡片内容单元：统计卡片按图标、标题、数值、说明的顺序，纯容器往里找", () => {
  const stat = el("ARTICLE", "baka-overview-stat", [
    el("SPAN", "baka-overview-stat__icon", [el("SVG")]),
    el("DIV", "", [el("SMALL", "", [], "邮箱账号"), el("STRONG", "", [], "未提供"), el("SPAN", "baka-overview-stat__hint", [], "账号总数")]),
  ]);
  assert.deepEqual(names(collectCardParts(stat)), ["SPAN.baka-overview-stat__icon", "SMALL", "STRONG", "SPAN.baka-overview-stat__hint"]);
});

test("卡片内容单元：跳过嵌套卡片、隐藏元素与对话框，表单项、按钮、表格各算一个，数量有上限", () => {
  const card = el("SECTION", "admin-panel", [
    el("HEADER", "", [el("H2", "", [], "标题"), el("P", "", [], "说明")]),
    el("FORM", "form-grid", [el("LABEL", "", [el("INPUT")], "名称"), el("LABEL", "", [el("INPUT")], "地址"), el("DIV", "actions", [el("BUTTON", "button", [], "保存")])]),
    el("DIV", "table-scroll", [el("TABLE", "", [el("TR")])]),
    el("SECTION", "admin-panel", [el("P", "", [], "嵌套卡片自己入场")]),
    Object.assign(el("P", "", [], "隐藏"), { hidden: true }),
    el("DIALOG", "", [el("P", "", [], "对话框")]),
  ]);
  assert.deepEqual(names(collectCardParts(card)), ["H2", "P", "LABEL", "LABEL", "BUTTON.button", "DIV.table-scroll"]);
  assert.deepEqual(names(collectCardParts(card, (node) => node.tagName !== "P")), ["H2", "LABEL", "LABEL", "BUTTON.button", "DIV.table-scroll"]);
  const many = el("SECTION", "managed-page-card", Array.from({ length: 60 }, () => el("P", "", [], "文字")));
  assert.equal(collectCardParts(many).length, 24);
  assert.equal(collectCardParts(many, () => true, 5).length, 5);
});

test("内容单元的等待时间：先等卡片出现，之后按固定节拍，超过上限不再变长", () => {
  assert.equal(partOffset(0), PARTS_START_MS);
  assert.equal(partOffset(3), PARTS_START_MS + 3 * PARTS_STEP_MS);
  assert.equal(partOffset(99), PARTS_START_MS + PARTS_MAX_STEPS * PARTS_STEP_MS);
});
