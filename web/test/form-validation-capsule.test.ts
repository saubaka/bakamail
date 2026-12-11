import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { describeValidationError, initializeThemeValidation, summarizeValidationErrors } from "../src/themeControls.ts";

type FakeValidity = Partial<ValidityState>;
type FakeControlOptions = {
  tagName?: string;
  type?: string;
  label?: string;
  fieldLabel?: string;
  ariaLabel?: string;
  min?: string;
  max?: string;
  minLength?: number;
  maxLength?: number;
  validationMessage?: string;
  validity?: FakeValidity;
  connected?: boolean;
};

function fakeControl(options: FakeControlOptions = {}) {
  const attributes = new Map<string, string>();
  if (options.ariaLabel) attributes.set("aria-label", options.ariaLabel);
  let focused = 0;
  let afterCalls = 0;
  const control = {
    tagName: options.tagName ?? "INPUT",
    type: options.type ?? "text",
    min: options.min ?? "",
    max: options.max ?? "",
    minLength: options.minLength ?? -1,
    maxLength: options.maxLength ?? -1,
    validationMessage: options.validationMessage ?? "",
    validity: { valid: false, ...options.validity } as ValidityState,
    isConnected: options.connected ?? true,
    classList: { contains: () => false },
    labels: options.label ? [{ textContent: options.label }] : [],
    closest(selector: string) {
      if (selector === "#app") return {};
      if (selector === "label" && options.fieldLabel && !options.label) return { querySelector: () => ({ textContent: options.fieldLabel }) };
      if (selector === ".field" && options.fieldLabel) return { querySelector: () => ({ textContent: options.fieldLabel }) };
      return null;
    },
    getAttribute: (name: string) => attributes.get(name) ?? null,
    setAttribute: (name: string, value: string) => { attributes.set(name, value); },
    removeAttribute: (name: string) => { attributes.delete(name); },
    after() { afterCalls++; },
    focus() { focused++; },
    get focused() { return focused; },
    get afterCalls() { return afterCalls; },
    attributes,
  };
  return control;
}

test("表单原生校验文案转中文：缺失、邮箱、范围、步进、自定义与多字段汇总", () => {
  assert.equal(describeValidationError(fakeControl({ fieldLabel: "账号名", validity: { valueMissing: true } }) as never), "请填写账号名");
  assert.equal(describeValidationError(fakeControl({ fieldLabel: "收件人（多个用逗号分隔）", validity: { valueMissing: true } }) as never), "请填写收件人");
  assert.equal(describeValidationError(fakeControl({ tagName: "SELECT", fieldLabel: "角色", validity: { valueMissing: true } }) as never), "请选择角色");
  assert.equal(describeValidationError(fakeControl({ type: "email", fieldLabel: "邮箱地址", validity: { typeMismatch: true } }) as never), "邮箱地址格式不正确");
  assert.equal(describeValidationError(fakeControl({ type: "number", fieldLabel: "邮箱登录 · 失败上限", min: "3", validity: { rangeUnderflow: true } }) as never), "邮箱登录 · 失败上限不能小于 3");
  assert.equal(describeValidationError(fakeControl({ type: "number", fieldLabel: "有效期（小时）", max: "720", validity: { rangeOverflow: true } }) as never), "有效期（小时）不能大于 720");
  assert.equal(describeValidationError(fakeControl({ type: "number", fieldLabel: "次数上限", validity: { stepMismatch: true } }) as never), "次数上限请填写整数");
  assert.equal(describeValidationError(fakeControl({ type: "number", fieldLabel: "次数上限", validity: { badInput: true } }) as never), "次数上限请填写有效数字");
  assert.equal(describeValidationError(fakeControl({ fieldLabel: "密码", minLength: 10, validity: { tooShort: true } }) as never), "密码至少需要 10 个字符");
  assert.equal(describeValidationError(fakeControl({ fieldLabel: "账号", validationMessage: "自定义错误", validity: { customError: true } }) as never), "自定义错误");

  const a = fakeControl({ fieldLabel: "账号名", validity: { valueMissing: true } });
  const b = fakeControl({ fieldLabel: "初始密码", validity: { valueMissing: true } });
  assert.equal(summarizeValidationErrors([a as never, b as never]), "请填写账号名、初始密码");

  const many = ["初始化密钥", "管理员账号名", "管理员密码", "再次输入密码", "管理员后台路径"]
    .map((fieldLabel) => fakeControl({ fieldLabel, validity: { valueMissing: true } }) as never);
  assert.equal(summarizeValidationErrors(many), "请先填写初始化密钥、管理员账号名等 5 项必填内容");

  const badEmail = fakeControl({ type: "email", fieldLabel: "邮箱地址", validity: { typeMismatch: true } });
  assert.equal(summarizeValidationErrors([badEmail as never, b as never]), "邮箱地址格式不正确");
});

test("一次提交多个空字段合并为一条胶囊通知、聚焦首项、不插入任何节点，表单 reset 时清理 aria-invalid", async () => {
  const previous = globalThis.document;
  const listeners = new Map<string, (event: unknown) => void>();
  const reported: string[] = [];
  const account = fakeControl({ fieldLabel: "账号名", validity: { valueMissing: true } });
  const password = fakeControl({ fieldLabel: "初始密码", validity: { valueMissing: true } });
  globalThis.document = {
    addEventListener: (name: string, listener: (event: unknown) => void) => listeners.set(name, listener),
    removeEventListener() {},
  } as unknown as Document;

  try {
    const dispose = initializeThemeValidation((message) => { reported.push(message); });
    let prevented = 0;
    listeners.get("invalid")!({ target: account, preventDefault() { prevented++; } });
    await Promise.resolve();
    listeners.get("invalid")!({ target: password, preventDefault() { prevented++; } });
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(prevented, 2);
    assert.equal(account.afterCalls, 0);
    assert.equal(password.afterCalls, 0);
    assert.equal(account.focused, 1);
    assert.equal(password.focused, 0);
    assert.deepEqual(reported, ["请填写账号名、初始密码"]);
    assert.equal(account.attributes.get("aria-invalid"), "true");
    assert.equal(password.attributes.get("aria-invalid"), "true");

    listeners.get("reset")!({ target: { elements: [account, password] } });
    assert.equal(account.attributes.has("aria-invalid"), false);
    assert.equal(password.attributes.has("aria-invalid"), false);
    dispose();
  } finally {
    globalThis.document = previous;
  }
});

test("全局排查：所有视图与组件不再有破坏布局的红字行内报错，field-error / form-error 全部接入胶囊通知", () => {
  const root = new URL("../src/", import.meta.url);
  const walk = (dir: URL, prefix = ""): { path: string; content: string }[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const next = `${prefix}${entry.name}`;
      if (entry.isDirectory()) return walk(new URL(`${entry.name}/`, dir), `${next}/`);
      if (!entry.name.endsWith(".vue") && !entry.name.endsWith(".css")) return [];
      return [{ path: next, content: readFileSync(new URL(entry.name, dir), "utf8") }];
    });

  for (const file of walk(root)) {
    for (const forbidden of ["themed-field-error", "dialog-problem", "appearance-state", "password-entry__caps", "hv-inline is-bad", "hv-inline.is-bad"]) {
      assert.equal(file.content.includes(forbidden), false, `${file.path} 不应再包含行内红字报错 ${forbidden}`);
    }
    if (!file.path.endsWith(".vue")) continue;
    const template = file.content.slice(0, file.content.indexOf("<script"));
    for (const tag of template.match(/<[a-zA-Z][^>]*class="[^"]*\b(?:field-error|form-error)\b[^"]*"[^>]*>/g) ?? []) {
      assert.match(tag, /\bv-capsule-notice\b/, `${file.path} 的报错标签必须使用 v-capsule-notice: ${tag}`);
    }
  }
});
