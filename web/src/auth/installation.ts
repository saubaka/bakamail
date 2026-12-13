import { api } from "../api/client.ts";

export type InstallationStatus = {
  initialized: boolean;
  defaultIssuer?: string;
  callbackUrl?: string;
  startUrl?: string;
};

export async function readInstallation(signal?: AbortSignal, quiet = false): Promise<InstallationStatus> {
  const status = await api<InstallationStatus>("/api/installation", { signal, quiet });
  if (typeof status.initialized !== "boolean") throw new Error("初始化状态响应不合法");
  return status;
}
