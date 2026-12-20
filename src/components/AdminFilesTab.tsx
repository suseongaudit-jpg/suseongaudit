import React, { useMemo, useState } from 'react';
import { AlertCircle, Edit3, FileText, Loader2, Trash2, Upload, X } from 'lucide-react';
import type { AuditCaseRecord, AuditFileRecord, FileStatus } from '../types/audit';
import {
  compareByFileRecency,
  deleteAuditFileAndCases,
  sanitizeFileOrder,
  updateAuditFileMeta,
  updateAuditFileOrder,
} from '../lib/auditService';

export interface AdminConfirmRequest {
  title: string;
  description: string;
  onConfirm: () => Promise<void>;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTimestamp(ts: { toDate?: () => Date } | null): string {
  if (!ts || typeof ts.toDate !== 'function') return '-';
  const d = ts.toDate();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

interface AdminFilesTabProps {
  files: AuditFileRecord[];
  casesCountByFile: Map<string, AuditCaseRecord[]>;
  onNavigateUpload: () => void;
  onSelectFileCases: (fileId: string) => void;
  onRequestConfirm: (request: AdminConfirmRequest) => void;
  onStatusBanner: (message: string) => void;
  onFileUpdated: (updated: AuditFileRecord) => void;
  onFileOrderUpdated: (fileId: string, fileOrder: number) => void;
  onFileDeleted: (fileId: string, deletedCaseIds: string[]) => void;
}

export const AdminFilesTab: React.FC<AdminFilesTabProps> = ({
  files,
  casesCountByFile,
  onNavigateUpload,
  onSelectFileCases,
  onRequestConfirm,
  onStatusBanner,
  onFileUpdated,
  onFileOrderUpdated,
  onFileDeleted,
}) => {
  const [editingFile, setEditingFile] = useState<AuditFileRecord | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [updatingOrderIds, setUpdatingOrderIds] = useState<Record<string, boolean>>({});
  const [orderError, setOrderError] = useState<string | null>(null);

  const sortedFiles = useMemo(() => {
    return [...files].sort((a, b) => {
      const recencyDiff = compareByFileRecency(a, b);
      if (recencyDiff !== 0) return recencyDiff;
      const aTime = a.createdAt?.toMillis?.() || 0;
      const bTime = b.createdAt?.toMillis?.() || 0;
      return bTime - aTime;
    });
  }, [files]);

  const maxComboboxOrder = useMemo(() => {
    let highest = 0;
    for (const f of files) {
      highest = Math.max(highest, sanitizeFileOrder(f.fileOrder));
    }
    return Math.min(9999, Math.max(files.length, highest, 20));
  }, [files]);

  const orderOptions = useMemo(
    () => Array.from({ length: maxComboboxOrder }, (_, idx) => idx + 1),
    [maxComboboxOrder]
  );

  const handleQuickOrderChange = async (file: AuditFileRecord, rawNext: number) => {
    const prevOrder = sanitizeFileOrder(file.fileOrder);
    const nextOrder = sanitizeFileOrder(rawNext);
    if (prevOrder === nextOrder) return;

    const linkedCases = casesCountByFile.get(file.id) || [];
    const linkedCaseIds = linkedCases.map((c) => c.id);

    setOrderError(null);
    setUpdatingOrderIds((prev) => ({ ...prev, [file.id]: true }));
    try {
      const savedOrder = await updateAuditFileOrder(file.id, linkedCaseIds, nextOrder);
      onFileOrderUpdated(file.id, savedOrder);
      onStatusBanner(
        savedOrder === 0
          ? `'${file.documentTitle}'의 연번을 미지정으로 변경했습니다. (연결 사례 ${linkedCaseIds.length}건 반영)`
          : `'${file.documentTitle}'의 연번을 ${savedOrder}번으로 설정했습니다. (연결 사례 ${linkedCaseIds.length}건 반영)`
      );
    } catch (err) {
      setOrderError(
        err instanceof Error ? err.message : '파일 연번을 저장하는 중 오류가 발생했습니다.'
      );
    } finally {
      setUpdatingOrderIds((prev) => {
        const next = { ...prev };
        delete next[file.id];
        return next;
      });
    }
  };

  const handleSaveEditedFile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingFile) return;
    const originalFile = files.find((f) => f.id === editingFile.id);
    const prevOrder = sanitizeFileOrder(originalFile?.fileOrder);
    const nextOrder = sanitizeFileOrder(editingFile.fileOrder);

    setIsSaving(true);
    setOrderError(null);
    try {
      await updateAuditFileMeta(editingFile.id, {
        documentTitle: editingFile.documentTitle,
        auditYear: editingFile.auditYear,
        status: editingFile.status,
      });
      if (prevOrder !== nextOrder) {
        const linkedCaseIds = (casesCountByFile.get(editingFile.id) || []).map((c) => c.id);
        await updateAuditFileOrder(editingFile.id, linkedCaseIds, nextOrder);
        onFileOrderUpdated(editingFile.id, nextOrder);
      }
      onFileUpdated({ ...editingFile, fileOrder: nextOrder });
      setEditingFile(null);
      onStatusBanner('HWPX 파일 메타데이터가 수정되었습니다.');
    } catch (err) {
      setOrderError(
        err instanceof Error ? err.message : '파일 정보 수정 중 오류가 발생했습니다.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <>
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              업로드된 HWPX 감사결과 파일 목록
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              연번 숫자가 높을수록 검색 시 최근 감사 사례로 먼저 표시됩니다. (동일 연번은 감사연도 내림차순)
            </p>
          </div>
          <button
            type="button"
            onClick={onNavigateUpload}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-900 rounded-lg hover:bg-blue-800 whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>새 HWPX 업로드</span>
          </button>
        </div>

        {orderError && (
          <div className="mx-6 mt-4 flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{orderError}</span>
            </div>
            <button
              type="button"
              onClick={() => setOrderError(null)}
              className="p-0.5 text-red-700 hover:text-red-950"
              aria-label="오류 닫기"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {sortedFiles.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <FileText className="w-8 h-8 text-slate-400 mx-auto" />
            <p className="text-sm text-slate-600">
              아직 등록된 HWPX 파일이 없습니다. 파일을 업로드해 감사사례를 구축해 보세요.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4 text-center whitespace-nowrap">연번</th>
                  <th className="py-3 px-4">문서 제목 / 원본 파일명</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">연도</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">사례 수</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">등록일</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">관리</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {sortedFiles.map((file) => {
                  const linkedCases = casesCountByFile.get(file.id) || [];
                  const currentOrder = sanitizeFileOrder(file.fileOrder);
                  const isUpdatingOrder = Boolean(updatingOrderIds[file.id]);
                  return (
                    <tr key={file.id} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-4 text-center whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <select
                            aria-label={`${file.documentTitle} 연번 선택`}
                            value={String(currentOrder)}
                            disabled={isUpdatingOrder}
                            onChange={(e) =>
                              void handleQuickOrderChange(file, Number(e.target.value))
                            }
                            className={`px-2 py-1 text-xs font-medium rounded-md border tabular-nums focus:outline-none focus:border-blue-900 disabled:opacity-50 cursor-pointer ${
                              currentOrder > 0
                                ? 'bg-blue-50 text-blue-900 border-blue-200'
                                : 'bg-white text-slate-600 border-slate-300'
                            }`}
                          >
                            <option value="0">미지정</option>
                            {orderOptions.map((num) => (
                              <option key={num} value={String(num)}>
                                {num}
                              </option>
                            ))}
                          </select>
                          {isUpdatingOrder && (
                            <Loader2
                              className="w-3.5 h-3.5 text-blue-900 animate-spin shrink-0"
                              aria-hidden="true"
                            />
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 max-w-lg">
                        <div className="font-medium text-slate-900 truncate">
                          {file.documentTitle}
                        </div>
                        <div className="text-xs font-mono text-slate-500 mt-0.5 truncate">
                          {file.fileName} · {formatBytes(file.fileSize)}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-right tabular-nums text-slate-700">
                        {file.auditYear}
                      </td>
                      <td className="py-3.5 px-4 text-right tabular-nums font-medium text-blue-900">
                        <button
                          type="button"
                          onClick={() => onSelectFileCases(file.id)}
                          className="hover:underline"
                        >
                          {linkedCases.length}건
                        </button>
                      </td>
                      <td className="py-3.5 px-4 text-right tabular-nums text-xs text-slate-500">
                        {formatTimestamp(file.createdAt)}
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setEditingFile(file)}
                            className="p-1.5 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-100"
                            title="파일 메타 수정"
                            aria-label="파일 메타 수정"
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onRequestConfirm({
                                title: 'HWPX 파일 및 소속 사례 삭제',
                                description: `'${file.fileName}' 파일과 연결된 감사사례 ${linkedCases.length}건이 모두 영구 삭제됩니다. 계속하시겠습니까?`,
                                onConfirm: async () => {
                                  const deletedCaseIds = linkedCases.map((c) => c.id);
                                  await deleteAuditFileAndCases(file.id, deletedCaseIds);
                                  onFileDeleted(file.id, deletedCaseIds);
                                  onStatusBanner(
                                    `파일과 소속 사례 ${linkedCases.length}건이 삭제되었습니다.`
                                  );
                                },
                              })
                            }
                            className="p-1.5 text-slate-500 hover:text-red-700 rounded hover:bg-red-50"
                            title="파일 삭제"
                            aria-label="파일 삭제"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {editingFile && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSaveEditedFile}
            className="bg-white border border-slate-200 rounded-xl max-w-lg w-full"
          >
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
              <h3 className="text-base font-semibold text-slate-900">HWPX 파일 정보 수정</h3>
              <button
                type="button"
                onClick={() => setEditingFile(null)}
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded"
                aria-label="닫기"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 space-y-4">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-600">문서 제목</span>
                <input
                  type="text"
                  required
                  value={editingFile.documentTitle}
                  onChange={(e) =>
                    setEditingFile({ ...editingFile, documentTitle: e.target.value })
                  }
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md"
                />
              </label>
              <div className="grid grid-cols-3 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-600">연번 (높을수록 최신)</span>
                  <input
                    type="number"
                    min={0}
                    max={9999}
                    value={sanitizeFileOrder(editingFile.fileOrder)}
                    onChange={(e) =>
                      setEditingFile({
                        ...editingFile,
                        fileOrder: sanitizeFileOrder(e.target.value),
                      })
                    }
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md tabular-nums"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-600">감사연도</span>
                  <input
                    type="number"
                    min={2000}
                    max={2100}
                    value={editingFile.auditYear}
                    onChange={(e) =>
                      setEditingFile({
                        ...editingFile,
                        auditYear: Number(e.target.value) || 2025,
                      })
                    }
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md tabular-nums"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-600">파일 상태</span>
                  <select
                    value={editingFile.status}
                    onChange={(e) =>
                      setEditingFile({
                        ...editingFile,
                        status: e.target.value as FileStatus,
                      })
                    }
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    <option value="active">활성</option>
                    <option value="archived">보관됨</option>
                  </select>
                </label>
              </div>
            </div>
            <div className="flex justify-end gap-2 px-6 py-4 border-t border-slate-200 bg-slate-50 rounded-b-xl">
              <button
                type="button"
                onClick={() => setEditingFile(null)}
                className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                취소
              </button>
              <button
                type="submit"
                disabled={isSaving}
                className="px-4 py-2 text-sm font-medium text-white bg-blue-900 rounded-lg hover:bg-blue-800 disabled:opacity-50"
              >
                {isSaving ? '저장 중...' : '저장'}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
};
