import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from 'motion/react';
import { Moon, Sun } from 'lucide-react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  auth,
  isQuotaExceededError,
  signInWithGoogle,
  signOutUser,
} from './lib/firebase';
import {
  addUserFavorite,
  checkIsAdmin,
  clearUserFavorites,
  clearUserQuizStats,
  compareByFileRecency,
  deleteUserCaseMemo,
  fetchAdminsListOnce,
  fetchAllAuditCasesAdminOnce,
  fetchAuditFilesAdminOnce,
  fetchPublishedAuditCasesOnce,
  mergeUserCaseMemos,
  mergeUserFavorites,
  removeUserFavorite,
  saveUserCaseMemo,
  saveUserQuizStats,
  subscribeUserCaseMemos,
  subscribeUserFavorites,
  subscribeUserQuizStats,
} from './lib/auditService';
import {
  getCachedPublishedCases,
  isPublishedCasesCacheInvalidated,
  PUBLISHED_CASES_CACHE_TTL_MS,
  saveCachedPublishedCases,
} from './lib/casesLocalCache';
import {
  CASE_MEMOS_STORAGE_KEY,
  clearLocalCaseMemos,
  getSavedCaseMemos,
  normalizeCaseMemoContent,
  saveCaseMemos,
} from './lib/caseMemosStorage';
import {
  FAVORITES_STORAGE_KEY,
  getSavedFavoriteIds,
  saveFavoriteIds,
} from './lib/favoritesStorage';
import {
  applyQuizAnswer,
  applyQuizRoundCompleted,
  clearLocalQuizStats,
  createEmptyQuizStats,
  hasQuizProgress,
  loadQuizStats,
  mergeQuizStats,
  persistQuizStats,
  QUIZ_STATS_STORAGE_KEY,
  resetQuizStats,
  type QuizStats,
} from './lib/quizStatsStorage';
import type {
  AdminUserRecord,
  AuditCaseRecord,
  AuditFileRecord,
  UserCaseMemoEntry,
} from './types/audit';
import { ErrorBoundary } from './components/ErrorBoundary';
import { SearchPortal } from './components/SearchPortal';
import { SuseongMorphLogo } from './components/SuseongMorphLogo';
import type { AdminTab } from './components/AdminConsole';

const QuizPortal = lazy(() =>
  import('./components/QuizPortal').then((m) => ({ default: m.QuizPortal }))
);
const AdminConsole = lazy(() =>
  import('./components/AdminConsole').then((m) => ({ default: m.AdminConsole }))
);
const GuideModal = lazy(() =>
  import('./components/GuideModal').then((m) => ({ default: m.GuideModal }))
);

function ViewLoadingFallback() {
  return (
    <div className="max-w-[1380px] mx-auto px-4 sm:px-6 lg:px-8 py-16">
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3 animate-pulse">
        <div className="h-5 w-44 bg-slate-200 rounded mx-auto" />
        <div className="h-4 w-64 bg-slate-100 rounded mx-auto" />
      </div>
    </div>
  );
}

type AppView = 'search' | 'quiz' | 'favorites' | 'admin';
type ThemeMode = 'light' | 'dark';

const THEME_STORAGE_KEY = 'suseong_audit_theme_v1';

function readInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // Ignore storage access errors
  }
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

const QUOTA_EXCEEDED_WITH_CACHE_MSG =
  'Firebase 무료 일일 읽기 할당량(50,000건/일)을 초과하여 브라우저에 캐시된 감사사례를 표시 중입니다. 실시간 갱신은 매일 한국시간 오후 5시경(태평양 표준시 자정) 할당량 초기화 후 재개됩니다.';

const QUOTA_EXCEEDED_NO_CACHE_MSG =
  'Firebase 무료 일일 읽기 할당량(50,000건/일)이 초과되어 현재 서버에서 감사사례를 불러올 수 없습니다. 할당량은 매일 한국시간 오후 5시경(태평양 표준시 자정)에 초기화됩니다.';

function MainApp() {
  const [theme, setTheme] = useState<ThemeMode>(() => readInitialTheme());
  const [activeView, setActiveView] = useState<AppView>('search');
  const [adminTabRequest, setAdminTabRequest] = useState<{
    tab: AdminTab;
    seq: number;
  } | null>(null);
  const [externalKeywordRequest, setExternalKeywordRequest] = useState<{
    keyword: string;
    seq: number;
  } | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage access errors
    }
  }, [theme]);

  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key !== THEME_STORAGE_KEY) return;
      if (e.newValue === 'dark' || e.newValue === 'light') {
        setTheme(e.newValue);
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);
  const [localFavoriteIds, setLocalFavoriteIds] = useState<string[]>(() => getSavedFavoriteIds());
  const [cloudFavoriteIds, setCloudFavoriteIds] = useState<string[]>([]);
  const [cloudFavoritesReady, setCloudFavoritesReady] = useState(false);
  const [favoritesSyncing, setFavoritesSyncing] = useState(false);
  const mergedUidRef = useRef<string | null>(null);
  const pendingFavoriteOpsRef = useRef<Set<string>>(new Set());

  const [localQuizStats, setLocalQuizStats] = useState<QuizStats>(() => loadQuizStats());
  const [cloudQuizStats, setCloudQuizStats] = useState<QuizStats | null>(null);
  const [cloudQuizStatsReady, setCloudQuizStatsReady] = useState(false);
  const [quizStatsSyncing, setQuizStatsSyncing] = useState(false);
  const quizMergedUidRef = useRef<string | null>(null);
  const cloudQuizDocExistsRef = useRef(false);
  const effectiveQuizStatsRef = useRef<QuizStats>(localQuizStats);
  const quizWriteChainRef = useRef<Promise<void>>(Promise.resolve());

  const [localCaseMemos, setLocalCaseMemos] = useState<Record<string, UserCaseMemoEntry>>(() =>
    getSavedCaseMemos()
  );
  const [cloudCaseMemos, setCloudCaseMemos] = useState<Record<string, UserCaseMemoEntry>>({});
  const [cloudMemosReady, setCloudMemosReady] = useState(false);
  const [memosSyncing, setMemosSyncing] = useState(false);
  const memoMergedUidRef = useRef<string | null>(null);
  const pendingMemoOpsRef = useRef<Set<string>>(new Set());

  // Auth & Role State
  const [user, setUser] = useState<User | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [isBootstrapAdmin, setIsBootstrapAdmin] = useState(false);
  const [authLoading, setAuthLoading] = useState(true);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [hasMountedOnce, setHasMountedOnce] = useState(false);
  const prefersReducedMotion = useReducedMotion();

  useEffect(() => {
    setHasMountedOnce(true);
  }, []);

  // Data State
  const [publishedCases, setPublishedCases] = useState<AuditCaseRecord[]>([]);
  const [casesLoading, setCasesLoading] = useState(true);
  const [quotaNotice, setQuotaNotice] = useState<string | null>(null);
  const [adminCases, setAdminCases] = useState<AuditCaseRecord[]>([]);
  const [adminFiles, setAdminFiles] = useState<AuditFileRecord[]>([]);
  const [adminsList, setAdminsList] = useState<AdminUserRecord[]>([]);
  const [adminRefreshing, setAdminRefreshing] = useState(false);
  const [dataError, setDataError] = useState<Error | null>(null);

  const publishedLoadedRef = useRef(false);
  const publishedSyncedAtRef = useRef(0);
  const adminLoadedRef = useRef(false);
  const adminBootstrapLoadedRef = useRef(false);
  const prevViewRef = useRef<AppView>('search');
  const adminCasesRef = useRef<AuditCaseRecord[]>([]);
  const publishedCasesRef = useRef<AuditCaseRecord[]>(publishedCases);
  const cloudFavoriteIdsRef = useRef<string[]>(cloudFavoriteIds);
  const cloudQuizStatsRef = useRef<QuizStats | null>(cloudQuizStats);
  const cloudCaseMemosRef = useRef<Record<string, UserCaseMemoEntry>>(cloudCaseMemos);
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    adminCasesRef.current = adminCases;
  }, [adminCases]);
  useEffect(() => {
    publishedCasesRef.current = publishedCases;
  }, [publishedCases]);
  useEffect(() => {
    cloudFavoriteIdsRef.current = cloudFavoriteIds;
  }, [cloudFavoriteIds]);
  useEffect(() => {
    cloudQuizStatsRef.current = cloudQuizStats;
  }, [cloudQuizStats]);
  useEffect(() => {
    cloudCaseMemosRef.current = cloudCaseMemos;
  }, [cloudCaseMemos]);

  if (dataError) {
    throw dataError;
  }

  const verifiedUid = user && user.emailVerified ? user.uid : null;
  const canSyncFavorites = Boolean(verifiedUid);
  const activeVerifiedUidRef = useRef<string | null>(verifiedUid);
  activeVerifiedUidRef.current = verifiedUid;

  // Subscribe to Auth State
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      if (!nextUser) {
        mergedUidRef.current = null;
        cloudFavoriteIdsRef.current = [];
        setCloudFavoriteIds([]);
        setCloudFavoritesReady(false);
        setFavoritesSyncing(false);
        setLocalFavoriteIds(getSavedFavoriteIds());
        quizMergedUidRef.current = null;
        cloudQuizDocExistsRef.current = false;
        cloudQuizStatsRef.current = null;
        setCloudQuizStats(null);
        setCloudQuizStatsReady(false);
        setQuizStatsSyncing(false);
        const freshLocalQuiz = loadQuizStats();
        setLocalQuizStats(freshLocalQuiz);
        effectiveQuizStatsRef.current = freshLocalQuiz;
        memoMergedUidRef.current = null;
        cloudCaseMemosRef.current = {};
        setCloudCaseMemos({});
        setCloudMemosReady(false);
        setMemosSyncing(false);
        setLocalCaseMemos(getSavedCaseMemos());
        adminLoadedRef.current = false;
        adminBootstrapLoadedRef.current = false;
        setAdminCases([]);
        setAdminFiles([]);
        setAdminsList([]);
      }
      const role = await checkIsAdmin(nextUser);
      setIsAdmin(role.isAdmin);
      setIsBootstrapAdmin(role.isBootstrapAdmin);
      if (!role.isAdmin) {
        adminLoadedRef.current = false;
        setAdminCases([]);
        setAdminFiles([]);
      }
      if (!role.isBootstrapAdmin) {
        adminBootstrapLoadedRef.current = false;
        setAdminsList([]);
      }
      setAuthLoading(false);
    });
    return () => unsub();
  }, []);

  // Cache-first Published Cases Loader (6-hour TTL + skip redundant IndexedDB reads on tab switches)
  const loadPublishedCases = useCallback(async () => {
    if (
      publishedLoadedRef.current &&
      publishedSyncedAtRef.current > 0 &&
      Date.now() - publishedSyncedAtRef.current < PUBLISHED_CASES_CACHE_TTL_MS &&
      !isPublishedCasesCacheInvalidated(publishedSyncedAtRef.current)
    ) {
      return;
    }

    const cached = await getCachedPublishedCases();
    const hasCachedCases =
      publishedLoadedRef.current || Boolean(cached && cached.cases.length > 0);
    if (cached && cached.cases.length > 0) {
      setPublishedCases(cached.cases);
      setCasesLoading(false);
      publishedLoadedRef.current = true;
    }

    const isCacheFresh =
      Boolean(cached) &&
      cached!.syncedAt > 0 &&
      Date.now() - cached!.syncedAt < PUBLISHED_CASES_CACHE_TTL_MS;

    if (cached && cached.cases.length > 0 && isCacheFresh) {
      publishedSyncedAtRef.current = cached.syncedAt;
      return;
    }

    try {
      const freshCases = await fetchPublishedAuditCasesOnce();
      const now = Date.now();
      setPublishedCases(freshCases);
      setCasesLoading(false);
      setQuotaNotice(null);
      publishedLoadedRef.current = true;
      publishedSyncedAtRef.current = now;
      await saveCachedPublishedCases(freshCases);
    } catch (err) {
      setCasesLoading(false);
      if (isQuotaExceededError(err)) {
        setQuotaNotice(
          hasCachedCases ? QUOTA_EXCEEDED_WITH_CACHE_MSG : QUOTA_EXCEEDED_NO_CACHE_MSG
        );
      } else if (hasCachedCases) {
        setQuotaNotice(
          '서버와 일시적으로 연결할 수 없어 브라우저에 저장된 캐시 데이터를 표시 중입니다.'
        );
      } else {
        setDataError(err instanceof Error ? err : new Error('감사사례를 불러오지 못했습니다.'));
      }
    }
  }, []);

  // Initial load + seamless zero-read sync when leaving admin view after edits
  useEffect(() => {
    const prevView = prevViewRef.current;
    prevViewRef.current = activeView;

    if (activeView === 'admin') {
      return;
    }

    if (
      prevView === 'admin' &&
      adminLoadedRef.current &&
      isPublishedCasesCacheInvalidated(publishedSyncedAtRef.current)
    ) {
      const derivedPublished = adminCasesRef.current
        .filter((c) => c.status === 'published')
        .sort((a, b) => {
          const recencyDiff = compareByFileRecency(a, b);
          if (recencyDiff !== 0) return recencyDiff;
          const aTime = a.createdAt?.toMillis?.() || 0;
          const bTime = b.createdAt?.toMillis?.() || 0;
          return bTime - aTime;
        });
      const now = Date.now();
      setPublishedCases(derivedPublished);
      setCasesLoading(false);
      publishedLoadedRef.current = true;
      publishedSyncedAtRef.current = now;
      void saveCachedPublishedCases(derivedPublished);
      return;
    }

    void loadPublishedCases();
  }, [activeView, loadPublishedCases]);

  // Keep per-browser favorites, quiz stats & case memos synchronized across tabs when signed out
  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key === FAVORITES_STORAGE_KEY && !canSyncFavorites) {
        setLocalFavoriteIds(getSavedFavoriteIds());
      }
      if (e.key === QUIZ_STATS_STORAGE_KEY && !canSyncFavorites) {
        setLocalQuizStats(loadQuizStats());
      }
      if (e.key === CASE_MEMOS_STORAGE_KEY && !canSyncFavorites) {
        setLocalCaseMemos(getSavedCaseMemos());
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [canSyncFavorites]);

  // Subscribe to Firestore User Favorites when signed in
  useEffect(() => {
    if (!verifiedUid) {
      cloudFavoriteIdsRef.current = [];
      setCloudFavoriteIds([]);
      setCloudFavoritesReady(false);
      setFavoritesSyncing(false);
      return;
    }

    setCloudFavoritesReady(false);
    const unsub = subscribeUserFavorites(
      verifiedUid,
      (caseIds) => {
        cloudFavoriteIdsRef.current = caseIds;
        setCloudFavoriteIds(caseIds);
        setCloudFavoritesReady(true);
      },
      (err) => {
        setCloudFavoritesReady(true);
        if (isQuotaExceededError(err)) {
          setQuotaNotice((prev) => prev || QUOTA_EXCEEDED_WITH_CACHE_MSG);
        } else {
          setDataError(err);
        }
      }
    );
    return () => unsub();
  }, [verifiedUid]);

  // One-time seamless merge of browser-local favorites into Firestore on Google login
  useEffect(() => {
    if (!verifiedUid || !cloudFavoritesReady || casesLoading) {
      return;
    }
    if (mergedUidRef.current === verifiedUid) {
      return;
    }

    const targetUid = verifiedUid;
    mergedUidRef.current = targetUid;
    const savedLocal = getSavedFavoriteIds();
    if (savedLocal.length === 0) {
      return;
    }

    const publishedSet = new Set(publishedCasesRef.current.map((c) => c.id));
    const cloudSet = new Set(cloudFavoriteIdsRef.current);
    const toUpload = savedLocal.filter((id) => publishedSet.has(id) && !cloudSet.has(id));

    const runMerge = async () => {
      setFavoritesSyncing(true);
      try {
        if (toUpload.length > 0) {
          await mergeUserFavorites(targetUid, toUpload);
        }
        if (isMountedRef.current && activeVerifiedUidRef.current === targetUid) {
          saveFavoriteIds([]);
          setLocalFavoriteIds([]);
        }
      } catch (err) {
        if (isMountedRef.current && activeVerifiedUidRef.current === targetUid) {
          setAuthError(
            isQuotaExceededError(err)
              ? 'Firebase 일일 할당량이 초과되어 브라우저 즐겨찾기를 계정에 동기화할 수 없습니다.'
              : '브라우저 즐겨찾기를 계정에 동기화하는 중 오류가 발생했습니다.'
          );
        }
      } finally {
        if (isMountedRef.current && activeVerifiedUidRef.current === targetUid) {
          setFavoritesSyncing(false);
        }
      }
    };

    void runMerge();
  }, [verifiedUid, cloudFavoritesReady, casesLoading]);

  const favoriteIds = useMemo(() => {
    if (!canSyncFavorites) return localFavoriteIds;
    if (!cloudFavoritesReady) return localFavoriteIds;
    if (mergedUidRef.current !== user?.uid && localFavoriteIds.length > 0) {
      const merged = new Set(cloudFavoriteIds);
      for (const id of localFavoriteIds) merged.add(id);
      return Array.from(merged);
    }
    return cloudFavoriteIds;
  }, [canSyncFavorites, cloudFavoriteIds, cloudFavoritesReady, localFavoriteIds, user]);

  const validFavoriteCount = useMemo(() => {
    if (casesLoading) return favoriteIds.length;
    const publishedSet = new Set(publishedCases.map((c) => c.id));
    return favoriteIds.filter((id) => publishedSet.has(id)).length;
  }, [casesLoading, favoriteIds, publishedCases]);

  const handleToggleFavorite = async (caseId: string) => {
    if (!canSyncFavorites || !user) {
      setLocalFavoriteIds((prev) => {
        const exists = prev.includes(caseId);
        const next = exists ? prev.filter((id) => id !== caseId) : [...prev, caseId];
        saveFavoriteIds(next);
        return next;
      });
      return;
    }

    if (pendingFavoriteOpsRef.current.has(caseId)) {
      return;
    }

    pendingFavoriteOpsRef.current.add(caseId);
    const existsInCloud = cloudFavoriteIds.includes(caseId);
    try {
      if (existsInCloud) {
        await removeUserFavorite(user.uid, caseId);
      } else {
        await addUserFavorite(user.uid, caseId);
      }
    } catch (err) {
      setAuthError(
        isQuotaExceededError(err)
          ? 'Firebase 일일 할당량이 초과되어 즐겨찾기 변경을 저장할 수 없습니다.'
          : '즐겨찾기 저장 상태를 동기화하지 못했습니다. 잠시 후 다시 시도해 주세요.'
      );
    } finally {
      pendingFavoriteOpsRef.current.delete(caseId);
    }
  };

  const handleClearFavorites = async () => {
    if (!canSyncFavorites || !user) {
      setLocalFavoriteIds([]);
      saveFavoriteIds([]);
      return;
    }

    setFavoritesSyncing(true);
    try {
      await clearUserFavorites(user.uid, cloudFavoriteIds);
      saveFavoriteIds([]);
      setLocalFavoriteIds([]);
    } catch {
      setAuthError('즐겨찾기를 전체 해제하는 중 오류가 발생했습니다.');
    } finally {
      setFavoritesSyncing(false);
    }
  };

  // Subscribe to Firestore User Case Work Memos when signed in
  useEffect(() => {
    if (!verifiedUid) {
      cloudCaseMemosRef.current = {};
      setCloudCaseMemos({});
      setCloudMemosReady(false);
      setMemosSyncing(false);
      return;
    }

    setCloudMemosReady(false);
    const unsub = subscribeUserCaseMemos(
      verifiedUid,
      (memos) => {
        cloudCaseMemosRef.current = memos;
        setCloudCaseMemos(memos);
        setCloudMemosReady(true);
      },
      (err) => {
        setCloudMemosReady(true);
        if (isQuotaExceededError(err)) {
          setQuotaNotice((prev) => prev || QUOTA_EXCEEDED_WITH_CACHE_MSG);
        } else {
          setDataError(err);
        }
      }
    );
    return () => unsub();
  }, [verifiedUid]);

  // One-time seamless merge of browser-local case memos into Firestore on Google login
  useEffect(() => {
    if (!verifiedUid || !cloudMemosReady || casesLoading) {
      return;
    }
    if (memoMergedUidRef.current === verifiedUid) {
      return;
    }

    const targetUid = verifiedUid;
    memoMergedUidRef.current = targetUid;
    const savedLocal = getSavedCaseMemos();
    const localEntries = Object.entries(savedLocal);
    if (localEntries.length === 0) {
      return;
    }

    const publishedSet = new Set(publishedCasesRef.current.map((c) => c.id));
    const currentCloud = cloudCaseMemosRef.current;
    const toUpload: Array<{ caseId: string; content: string; docExists: boolean }> = [];

    for (const [caseId, localEntry] of localEntries) {
      if (!publishedSet.has(caseId)) continue;
      const cloudEntry = currentCloud[caseId];
      if (!cloudEntry) {
        toUpload.push({ caseId, content: localEntry.content, docExists: false });
      } else if (
        cloudEntry.content !== localEntry.content &&
        localEntry.updatedAtMs > cloudEntry.updatedAtMs
      ) {
        toUpload.push({ caseId, content: localEntry.content, docExists: true });
      }
    }

    const runMerge = async () => {
      setMemosSyncing(true);
      try {
        if (toUpload.length > 0) {
          await mergeUserCaseMemos(targetUid, toUpload);
        }
        if (isMountedRef.current && activeVerifiedUidRef.current === targetUid) {
          clearLocalCaseMemos();
          setLocalCaseMemos({});
        }
      } catch (err) {
        if (isMountedRef.current && activeVerifiedUidRef.current === targetUid) {
          setAuthError(
            isQuotaExceededError(err)
              ? 'Firebase 일일 할당량이 초과되어 브라우저 메모를 계정에 동기화할 수 없습니다.'
              : '브라우저 메모를 계정에 동기화하는 중 오류가 발생했습니다.'
          );
        }
      } finally {
        if (isMountedRef.current && activeVerifiedUidRef.current === targetUid) {
          setMemosSyncing(false);
        }
      }
    };

    void runMerge();
  }, [verifiedUid, cloudMemosReady, casesLoading]);

  const caseMemos = useMemo(() => {
    if (!canSyncFavorites) return localCaseMemos;
    if (!cloudMemosReady) return localCaseMemos;
    if (memoMergedUidRef.current !== verifiedUid && Object.keys(localCaseMemos).length > 0) {
      return { ...cloudCaseMemos, ...localCaseMemos };
    }
    return cloudCaseMemos;
  }, [canSyncFavorites, cloudCaseMemos, cloudMemosReady, localCaseMemos, verifiedUid]);

  const handleDeleteCaseMemo = useCallback(
    async (caseId: string) => {
      if (!canSyncFavorites || !user) {
        setLocalCaseMemos((prev) => {
          if (!(caseId in prev)) return prev;
          const next = { ...prev };
          delete next[caseId];
          saveCaseMemos(next);
          return next;
        });
        return;
      }

      if (pendingMemoOpsRef.current.has(caseId)) {
        return;
      }

      const existsInCloud = Boolean(cloudCaseMemosRef.current[caseId]);
      if (!existsInCloud) {
        return;
      }

      pendingMemoOpsRef.current.add(caseId);
      try {
        await deleteUserCaseMemo(user.uid, caseId);
      } catch (err) {
        throw new Error(
          isQuotaExceededError(err)
            ? 'Firebase 일일 할당량이 초과되어 메모를 삭제할 수 없습니다.'
            : '메모를 삭제하지 못했습니다. 잠시 후 다시 시도해 주세요.'
        );
      } finally {
        pendingMemoOpsRef.current.delete(caseId);
      }
    },
    [canSyncFavorites, user]
  );

  const handleSaveCaseMemo = useCallback(
    async (caseId: string, rawContent: string) => {
      const cleanContent = normalizeCaseMemoContent(rawContent);
      if (!cleanContent) {
        await handleDeleteCaseMemo(caseId);
        return;
      }

      if (!canSyncFavorites || !user) {
        setLocalCaseMemos((prev) => {
          const next: Record<string, UserCaseMemoEntry> = {
            ...prev,
            [caseId]: {
              content: cleanContent,
              updatedAtMs: Date.now(),
            },
          };
          saveCaseMemos(next);
          return next;
        });
        return;
      }

      if (pendingMemoOpsRef.current.has(caseId)) {
        return;
      }

      const existingEntry = cloudCaseMemosRef.current[caseId];
      if (existingEntry?.content === cleanContent) {
        return;
      }

      pendingMemoOpsRef.current.add(caseId);
      try {
        await saveUserCaseMemo(user.uid, caseId, cleanContent, Boolean(existingEntry));
      } catch (err) {
        throw new Error(
          isQuotaExceededError(err)
            ? 'Firebase 일일 할당량이 초과되어 메모를 저장할 수 없습니다.'
            : '메모를 계정에 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.'
        );
      } finally {
        pendingMemoOpsRef.current.delete(caseId);
      }
    },
    [canSyncFavorites, handleDeleteCaseMemo, user]
  );

  // Subscribe to Firestore User Quiz Stats when signed in
  useEffect(() => {
    if (!verifiedUid) {
      cloudQuizDocExistsRef.current = false;
      cloudQuizStatsRef.current = null;
      setCloudQuizStats(null);
      setCloudQuizStatsReady(false);
      setQuizStatsSyncing(false);
      return;
    }

    setCloudQuizStatsReady(false);
    const unsub = subscribeUserQuizStats(
      verifiedUid,
      ({ stats, hasCloudDoc }) => {
        cloudQuizDocExistsRef.current = hasCloudDoc;
        cloudQuizStatsRef.current = stats;
        setCloudQuizStats(stats);
        setCloudQuizStatsReady(true);
      },
      (err) => {
        setCloudQuizStatsReady(true);
        if (isQuotaExceededError(err)) {
          setQuotaNotice((prev) => prev || QUOTA_EXCEEDED_WITH_CACHE_MSG);
        } else {
          setDataError(err);
        }
      }
    );
    return () => unsub();
  }, [verifiedUid]);

  // One-time seamless merge of browser-local quiz stats into Firestore on Google login
  useEffect(() => {
    if (!verifiedUid || !cloudQuizStatsReady) {
      return;
    }
    if (quizMergedUidRef.current === verifiedUid) {
      return;
    }

    const targetUid = verifiedUid;
    quizMergedUidRef.current = targetUid;
    const savedLocal = loadQuizStats();
    if (!hasQuizProgress(savedLocal)) {
      return;
    }

    const baseCloud = cloudQuizStatsRef.current || createEmptyQuizStats();
    const merged = mergeQuizStats(baseCloud, savedLocal);

    cloudQuizStatsRef.current = merged;
    setCloudQuizStats(merged);
    effectiveQuizStatsRef.current = merged;

    const runMerge = async () => {
      setQuizStatsSyncing(true);
      try {
        const writeTask = quizWriteChainRef.current.then(async () => {
          await saveUserQuizStats(targetUid, merged, cloudQuizDocExistsRef.current);
          cloudQuizDocExistsRef.current = true;
        });
        quizWriteChainRef.current = writeTask.catch(() => {});
        await writeTask;
        if (isMountedRef.current && activeVerifiedUidRef.current === targetUid) {
          clearLocalQuizStats();
          setLocalQuizStats(createEmptyQuizStats());
        }
      } catch (err) {
        if (isMountedRef.current && activeVerifiedUidRef.current === targetUid) {
          setAuthError(
            isQuotaExceededError(err)
              ? 'Firebase 일일 할당량이 초과되어 브라우저 퀴즈 기록을 계정에 동기화할 수 없습니다.'
              : '브라우저 퀴즈 기록을 계정에 동기화하는 중 오류가 발생했습니다.'
          );
        }
      } finally {
        if (isMountedRef.current && activeVerifiedUidRef.current === targetUid) {
          setQuizStatsSyncing(false);
        }
      }
    };

    void runMerge();
  }, [verifiedUid, cloudQuizStatsReady]);

  const quizStats = useMemo(() => {
    if (!canSyncFavorites) return localQuizStats;
    if (!cloudQuizStatsReady || !cloudQuizStats) return localQuizStats;
    if (quizMergedUidRef.current !== user?.uid && hasQuizProgress(localQuizStats)) {
      return mergeQuizStats(cloudQuizStats, localQuizStats);
    }
    return cloudQuizStats;
  }, [canSyncFavorites, cloudQuizStats, cloudQuizStatsReady, localQuizStats, user]);

  useEffect(() => {
    effectiveQuizStatsRef.current = quizStats;
  }, [quizStats]);

  const persistActiveQuizStats = useCallback(
    async (nextStats: QuizStats) => {
      effectiveQuizStatsRef.current = nextStats;
      if (!canSyncFavorites || !user) {
        persistQuizStats(nextStats);
        setLocalQuizStats(nextStats);
        return;
      }

      cloudQuizStatsRef.current = nextStats;
      setCloudQuizStats(nextStats);
      const targetUid = user.uid;
      const writeTask = quizWriteChainRef.current.then(async () => {
        await saveUserQuizStats(targetUid, nextStats, cloudQuizDocExistsRef.current);
        cloudQuizDocExistsRef.current = true;
      });
      quizWriteChainRef.current = writeTask.catch(() => {});
      try {
        await writeTask;
      } catch (err) {
        setAuthError(
          isQuotaExceededError(err)
            ? 'Firebase 일일 할당량이 초과되어 퀴즈 풀이 기록을 계정에 저장할 수 없습니다.'
            : '퀴즈 풀이 기록을 계정에 동기화하지 못했습니다. 잠시 후 다시 시도해 주세요.'
        );
      }
    },
    [canSyncFavorites, user]
  );

  const handleRecordQuizAnswer = useCallback(
    async (quizId: string, isCorrect: boolean) => {
      const nextStats = applyQuizAnswer(effectiveQuizStatsRef.current, quizId, isCorrect);
      await persistActiveQuizStats(nextStats);
    },
    [persistActiveQuizStats]
  );

  const handleRecordQuizRoundCompleted = useCallback(
    async (totalQuestions: number, correctCount: number) => {
      const nextStats = applyQuizRoundCompleted(
        effectiveQuizStatsRef.current,
        totalQuestions,
        correctCount
      );
      await persistActiveQuizStats(nextStats);
    },
    [persistActiveQuizStats]
  );

  const handleResetQuizStats = useCallback(async () => {
    if (!canSyncFavorites || !user) {
      const empty = resetQuizStats();
      effectiveQuizStatsRef.current = empty;
      setLocalQuizStats(empty);
      return;
    }

    const empty = createEmptyQuizStats();
    effectiveQuizStatsRef.current = empty;
    cloudQuizStatsRef.current = empty;
    setCloudQuizStats(empty);
    clearLocalQuizStats();
    setLocalQuizStats(empty);
    setQuizStatsSyncing(true);
    const targetUid = user.uid;
    const writeTask = quizWriteChainRef.current.then(async () => {
      await clearUserQuizStats(targetUid);
      cloudQuizDocExistsRef.current = false;
    });
    quizWriteChainRef.current = writeTask.catch(() => {});
    try {
      await writeTask;
    } catch (err) {
      setAuthError(
        isQuotaExceededError(err)
          ? 'Firebase 일일 할당량이 초과되어 계정 퀴즈 기록을 초기화할 수 없습니다.'
          : '퀴즈 풀이 기록을 초기화하는 중 오류가 발생했습니다.'
      );
    } finally {
      setQuizStatsSyncing(false);
    }
  }, [canSyncFavorites, user]);

  // One-time Admin Collections Loader (replaces continuous onSnapshot to protect free quota)
  const loadAdminData = useCallback(
    async (force = false) => {
      if (!isAdmin) return;
      const needCore = force || !adminLoadedRef.current;
      const needAdmins = isBootstrapAdmin && (force || !adminBootstrapLoadedRef.current);
      if (!needCore && !needAdmins) return;

      setAdminRefreshing(true);
      try {
        const [fetchedCases, fetchedFiles, fetchedAdmins] = await Promise.all([
          needCore ? fetchAllAuditCasesAdminOnce() : Promise.resolve(null),
          needCore ? fetchAuditFilesAdminOnce() : Promise.resolve(null),
          needAdmins ? fetchAdminsListOnce() : Promise.resolve(null),
        ]);
        if (fetchedCases !== null) {
          setAdminCases(fetchedCases);
          adminLoadedRef.current = true;
        }
        if (fetchedFiles !== null) {
          setAdminFiles(fetchedFiles);
        }
        if (fetchedAdmins !== null) {
          setAdminsList(fetchedAdmins);
          adminBootstrapLoadedRef.current = true;
        }
      } catch (err) {
        if (isQuotaExceededError(err)) {
          setQuotaNotice((prev) => prev || QUOTA_EXCEEDED_NO_CACHE_MSG);
        } else {
          setDataError(err instanceof Error ? err : new Error('관리자 자료를 불러오지 못했습니다.'));
        }
      } finally {
        setAdminRefreshing(false);
      }
    },
    [isAdmin, isBootstrapAdmin]
  );

  useEffect(() => {
    if (isAdmin && activeView === 'admin') {
      void loadAdminData(false);
    }
  }, [isAdmin, activeView, loadAdminData]);

  const handleHeaderAuthClick = async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      if (user) {
        await signOutUser();
        if (activeView === 'admin') {
          setActiveView('search');
        }
      } else {
        await signInWithGoogle();
      }
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Google 로그인 중 오류가 발생했습니다.'
      );
    } finally {
      setAuthBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
        <div className="max-w-[1380px] mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4 sm:gap-8 md:grid md:grid-cols-[1fr_auto_1fr]">
          {/* Zone 1: Brand logo home button */}
          <motion.button
            type="button"
            onClick={() => setActiveView('search')}
            aria-label="수성구 감사사례 검색 웹앱 홈으로 이동"
            initial={prefersReducedMotion ? false : { opacity: 0, x: -6 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.3, ease: 'easeOut' }}
            className="suseong-logo-btn inline-flex items-center px-1.5 py-0.5 rounded-lg hover:bg-slate-50 active:scale-[0.99] transition-colors shrink-0 cursor-pointer md:justify-self-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-900/25"
          >
            <SuseongMorphLogo />
          </motion.button>

          {/* Zone 2: Clean single-line text navigation links */}
          <LayoutGroup id="header-nav">
            <nav className="flex items-center gap-6 sm:gap-8 text-sm font-medium md:justify-self-center">
              <button
                type="button"
                onClick={() => setActiveView('search')}
                className={`relative py-1 border-b-2 border-transparent transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeView === 'search'
                    ? 'text-slate-900 font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span>사례 검색</span>
                {activeView === 'search' && (
                  <motion.span
                    layoutId="header-nav-underline"
                    transition={
                      prefersReducedMotion
                        ? { duration: 0 }
                        : { type: 'spring', stiffness: 420, damping: 34 }
                    }
                    className="absolute inset-x-0 -bottom-[2px] h-0.5 bg-blue-900 rounded-full"
                    aria-hidden="true"
                  />
                )}
              </button>
              <button
                type="button"
                onClick={() => setActiveView('favorites')}
                className={`relative py-1 border-b-2 border-transparent transition-colors whitespace-nowrap shrink-0 tabular-nums cursor-pointer ${
                  activeView === 'favorites'
                    ? 'text-slate-900 font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span>
                  {validFavoriteCount > 0 ? `즐겨찾기 (${validFavoriteCount})` : '즐겨찾기'}
                </span>
                {activeView === 'favorites' && (
                  <motion.span
                    layoutId="header-nav-underline"
                    transition={
                      prefersReducedMotion
                        ? { duration: 0 }
                        : { type: 'spring', stiffness: 420, damping: 34 }
                    }
                    className="absolute inset-x-0 -bottom-[2px] h-0.5 bg-blue-900 rounded-full"
                    aria-hidden="true"
                  />
                )}
              </button>
              <button
                type="button"
                onClick={() => setActiveView('quiz')}
                className={`relative py-1 border-b-2 border-transparent transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeView === 'quiz'
                    ? 'text-slate-900 font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span>감사 퀴즈</span>
                {activeView === 'quiz' && (
                  <motion.span
                    layoutId="header-nav-underline"
                    transition={
                      prefersReducedMotion
                        ? { duration: 0 }
                        : { type: 'spring', stiffness: 420, damping: 34 }
                    }
                    className="absolute inset-x-0 -bottom-[2px] h-0.5 bg-blue-900 rounded-full"
                    aria-hidden="true"
                  />
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  setAdminTabRequest(null);
                  setActiveView('admin');
                }}
                className={`relative py-1 border-b-2 border-transparent transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeView === 'admin'
                    ? 'text-slate-900 font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span>자료 관리</span>
                {activeView === 'admin' && (
                  <motion.span
                    layoutId="header-nav-underline"
                    transition={
                      prefersReducedMotion
                        ? { duration: 0 }
                        : { type: 'spring', stiffness: 420, damping: 34 }
                    }
                    className="absolute inset-x-0 -bottom-[2px] h-0.5 bg-blue-900 rounded-full"
                    aria-hidden="true"
                  />
                )}
              </button>
              <button
                type="button"
                onClick={() => setGuideOpen(true)}
                className="py-1 border-b-2 border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300 transition-colors whitespace-nowrap shrink-0 hidden sm:inline-block cursor-pointer"
              >
                이용 안내
              </button>
            </nav>
          </LayoutGroup>

          {/* Zone 3: Theme Toggle & Primary Auth Action */}
          <div className="relative isolate flex items-center gap-2 shrink-0 md:justify-self-end">
            <button
              type="button"
              onClick={handleToggleTheme}
              aria-label={theme === 'dark' ? '라이트 모드로 전환' : '다크 모드로 전환'}
              aria-pressed={theme === 'dark'}
              title={theme === 'dark' ? '라이트 모드로 전환' : '다크 모드로 전환'}
              className="theme-toggle-btn inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-900/25"
            >
              {theme === 'dark' ? (
                <Sun className="w-4 h-4 text-amber-300" aria-hidden="true" />
              ) : (
                <Moon className="w-4 h-4" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              disabled={authBusy}
              onClick={handleHeaderAuthClick}
              className={`px-4 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
                user
                  ? 'auth-logged-in-border text-slate-800'
                  : 'text-white bg-blue-900 hover:bg-blue-800'
              }`}
            >
              {user
                ? `${user.email?.split('@')[0] || '계정'} 로그아웃`
                : 'Google 로그인'}
            </button>
          </div>
        </div>
      </header>

      {quotaNotice && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-950 px-4 py-3 text-xs">
          <div className="max-w-[1380px] mx-auto flex items-center justify-between gap-4">
            <span>{quotaNotice}</span>
            <button
              type="button"
              onClick={() => setQuotaNotice(null)}
              className="px-2 py-0.5 text-amber-800 hover:text-amber-950 font-medium shrink-0"
            >
              닫기
            </button>
          </div>
        </div>
      )}

      {authError && (
        <div className="bg-red-50 border-b border-red-200 text-red-900 px-4 py-3 text-xs">
          <div className="max-w-[1380px] mx-auto flex items-center justify-between gap-4">
            <span>{authError}</span>
            <button
              type="button"
              onClick={() => setAuthError(null)}
              className="px-2 py-0.5 text-red-700 hover:text-red-950 font-medium shrink-0"
            >
              닫기
            </button>
          </div>
        </div>
      )}

      {/* Main Viewport */}
      <main className="flex-1">
        <AnimatePresence mode="wait">
          <motion.div
            key={activeView}
            initial={
              !hasMountedOnce
                ? false
                : prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: 10 }
            }
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
          >
            {activeView === 'admin' ? (
              <Suspense fallback={<ViewLoadingFallback />}>
                <AdminConsole
                  user={user}
                  isAdmin={isAdmin}
                  isBootstrapAdmin={isBootstrapAdmin}
                  authLoading={authLoading}
                  files={adminFiles}
                  cases={adminCases}
                  admins={adminsList}
                  onCasesChange={setAdminCases}
                  onFilesChange={setAdminFiles}
                  onAdminsChange={setAdminsList}
                  onRefreshAdminData={() => loadAdminData(true)}
                  isRefreshingAdmin={adminRefreshing}
                  tabRequest={adminTabRequest}
                  onNavigateSearch={() => setActiveView('search')}
                />
              </Suspense>
            ) : activeView === 'quiz' ? (
              <Suspense fallback={<ViewLoadingFallback />}>
                <QuizPortal
                  cases={publishedCases}
                  isLoading={casesLoading}
                  isAdmin={isAdmin}
                  favoriteIds={favoriteIds}
                  stats={quizStats}
                  userEmail={user?.email || null}
                  isQuizStatsCloudSynced={canSyncFavorites}
                  isQuizStatsSyncing={quizStatsSyncing || (canSyncFavorites && !cloudQuizStatsReady)}
                  authBusy={authBusy}
                  onSignInForQuizStats={() => {
                    if (!user) {
                      void handleHeaderAuthClick();
                    }
                  }}
                  onRecordQuizAnswer={(quizId, isCorrect) =>
                    void handleRecordQuizAnswer(quizId, isCorrect)
                  }
                  onRecordQuizRoundCompleted={(totalQuestions, correctCount) =>
                    void handleRecordQuizRoundCompleted(totalQuestions, correctCount)
                  }
                  onResetQuizStats={() => void handleResetQuizStats()}
                  onToggleFavorite={(id) => void handleToggleFavorite(id)}
                  onSearchKeyword={(keyword) => {
                    setExternalKeywordRequest((prev) => ({
                      keyword,
                      seq: (prev?.seq || 0) + 1,
                    }));
                    setActiveView('search');
                  }}
                  onNavigateAdminQuiz={() => {
                    setAdminTabRequest((prev) => ({
                      tab: 'quizzes',
                      seq: (prev?.seq || 0) + 1,
                    }));
                    setActiveView('admin');
                  }}
                />
              </Suspense>
            ) : (
              <SearchPortal
                cases={publishedCases}
                isLoading={casesLoading}
                isAdmin={isAdmin}
                userEmail={user?.email || null}
                isFavoritesCloudSynced={canSyncFavorites}
                isFavoritesSyncing={favoritesSyncing || (canSyncFavorites && !cloudFavoritesReady)}
                authBusy={authBusy}
                onSignInForFavorites={() => {
                  if (!user) {
                    void handleHeaderAuthClick();
                  }
                }}
                viewMode={activeView}
                favoriteIds={favoriteIds}
                caseMemos={caseMemos}
                isMemosSyncing={memosSyncing || (canSyncFavorites && !cloudMemosReady)}
                onToggleFavorite={(id) => void handleToggleFavorite(id)}
                onClearFavorites={() => void handleClearFavorites()}
                onSaveCaseMemo={handleSaveCaseMemo}
                onDeleteCaseMemo={handleDeleteCaseMemo}
                onNavigateAdmin={() => {
                  setAdminTabRequest(null);
                  setActiveView('admin');
                }}
                onNavigateSearch={() => setActiveView('search')}
                externalKeywordRequest={externalKeywordRequest}
                onConsumeExternalKeyword={() => setExternalKeywordRequest(null)}
              />
            )}
          </motion.div>
        </AnimatePresence>
      </main>

      {/* Quiet Institutional Footer */}
      <footer className="border-t border-slate-200 bg-white mt-12">
        <div className="max-w-[1380px] mx-auto px-4 sm:px-6 lg:px-8 py-5 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500">
          <span>감사사례 아카이브 · 수성구 자체감사 결과 자료 관리 및 키워드 검색 시스템</span>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setGuideOpen(true)}
              className="hover:text-slate-800 transition-colors cursor-pointer"
            >
              이용 안내
            </button>
            <button
              type="button"
              onClick={() => setActiveView('admin')}
              className="hover:text-slate-800 transition-colors cursor-pointer"
            >
              관리자 콘솔
            </button>
          </div>
        </div>
      </footer>

      {guideOpen && (
        <Suspense fallback={null}>
          <GuideModal isOpen={guideOpen} onClose={() => setGuideOpen(false)} />
        </Suspense>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <MainApp />
    </ErrorBoundary>
  );
}
