import axios from 'axios';
import api from '@/lib/api';

/* Data Export - types and calls for /api/exports (backend/routers/data_exports.py). */

export type ColType = 'text' | 'money' | 'number' | 'date' | 'datetime' | 'enum' | 'bool';
export type FilterOp = 'contains' | 'eq' | 'in' | 'gte' | 'lte' | 'between' | 'on' | 'empty' | 'not_empty' | 'is_true' | 'is_false';
export type DatePreset = 'all' | 'today' | 'this_month' | 'last_month' | 'last_30' | 'this_year' | 'last_year' | 'custom';

export interface CatalogColumn { key: string; label: string; type: ColType; restricted: boolean; default: boolean; options: string[] | null }
export interface CatalogDataset {
  key: string; label: string; category: string; description: string; restricted: boolean;
  has_dates: boolean; date_label: string; default_sort: SortSpec[]; columns: CatalogColumn[];
}
export interface Catalog {
  categories: string[]; datasets: CatalogDataset[]; can_approve: boolean;
  limits: { rows: number; approval_hours: number; max_downloads: number };
}

export interface FilterSpec { column: string; op: FilterOp; value?: unknown }
export interface SortSpec { column: string; dir: 'asc' | 'desc' }
export interface ExportSpec {
  dataset: string; columns: string[]; filters: FilterSpec[]; date_preset: DatePreset;
  date_from?: string | null; date_to?: string | null; sort: SortSpec[]; summarize_by?: string | null; totals: boolean;
}

export interface Preview {
  columns: { key: string; label: string; type: ColType; restricted: boolean }[];
  /** total is null (and rows empty) when hidden: the filters/sort use a
   *  sensitive column, so even the matching rows would reveal it. */
  rows: unknown[][]; total: number | null; too_many: boolean; hidden: boolean; restricted: string[]; needs_approval: boolean; description: string[];
}

export interface Template { id: number | string; name: string; spec: ExportSpec; shared: boolean; builtin: boolean; mine: boolean; owner: string | null }

export interface ExportRequestRow {
  id: number; dataset: string; dataset_label: string; spec: ExportSpec;
  columns: { key: string; label: string; restricted: boolean }[]; description: string[]; restricted: string[];
  /** null for the requester when the count itself would reveal sensitive values */
  row_count: number | null; reason: string; status: 'pending' | 'approved' | 'rejected' | 'expired';
  requested_by: string | null; created_at: string; decided_by: string | null; decided_at: string | null;
  decision_note: string | null; expires_at: string | null; downloads: number; downloads_left: number;
}

export interface HistoryRow {
  id: number; dataset: string; dataset_label: string; spec: ExportSpec; description: string | null;
  row_count: number; format: 'xlsx' | 'csv'; request_id: number | null; user: string | null; created_at: string;
}

export const DATE_PRESETS: { value: DatePreset; label: string }[] = [
  { value: 'this_month', label: 'This month' }, { value: 'last_month', label: 'Last month' },
  { value: 'last_30', label: 'Last 30 days' }, { value: 'this_year', label: 'This year' },
  { value: 'last_year', label: 'Last year' }, { value: 'today', label: 'Today' },
  { value: 'all', label: 'All dates' }, { value: 'custom', label: 'Pick dates…' },
];

export const OPS_BY_TYPE: Record<ColType, { op: FilterOp; label: string }[]> = {
  text: [{ op: 'contains', label: 'contains' }, { op: 'eq', label: 'is exactly' }, { op: 'empty', label: 'is empty' }, { op: 'not_empty', label: 'is not empty' }],
  enum: [{ op: 'in', label: 'is any of' }, { op: 'empty', label: 'is empty' }, { op: 'not_empty', label: 'is not empty' }],
  money: [{ op: 'gte', label: 'at least' }, { op: 'lte', label: 'at most' }, { op: 'between', label: 'between' }, { op: 'eq', label: 'exactly' }, { op: 'empty', label: 'is empty' }],
  number: [{ op: 'gte', label: 'at least' }, { op: 'lte', label: 'at most' }, { op: 'between', label: 'between' }, { op: 'eq', label: 'exactly' }, { op: 'empty', label: 'is empty' }],
  date: [{ op: 'on', label: 'on' }, { op: 'gte', label: 'on or after' }, { op: 'lte', label: 'on or before' }, { op: 'between', label: 'between' }, { op: 'empty', label: 'is empty' }],
  datetime: [{ op: 'on', label: 'on' }, { op: 'gte', label: 'on or after' }, { op: 'lte', label: 'on or before' }, { op: 'between', label: 'between' }, { op: 'empty', label: 'is empty' }],
  bool: [{ op: 'is_true', label: 'is yes' }, { op: 'is_false', label: 'is no' }],
};

export const humanize = (v: string) => {
  const s = v.replace(/_/g, ' ');
  return /[A-Z]/.test(v) ? s : s.charAt(0).toUpperCase() + s.slice(1);
};

/** A filter with no value yet is left out of the spec, so half-typed filters never error. */
export function filterIsComplete(f: FilterSpec): boolean {
  if (['empty', 'not_empty', 'is_true', 'is_false'].includes(f.op)) return true;
  if (f.op === 'in') return Array.isArray(f.value) && f.value.length > 0;
  if (f.op === 'between') return Array.isArray(f.value) && f.value.length === 2 && f.value.every(v => v !== '' && v != null);
  return f.value !== '' && f.value != null;
}

export function cleanSpec(spec: ExportSpec): ExportSpec {
  return {
    ...spec,
    filters: spec.filters.filter(filterIsComplete),
    date_from: spec.date_preset === 'custom' ? spec.date_from || null : null,
    date_to: spec.date_preset === 'custom' ? spec.date_to || null : null,
  };
}

export function defaultSpec(ds: CatalogDataset): ExportSpec {
  return {
    dataset: ds.key, columns: ds.columns.filter(c => c.default && !c.restricted).map(c => c.key),
    filters: [], date_preset: ds.has_dates ? 'this_month' : 'all', date_from: null, date_to: null,
    sort: [], summarize_by: null, totals: true,
  };
}

function fileNameFrom(header: string | undefined, fallback: string) {
  const m = /filename="?([^"]+)"?/.exec(header || '');
  return m ? m[1] : fallback;
}

/** Error responses to blob requests arrive as Blobs - read the JSON back. */
export async function blobError(err: unknown): Promise<{ message: string; needsApproval?: string[] }> {
  if (axios.isAxiosError(err) && err.response?.data instanceof Blob) {
    try {
      const body = JSON.parse(await err.response.data.text());
      const d = body.detail;
      if (d && typeof d === 'object' && d.code === 'needs_approval') return { message: d.message, needsApproval: d.restricted };
      if (typeof d === 'string') return { message: d };
    } catch { /* not JSON */ }
  }
  if (axios.isAxiosError(err) && typeof err.response?.data?.detail === 'string') return { message: err.response.data.detail };
  return { message: 'The export failed' };
}

function save(data: Blob, filename: string) {
  const url = URL.createObjectURL(data);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Runs an export and saves the file. Returns the row count. */
export async function runExport(spec: ExportSpec, format: 'xlsx' | 'csv'): Promise<number> {
  const res = await api.post('/exports/run', { spec: cleanSpec(spec), format }, { responseType: 'blob' });
  save(res.data, fileNameFrom(res.headers['content-disposition'], `${spec.dataset}.${format}`));
  return Number(res.headers['x-row-count'] || 0);
}

export async function downloadApproved(id: number, format: 'xlsx' | 'csv'): Promise<number> {
  const res = await api.get(`/exports/requests/${id}/download`, { params: { format }, responseType: 'blob' });
  save(res.data, fileNameFrom(res.headers['content-disposition'], `export_${id}.${format}`));
  return Number(res.headers['x-row-count'] || 0);
}

/** The API sends naive UTC datetimes; read them as UTC. */
export function utcDate(s: string | null | undefined): Date | null {
  if (!s) return null;
  return new Date(/[zZ]|[+-]\d\d:\d\d$/.test(s) ? s : `${s}Z`);
}

export function whenText(s: string | null | undefined): string {
  const d = utcDate(s);
  return d ? d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
}

export function hoursLeft(s: string | null | undefined): string {
  const d = utcDate(s);
  if (!d) return '';
  const mins = Math.max(0, Math.round((d.getTime() - Date.now()) / 60000));
  return mins >= 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${mins} min`;
}

/** "1 row", "2,340 rows". */
export const rowsText = (n: number, word = 'row') => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
