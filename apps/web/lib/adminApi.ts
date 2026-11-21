import type { AdminMe, LandingDoc, MediaAssetView } from "@frameloop/shared";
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

export interface GoldenLedgerEntry { id: string; label: string; ok: boolean | null; detail: string }
export interface GoldenIdeaRun {
  ideaId: string; dir: string; title: string; text: string; aspect: string; durationSec: number; kind: string; mode: string; status: string; error?: string; hasFilm: boolean;
  keyframes: string[]; clips: { shotId: string; file: string; sheet: string }[];
  ledger: GoldenLedgerEntry[]; metrics: { locksPassed: number; locksTotal: number; duplicateKeyframes: number; mainSubjectStills: number; costUsd: number; minutes: number; filmPassed?: number; filmTotal?: number } | null; diff: string[];
  rating: { rating: number | null; notes: string; flowOk: boolean | null } | null;
  storyboard: { shotId: string; file: string | null; beat: string | null; camera: string; durationSec: number; text: string }[];
  filmProblems: string[] | null;
  galleryShots: { index: number; durationSec: number; size?: string; cameraMove: string; action?: string; file: string }[] | null;
}
export interface GoldenGalleryItem { id: string; source: string; description: string; ideaId: string | null; url: string; createdAt: string }
export const goldenFileUrl = (runId: string, path: string) => `${API_URL}/admin/golden/file?${new URLSearchParams({ run: runId, path })}`;

export const adminApi = {
  goldenRuns: () => request<{ runId: string; ideas: GoldenIdeaRun[] }[]>("GET", "/admin/golden/runs"),
  goldenRate: (runId: string, ideaId: string, rating: number, notes: string) => request("PUT", "/admin/golden/ratings", { runId, ideaId, rating, notes }),
  goldenFlow: (runId: string, ideaId: string, flowOk: boolean) => request("PUT", "/admin/golden/flow", { runId, ideaId, flowOk }),
  goldenGallery: () => request<GoldenGalleryItem[]>("GET", "/admin/golden/gallery"),
  goldenGalleryUpload: (f: File, source: string, description: string) => request<{ id: string; uploadUrl: string; contentType: string }>("POST", "/admin/golden/gallery/uploads", { filename: f.name, mimeType: f.type, sizeBytes: f.size, source, description }),
  goldenGalleryComplete: (id: string) => request("POST", `/admin/golden/gallery/${id}/complete`),
  goldenGalleryEdit: (id: string, body: { source?: string; description?: string; ideaId?: string | null }) => request("PUT", `/admin/golden/gallery/${id}`, body),
  goldenGalleryRemove: (id: string) => request("DELETE", `/admin/golden/gallery/${id}`),
  login: (email: string, password: string) => request<AdminMe>("POST", "/admin/auth/login", { email, password }),
  me: () => request<AdminMe>("GET", "/admin/auth/me"),
  changePassword: (currentPassword: string, newPassword: string) => request<{ ok: true }>("POST", "/admin/auth/change-password", { currentPassword, newPassword }),
  logout: () => request<{ ok: true }>("POST", "/admin/auth/logout"),
  logoutAll: () => request<{ ok: true }>("POST", "/admin/auth/logout-all"),
  media: (kind?: string, q?: string) => request<MediaAssetView[]>("GET", `/admin/media?${new URLSearchParams({ ...(kind ? { kind } : {}), ...(q ? { q } : {}) })}`),
  createUpload: (f: File) => request<{ id: string; uploadUrl: string; contentType: string }>("POST", "/admin/media/uploads", { filename: f.name, mimeType: f.type, sizeBytes: f.size }),
  completeUpload: (id: string) => request<MediaAssetView>("POST", `/admin/media/${id}/complete`),
  updateMedia: (id: string, body: { altText?: string; credit?: string | null }) => request<MediaAssetView>("PATCH", `/admin/media/${id}`, body),
  mediaDetail: (id: string) => request<MediaAssetView & { usages: string[] }>("GET", `/admin/media/${id}`),
  deleteMedia: (id: string) => request<{ ok: true }>("DELETE", `/admin/media/${id}`),
  page: () => request<PageState>("GET", "/admin/pages/home"),
  importPage: (landing: unknown) => request<PageState>("POST", "/admin/pages/home/import", { landing }),
  saveSection: (id: string, data: unknown) => request<PageState>("PUT", `/admin/pages/home/sections/${id}`, { data }),
  reorder: (ids: string[]) => request<PageState>("PUT", "/admin/pages/home/order", { ids }),
  publish: () => request<PageState>("POST", "/admin/pages/home/publish"),
  preview: () => request<LandingDoc>("GET", "/admin/pages/home/preview"),
  films: () => request<Film[]>("GET", "/admin/showcase"),
  createFilm: (b: Partial<Film>) => request<Film>("POST", "/admin/showcase", b),
  updateFilm: (id: string, b: Partial<Film>) => request<Film>("PATCH", `/admin/showcase/${id}`, b),
  reorderFilms: (ids: string[]) => request<{ ok: true }>("PUT", "/admin/showcase/order", { ids }),
  deleteFilm: (id: string) => request<{ ok: true }>("DELETE", `/admin/showcase/${id}`),
  users: () => request<AdminUserRow[]>("GET", "/admin/users"),
  invite: (email: string, role: string) => request<{ email: string; temporaryPassword: string }>("POST", "/admin/users", { email, role }),
  updateUser: (id: string, b: { role?: string; active?: boolean }) => request<AdminUserRow>("PATCH", `/admin/users/${id}`, b),
  audit: () => request<AuditRow[]>("GET", "/admin/audit"),
  liveProjects: () => request<{ id: string; title: string; showcase: boolean }[]>("GET", "/admin/live/projects"),
  liveRuns: () => request<{ runId: string; title: string; showcase: boolean; startedAt: string; lastAt: string; events: number; done: boolean }[]>("GET", "/admin/live/runs"),
  startLive: (projectId: string) => request<{ runId: string; jobIds: string[] }>("POST", "/admin/live/start", { projectId }),
  deleteRun: (runId: string) => request<{ deleted: number }>("DELETE", `/admin/live/runs/${runId}`),
};

export interface SectionRow { id: string; type: string; order: number; data: unknown }
export interface PageState { sections: SectionRow[]; publishedAt: string | null; unpublishedChanges: boolean }
export interface Film { id: string; title: string; slug: string; logline: string; videoAssetId: string; posterAssetId: string; featured: boolean; status: "draft" | "published"; order: number }
export interface AdminUserRow { id: string; email: string; role: "ADMIN" | "EDITOR"; active: boolean; mustChangePassword: boolean; createdAt: string }
export interface AuditRow { id: string; action: string; entity: string; entityId: string | null; diff: unknown; createdAt: string; user: { email: string } | null }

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
