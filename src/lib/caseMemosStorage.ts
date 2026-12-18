import type { UserCaseMemoEntry } from '../types/audit';

export const CASE_MEMOS_STORAGE_KEY = 'suseong_audit_case_memos_v1';
export const MAX_CASE_MEMO_LENGTH = 1000;
const VALID_CASE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export function normalizeCaseMemoContent(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, MAX_CASE_MEMO_LENGTH);
}

export function getSavedCaseMemos(): Record<string, UserCaseMemoEntry> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(CASE_MEMOS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const result: Record<string, UserCaseMemoEntry> = {};
    for (const [caseId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!VALID_CASE_ID_RE.test(caseId) || !value || typeof value !== 'object') continue;
      const entry = value as { content?: unknown; updatedAtMs?: unknown };
      const content = normalizeCaseMemoContent(entry.content);
      if (!content) continue;
      const updatedAtMs =
        typeof entry.updatedAtMs === 'number' && Number.isFinite(entry.updatedAtMs)
          ? Math.max(0, Math.trunc(entry.updatedAtMs))
          : 0;
      result[caseId] = { content, updatedAtMs };
    }
    return result;
  } catch {
    return {};
  }
}

export function saveCaseMemos(memos: Record<string, UserCaseMemoEntry>): void {
  if (typeof window === 'undefined') return;
  try {
    const sanitized: Record<string, UserCaseMemoEntry> = {};
    for (const [caseId, entry] of Object.entries(memos)) {
      if (!VALID_CASE_ID_RE.test(caseId) || !entry) continue;
      const content = normalizeCaseMemoContent(entry.content);
      if (!content) continue;
      sanitized[caseId] = {
        content,
        updatedAtMs:
          typeof entry.updatedAtMs === 'number' && Number.isFinite(entry.updatedAtMs)
            ? Math.max(0, Math.trunc(entry.updatedAtMs))
            : Date.now(),
      };
    }
    if (Object.keys(sanitized).length === 0) {
      window.localStorage.removeItem(CASE_MEMOS_STORAGE_KEY);
    } else {
      window.localStorage.setItem(CASE_MEMOS_STORAGE_KEY, JSON.stringify(sanitized));
    }
  } catch {
    // Ignore storage quota or private mode restrictions
  }
}

export function clearLocalCaseMemos(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(CASE_MEMOS_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}
