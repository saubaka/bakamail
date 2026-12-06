import { reactive } from "vue";
import { api } from "./api/client.ts";

// 注册方式：invite 凭邀请码；bakaid 先用 Baka ID 验证身份再开通；closed 不开放。
// 服务器把当前方式写进页面（#bm-register），首屏就显示对应的入口文字，不等接口。
export type RegistrationMode = "invite" | "bakaid" | "closed";
const MODES: readonly string[] = ["invite", "bakaid", "closed"];
const isMode = (value: unknown): value is RegistrationMode => typeof value === "string" && MODES.includes(value);

function injected(): RegistrationMode {
  if (typeof document === "undefined") return "invite";
  try {
    const value = JSON.parse(document.getElementById("bm-register")?.textContent ?? "null")?.mode;
    return isMode(value) ? value : "invite";
  } catch { return "invite"; }
}

export const registration = reactive<{ mode: RegistrationMode }>({ mode: injected() });

export async function refreshRegistrationMode(): Promise<RegistrationMode> {
  try {
    const data = await api<{ mode: string }>("/api/auth/registration", { quiet: true });
    if (isMode(data.mode)) registration.mode = data.mode;
  } catch { }
  return registration.mode;
}
