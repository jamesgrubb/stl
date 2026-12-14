export interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;
  ASSETS: Fetcher;
  ADMIN_TOKEN?: string;
  LIBRARY_NAME?: string;
  MAX_UPLOAD_BYTES?: string;
}

export type AppEnv = { Bindings: Env };

export interface AssetRow {
  id: string;
  title: string;
  description: string;
  category: string;
  kind: string;
  file_key: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  duration_seconds: number | null;
  thumb_key: string | null;
  status: string;
  upload_id: string | null;
  created_at: string;
  updated_at: string;
  color_mode?: string | null; // rgb | cmyk | gray | mixed
  ext?: string;
  mode_checked?: number;
  brand?: string;
  use_on?: string | null; // light | dark | any
  content_hash?: string | null; // see src/fingerprint.ts
  pending?: number; // 1 = waiting for approval (shown watermarked)
  uses_count?: number; // layouts: how many assets it uses
  tags?: string | null; // comma-joined, from GROUP_CONCAT
}

/** Categories shown in the library. Edit freely: they are labels, not a schema constraint. */
export const CATEGORIES = [
  { id: "logos", label: "Logos" },
  { id: "icons", label: "Icons" },
  { id: "imagery", label: "Imagery" },
  { id: "video", label: "Video & motion" },
  { id: "social", label: "Social" },
  { id: "templates", label: "Templates" },
  { id: "layouts", label: "Layouts" },
  { id: "typography", label: "Typography" },
  { id: "guidelines", label: "Guidelines" },
  { id: "other", label: "Other" },
] as const;

export const CATEGORY_IDS = new Set<string>(CATEGORIES.map((c) => c.id));
