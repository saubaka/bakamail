import { ApiError } from "../api/client.ts";
import { SessionSupersededError } from "./sessionRequests.ts";
import { safeAdminDestination } from "../../../shared/adminPaths.ts";

export function adminNotFoundDestination(destination: string) {
  const path = destination.split(/[?#]/, 1)[0] || "/admin";
  return { name: "not-found", params: { pathMatch: path.replace(/^\/+/, "").split("/") }, replace: true as const };
}

export function adminSessionExpiredDestination() {
  return { name: "login", query: { redirect: "/mail", reason: "session" }, replace: true as const };
}

export async function checkAdminEntry(
  restore: () => Promise<unknown>,
  clear: () => void,
  fromAdmin: boolean,
  destination: string,
) {
  try {
    await restore();
    return true as const;
  } catch (error) {
    if (error instanceof SessionSupersededError) return false as const;
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      clear();
      if (error.status === 401 && fromAdmin) return adminSessionExpiredDestination();
      return adminNotFoundDestination(destination);
    }
    return { name: "unavailable", query: { redirect: safeAdminDestination(destination) } };
  }
}
