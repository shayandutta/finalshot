import type { AdminMe, MediaAssetView } from "@frameloop/shared";
import { API_URL, ApiError } from "./api";

/** Admin calls use the httpOnly session cookie (credentials: "include"), never the dev token. */
async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    credentials: "include",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const m = data?.issues?.length ? data.issues.map((i: { message: string }) => i.message).join("; ") : typeof data?.message === "string" ? data.message : `request failed (${res.status})`;
    throw new ApiError(m, res.status);
  }
  return data as T;
}

export const adminApi = {
  login: (email: string, password: string) => request<AdminMe>("POST", "/admin/auth/login", { email, password }),
  me: () => request<AdminMe>("GET", "/admin/auth/me"),
  changePassword: (currentPassword: string, newPassword: string) => request<{ ok: true }>("POST", "/admin/auth/change-password", { currentPassword, newPassword }),
  logout: () => request<{ ok: true }>("POST", "/admin/auth/logout"),
  logoutAll: () => request<{ ok: true }>("POST", "/admin/auth/logout-all"),
  media: (kind?: string, q?: string) => request<MediaAssetView[]>("GET", `/admin/media?${new URLSearchParams({ ...(kind ? { kind } : {}), ...(q ? { q } : {}) })}`),
  createUpload: (f: File) => request<{ id: string; uploadUrl: string; contentType: string }>("POST", "/admin/media/uploads", { filename: f.name, mimeType: f.type, sizeBytes: f.size }),
  completeUpload: (id: string) => request<MediaAssetView>("POST", `/admin/media/${id}/complete`),
  updateMedia: (id: string, body: { altText?: string; credit?: string | null }) => request<MediaAssetView>("PATCH", `/admin/media/${id}`, body),
};

/** PUT straight to MinIO with progress (fetch has no upload progress; XHR does). */
export function putWithProgress(url: string, file: File, contentType: string, onProgress: (p: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => (xhr.status < 300 ? resolve() : reject(new Error(`upload failed (${xhr.status})`)));
    xhr.onerror = () => reject(new Error("upload failed (network)"));
    xhr.send(file);
  });
}
