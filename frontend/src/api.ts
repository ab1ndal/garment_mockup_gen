import { supabase } from "./supabaseClient";
import type { CropRect } from "./components/cropMath";

// Empty = same origin (single-server deploy, e.g. HF Spaces). For split local
// dev, set VITE_API_URL=http://localhost:8000 in frontend/.env.
// Strip any trailing slash so `${API_URL}${path}` can't produce a double slash
// (e.g. host//api/me), which FastAPI serves a 404 for.
const API_URL = ((import.meta.env.VITE_API_URL as string) ?? "").replace(/\/+$/, "");

/** Friendly fallback when the server gives no `detail` (e.g. an empty body or
 *  a proxy 5xx). Keyed by HTTP status; status 0 means the request never landed. */
const STATUS_HINTS: Record<number, string> = {
  0: "Can't reach the server — check your connection and try again.",
  401: "Your session has expired. Sign in again.",
  403: "You don't have access to this.",
  404: "Not found.",
  409: "That conflicts with the current state.",
  500: "The server hit an unexpected error. Try again shortly.",
  502: "The database request failed. Try again shortly.",
  503: "The server is missing required configuration. Contact the admin.",
};

/** Error from an API call. `status` is 0 for network/CORS failures (no response). */
export class ApiError extends Error {
  status: number;
  detail: string;
  constructor(status: number, detail: string) {
    super(detail || STATUS_HINTS[status] || `Request failed (HTTP ${status}).`);
    this.name = "ApiError";
    this.status = status;
    this.detail = this.message;
  }
}

/** Call the backend with the current Supabase access token attached. */
export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const token = session?.access_token;

  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch {
    throw new ApiError(0, STATUS_HINTS[0]);
  }

  if (!res.ok) {
    let detail = "";
    try {
      const body = await res.json();
      if (typeof body?.detail === "string") detail = body.detail;
      else if (body?.detail) detail = JSON.stringify(body.detail);
    } catch {
      /* non-JSON or empty body — fall back to a status hint below */
    }
    throw new ApiError(res.status, detail || STATUS_HINTS[res.status] || res.statusText);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** Like apiFetch but for multipart/form-data — lets the browser set the boundary. */
export async function apiUpload<T>(path: string, form: FormData): Promise<T> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const token = session?.access_token;

  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: "POST",
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: form,
    });
  } catch {
    throw new ApiError(0, STATUS_HINTS[0]);
  }
  if (!res.ok) {
    let detail = "";
    try {
      const body = await res.json();
      if (typeof body?.detail === "string") detail = body.detail;
      else if (body?.detail) detail = JSON.stringify(body.detail);
    } catch {
      /* non-JSON body */
    }
    throw new ApiError(res.status, detail || STATUS_HINTS[res.status] || res.statusText);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export interface Me {
  id: string;
  email: string;
  role: string | null;
}

export const getMe = () => apiFetch<Me>("/api/me");

export interface Category {
  categoryid: string;
  name: string;
}

export interface Product {
  productid: string;
  name: string;
  categoryid: string | null;
  category_name: string | null;
  base_mockup: boolean;
  producturl: string | null;
}

export interface ProductImage {
  id: string;
  name: string;
  mime_type: string;
  thumbnail_url: string;
}

export interface ProductImageGroup {
  id: string;
  name: string;
  images: ProductImage[];
}

export interface ProductImages {
  loose: ProductImage[];
  groups: ProductImageGroup[];
}

export interface Prompt {
  prompt_id: number;
  categoryid: string;
  label: string;
  body: string;
  is_default: boolean;
}

export interface GenResult {
  status: string;
  detail: string;
  image_url?: string;
  variation_id?: number;
}

export interface GenPreview {
  status: string;
  detail: string;
  image_b64: string;
}

export interface ApproveResult {
  status: string;
  detail: string;
  image_url: string;
  variation_id?: number;
  title_warning?: string | null;
}

/** The title detail field's state for one product. */
export interface TitleEdit {
  productid: string;
  detail: string;
  expected: string | null;  // what the database held when the field loaded
  edited: boolean;          // the reviewer typed or chose this text
}

export interface TitleDetailFields {
  title_detail?: string;
  expected_title_detail?: string | null;
  title_detail_edited?: boolean;
}

/** Request fields for a publish; none until the edit for this product has loaded. */
export const titleFields = (t: TitleEdit | null, productid: string): TitleDetailFields =>
  t?.productid === productid
    ? { title_detail: t.detail, expected_title_detail: t.expected, title_detail_edited: t.edited }
    : {};

export interface TitlePreview {
  title: string;
  duplicate: boolean;
}

export interface TitleDraft {
  title_detail: string;
  title_detail_note: string;
  colour_mismatch: string;
}

export const getProductTitle = (productid: string) =>
  apiFetch<{ title_detail: string | null; display_title: string | null }>(
    `/api/titles/${encodeURIComponent(productid)}`);

export const getTitlePreview = (productid: string, detail: string) =>
  apiFetch<TitlePreview>(
    `/api/titles/${encodeURIComponent(productid)}/preview?detail=${encodeURIComponent(detail)}`);

/** What a review screen sends with an image approval. */
export interface ReviewedCopyFields extends TitleDetailFields {
  // Sent only with an open description draft; saved after the image publishes
  // if the description is unchanged since it was loaded.
  description?: string;
  expected_description?: string | null;
  expected_reviewed_at?: string | null;
  // True when the reviewer typed or chose the text. AI text alone never replaces
  // what a person wrote.
  description_edited?: boolean;
  // The complete tag set; saved only if the description above saved.
  tags?: TagPick[];
}

/** A product's AI draft. Nothing in it is on the product until someone approves it. */
export interface CopyDraft extends TitleDraft {
  // not_needed: people wrote this product's text. unavailable: database not updated yet.
  status: "queued" | "drafting" | "ready" | "failed" | "not_needed" | "unavailable";
  id: number | null;
  source_card: string | null;
  error: string | null;
  description: string | null;
  includes: string;
  uncertain: string[];
  conflicts: string[];
  tags: ProposedTag[];
}

export type DraftSource =
  | { kind: "backfill"; productid: string; fileId: string }
  | { kind: "batch"; productid: string; itemId: number }
  | { kind: "product"; productid: string };

export interface CopyDraftOptions {
  force?: boolean;  // the reviewer asked: Retry, or pay for a fresh draft
  use_originals?: boolean;
  use_mockup?: boolean;
  note?: string;
}

const draftPath = (s: DraftSource) =>
  s.kind === "backfill"
    ? `/api/drafts/backfill/${encodeURIComponent(s.fileId)}?productid=${encodeURIComponent(s.productid)}`
    : s.kind === "batch"
      ? `/api/drafts/batch/${s.itemId}`
      : `/api/drafts/product/${encodeURIComponent(s.productid)}`;

export const requestCopyDraft = (source: DraftSource, options: CopyDraftOptions) =>
  apiFetch<CopyDraft>(draftPath(source), { method: "POST", body: JSON.stringify(options) });

export const getCopyDraft = (productid: string) =>
  apiFetch<CopyDraft>(`/api/drafts/${encodeURIComponent(productid)}`);

// Categories are a small, near-static list hit by every tab on mount.
// Cache the in-flight promise so it's fetched once and shared (no refetch on
// tab switch / remount). Call invalidateCategories() if the list ever changes.
let _categoriesPromise: Promise<Category[]> | null = null;
export function getCategories(): Promise<Category[]> {
  if (!_categoriesPromise) {
    _categoriesPromise = apiFetch<Category[]>("/api/categories").catch((e) => {
      _categoriesPromise = null; // allow retry after a failed load
      throw e;
    });
  }
  return _categoriesPromise;
}
export const invalidateCategories = () => {
  _categoriesPromise = null;
};

export function listProducts(p: {
  category?: string;
  id?: string;
  id_start?: string;
  id_end?: string;
  pending?: boolean;
  limit?: number;
  offset?: number;
}): Promise<Product[]> {
  const q = new URLSearchParams();
  if (p.category) q.set("category", p.category);
  if (p.id) q.set("id", p.id);
  if (p.id_start) q.set("id_start", p.id_start);
  if (p.id_end) q.set("id_end", p.id_end);
  q.set("pending", String(p.pending ?? true));
  if (p.limit != null) q.set("limit", String(p.limit));
  if (p.offset != null) q.set("offset", String(p.offset));
  return apiFetch<Product[]>(`/api/products?${q.toString()}`);
}

export const getProduct = (id: string) =>
  apiFetch<Product>(`/api/products/${encodeURIComponent(id)}`);

export const listProductImages = (id: string) =>
  apiFetch<ProductImages>(`/api/products/${encodeURIComponent(id)}/images`);

export const getProductColors = (id: string) =>
  apiFetch<{ colors: string[] }>(`/api/products/${encodeURIComponent(id)}/colors`);

// Enlarged, browser-renderable preview of a Drive file (data URI), for the
// click-to-enlarge lightbox. Fetched lazily when an image is opened.
export const getDriveImage = (fileId: string, size = 1600) =>
  apiFetch<{ image_url: string }>(
    `/api/drive/image/${encodeURIComponent(fileId)}?size=${size}`,
  );

export const listPrompts = (categoryid: string) =>
  apiFetch<Prompt[]>(`/api/prompts?categoryid=${encodeURIComponent(categoryid)}`);

export const createPrompt = (b: {
  categoryid: string;
  label: string;
  body: string;
  is_default?: boolean;
}) => apiFetch<Prompt>("/api/prompts", { method: "POST", body: JSON.stringify(b) });

export const updatePrompt = (
  id: number,
  b: { label?: string; body?: string; is_default?: boolean }
) =>
  apiFetch<Prompt>(`/api/prompts/${id}`, {
    method: "PATCH",
    body: JSON.stringify(b),
  });

export const deletePrompt = (id: number) =>
  apiFetch<void>(`/api/prompts/${id}`, { method: "DELETE" });

export const refinePrompt = (
  instruction: string,
  categoryid?: string,
  kind: "image" | "video" = "image",
) =>
  apiFetch<{ refined: string }>("/api/prompts/refine", {
    method: "POST",
    body: JSON.stringify({ instruction, categoryid, kind }),
  });

export interface ImageCaps {
  aspect_ratios: string[];
  image_sizes: string[];
  mime_types: string[];
  person_generation: string[];
  thinking_levels: string[];
}

export interface VideoCaps {
  modes: string[];
  aspect_ratios: string[];
  resolutions: string[];
  durations: number[];
  person_generation: string[];
}

export interface GenOptions {
  models: string[];
  resolutions: string[];
  aspect_ratios: string[];
  defaults: { model: string; resolution: string; aspect_ratio: string };
  image_caps: Record<string, ImageCaps>;
  image_compression: { min: number; max: number; default: number };
  video_models: string[];
  video_resolutions: string[];
  video_aspect_ratios: string[];
  video_durations: number[];
  video_defaults: { model: string; resolution: string; aspect_ratio: string; duration: number };
  video_caps: Record<string, VideoCaps>;
  video_resize_modes: string[];
}

// Static, near-constant; fetched once and shared.
let _genOptionsPromise: Promise<GenOptions> | null = null;
export function getGenerationOptions(): Promise<GenOptions> {
  if (!_genOptionsPromise) {
    _genOptionsPromise = apiFetch<GenOptions>("/api/generate/options").catch((e) => {
      _genOptionsPromise = null;
      throw e;
    });
  }
  return _genOptionsPromise;
}

export const generateImage = (b: {
  productid: string;
  prompt: string;
  image_ids?: string[];
  model?: string;
  resolution?: string;
  aspect_ratio?: string;
  color?: string;
  refine_image_b64?: string;
}) =>
  apiFetch<GenPreview>("/api/generate/image", {
    method: "POST",
    body: JSON.stringify(b),
  });

export interface GenUploadPreview extends GenPreview {
  mime_type: string;
}

/** Ad-hoc generation from uploaded files (no product, no DB write). */
export function generateImageUpload(
  files: File[],
  fields: {
    prompt: string;
    model?: string;
    resolution?: string;
    aspect_ratio?: string;
    mime_type?: string;
    compression_quality?: number;
    person_generation?: string;
    thinking_level?: string;
    refine_image_b64?: string;
  },
): Promise<GenUploadPreview> {
  const fd = new FormData();
  fd.append("prompt", fields.prompt);
  if (fields.model) fd.append("model", fields.model);
  if (fields.resolution) fd.append("resolution", fields.resolution);
  if (fields.aspect_ratio) fd.append("aspect_ratio", fields.aspect_ratio);
  if (fields.mime_type) fd.append("mime_type", fields.mime_type);
  if (fields.compression_quality != null)
    fd.append("compression_quality", String(fields.compression_quality));
  if (fields.person_generation) fd.append("person_generation", fields.person_generation);
  if (fields.thinking_level) fd.append("thinking_level", fields.thinking_level);
  if (fields.refine_image_b64) fd.append("refine_image_b64", fields.refine_image_b64);
  files.forEach((f) => fd.append("files", f));
  return apiUpload<GenUploadPreview>("/api/generate/image/upload", fd);
}

export const approveMockup = (form: FormData) =>
  apiUpload<ApproveResult>("/api/generate/approve", form);

/** Publish a pre-made Drive mockup as a generation (no AI call). */
export const approveExistingMockup = (b: TitleDetailFields & {
  productid: string;
  file_id: string;
  color?: string;
  theme_name?: string;
  aspect_ratio?: string;
  remove_watermark?: boolean;
}) =>
  apiFetch<ApproveResult>("/api/generate/approve-existing", {
    method: "POST",
    body: JSON.stringify(b),
  });

export interface VideoJob {
  job_id: string;
  status: string; // pending | running | done | error
  detail?: string;
}

/** Enqueue a VEO render. Returns a job_id to poll with getVideoResult(). */
export const startVideo = (b: {
  productid: string;
  prompt: string;
  image_url?: string;
  color?: string;
  model?: string;
  resolution?: string;
  aspect_ratio?: string;
  duration?: number;
}) => apiFetch<VideoJob>("/api/generate/video", { method: "POST", body: JSON.stringify(b) });

/** Ad-hoc, catalog-free VEO render from uploaded media + prompt. Returns a
 *  job_id to poll with getVideoResult(). */
export function startVideoUpload(
  fields: {
    mode: string;
    prompt: string;
    model?: string;
    aspect_ratio?: string;
    resolution?: string;
    duration?: number;
    negative_prompt?: string;
    person_generation?: string;
    generate_audio?: boolean;
    resize_mode?: string;
  },
  files: {
    startFrame?: File;
    lastFrame?: File;
    referenceImages?: File[];
    extendVideo?: Blob;
  },
): Promise<VideoJob> {
  const fd = new FormData();
  fd.append("mode", fields.mode);
  fd.append("prompt", fields.prompt);
  if (fields.model) fd.append("model", fields.model);
  if (fields.aspect_ratio) fd.append("aspect_ratio", fields.aspect_ratio);
  if (fields.resolution) fd.append("resolution", fields.resolution);
  if (fields.duration != null) fd.append("duration", String(fields.duration));
  if (fields.negative_prompt) fd.append("negative_prompt", fields.negative_prompt);
  if (fields.person_generation) fd.append("person_generation", fields.person_generation);
  if (fields.generate_audio != null) fd.append("generate_audio", String(fields.generate_audio));
  if (fields.resize_mode) fd.append("resize_mode", fields.resize_mode);
  if (files.startFrame) fd.append("start_frame", files.startFrame);
  if (files.lastFrame) fd.append("last_frame", files.lastFrame);
  (files.referenceImages ?? []).forEach((f) => fd.append("reference_images", f));
  if (files.extendVideo) fd.append("extend_video", files.extendVideo, "clip.mp4");
  return apiUpload<VideoJob>("/api/generate/video/upload", fd);
}

/** Poll one job. Resolves to a Blob (mp4) when done, else the JSON status. */
export async function getVideoResult(jobId: string): Promise<Blob | VideoJob> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const token = session?.access_token;

  let res: Response;
  try {
    res = await fetch(`${API_URL}/api/generate/video/${encodeURIComponent(jobId)}`, {
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
  } catch {
    throw new ApiError(0, STATUS_HINTS[0]);
  }
  if (!res.ok) {
    let detail = "";
    try {
      const j = await res.json();
      if (typeof j?.detail === "string") detail = j.detail;
    } catch {
      /* empty body */
    }
    throw new ApiError(res.status, detail || STATUS_HINTS[res.status] || res.statusText);
  }
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) return (await res.json()) as VideoJob;
  return res.blob();
}

export interface BackfillItem {
  productid: string | null;
  product_name: string | null;
  alpha: string | null;
  file_id: string;
  filename: string;
  thumbnail_url: string | null;
  unknown_product: boolean;
  categoryid: string | null;
}

export interface BackfillItems {
  total: number;
  offset: number;
  limit: number;
  items: BackfillItem[];
}

export interface BackfillSources {
  originals: ProductImages;
  generated_preview: string;
  suggested_aspect: string;
}

/** Review queues, by row status. "pending" is the main To-review tab. */
export type BackfillStatus = "pending" | "skipped" | "edit" | "regenerate";

export function listBackfill(
  p: { status?: BackfillStatus; category?: string; offset?: number; limit?: number } = {}
) {
  const q = new URLSearchParams();
  q.set("status", p.status ?? "pending");
  if (p.category) q.set("category", p.category);
  if (p.offset != null) q.set("offset", String(p.offset));
  if (p.limit != null) q.set("limit", String(p.limit));
  return apiFetch<BackfillItems>(`/api/backfill/items?${q.toString()}`);
}

export const getBackfillCounts = () =>
  apiFetch<{ counts: Record<BackfillStatus, number> }>("/api/backfill/counts");

/** Items per category id, per review queue. Categories with no items are absent. */
export type BackfillCategoryCounts = Record<BackfillStatus, Record<string, number>>;

export const getBackfillCategoryCounts = () =>
  apiFetch<{ counts: BackfillCategoryCounts }>("/api/backfill/category-counts");

export const rescanBackfill = () =>
  apiFetch<{ status: string; synced: number }>("/api/backfill/rescan", { method: "POST" });

export const getBackfillSources = (fileId: string, productid: string | null) =>
  apiFetch<BackfillSources>(
    `/api/backfill/${encodeURIComponent(fileId)}/sources` +
      (productid ? `?productid=${encodeURIComponent(productid)}` : "")
  );

export const approveBackfill = (b: ReviewedCopyFields & {
  file_id: string;
  productid: string;
  color?: string;
  theme_name?: string;
  aspect_ratio?: string;
  remove_watermark?: boolean;
}) =>
  apiFetch<{
    status: string; image_url: string; variation_id?: number;
    warning?: string | null; description_warning?: string | null;
    tags_warning?: string | null; title_warning?: string | null;
  }>(
    "/api/backfill/approve",
    { method: "POST", body: JSON.stringify(b) }
  );

export type DescriptionSource = "manual" | "ai" | "ai_reviewed";

export interface ProductDescription {
  description: string | null;
  description_source: DescriptionSource | null;
  description_reviewed_at: string | null;
  replaceable: boolean;  // false when a person wrote it: AI text is offered, not filled in
}

export type TagSource = "manual" | "ai" | "ai_reviewed";

export interface TagGroup {
  group: string;
  label: string;
  single: boolean;
  values: { value: string; label: string }[];
}

export interface TagRow {
  group: string;
  value: string;
  source: TagSource;
  confidence: number | null;
}

export interface ProposedTag {
  group: string;
  value: string;
  confidence: number | null;
}

/** A tag the reviewer is approving: kept from the AI, or added by hand. */
export interface TagPick {
  group: string;
  value: string;
  source: "ai_reviewed" | "manual";
  confidence: number | null;
}

export interface ProductTags {
  family: string | null;
  groups: TagGroup[];
  current: TagRow[];
}

export const getBackfillTags = (productid: string) =>
  apiFetch<ProductTags>(`/api/backfill/tags/${encodeURIComponent(productid)}`);

export const getBackfillDescription = (productid: string) =>
  apiFetch<ProductDescription>(`/api/backfill/description/${encodeURIComponent(productid)}`);

export const flagBackfill = (b: { file_id: string; productid: string | null }) =>
  apiFetch<{ status: string; warning?: string | null }>("/api/backfill/flag", {
    method: "POST",
    body: JSON.stringify(b),
  });

export const skipBackfill = (b: { file_id: string; productid: string | null }) =>
  apiFetch<{ status: string; warning?: string | null }>("/api/backfill/skip", {
    method: "POST",
    body: JSON.stringify(b),
  });

export const unskipBackfill = (b: { file_id: string; productid: string | null }) =>
  apiFetch<{ status: string; warning?: string | null }>("/api/backfill/unskip", {
    method: "POST",
    body: JSON.stringify(b),
  });

export const flagEditBackfill = (b: {
  file_id: string;
  productid: string | null;
  comment?: string;
}) =>
  apiFetch<{ status: string; warning?: string | null }>("/api/backfill/flag-edit", {
    method: "POST",
    body: JSON.stringify(b),
  });

// --- batch generate ---

export type BatchTabId = "ready" | "in_progress" | "failed" | "history";

export interface BatchItem {
  id: number;
  productid: string;
  product_name: string | null;
  color: string | null;
  status: string;
  image_ids: string[];
  storage_path: string | null;
  generated_thumb_url: string | null;
  error: string | null;
  copy_preview?: CardCopy | null;
}

/** What one-click Accept on a card would approve. Without can_accept it opens Review. */
export interface CardCopy {
  can_accept: boolean;
  draft_id: number | null;
  title: string | null;
  description: string | null;
  colour_mismatch: string;
  duplicate: boolean;
}

export interface BatchItems {
  total: number;
  offset: number;
  limit: number;
  items: BatchItem[];
}

export interface BatchEnqueueResult {
  batch_id: string;
  queued: number;
  skipped: { productid: string; reason: string }[];
}

export interface BatchSources {
  sources: { id: string; thumb_url: string }[];
  colors: string[];
  color: string | null;
  image_ids: string[];
}

export function enqueueBatch(body: {
  category: string | null; count: number;
  model?: string; resolution?: string; aspect_ratio?: string;
}): Promise<BatchEnqueueResult> {
  return apiFetch<BatchEnqueueResult>("/api/batch", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function listBatchItems(
  p: { tab: BatchTabId; offset: number; limit: number; categoryid?: string | null; productid?: string | null },
): Promise<BatchItems> {
  const q = new URLSearchParams({ tab: p.tab, offset: String(p.offset), limit: String(p.limit) });
  if (p.categoryid) q.set("categoryid", p.categoryid);
  if (p.productid) q.set("productid", p.productid);
  return apiFetch<BatchItems>(`/api/batch/items?${q}`);
}

export function getBatchCounts(): Promise<{ counts: Record<string, number> }> {
  return apiFetch<{ counts: Record<string, number> }>("/api/batch/counts");
}

export interface BatchCategorySummary {
  categoryid: string;
  name: string | null;
  unpublished: number;
  ready: number;
  queued: number;
}

export function getBatchCategorySummary(): Promise<{ categories: BatchCategorySummary[] }> {
  return apiFetch<{ categories: BatchCategorySummary[] }>("/api/batch/category-summary");
}

export function getBatchSources(id: number): Promise<BatchSources> {
  return apiFetch<BatchSources>(`/api/batch/${id}/sources`);
}

export function acceptBatch(id: number, body: ReviewedCopyFields & { color?: string | null; theme_name?: string | null; aspect_ratio?: string | null; approve_draft_id?: number } = {}): Promise<{ status: string; warning: string | null }> {
  return apiFetch(`/api/batch/${id}/accept`, { method: "POST", body: JSON.stringify(body) });
}

export function editBatch(id: number, body: { prompt_note?: string; image_ids?: string[] }): Promise<{ status: string; warning: string | null }> {
  return apiFetch(`/api/batch/${id}/edit`, { method: "POST", body: JSON.stringify(body) });
}

export function rejectBatch(id: number): Promise<{ status: string; warning: string | null }> {
  return apiFetch(`/api/batch/${id}/reject`, { method: "POST" });
}

export function retryBatch(id: number): Promise<{ status: string; warning: string | null }> {
  return apiFetch(`/api/batch/${id}/retry`, { method: "POST" });
}

// --- product-shot import & edit pipeline ---

export interface EditParams {
  rotate_quarter: number; // 0|1|2|3
  straighten_deg: number; // -15..15
  autocontrast: boolean;
  white_balance: boolean;
  brightness: number; // 0.5..1.5
  saturation: number; // 0.5..1.5
  hue: number; // -180..180 deg
}

export const DEFAULT_EDIT_PARAMS: EditParams = {
  rotate_quarter: 0,
  straighten_deg: 0,
  autocontrast: true,
  white_balance: false,
  brightness: 1,
  saturation: 1,
  hue: 0,
};

export interface ImportImage {
  id: string;
  name: string;
  mime_type?: string | null;
  thumbnail_url?: string | null;
}

export interface ImportGroup {
  id: string;
  name: string;
  images: ImportImage[];
}

export interface ImportDriveImages {
  loose: ImportImage[];
  groups: ImportGroup[];
}

export interface EditPreset {
  preset_id: number;
  name: string;
  params: EditParams;
  is_default: boolean;
}

export const getImportDriveImages = (productid: string) =>
  apiFetch<ImportDriveImages>(
    `/api/import/products/${encodeURIComponent(productid)}/drive-images`,
  );

export const previewImportShot = (file_id: string, params: EditParams) =>
  apiFetch<{ preview: string }>("/api/import/preview", {
    method: "POST",
    body: JSON.stringify({ file_id, params }),
  });

export const warmImportShot = (file_id: string) =>
  apiFetch<{ status: string }>("/api/import/warm", {
    method: "POST",
    body: JSON.stringify({ file_id }),
  });

export const releaseImportShot = (file_id: string) =>
  apiFetch<{ status: string }>("/api/import/release", {
    method: "POST",
    body: JSON.stringify({ file_id }),
  });

export type { CropRect };

export type ImportPublishResult = { image_url: string; displayorder: number; title_warning?: string | null };

export const publishImportShot = (b: TitleDetailFields & {
  productid: string;
  file_id: string;
  color: string | null;
  params: EditParams;
  crop?: CropRect;
}) =>
  apiFetch<ImportPublishResult>("/api/import/publish", {
    method: "POST",
    body: JSON.stringify(b),
  });

/** Publish an attached file exactly as framed: the server crops it and applies no adjustment. */
export const publishAttachedShot = (file: File, b: TitleDetailFields & {
  productid: string;
  color: string | null;
  crop: CropRect;
}) => {
  const fd = new FormData();
  fd.append("productid", b.productid);
  if (b.color) fd.append("color", b.color);
  fd.append("crop", JSON.stringify(b.crop));
  if (b.title_detail !== undefined) {
    fd.append("title_detail", b.title_detail);
    if (b.expected_title_detail != null) fd.append("expected_title_detail", b.expected_title_detail);
    fd.append("title_detail_edited", String(b.title_detail_edited));
  }
  fd.append("file", file, file.name);
  return apiUpload<ImportPublishResult>("/api/import/publish-upload", fd);
};

export const listEditPresets = () =>
  apiFetch<{ presets: EditPreset[] }>("/api/import/presets");

export const createEditPreset = (b: {
  name: string;
  params: EditParams;
  is_default: boolean;
}) =>
  apiFetch<EditPreset>("/api/import/presets", {
    method: "POST",
    body: JSON.stringify(b),
  });

export const markEditPresetDefault = (preset_id: number) =>
  apiFetch<{ status: string }>(
    `/api/import/presets/${preset_id}/default`,
    { method: "PUT" },
  );

export const deleteEditPreset = (preset_id: number) =>
  apiFetch<{ status: string }>(`/api/import/presets/${preset_id}`, {
    method: "DELETE",
  });
