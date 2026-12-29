import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { browser } from 'wxt/browser';
import {
  deleteSeriesWithHistory,
  getAllHistory,
  getAllSeries,
  replaceAllData,
  saveAllSeries,
  saveSeries,
  saveSeriesWithHistory,
  type HistoryAction,
  type HistoryEntry,
  type ReadingStatus,
  type Series,
  type SeriesType,
  type SourceEntry,
} from '@/utils/storage';
import {
  extractSeriesUrl,
  getBestChapterUrl,
  getBestSource,
  getNormalizedSources,
  getSeriesHostname,
  getTrackedSeriesKeys,
  mergeCanonicalUrls,
  normalizeSeriesUrl,
  normalizeTitle,
  type ReleaseCheckResult,
  type SweepApplyResult,
  type SweepTabItem,
} from '@/utils/reading';
import {
  computeImportPreview,
  downloadJsonBackup,
  parseImportFile,
  type ImportPreview,
  type ParsedImportResult,
} from '@/utils/importExport';
import { dedupeAliases, isValidCoverUrl } from '@/utils/covers';
import {
  COMPLETION_THRESHOLDS,
  DEFAULT_SETTINGS,
  type CompletionPreset,
  type ReadSyncSettings,
} from '@/utils/settings';
import { SITE_ADAPTERS } from '@/utils/siteAdapters';
import {
  ActivityHeatmap,
  CHART_COLORS,
  DonutChart,
  SourceBreakdown,
  Sparkline,
  TopSeriesBars,
  VelocityChart,
  computeDailyActivity,
  computeStreak,
  getChapterDelta,
  type DonutSlice,
  type VelocityRange,
} from './Charts';

type View = 'overview' | 'catchup' | 'library' | 'history';
type Theme = 'dark' | 'light';
type SortMode = 'recent' | 'title' | 'chapter' | 'status';
type LayoutMode = 'grid' | 'table';
type StatusFilter = 'All' | ReadingStatus;
type TypeFilter = 'All' | SeriesType;
type HistoryFilter = 'all' | HistoryAction;
type DonutMode = 'type' | 'status';

const THEME_KEY = 'readsync_dashboard_theme';
const STATUS_OPTIONS: ReadingStatus[] = ['Reading', 'Plan to read', 'Completed'];
const TYPE_OPTIONS: SeriesType[] = ['Novel', 'Manga', 'Manhwa', 'Manhua', 'Webtoon'];

const STATUS_ORDER: Record<ReadingStatus, number> = {
  Reading: 0,
  'Plan to read': 1,
  Completed: 2,
};

const FALLBACK_COLORS = [
  '#334155',
  '#3f3f46',
  '#1e3a5f',
  '#3b2f4d',
  '#1f4438',
  '#4f3229',
  '#3f2737',
  '#3d3d28',
];

function getFallbackColor(title: string): string {
  let hash = 0;
  for (let i = 0; i < title.length; i++) {
    hash = (hash * 31 + title.charCodeAt(i)) | 0;
  }
  return FALLBACK_COLORS[Math.abs(hash) % FALLBACK_COLORS.length]!;
}

function SeriesCover({
  title,
  coverUrl,
  size = 'md',
}: {
  title: string;
  coverUrl?: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [coverUrl]);

  const showImage = isValidCoverUrl(coverUrl) && !failed;
  const cls = size === 'sm' ? 'cover-frame sm' : size === 'lg' ? 'cover-frame lg' : 'cover-frame';

  return (
    <div
      className={cls}
      style={showImage ? undefined : { background: getFallbackColor(title) }}
    >
      {showImage ? (
        <img
          src={coverUrl}
          alt={`${title} cover`}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        title.charAt(0).toUpperCase()
      )}
    </div>
  );
}

function notifyLibraryUpdated() {
  browser.runtime
    .sendMessage({ type: 'READSYNC_NOTIFY_UPDATED' })
    .catch(() => {});
}

function getSeriesTimestamp(series: Series): number {
  if (series.updatedAt) {
    const parsed = new Date(series.updatedAt).getTime();
    if (!Number.isNaN(parsed)) return parsed;
  }
  return series.id;
}

function formatRelativeTime(timestamp: string | number | undefined): string {
  if (!timestamp) return 'Unknown';
  const ms = typeof timestamp === 'number' ? timestamp : new Date(timestamp).getTime();
  if (Number.isNaN(ms)) return 'Unknown';

  const diffSec = Math.floor((Date.now() - ms) / 1000);
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays}d ago`;
  return new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function formatTimeOnly(timestamp: string): string {
  return new Date(timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function getDateGroupLabel(timestamp: string): string {
  const date = new Date(timestamp);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round((today.getTime() - target.getTime()) / 86400000);

  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return date.toLocaleDateString([], {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric',
  });
}

function getTrackedUrlsList(series: Series): string[] {
  return mergeCanonicalUrls(series.seriesUrls ?? [], series.seriesUrl, series.url);
}

function getStatusBadgeClass(status: ReadingStatus): string {
  switch (status) {
    case 'Reading':
      return 'badge reading';
    case 'Completed':
      return 'badge completed';
    case 'Plan to read':
      return 'badge plan';
  }
}

function historyIcon(action: HistoryAction): string {
  switch (action) {
    case 'added':
      return '+';
    case 'progress':
      return '↗';
    case 'replaced':
      return '⇄';
    case 'deleted':
      return '×';
  }
}

function historyText(item: HistoryEntry): string {
  switch (item.action) {
    case 'added':
      return `Added at Chapter ${item.newChapter ?? 0}`;
    case 'progress':
      return `Ch ${item.previousChapter ?? 0} → Ch ${item.newChapter ?? 0}`;
    case 'replaced':
      return `Replaced · Ch ${item.previousChapter ?? 0} → Ch ${item.newChapter ?? 0}`;
    case 'deleted':
      return `Removed at Chapter ${item.previousChapter ?? 0}`;
  }
}

function toDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function NavIcon({ name }: { name: 'overview' | 'catchup' | 'library' | 'history' }) {
  if (name === 'overview') {
    return (
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
        <rect x="2" y="2" width="5" height="5" rx="1" />
        <rect x="9" y="2" width="5" height="3.5" rx="1" />
        <rect x="9" y="7.5" width="5" height="6.5" rx="1" />
        <rect x="2" y="9" width="5" height="5" rx="1" />
      </svg>
    );
  }
  if (name === 'catchup') {
    return (
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2.5 9.5L4 3h8l1.5 6.5" />
        <path d="M2.5 9.5h3l1 2h3l1-2h3v3a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-3Z" />
      </svg>
    );
  }
  if (name === 'library') {
    return (
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
        <path d="M3 2.5h2.5v11H3zM7 2.5h2.5v11H7zM11 3.5l2.5-.5v10.5L11 13z" />
      </svg>
    );
  }
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 5v3.2l2.1 1.4" />
    </svg>
  );
}

export default function DashboardApp() {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  const [view, setView] = useState<View>('overview');
  const [series, setSeries] = useState<Series[]>([]);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');
  const [coverMessage, setCoverMessage] = useState('');
  const [isBackfilling, setIsBackfilling] = useState(false);
  const [sitesModalOpen, setSitesModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [settings, setSettings] = useState<ReadSyncSettings>(DEFAULT_SETTINGS);
  const [migrateOldDomain, setMigrateOldDomain] = useState('');
  const [migrateNewDomain, setMigrateNewDomain] = useState('');
  const [migrateResult, setMigrateResult] = useState('');

  // Wave 2: Sweep Open Tabs (#3)
  const [sweepModalOpen, setSweepModalOpen] = useState(false);
  const [sweepItems, setSweepItems] = useState<SweepTabItem[]>([]);
  const [isSweeping, setIsSweeping] = useState(false);
  const [sweepSyncIds, setSweepSyncIds] = useState<number[]>([]);
  const [sweepAddIds, setSweepAddIds] = useState<number[]>([]);
  const [sweepCloseIds, setSweepCloseIds] = useState<number[]>([]);
  const [sweepMessage, setSweepMessage] = useState('');

  // Wave 2: Import / Export Backup (#6)
  const [backupModalOpen, setBackupModalOpen] = useState(false);
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [parsedImport, setParsedImport] = useState<ParsedImportResult | null>(null);
  const [importFileName, setImportFileName] = useState('');
  const [importMessage, setImportMessage] = useState('');

  // Wave 2: Catch-Up & Stall Radar (#5)
  const [stallDays, setStallDays] = useState<14 | 30 | 60>(30);
  const [isCheckingReleases, setIsCheckingReleases] = useState(false);
  const [releaseMessage, setReleaseMessage] = useState('');

  // Overview analytics controls
  const [velocityRange, setVelocityRange] = useState<VelocityRange>(14);
  const [donutMode, setDonutMode] = useState<DonutMode>('type');

  // Search & Library filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('All');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('All');
  const [sortMode, setSortMode] = useState<SortMode>('recent');
  const [layoutMode, setLayoutMode] = useState<LayoutMode>('grid');

  // History filters
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all');

  // Add/Edit modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingSeries, setEditingSeries] = useState<Series | null>(null);
  const [formTitle, setFormTitle] = useState('');
  const [formType, setFormType] = useState<SeriesType>('Novel');
  const [formStatus, setFormStatus] = useState<ReadingStatus>('Reading');
  const [formChapter, setFormChapter] = useState('0');
  const [formUrl, setFormUrl] = useState('');
  const [formCoverUrl, setFormCoverUrl] = useState('');
  const [isFetchingCover, setIsFetchingCover] = useState(false);
  const [formTrackedUrls, setFormTrackedUrls] = useState<string[]>([]);
  const [formIgnoredUrls, setFormIgnoredUrls] = useState<string[]>([]);
  const [formSources, setFormSources] = useState<SourceEntry[]>([]);
  const [formAliases, setFormAliases] = useState<string[]>([]);
  const [newAliasInput, setNewAliasInput] = useState('');
  const [formLinkedSeriesId, setFormLinkedSeriesId] = useState<string>('');
  const [formLinkedNote, setFormLinkedNote] = useState('');
  const [formNotes, setFormNotes] = useState('');

  // Wave 3 (#7 Quick chapter jump)
  const [jumpSeriesId, setJumpSeriesId] = useState<number | null>(null);
  const [jumpValue, setJumpValue] = useState('');

  // Duplicate conflict dialog state
  const [pendingSeries, setPendingSeries] = useState<Series | null>(null);
  const [duplicateMatch, setDuplicateMatch] = useState<Series | null>(null);
  const [separateName, setSeparateName] = useState('');

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // Ignore storage errors.
    }
  }, [theme]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === THEME_KEY) {
        setTheme(event.newValue === 'light' ? 'light' : 'dark');
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  async function loadData() {
    try {
      const [savedSeries, savedHistory] = await Promise.all([
        getAllSeries(),
        getAllHistory(),
      ]);
      setSeries(savedSeries);
      setHistory(savedHistory);
      setError('');
    } catch (err) {
      console.error('ReadSync dashboard load error:', err);
      setError('Could not load your ReadSync library. Please refresh this tab.');
    } finally {
      setIsLoading(false);
    }
  }

  useEffect(() => {
    void loadData();

    // Allow popup quick button (?action=sweep) to launch Sweep Tabs immediately
    const params = new URLSearchParams(window.location.search);
    if (params.get('action') === 'sweep') {
      void openSweepModal();
      window.history.replaceState({}, '', window.location.pathname);
    }

    browser.runtime
      .sendMessage({ type: 'READSYNC_GET_SETTINGS' })
      .then((res) => {
        if (res) setSettings(res as ReadSyncSettings);
      })
      .catch(() => {});

    const listener = (message: unknown) => {
      if (
        typeof message === 'object' &&
        message !== null &&
        'type' in message &&
        (message as { type?: string }).type === 'READSYNC_LIBRARY_UPDATED'
      ) {
        void loadData();
      }
    };

    browser.runtime.onMessage.addListener(listener);
    return () => {
      browser.runtime.onMessage.removeListener(listener);
    };
  }, []);

  // Derived analytics
  const dailyActivity = useMemo(() => computeDailyActivity(history), [history]);
  const streak = useMemo(() => computeStreak(dailyActivity), [dailyActivity]);

  const last7DaysValues = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const arr: number[] = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today.getTime() - i * 86400000);
      arr.push(dailyActivity.get(toDayKey(d))?.chapters ?? 0);
    }
    return arr;
  }, [dailyActivity]);

  // 30-day reading velocity used for Wave 3 catch-up time estimates
  const avgChaptersPerDay = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    let total = 0;
    for (let i = 0; i < 30; i++) {
      const d = new Date(today.getTime() - i * 86400000);
      total += dailyActivity.get(toDayKey(d))?.chapters ?? 0;
    }
    return total / 30;
  }, [dailyActivity]);

  function formatCatchupEstimate(unreadCount: number): string | null {
    if (unreadCount <= 0 || avgChaptersPerDay <= 0) return null;
    const days = unreadCount / avgChaptersPerDay;
    if (days < 1) return 'Today at your pace';
    if (days < 14) return `~${Math.ceil(days)}d at your pace`;
    const weeks = Math.round(days / 7);
    return `~${weeks} ${weeks === 1 ? 'wk' : 'wks'} at your pace`;
  }

  const missingCoverCount = useMemo(
    () => series.filter((item) => !isValidCoverUrl(item.coverUrl)).length,
    [series],
  );

  const stats = useMemo(() => {
    const readingCount = series.filter((s) => s.status === 'Reading').length;
    const completedCount = series.filter((s) => s.status === 'Completed').length;
    const planCount = series.filter((s) => s.status === 'Plan to read').length;
    const totalChapters = series.reduce((sum, s) => sum + (s.chapter || 0), 0);
    const syncedCount = series.filter((s) => getTrackedSeriesKeys(s).length > 0).length;
    const chapters7d = last7DaysValues.reduce((sum, v) => sum + v, 0);
    const completionRate = series.length > 0 ? Math.round((completedCount / series.length) * 100) : 0;

    return {
      total: series.length,
      reading: readingCount,
      completed: completedCount,
      plan: planCount,
      totalChapters,
      syncedCount,
      chapters7d,
      completionRate,
    };
  }, [series, last7DaysValues]);

  const donutSlices: DonutSlice[] = useMemo(() => {
    if (donutMode === 'status') {
      return [
        { label: 'Reading', value: stats.reading, color: 'var(--chart-1)' },
        { label: 'Completed', value: stats.completed, color: 'var(--chart-2)' },
        { label: 'Plan to read', value: stats.plan, color: 'var(--chart-3)' },
      ];
    }

    const counts = new Map<SeriesType, number>();
    for (const item of series) {
      counts.set(item.type, (counts.get(item.type) ?? 0) + 1);
    }
    return TYPE_OPTIONS.map((type, idx) => ({
      label: type,
      value: counts.get(type) ?? 0,
      color: CHART_COLORS[idx % CHART_COLORS.length]!,
    }));
  }, [donutMode, series, stats]);

  const continueReading = useMemo(
    () =>
      [...series]
        .filter((s) => s.status === 'Reading')
        .sort((a, b) => getSeriesTimestamp(b) - getSeriesTimestamp(a))
        .slice(0, 6),
    [series],
  );

  const filteredLibrary = useMemo(() => {
    const q = search.trim().toLowerCase();

    return [...series]
      .filter((item) => {
        if (statusFilter !== 'All' && item.status !== statusFilter) return false;
        if (typeFilter !== 'All' && item.type !== typeFilter) return false;
        if (!q) return true;
        const hosts = getTrackedUrlsList(item).join(' ').toLowerCase();
        return (
          item.title.toLowerCase().includes(q) ||
          item.url.toLowerCase().includes(q) ||
          hosts.includes(q)
        );
      })
      .sort((a, b) => {
        switch (sortMode) {
          case 'recent':
            return getSeriesTimestamp(b) - getSeriesTimestamp(a);
          case 'title':
            return a.title.localeCompare(b.title);
          case 'chapter':
            return b.chapter - a.chapter;
          case 'status':
            return (
              STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
              getSeriesTimestamp(b) - getSeriesTimestamp(a)
            );
        }
      });
  }, [series, search, statusFilter, typeFilter, sortMode]);

  const groupedHistory = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = history.filter((item) => {
      if (historyFilter !== 'all' && item.action !== historyFilter) return false;
      if (q && !item.seriesTitle.toLowerCase().includes(q)) return false;
      return true;
    });

    const groups = new Map<string, HistoryEntry[]>();
    for (const entry of filtered) {
      const label = getDateGroupLabel(entry.timestamp);
      const list = groups.get(label);
      if (list) list.push(entry);
      else groups.set(label, [entry]);
    }

    return [...groups.entries()];
  }, [history, search, historyFilter]);

  const unreadSeries = useMemo(
    () =>
      series
        .filter(
          (item) =>
            typeof item.latestReleasedChapter === 'number' &&
            item.latestReleasedChapter > item.chapter,
        )
        .sort(
          (a, b) =>
            (b.latestReleasedChapter! - b.chapter) -
            (a.latestReleasedChapter! - a.chapter),
        ),
    [series],
  );

  const stalledSeries = useMemo(() => {
    const cutoff = Date.now() - stallDays * 86400000;
    return series
      .filter((item) => item.status === 'Reading' && getSeriesTimestamp(item) < cutoff)
      .sort((a, b) => getSeriesTimestamp(a) - getSeriesTimestamp(b));
  }, [series, stallDays]);

  const catchupBadgeCount = unreadSeries.length + stalledSeries.length;

  const importPreview: ImportPreview | null = useMemo(() => {
    if (!parsedImport) return null;
    return computeImportPreview(series, parsedImport.series, importMode);
  }, [series, parsedImport, importMode]);

  // Actions
  async function refreshHistory() {
    setHistory(await getAllHistory());
  }

  async function openSweepModal() {
    setSweepModalOpen(true);
    setSweepMessage('');
    setIsSweeping(true);
    try {
      const items = (await browser.runtime.sendMessage({
        type: 'READSYNC_SWEEP_TABS',
      })) as SweepTabItem[];
      const list = Array.isArray(items) ? items : [];
      setSweepItems(list);
      setSweepSyncIds(list.filter((i) => i.status === 'newer').map((i) => i.tabId));
      setSweepAddIds(list.filter((i) => i.status === 'new').map((i) => i.tabId));
      // Never pre-select tabs to close automatically — keep close opt-in.
      setSweepCloseIds([]);
    } catch {
      setError('Could not scan open browser tabs.');
    } finally {
      setIsSweeping(false);
    }
  }

  async function handleApplySweep() {
    const syncReadings = sweepItems
      .filter((i) => sweepSyncIds.includes(i.tabId))
      .map((i) => ({ tabId: i.tabId, reading: i.reading }));
    const addReadings = sweepItems
      .filter((i) => sweepAddIds.includes(i.tabId))
      .map((i) => ({ tabId: i.tabId, reading: i.reading }));

    if (syncReadings.length === 0 && addReadings.length === 0 && sweepCloseIds.length === 0) {
      return;
    }

    if (sweepCloseIds.length > 0) {
      const ok = window.confirm(
        `Close ${sweepCloseIds.length} selected reading ${sweepCloseIds.length === 1 ? 'tab' : 'tabs'}?`,
      );
      if (!ok) return;
    }

    setIsSweeping(true);
    try {
      const res = (await browser.runtime.sendMessage({
        type: 'READSYNC_SWEEP_APPLY',
        payload: { syncReadings, addReadings, closeTabIds: sweepCloseIds },
      })) as SweepApplyResult | undefined;

      await loadData();
      setSweepMessage(
        `Done: ${res?.syncedCount ?? 0} synced, ${res?.addedCount ?? 0} added, ${res?.closedCount ?? 0} closed.`,
      );
      // Re-scan remaining open tabs
      const refreshed = (await browser.runtime.sendMessage({
        type: 'READSYNC_SWEEP_TABS',
      })) as SweepTabItem[];
      setSweepItems(Array.isArray(refreshed) ? refreshed : []);
      setSweepSyncIds([]);
      setSweepAddIds([]);
      setSweepCloseIds([]);
    } catch {
      setError('Could not complete tab sweep.');
    } finally {
      setIsSweeping(false);
    }
  }

  async function handleImportFileChange(file: File | null) {
    setImportMessage('');
    setParsedImport(null);
    if (!file) return;
    setImportFileName(file.name);
    try {
      const text = await file.text();
      const parsed = parseImportFile(file.name, text);
      setParsedImport(parsed);
    } catch (err) {
      setImportMessage(
        err instanceof Error ? err.message : 'Could not parse import file.',
      );
    }
  }

  async function handleConfirmImport() {
    if (!parsedImport || !importPreview) return;

    try {
      if (importMode === 'replace') {
        const confirmed = window.confirm(
          `Replace your entire library (${series.length} series) with ${parsedImport.series.length} imported series?`,
        );
        if (!confirmed) return;
        await replaceAllData(
          parsedImport.series,
          parsedImport.history.length > 0 ? parsedImport.history : undefined,
        );
      } else {
        const combined = [...importPreview.toAdd, ...importPreview.toUpdate];
        if (combined.length > 0) {
          await saveAllSeries(combined);
        }
      }

      await loadData();
      notifyLibraryUpdated();
      setImportMessage(
        importMode === 'replace'
          ? `Restored ${parsedImport.series.length} series.`
          : `Imported: +${importPreview.toAdd.length} new, ${importPreview.toUpdate.length} updated, ${importPreview.skipped} unchanged.`,
      );
      setParsedImport(null);
      setImportFileName('');

      // Kick off gentle background cover + alias backfill for imported entries
      browser.runtime.sendMessage({ type: 'READSYNC_BACKFILL_COVERS' }).catch(() => {});
    } catch {
      setImportMessage('Could not write imported data to storage.');
    }
  }

  async function handleCheckReleases() {
    setIsCheckingReleases(true);
    setReleaseMessage('');
    try {
      const res = (await browser.runtime.sendMessage({
        type: 'READSYNC_CHECK_RELEASES',
      })) as ReleaseCheckResult | undefined;

      await loadData();
      if (res?.ok) {
        setReleaseMessage(
          `Checked ${res.checkedCount} active titles — ${res.withUnreadCount} with newer chapters available (${res.updatedCount} updated).`,
        );
      }
    } catch {
      setReleaseMessage('Could not check releases right now.');
    } finally {
      setIsCheckingReleases(false);
    }
  }

  async function handleBackfillCovers() {
    setIsBackfilling(true);
    setCoverMessage('');
    try {
      const res = (await browser.runtime.sendMessage({
        type: 'READSYNC_BACKFILL_COVERS',
      })) as { ok: boolean; updatedCount: number; checkedCount: number } | undefined;

      await loadData();
      if (res?.ok) {
        setCoverMessage(
          res.updatedCount > 0
            ? `Fetched ${res.updatedCount} of ${res.checkedCount} missing covers from AniList/MangaDex.`
            : `Checked ${res.checkedCount} titles — no matching covers found.`,
        );
      }
    } catch (err) {
      console.error('Cover backfill failed:', err);
      setError('Could not fetch covers right now. Please try again.');
    } finally {
      setIsBackfilling(false);
    }
  }

  async function handleFetchSingleCover() {
    if (!formTitle.trim()) return;
    setIsFetchingCover(true);
    try {
      const res = (await browser.runtime.sendMessage({
        type: 'READSYNC_FETCH_COVER',
        title: formTitle.trim(),
        seriesType: formType,
      })) as { coverUrl?: string | null; aliases?: string[] } | undefined;

      if (res?.coverUrl) {
        setFormCoverUrl(res.coverUrl);
      }
      if (Array.isArray(res?.aliases) && res.aliases.length > 0) {
        setFormAliases((prev) => dedupeAliases(formTitle.trim(), [...prev, ...res.aliases!]));
      }
      if (!res?.coverUrl && (!res?.aliases || res.aliases.length === 0)) {
        setError(`No cover found for "${formTitle.trim()}". You can paste an image URL manually.`);
      }
    } catch {
      setError('Could not reach AniList/MangaDex to fetch a cover.');
    } finally {
      setIsFetchingCover(false);
    }
  }

  async function handleSaveSettings(next: ReadSyncSettings) {
    setSettings(next);
    try {
      await browser.runtime.sendMessage({
        type: 'READSYNC_SAVE_SETTINGS',
        settings: next,
      });
    } catch {
      // Ignore message errors.
    }
  }

  async function handleMigrateDomain(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!migrateOldDomain.trim() || !migrateNewDomain.trim()) return;
    setMigrateResult('');
    try {
      const res = (await browser.runtime.sendMessage({
        type: 'READSYNC_MIGRATE_DOMAIN',
        oldDomain: migrateOldDomain.trim(),
        newDomain: migrateNewDomain.trim(),
      })) as { ok: boolean; migratedCount: number } | undefined;

      if (res?.ok) {
        await loadData();
        setMigrateResult(
          res.migratedCount > 0
            ? `Migrated ${res.migratedCount} ${res.migratedCount === 1 ? 'series' : 'series'} to ${migrateNewDomain.trim()}.`
            : `No series found matching "${migrateOldDomain.trim()}".`,
        );
      }
    } catch {
      setMigrateResult('Domain migration failed.');
    }
  }

  function openAddModal() {
    setEditingSeries(null);
    setFormTitle('');
    setFormType('Novel');
    setFormStatus('Reading');
    setFormChapter('0');
    setFormUrl('');
    setFormCoverUrl('');
    setFormTrackedUrls([]);
    setFormIgnoredUrls([]);
    setFormSources([]);
    setFormAliases([]);
    setNewAliasInput('');
    setFormLinkedSeriesId('');
    setFormLinkedNote('');
    setFormNotes('');
    setModalOpen(true);
  }

  function openEditModal(item: Series) {
    setEditingSeries(item);
    setFormTitle(item.title);
    setFormType(item.type);
    setFormStatus(item.status);
    setFormChapter(String(item.chapter));
    setFormUrl(item.url);
    setFormCoverUrl(item.coverUrl ?? '');
    setFormTrackedUrls(getTrackedUrlsList(item));
    setFormIgnoredUrls(item.ignoredUrls ?? []);
    setFormSources(getNormalizedSources(item));
    setFormAliases(item.aliases ?? []);
    setNewAliasInput('');
    setFormLinkedSeriesId(item.linkedSeriesId ? String(item.linkedSeriesId) : '');
    setFormLinkedNote(item.linkedOffsetNote ?? '');
    setFormNotes(item.notes ?? '');
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditingSeries(null);
  }

  async function handleSubmitForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedTitle = formTitle.trim();
    if (!trimmedTitle) return;

    const trimmedUrl = formUrl.trim();
    const trimmedCover = formCoverUrl.trim();
    const validCover = isValidCoverUrl(trimmedCover) ? trimmedCover : undefined;
    const nextChapter = Math.max(0, Number(formChapter) || 0);
    const canonical = trimmedUrl ? extractSeriesUrl(trimmedUrl) : '';
    const now = new Date().toISOString();

    if (editingSeries) {
      const mergedTracked = canonical
        ? mergeCanonicalUrls(formTrackedUrls, canonical)
        : formTrackedUrls;
      const filteredIgnored = canonical
        ? formIgnoredUrls.filter(
            (u) => normalizeSeriesUrl(u) !== normalizeSeriesUrl(canonical),
          )
        : formIgnoredUrls;

      const updated: Series = {
        ...editingSeries,
        title: trimmedTitle,
        type: formType,
        status: formStatus,
        chapter: nextChapter,
        url: trimmedUrl,
        coverUrl: validCover,
        seriesUrl: mergedTracked[0] || undefined,
        seriesUrls: mergedTracked,
        ignoredUrls: filteredIgnored,
        sources: formSources.filter((src) =>
          mergedTracked.some(
            (u) => normalizeSeriesUrl(u) === normalizeSeriesUrl(src.seriesUrl),
          ),
        ),
        aliases: dedupeAliases(trimmedTitle, formAliases),
        linkedSeriesId: formLinkedSeriesId ? Number(formLinkedSeriesId) : undefined,
        linkedOffsetNote: formLinkedNote.trim() || undefined,
        notes: formNotes.trim() || undefined,
        updatedAt: now,
      };

      try {
        if (updated.chapter !== editingSeries.chapter) {
          await saveSeriesWithHistory(updated, {
            seriesId: updated.id,
            seriesTitle: updated.title,
            action: 'progress',
            previousChapter: editingSeries.chapter,
            newChapter: updated.chapter,
          });
        } else {
          await saveSeries(updated);
        }

        setSeries((current) =>
          current.map((s) => (s.id === updated.id ? updated : s)),
        );
        await refreshHistory();
        notifyLibraryUpdated();
        closeModal();
        setError('');
      } catch (err) {
        console.error('Could not update series:', err);
        setError('Could not save your changes. Please try again.');
      }
      return;
    }

    const newSeries: Series = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      title: trimmedTitle,
      type: formType,
      status: formStatus,
      chapter: nextChapter,
      url: trimmedUrl,
      coverUrl: validCover,
      seriesUrl: canonical || undefined,
      seriesUrls: canonical ? [canonical] : [],
      ignoredUrls: [],
      notes: formNotes.trim() || undefined,
      updatedAt: now,
    };

    const duplicate = series.find(
      (item) => normalizeTitle(item.title) === normalizeTitle(newSeries.title),
    );

    if (duplicate) {
      setPendingSeries(newSeries);
      setDuplicateMatch(duplicate);
      setSeparateName(
        trimmedUrl
          ? `${newSeries.title} (${getSeriesHostname(trimmedUrl)})`
          : `${newSeries.title} (Alternate)`,
      );
      closeModal();
      return;
    }

    try {
      await saveSeriesWithHistory(newSeries, {
        seriesId: newSeries.id,
        seriesTitle: newSeries.title,
        action: 'added',
        previousChapter: null,
        newChapter: newSeries.chapter,
      });

      setSeries((current) => [newSeries, ...current]);
      await refreshHistory();
      notifyLibraryUpdated();
      closeModal();
      setError('');

      if (!newSeries.coverUrl) {
        browser.runtime
          .sendMessage({
            type: 'READSYNC_FETCH_COVER',
            title: newSeries.title,
            seriesType: newSeries.type,
          })
          .then(async (res) => {
            const cover = (res as { coverUrl?: string | null } | undefined)?.coverUrl;
            if (cover) {
              const updated = { ...newSeries, coverUrl: cover };
              await saveSeries(updated);
              setSeries((curr) => curr.map((s) => (s.id === updated.id ? updated : s)));
              notifyLibraryUpdated();
            }
          })
          .catch(() => {});
      }
    } catch (err) {
      console.error('Could not add series:', err);
      setError('Could not save this series. Please try again.');
    }
  }

  async function linkBothSources() {
    if (!pendingSeries || !duplicateMatch) return;

    const newCanonical =
      pendingSeries.seriesUrl ||
      (pendingSeries.url ? extractSeriesUrl(pendingSeries.url) : '');
    const newKey = normalizeSeriesUrl(newCanonical);
    const mergedTracked = mergeCanonicalUrls(
      duplicateMatch.seriesUrls ?? [],
      duplicateMatch.seriesUrl,
      duplicateMatch.url,
      newCanonical,
    );
    const filteredIgnored = (duplicateMatch.ignoredUrls ?? []).filter(
      (u) => normalizeSeriesUrl(u) !== newKey,
    );
    const nextChapter = Math.max(duplicateMatch.chapter, pendingSeries.chapter);

    const updated: Series = {
      ...duplicateMatch,
      chapter: nextChapter,
      coverUrl: duplicateMatch.coverUrl || pendingSeries.coverUrl,
      url:
        pendingSeries.chapter >= duplicateMatch.chapter && pendingSeries.url
          ? pendingSeries.url
          : duplicateMatch.url,
      seriesUrl: duplicateMatch.seriesUrl || newCanonical || undefined,
      seriesUrls: mergedTracked,
      ignoredUrls: filteredIgnored,
      updatedAt: new Date().toISOString(),
    };

    try {
      if (nextChapter !== duplicateMatch.chapter) {
        await saveSeriesWithHistory(updated, {
          seriesId: updated.id,
          seriesTitle: updated.title,
          action: 'progress',
          previousChapter: duplicateMatch.chapter,
          newChapter: updated.chapter,
        });
      } else {
        await saveSeries(updated);
      }

      setSeries((current) =>
        current.map((s) => (s.id === updated.id ? updated : s)),
      );
      await refreshHistory();
      notifyLibraryUpdated();
      setDuplicateMatch(null);
      setPendingSeries(null);
      setError('');
    } catch (err) {
      console.error('Could not link websites:', err);
      setError('Could not link both websites.');
    }
  }

  async function replaceExisting() {
    if (!pendingSeries || !duplicateMatch) return;

    const newCanonical =
      pendingSeries.seriesUrl ||
      (pendingSeries.url ? extractSeriesUrl(pendingSeries.url) : '');
    const newKey = normalizeSeriesUrl(newCanonical);
    const previousUrls = mergeCanonicalUrls(
      duplicateMatch.seriesUrls ?? [],
      duplicateMatch.seriesUrl,
      duplicateMatch.url,
    ).filter((u) => normalizeSeriesUrl(u) !== newKey);

    const nextIgnored = newKey
      ? mergeCanonicalUrls(duplicateMatch.ignoredUrls ?? [], ...previousUrls)
      : duplicateMatch.ignoredUrls ?? [];

    const updated: Series = {
      ...pendingSeries,
      id: duplicateMatch.id,
      coverUrl: pendingSeries.coverUrl || duplicateMatch.coverUrl,
      seriesUrl: newCanonical || duplicateMatch.seriesUrl,
      seriesUrls: newCanonical ? [newCanonical] : duplicateMatch.seriesUrls ?? [],
      ignoredUrls: nextIgnored,
      updatedAt: new Date().toISOString(),
    };

    try {
      await saveSeriesWithHistory(updated, {
        seriesId: updated.id,
        seriesTitle: updated.title,
        action: 'replaced',
        previousChapter: duplicateMatch.chapter,
        newChapter: updated.chapter,
      });

      setSeries((current) =>
        current.map((s) => (s.id === updated.id ? updated : s)),
      );
      await refreshHistory();
      notifyLibraryUpdated();
      setDuplicateMatch(null);
      setPendingSeries(null);
      setError('');
    } catch (err) {
      console.error('Could not replace series:', err);
      setError('Could not replace the existing entry.');
    }
  }

  async function saveAsSeparate() {
    if (!pendingSeries || !separateName.trim()) return;

    const canonical =
      pendingSeries.seriesUrl ||
      (pendingSeries.url ? extractSeriesUrl(pendingSeries.url) : '');
    const separateSeries: Series = {
      ...pendingSeries,
      id: Date.now() + Math.floor(Math.random() * 1000),
      title: separateName.trim(),
      seriesUrl: canonical || undefined,
      seriesUrls: canonical ? [canonical] : [],
      ignoredUrls: [],
    };

    try {
      await saveSeriesWithHistory(separateSeries, {
        seriesId: separateSeries.id,
        seriesTitle: separateSeries.title,
        action: 'added',
        previousChapter: null,
        newChapter: separateSeries.chapter,
      });

      setSeries((current) => [separateSeries, ...current]);
      await refreshHistory();
      notifyLibraryUpdated();
      setDuplicateMatch(null);
      setPendingSeries(null);
      setError('');
    } catch (err) {
      console.error('Could not save separate entry:', err);
      setError('Could not save the separate entry.');
    }
  }

  async function setChapterExact(id: number, targetChapter: number) {
    const existing = series.find((item) => item.id === id);
    setJumpSeriesId(null);
    if (!existing) return;

    const nextChapter = Math.max(0, targetChapter);
    if (!Number.isFinite(nextChapter) || nextChapter === existing.chapter) return;

    const updated: Series = {
      ...existing,
      chapter: nextChapter,
      scrollPercent: 0,
      updatedAt: new Date().toISOString(),
    };

    try {
      await saveSeriesWithHistory(updated, {
        seriesId: updated.id,
        seriesTitle: updated.title,
        action: 'progress',
        previousChapter: existing.chapter,
        newChapter: updated.chapter,
      });

      setSeries((current) =>
        current.map((s) => (s.id === id ? updated : s)),
      );
      await refreshHistory();
      notifyLibraryUpdated();
      setError('');
    } catch (err) {
      console.error('Could not jump chapter:', err);
      setError('Could not update chapter progress.');
    }
  }

  function startChapterJump(item: Series) {
    setJumpSeriesId(item.id);
    setJumpValue(String(item.chapter));
  }

  function renderChapterControl(item: Series, showScroll = false) {
    if (jumpSeriesId === item.id) {
      return (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void setChapterExact(item.id, Number.parseFloat(jumpValue));
          }}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
        >
          <span style={{ fontSize: 11, color: 'var(--muted-foreground)' }}>Ch.</span>
          <input
            type="number"
            step="any"
            min="0"
            value={jumpValue}
            autoFocus
            onChange={(e) => setJumpValue(e.target.value)}
            onBlur={() => void setChapterExact(item.id, Number.parseFloat(jumpValue))}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setJumpSeriesId(null);
              }
            }}
            aria-label={`Jump to chapter for ${item.title}`}
            style={{
              width: 68,
              height: 24,
              padding: '0 6px',
              border: '1px solid var(--ring)',
              borderRadius: 5,
              background: 'var(--background)',
              color: 'var(--foreground)',
              fontSize: 12,
              fontWeight: 600,
            }}
          />
        </form>
      );
    }

    return (
      <button
        type="button"
        className="chapter-label num"
        onClick={() => startChapterJump(item)}
        title="Click to jump to a specific chapter"
        style={{
          border: 0,
          padding: '1px 4px',
          marginLeft: -4,
          borderRadius: 4,
          background: 'transparent',
          cursor: 'pointer',
        }}
      >
        <small>Ch.</small>
        {item.chapter}
        {showScroll && (
          <span style={{ marginLeft: 6, fontSize: 11, color: 'var(--muted-foreground)', fontWeight: 500 }}>
            · {item.scrollPercent}%
          </span>
        )}
      </button>
    );
  }

  async function updateProgress(id: number, delta: number) {
    const existing = series.find((item) => item.id === id);
    if (!existing) return;

    const nextChapter = Math.max(0, existing.chapter + delta);
    if (nextChapter === existing.chapter) return;

    const updated: Series = {
      ...existing,
      chapter: nextChapter,
      updatedAt: new Date().toISOString(),
    };

    try {
      await saveSeriesWithHistory(updated, {
        seriesId: updated.id,
        seriesTitle: updated.title,
        action: 'progress',
        previousChapter: existing.chapter,
        newChapter: updated.chapter,
      });

      setSeries((current) =>
        current.map((s) => (s.id === id ? updated : s)),
      );
      await refreshHistory();
      notifyLibraryUpdated();
      setError('');
    } catch (err) {
      console.error('Could not update progress:', err);
      setError('Could not update chapter progress.');
    }
  }

  async function updateStatusInline(item: Series, nextStatus: ReadingStatus) {
    if (item.status === nextStatus) return;
    const updated: Series = {
      ...item,
      status: nextStatus,
      updatedAt: new Date().toISOString(),
    };
    try {
      await saveSeries(updated);
      setSeries((current) =>
        current.map((s) => (s.id === item.id ? updated : s)),
      );
      notifyLibraryUpdated();
    } catch (err) {
      console.error('Could not update status:', err);
      setError('Could not update reading status.');
    }
  }

  async function removeSeries(item: Series) {
    const confirmed = window.confirm(
      `Remove "${item.title}" from your library? Its reading history will remain saved.`,
    );
    if (!confirmed) return;

    try {
      await deleteSeriesWithHistory(item.id, {
        seriesId: item.id,
        seriesTitle: item.title,
        action: 'deleted',
        previousChapter: item.chapter,
        newChapter: null,
      });

      setSeries((current) => current.filter((s) => s.id !== item.id));
      await refreshHistory();
      notifyLibraryUpdated();
      setError('');
    } catch (err) {
      console.error('Could not remove series:', err);
      setError('Could not remove this series.');
    }
  }

  function handleSearchChange(value: string) {
    setSearch(value);
    if (view === 'overview' && value.trim()) {
      setView('library');
    }
  }

  function renderSeriesCard(item: Series, showDelete = true) {
    const trackedCount = getTrackedUrlsList(item).length;
    const bestSource = getBestSource(item);
    const readUrl = getBestChapterUrl(item);
    const isMirrorAhead =
      Boolean(bestSource) &&
      bestSource!.lastSeenChapter > item.chapter;
    const showScroll =
      typeof item.scrollPercent === 'number' &&
      item.scrollPercent >= 5 &&
      item.scrollPercent < 95 &&
      Boolean(item.scrollUrl);
    const linkedPair = item.linkedSeriesId
      ? series.find((s) => s.id === item.linkedSeriesId)
      : undefined;

    return (
      <article className="series-card" key={item.id}>
        <div className="series-card-top">
          <SeriesCover title={item.title} coverUrl={item.coverUrl} />
          <div className="series-info">
            <h4 title={item.title}>{item.title}</h4>
            <div className="pill-row">
              <span className="badge">{item.type}</span>
              <span className={getStatusBadgeClass(item.status)}>
                {item.status}
              </span>
              {trackedCount > 1 && (
                <span className="badge sync">{trackedCount} sites</span>
              )}
              {isMirrorAhead && bestSource && (
                <span className="badge reading">
                  Ch {bestSource.lastSeenChapter} on {bestSource.host}
                </span>
              )}
              {linkedPair && (
                <button
                  type="button"
                  className="badge sync"
                  style={{ cursor: 'pointer' }}
                  title={item.linkedOffsetNote || `Paired with ${linkedPair.title}`}
                  onClick={() => openEditModal(linkedPair)}
                >
                  ⇄ {linkedPair.type}
                </button>
              )}
              {item.notes && (
                <button
                  type="button"
                  className="badge"
                  style={{ cursor: 'pointer' }}
                  title={item.notes}
                  onClick={() => openEditModal(item)}
                >
                  Note
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="series-meta-row">
          {renderChapterControl(item, showScroll)}
          <span className="time-label">
            {formatRelativeTime(item.updatedAt ?? item.id)}
          </span>
        </div>

        {showScroll && (
          <div className="kpi-progress-track" style={{ marginTop: -6, height: 4 }}>
            <div
              className="kpi-progress-fill"
              style={{ width: `${item.scrollPercent}%`, background: 'var(--chart-1)' }}
            />
          </div>
        )}

        <div className="series-actions">
          <button
            className="btn btn-outline btn-icon"
            disabled={item.chapter <= 0}
            aria-label={`Decrease ${item.title} chapter`}
            onClick={() => updateProgress(item.id, -1)}
          >
            −
          </button>
          <button
            className="btn btn-outline btn-icon"
            aria-label={`Increase ${item.title} chapter`}
            onClick={() => updateProgress(item.id, 1)}
          >
            +
          </button>
          {readUrl ? (
            <a
              className="btn btn-primary btn-sm read-link"
              href={readUrl}
              target="_blank"
              rel="noreferrer"
              title={bestSource ? `Best source: ${bestSource.host}` : undefined}
            >
              Read ↗
            </a>
          ) : (
            <button
              className="btn btn-outline btn-sm read-link"
              onClick={() => openEditModal(item)}
            >
              Add URL
            </button>
          )}
          <button
            className="btn btn-outline btn-sm"
            title="Edit series, cover & sites"
            onClick={() => openEditModal(item)}
          >
            Edit
          </button>
          {showDelete && (
            <button
              className="btn btn-ghost btn-icon btn-danger"
              title="Remove series"
              onClick={() => removeSeries(item)}
            >
              ×
            </button>
          )}
        </div>
      </article>
    );
  }

  function renderTimelineItem(entry: HistoryEntry, exactTime = false) {
    const delta = getChapterDelta(entry);
    return (
      <article className="timeline-item" key={entry.id}>
        <div className={`tl-node ${entry.action}`}>
          {historyIcon(entry.action)}
        </div>
        <div className="tl-body">
          <h4>{entry.seriesTitle}</h4>
          <p>{historyText(entry)}</p>
        </div>
        <div className="tl-delta">
          {delta > 0 && <span className="delta-chip num">+{delta} ch</span>}
          <span className="tl-time">
            {exactTime
              ? formatTimeOnly(entry.timestamp)
              : formatRelativeTime(entry.timestamp)}
          </span>
        </div>
      </article>
    );
  }

  const viewLabel =
    view === 'overview'
      ? 'Overview'
      : view === 'catchup'
        ? 'Catch-Up'
        : view === 'library'
          ? 'Library'
          : 'History';

  return (
    <div className="dash-shell">
      <aside className="dash-sidebar">
        <div className="dash-brand">
          <div className="dash-logo">R</div>
          <div>
            <h1>ReadSync</h1>
            <p>Reading Tracker</p>
          </div>
        </div>

        <div className="dash-nav-section">Workspace</div>
        <nav className="dash-nav" aria-label="Dashboard navigation">
          <button
            className={view === 'overview' ? 'dash-nav-item active' : 'dash-nav-item'}
            onClick={() => setView('overview')}
          >
            <span className="dash-nav-label">
              <span className="dash-nav-icon">
                <NavIcon name="overview" />
              </span>
              Overview
            </span>
          </button>

          <button
            className={view === 'catchup' ? 'dash-nav-item active' : 'dash-nav-item'}
            onClick={() => setView('catchup')}
          >
            <span className="dash-nav-label">
              <span className="dash-nav-icon">
                <NavIcon name="catchup" />
              </span>
              Catch-Up
            </span>
            {catchupBadgeCount > 0 && (
              <span className="dash-nav-count">{catchupBadgeCount}</span>
            )}
          </button>

          <button
            className={view === 'library' ? 'dash-nav-item active' : 'dash-nav-item'}
            onClick={() => setView('library')}
          >
            <span className="dash-nav-label">
              <span className="dash-nav-icon">
                <NavIcon name="library" />
              </span>
              Library
            </span>
            <span className="dash-nav-count">{series.length}</span>
          </button>

          <button
            className={view === 'history' ? 'dash-nav-item active' : 'dash-nav-item'}
            onClick={() => setView('history')}
          >
            <span className="dash-nav-label">
              <span className="dash-nav-icon">
                <NavIcon name="history" />
              </span>
              History
            </span>
            <span className="dash-nav-count">{history.length}</span>
          </button>
        </nav>

        <button className="dash-sidebar-cta" onClick={openAddModal}>
          + Add Series
        </button>

        <div className="dash-sidebar-footer">
          <button
            className="theme-toggle"
            onClick={() => {
              setImportMessage('');
              setBackupModalOpen(true);
            }}
          >
            <span>Data & Backup</span>
            <span>JSON / CSV</span>
          </button>
          <button
            className="theme-toggle"
            onClick={() => setSettingsModalOpen(true)}
          >
            <span>Tracking settings</span>
            <span>{COMPLETION_THRESHOLDS[settings.completionPreset].label}</span>
          </button>
          <button
            className="theme-toggle"
            onClick={() => setSitesModalOpen(true)}
          >
            <span>Supported sites</span>
            <span className="num">{SITE_ADAPTERS.length}</span>
          </button>
          <button
            className="theme-toggle"
            onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
          >
            <span>Appearance</span>
            <span>{theme === 'dark' ? 'Dark' : 'Light'}</span>
          </button>
          <div className="storage-row">
            <span className="storage-dot" />
            Local IndexedDB storage
          </div>
        </div>
      </aside>

      <div className="dash-content">
        <header className="topbar">
          <span className="topbar-crumb">
            ReadSync / <strong>{viewLabel}</strong>
          </span>
          <div className="topbar-right">
            <input
              className="topbar-search"
              value={search}
              onChange={(e) => handleSearchChange(e.target.value)}
              placeholder="Search titles or sites..."
              aria-label="Search titles or sites"
            />
            <button
              className="btn btn-outline btn-sm"
              onClick={() => void openSweepModal()}
            >
              Sweep tabs
            </button>
            {missingCoverCount > 0 && (
              <button
                className="btn btn-outline btn-sm"
                disabled={isBackfilling}
                onClick={handleBackfillCovers}
              >
                {isBackfilling
                  ? 'Fetching covers...'
                  : `Fetch covers (${missingCoverCount})`}
              </button>
            )}
            <button className="btn btn-primary btn-sm" onClick={openAddModal}>
              + Add
            </button>
          </div>
        </header>

        <main className="dash-main">
          {error && <div className="error-banner">{error}</div>}
          {coverMessage && (
            <div className="toast-inline" style={{ marginBottom: 16 }}>
              {coverMessage}
            </div>
          )}

          {isLoading ? (
            <div className="empty-box">
              <h4>Loading your library…</h4>
            </div>
          ) : view === 'overview' ? (
            <>
              <div className="page-head">
                <div>
                  <h2>Overview</h2>
                  <p>
                    Reading velocity, active series, and activity history in one view.
                  </p>
                </div>
                <div className="segmented" role="group" aria-label="Activity range">
                  {([7, 14, 30] as VelocityRange[]).map((days) => (
                    <button
                      key={days}
                      className={velocityRange === days ? 'active' : ''}
                      onClick={() => setVelocityRange(days)}
                    >
                      Last {days}d
                    </button>
                  ))}
                </div>
              </div>

              {/* KPI Row (shadcn SectionCards) */}
              <section className="kpi-grid" aria-label="Key metrics">
                <div className="kpi-card">
                  <div className="kpi-top">
                    <span className="kpi-label">Chapters Logged</span>
                    <span className="kpi-badge num">
                      +{stats.chapters7d} · 7d
                    </span>
                  </div>
                  <div className="kpi-middle">
                    <div className="kpi-value num">{stats.totalChapters}</div>
                    <Sparkline values={last7DaysValues} color="var(--chart-1)" />
                  </div>
                  <div className="kpi-footer">
                    Across {history.length} recorded {history.length === 1 ? 'event' : 'events'}
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-top">
                    <span className="kpi-label">Reading Streak</span>
                    <span className="kpi-badge num">Best {streak.best}d</span>
                  </div>
                  <div className="kpi-middle">
                    <div className="kpi-value num">
                      {streak.current}
                      <span style={{ fontSize: '15px', color: 'var(--muted-foreground)', fontWeight: 500 }}>
                        {' '}days
                      </span>
                    </div>
                  </div>
                  <div className="kpi-footer">
                    {streak.activeTotal} active {streak.activeTotal === 1 ? 'day' : 'days'} recorded
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-top">
                    <span className="kpi-label">Active Series</span>
                    <span className="kpi-badge num">{stats.syncedCount} synced</span>
                  </div>
                  <div className="kpi-middle">
                    <div className="kpi-value num">{stats.reading}</div>
                  </div>
                  <div className="kpi-footer">
                    {stats.total} total · {stats.plan} plan to read
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-top">
                    <span className="kpi-label">Completion Rate</span>
                    <span className="kpi-badge num">{stats.completed} done</span>
                  </div>
                  <div className="kpi-middle" style={{ display: 'block' }}>
                    <div className="kpi-value num">{stats.completionRate}%</div>
                    <div className="kpi-progress-track">
                      <div
                        className="kpi-progress-fill"
                        style={{ width: `${stats.completionRate}%` }}
                      />
                    </div>
                  </div>
                  <div className="kpi-footer">
                    Completed share of your library
                  </div>
                </div>
              </section>

              {/* Primary Charts Row */}
              <section className="analytics-row-primary">
                <div className="panel">
                  <div className="panel-head">
                    <div>
                      <h3>Reading Velocity</h3>
                      <p>Chapters progressed per day over the last {velocityRange} days</p>
                    </div>
                  </div>
                  <VelocityChart byDay={dailyActivity} range={velocityRange} />
                </div>

                <div className="panel">
                  <div className="panel-head">
                    <div>
                      <h3>Library Breakdown</h3>
                      <p>Distribution by content type or status</p>
                    </div>
                    <div className="segmented">
                      <button
                        className={donutMode === 'type' ? 'active' : ''}
                        onClick={() => setDonutMode('type')}
                      >
                        Type
                      </button>
                      <button
                        className={donutMode === 'status' ? 'active' : ''}
                        onClick={() => setDonutMode('status')}
                      >
                        Status
                      </button>
                    </div>
                  </div>
                  <DonutChart
                    slices={donutSlices}
                    centerLabel={donutMode === 'type' ? 'Series' : 'Tracked'}
                  />
                </div>
              </section>

              {/* Secondary Insights Row */}
              <section className="analytics-row-secondary">
                <div className="panel">
                  <div className="panel-head">
                    <div>
                      <h3>Activity Heatmap</h3>
                      <p>Daily reading cadence over the last 16 weeks</p>
                    </div>
                  </div>
                  <ActivityHeatmap byDay={dailyActivity} />
                </div>

                <div className="panel">
                  <div className="panel-head">
                    <div>
                      <h3>Top Progressed</h3>
                      <p>Highest chapter counts in your library</p>
                    </div>
                  </div>
                  <TopSeriesBars series={series} onSelect={openEditModal} />
                </div>

                <div className="panel">
                  <div className="panel-head">
                    <div>
                      <h3>Tracked Sources</h3>
                      <p>Linked websites for auto-sync</p>
                    </div>
                  </div>
                  <SourceBreakdown series={series} />
                </div>
              </section>

              {/* Shelf + Activity */}
              <section className="overview-shelf-row">
                <div className="panel">
                  <div className="panel-head">
                    <div>
                      <h3>Continue Reading</h3>
                      <p>Jump straight into your latest chapter</p>
                    </div>
                    <button
                      className="panel-action"
                      onClick={() => setView('library')}
                    >
                      View all →
                    </button>
                  </div>

                  {continueReading.length === 0 ? (
                    <div className="empty-box">
                      <h4>Your shelf is empty</h4>
                      <p>
                        Open a chapter on any supported site (MangaDex, Webnovel, Asura Scans, Royal Road, etc.), or add a title manually.
                      </p>
                      <button className="btn btn-primary" onClick={openAddModal}>
                        + Add your first series
                      </button>
                    </div>
                  ) : (
                    <div className="series-grid">
                      {continueReading.map((item) => renderSeriesCard(item, false))}
                    </div>
                  )}
                </div>

                <div className="panel">
                  <div className="panel-head">
                    <div>
                      <h3>Recent Activity</h3>
                      <p>Latest chapter updates</p>
                    </div>
                    <button
                      className="panel-action"
                      onClick={() => setView('history')}
                    >
                      Full log →
                    </button>
                  </div>

                  {history.length === 0 ? (
                    <p className="muted-copy">
                      No recorded events yet. Updates appear here automatically.
                    </p>
                  ) : (
                    <div className="timeline-list">
                      {history.slice(0, 7).map((entry) =>
                        renderTimelineItem(entry, false),
                      )}
                    </div>
                  )}
                </div>
              </section>
            </>
          ) : view === 'catchup' ? (
            <>
              <div className="page-head">
                <div>
                  <h2>Catch-Up Inbox</h2>
                  <p>
                    New released chapters (via MangaDex / AniList) and stalled series waiting to be resumed.
                  </p>
                </div>
                <button
                  className="btn btn-primary btn-sm"
                  disabled={isCheckingReleases}
                  onClick={() => void handleCheckReleases()}
                >
                  {isCheckingReleases ? 'Checking releases…' : 'Check for updates'}
                </button>
              </div>

              {releaseMessage && (
                <div className="toast-inline" style={{ marginBottom: 16 }}>
                  {releaseMessage}
                </div>
              )}

              <section className="panel" style={{ marginBottom: 16 }}>
                <div className="panel-head">
                  <div>
                    <h3>New Drops ({unreadSeries.length})</h3>
                    <p>Series where the latest released chapter is ahead of your saved progress</p>
                  </div>
                </div>

                {unreadSeries.length === 0 ? (
                  <div className="empty-box">
                    <h4>All caught up</h4>
                    <p>
                      Click "Check for updates" to scan MangaDex & AniList for newer chapters.
                    </p>
                  </div>
                ) : (
                  <div className="series-grid">
                    {unreadSeries.map((item) => {
                      const gap = (item.latestReleasedChapter ?? item.chapter) - item.chapter;
                      const bestUrl = getBestChapterUrl(item);
                      const estimate = formatCatchupEstimate(gap);
                      return (
                        <article className="series-card" key={item.id}>
                          <div className="series-card-top">
                            <SeriesCover title={item.title} coverUrl={item.coverUrl} />
                            <div className="series-info">
                              <h4 title={item.title}>{item.title}</h4>
                              <div className="pill-row">
                                <span className="badge reading num">
                                  {gap % 1 === 0 ? gap : gap.toFixed(1)} unread
                                </span>
                                <span className="badge num">
                                  Latest Ch. {item.latestReleasedChapter}
                                </span>
                                {estimate && (
                                  <span className="badge completed">{estimate}</span>
                                )}
                              </div>
                            </div>
                          </div>
                          <div className="series-meta-row">
                            {renderChapterControl(item, false)}
                            <span className="time-label">
                              {item.lastReleaseCheckAt
                                ? `Checked ${formatRelativeTime(item.lastReleaseCheckAt)}`
                                : 'Not checked'}
                            </span>
                          </div>
                          <div className="series-actions">
                            <button
                              className="btn btn-outline btn-icon"
                              onClick={() => updateProgress(item.id, 1)}
                              title="Mark +1 chapter read"
                            >
                              +
                            </button>
                            {bestUrl && (
                              <a
                                className="btn btn-primary btn-sm read-link"
                                href={bestUrl}
                                target="_blank"
                                rel="noreferrer"
                              >
                                Read next ↗
                              </a>
                            )}
                            <button
                              className="btn btn-outline btn-sm"
                              onClick={() => openEditModal(item)}
                            >
                              Edit
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>

              <section className="panel">
                <div className="panel-head">
                  <div>
                    <h3>Stall / Hiatus Radar ({stalledSeries.length})</h3>
                    <p>Series marked Reading with no activity for {stallDays}+ days</p>
                  </div>
                  <div className="segmented" role="group" aria-label="Stall threshold">
                    {([14, 30, 60] as Array<14 | 30 | 60>).map((days) => (
                      <button
                        key={days}
                        className={stallDays === days ? 'active' : ''}
                        onClick={() => setStallDays(days)}
                      >
                        {days}d+
                      </button>
                    ))}
                  </div>
                </div>

                {stalledSeries.length === 0 ? (
                  <p className="muted-copy">
                    No stalled series in the last {stallDays} days. Keep it up!
                  </p>
                ) : (
                  <div className="site-list">
                    {stalledSeries.map((item) => {
                      const bestUrl = getBestChapterUrl(item);
                      return (
                        <div className="site-chip" key={item.id} style={{ padding: '10px 12px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                            <SeriesCover title={item.title} coverUrl={item.coverUrl} size="sm" />
                            <div style={{ minWidth: 0 }}>
                              <strong style={{ display: 'block', color: 'var(--foreground)', fontSize: 13 }}>
                                {item.title}
                              </strong>
                              <span style={{ fontSize: 11.5 }}>
                                Ch. {item.chapter} · Last read {formatRelativeTime(item.updatedAt ?? item.id)}
                              </span>
                            </div>
                          </div>
                          <div style={{ display: 'flex', gap: 6, flexShrink: 0, flexWrap: 'wrap' }}>
                            {bestUrl && (
                              <a
                                className="btn btn-primary btn-sm"
                                href={bestUrl}
                                target="_blank"
                                rel="noreferrer"
                              >
                                Resume ↗
                              </a>
                            )}
                            <button
                              className="btn btn-outline btn-sm"
                              onClick={() => void updateStatusInline(item, 'Completed')}
                            >
                              Completed
                            </button>
                            <button
                              className="btn btn-ghost btn-sm"
                              onClick={() => void updateStatusInline(item, 'Plan to read')}
                            >
                              Plan to read
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          ) : view === 'library' ? (
            <>
              <div className="page-head">
                <div>
                  <h2>Library</h2>
                  <p>
                    {filteredLibrary.length} of {series.length} series shown — click Edit to update covers, linked sites, or ignored sites.
                  </p>
                </div>
                <div className="segmented" role="group" aria-label="View layout">
                  <button
                    className={layoutMode === 'grid' ? 'active' : ''}
                    onClick={() => setLayoutMode('grid')}
                  >
                    Grid
                  </button>
                  <button
                    className={layoutMode === 'table' ? 'active' : ''}
                    onClick={() => setLayoutMode('table')}
                  >
                    Table
                  </button>
                </div>
              </div>

              <div className="toolbar">
                <div className="filter-tabs">
                  {(
                    [
                      ['All', stats.total],
                      ['Reading', stats.reading],
                      ['Plan to read', stats.plan],
                      ['Completed', stats.completed],
                    ] as Array<[StatusFilter, number]>
                  ).map(([status, count]) => (
                    <button
                      key={status}
                      className={
                        statusFilter === status ? 'filter-tab active' : 'filter-tab'
                      }
                      onClick={() => setStatusFilter(status)}
                    >
                      {status} <span className="num">{count}</span>
                    </button>
                  ))}
                </div>

                <div className="toolbar-controls">
                  <select
                    className="control-select"
                    value={typeFilter}
                    onChange={(e) => setTypeFilter(e.target.value as TypeFilter)}
                    aria-label="Filter by type"
                  >
                    <option value="All">All types</option>
                    {TYPE_OPTIONS.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                  <select
                    className="control-select"
                    value={sortMode}
                    onChange={(e) => setSortMode(e.target.value as SortMode)}
                    aria-label="Sort library"
                  >
                    <option value="recent">Sort: Recently read</option>
                    <option value="title">Sort: Title (A–Z)</option>
                    <option value="chapter">Sort: Highest chapter</option>
                    <option value="status">Sort: Status</option>
                  </select>
                </div>
              </div>

              {filteredLibrary.length === 0 ? (
                <div className="empty-box">
                  <h4>
                    {series.length === 0
                      ? 'No series added yet'
                      : 'Nothing matches your filters'}
                  </h4>
                  <p>
                    {series.length === 0
                      ? 'Add a novel, manga, or webtoon to start tracking your progress.'
                      : 'Try clearing the search box or switching status filters.'}
                  </p>
                  {series.length === 0 && (
                    <button className="btn btn-primary" onClick={openAddModal}>
                      + Add your first series
                    </button>
                  )}
                </div>
              ) : layoutMode === 'grid' ? (
                <div className="series-grid">
                  {filteredLibrary.map((item) => renderSeriesCard(item, true))}
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="lib-table">
                    <thead>
                      <tr>
                        <th>Series</th>
                        <th>Type</th>
                        <th>Status</th>
                        <th>Chapter</th>
                        <th>Updated</th>
                        <th style={{ textAlign: 'right' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredLibrary.map((item) => {
                        const hosts = getTrackedUrlsList(item).map(getSeriesHostname);
                        return (
                          <tr key={item.id}>
                            <td>
                              <div className="tbl-title">
                                <SeriesCover
                                  title={item.title}
                                  coverUrl={item.coverUrl}
                                  size="sm"
                                />
                                <div>
                                  <strong>
                                    {item.title}{' '}
                                    {item.notes && (
                                      <span
                                        className="badge"
                                        title={item.notes}
                                        style={{ marginLeft: 4, verticalAlign: 'middle' }}
                                      >
                                        Note
                                      </span>
                                    )}
                                  </strong>
                                  <span>
                                    {hosts.length > 0
                                      ? hosts.join(' · ')
                                      : 'Manual entry'}
                                  </span>
                                </div>
                              </div>
                            </td>
                            <td>
                              <span className="badge">{item.type}</span>
                            </td>
                            <td>
                              <select
                                className="control-select"
                                value={item.status}
                                onChange={(e) =>
                                  updateStatusInline(
                                    item,
                                    e.target.value as ReadingStatus,
                                  )
                                }
                                aria-label={`Status for ${item.title}`}
                              >
                                {STATUS_OPTIONS.map((st) => (
                                  <option key={st} value={st}>
                                    {st}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="num" style={{ fontWeight: 600 }}>
                              {renderChapterControl(item, false)}
                            </td>
                            <td className="time-label">
                              {formatRelativeTime(item.updatedAt ?? item.id)}
                            </td>
                            <td>
                              <div
                                className="series-actions"
                                style={{ justifyContent: 'flex-end' }}
                              >
                                <button
                                  className="btn btn-outline btn-icon"
                                  disabled={item.chapter <= 0}
                                  onClick={() => updateProgress(item.id, -1)}
                                >
                                  −
                                </button>
                                <button
                                  className="btn btn-outline btn-icon"
                                  onClick={() => updateProgress(item.id, 1)}
                                >
                                  +
                                </button>
                                {getBestChapterUrl(item) && (
                                  <a
                                    className="btn btn-primary btn-sm"
                                    href={getBestChapterUrl(item)}
                                    target="_blank"
                                    rel="noreferrer"
                                  >
                                    Read ↗
                                  </a>
                                )}
                                <button
                                  className="btn btn-outline btn-sm"
                                  onClick={() => openEditModal(item)}
                                >
                                  Edit
                                </button>
                                <button
                                  className="btn btn-ghost btn-icon btn-danger"
                                  onClick={() => removeSeries(item)}
                                >
                                  ×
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
            </>
          ) : (
            <>
              <div className="page-head">
                <div>
                  <h2>Reading History</h2>
                  <p>
                    Complete log of every chapter update, addition, replacement, and removal.
                  </p>
                </div>
              </div>

              <div className="toolbar">
                <div className="filter-tabs">
                  {(
                    [
                      ['all', 'All events'],
                      ['progress', 'Progress'],
                      ['added', 'Added'],
                      ['replaced', 'Replaced'],
                      ['deleted', 'Removed'],
                    ] as Array<[HistoryFilter, string]>
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      className={
                        historyFilter === key ? 'filter-tab active' : 'filter-tab'
                      }
                      onClick={() => setHistoryFilter(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {groupedHistory.length === 0 ? (
                <div className="empty-box">
                  <h4>No history events found</h4>
                  <p>
                    Read a tracked chapter or update your library to build your reading log.
                  </p>
                </div>
              ) : (
                groupedHistory.map(([dateLabel, entries]) => (
                  <section className="panel history-group" key={dateLabel}>
                    <h3 className="history-group-head">
                      {dateLabel} · {entries.length}{' '}
                      {entries.length === 1 ? 'event' : 'events'}
                    </h3>
                    <div className="timeline-list">
                      {entries.map((entry) => renderTimelineItem(entry, true))}
                    </div>
                  </section>
                ))
              )}
            </>
          )}
        </main>
      </div>

      {/* Add / Edit Modal */}
      {modalOpen && (
        <div className="modal-backdrop" onClick={closeModal}>
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="series-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <h3 id="series-modal-title">
                  {editingSeries ? 'Edit Series & Sites' : 'Add Series'}
                </h3>
                <p>
                  {editingSeries
                    ? 'Update cover artwork, progress, tracked sites, and ignored sites.'
                    : 'Add a novel or comic to track automatically.'}
                </p>
              </div>
              <button
                className="btn btn-ghost btn-icon"
                onClick={closeModal}
                aria-label="Close"
              >
                ×
              </button>
            </div>

            <form className="form-stack" onSubmit={handleSubmitForm}>
              <div className="cover-editor">
                <SeriesCover
                  title={formTitle || '?'}
                  coverUrl={formCoverUrl}
                  size="lg"
                />
                <div className="cover-editor-fields">
                  <div className="field">
                    <label htmlFor="dash-cover">Cover thumbnail URL</label>
                    <input
                      id="dash-cover"
                      type="url"
                      value={formCoverUrl}
                      onChange={(e) => setFormCoverUrl(e.target.value)}
                      placeholder="Auto-fetched or paste image URL"
                    />
                  </div>
                  <div className="cover-editor-actions">
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      disabled={!formTitle.trim() || isFetchingCover}
                      onClick={handleFetchSingleCover}
                    >
                      {isFetchingCover ? 'Searching…' : 'Auto-fetch cover'}
                    </button>
                    {formCoverUrl && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setFormCoverUrl('')}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="field">
                <label htmlFor="dash-title">Series title</label>
                <input
                  id="dash-title"
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  placeholder="Enter series title"
                  required
                  autoFocus
                />
              </div>

              <div className="field-row">
                <div className="field">
                  <label htmlFor="dash-type">Type</label>
                  <select
                    id="dash-type"
                    value={formType}
                    onChange={(e) => setFormType(e.target.value as SeriesType)}
                  >
                    {TYPE_OPTIONS.map((t) => (
                      <option key={t}>{t}</option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label htmlFor="dash-status">Status</label>
                  <select
                    id="dash-status"
                    value={formStatus}
                    onChange={(e) =>
                      setFormStatus(e.target.value as ReadingStatus)
                    }
                  >
                    {STATUS_OPTIONS.map((st) => (
                      <option key={st}>{st}</option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label htmlFor="dash-chapter">Chapter</label>
                  <input
                    id="dash-chapter"
                    type="number"
                    min="0"
                    value={formChapter}
                    onChange={(e) => setFormChapter(e.target.value)}
                  />
                </div>
              </div>

              <div className="field">
                <label htmlFor="dash-url">Latest reading URL (optional)</label>
                <input
                  id="dash-url"
                  type="url"
                  value={formUrl}
                  onChange={(e) => setFormUrl(e.target.value)}
                  placeholder="https://..."
                />
              </div>

              <div className="field">
                <label htmlFor="dash-notes">Notes (optional)</label>
                <textarea
                  id="dash-notes"
                  rows={2}
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  placeholder="e.g. Stopped before tournament arc, re-read Ch 88..."
                  style={{
                    width: '100%',
                    padding: '8px 11px',
                    border: '1px solid var(--input)',
                    borderRadius: 6,
                    background: 'var(--background)',
                    color: 'var(--foreground)',
                    fontFamily: 'inherit',
                    fontSize: 12.5,
                    resize: 'vertical',
                    outline: 'none',
                  }}
                />
              </div>

              {editingSeries && (
                <>
                  <div className="modal-section">
                    <h4>Alternate Title Aliases (Cross-site matching)</h4>
                    <div className="pill-row" style={{ marginBottom: 8 }}>
                      {formAliases.length === 0 ? (
                        <span className="muted-copy" style={{ fontSize: 11.5 }}>
                          No aliases yet — click Auto-fetch cover to pull alternate titles.
                        </span>
                      ) : (
                        formAliases.map((alias) => (
                          <span className="badge" key={alias} style={{ gap: 5 }}>
                            {alias}
                            <button
                              type="button"
                              style={{ border: 0, background: 'transparent', color: 'inherit', padding: 0, cursor: 'pointer' }}
                              aria-label={`Remove alias ${alias}`}
                              onClick={() =>
                                setFormAliases((prev) => prev.filter((a) => a !== alias))
                              }
                            >
                              ×
                            </button>
                          </span>
                        ))
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        value={newAliasInput}
                        onChange={(e) => setNewAliasInput(e.target.value)}
                        placeholder="Add alternate title (e.g. romanized name)"
                        style={{ flex: 1, height: 32, padding: '0 10px', border: '1px solid var(--input)', borderRadius: 6, background: 'var(--background)', color: 'var(--foreground)', fontSize: 12 }}
                      />
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => {
                          const trimmed = newAliasInput.trim();
                          if (!trimmed) return;
                          setFormAliases((prev) => dedupeAliases(formTitle, [...prev, trimmed]));
                          setNewAliasInput('');
                        }}
                      >
                        Add
                      </button>
                    </div>
                  </div>

                  <div className="modal-section">
                    <h4>Paired Series (Optional Manhwa ↔ Novel Link)</h4>
                    <div className="field-row" style={{ gridTemplateColumns: '1fr 1fr' }}>
                      <div className="field">
                        <label htmlFor="dash-pair">Linked entry</label>
                        <select
                          id="dash-pair"
                          value={formLinkedSeriesId}
                          onChange={(e) => setFormLinkedSeriesId(e.target.value)}
                        >
                          <option value="">None</option>
                          {series
                            .filter((s) => s.id !== editingSeries.id)
                            .map((s) => (
                              <option key={s.id} value={String(s.id)}>
                                {s.title} ({s.type} · Ch {s.chapter})
                              </option>
                            ))}
                        </select>
                      </div>
                      <div className="field">
                        <label htmlFor="dash-pair-note">Chapter mapping note</label>
                        <input
                          id="dash-pair-note"
                          value={formLinkedNote}
                          onChange={(e) => setFormLinkedNote(e.target.value)}
                          placeholder="e.g. Manhwa 85 ≈ Novel 112"
                        />
                      </div>
                    </div>
                  </div>

                  {formTrackedUrls.length > 0 && (
                    <div className="modal-section">
                      <h4>Tracked Websites & Mirror Health</h4>
                      <div className="site-list">
                        {formTrackedUrls.map((siteUrl) => {
                          const targetKey = normalizeSeriesUrl(siteUrl);
                          const src = formSources.find(
                            (s) => normalizeSeriesUrl(s.seriesUrl) === targetKey,
                          );
                          const isDown = src?.status === 'unreachable';

                          return (
                            <div className="site-chip" key={siteUrl}>
                              <span title={siteUrl}>
                                <strong style={{ color: 'var(--foreground)' }}>
                                  {getSeriesHostname(siteUrl)}
                                </strong>
                                {src && src.lastSeenChapter > 0
                                  ? ` · Ch ${src.lastSeenChapter}`
                                  : ''}
                                {isDown ? ' (Marked down)' : ''}
                              </span>
                              <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                                <button
                                  type="button"
                                  className="btn btn-outline btn-sm"
                                  onClick={() => {
                                    setFormSources((prev) => {
                                      const exists = prev.some(
                                        (s) => normalizeSeriesUrl(s.seriesUrl) === targetKey,
                                      );
                                      if (exists) {
                                        return prev.map((s) =>
                                          normalizeSeriesUrl(s.seriesUrl) === targetKey
                                            ? { ...s, status: isDown ? 'ok' : 'unreachable' }
                                            : s,
                                        );
                                      }
                                      return [
                                        ...prev,
                                        {
                                          seriesUrl: siteUrl,
                                          chapterUrl: siteUrl,
                                          host: getSeriesHostname(siteUrl),
                                          lastSeenChapter: 0,
                                          status: 'unreachable',
                                        },
                                      ];
                                    });
                                  }}
                                >
                                  {isDown ? 'Mark OK' : 'Mark down'}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm btn-danger"
                                  onClick={() => {
                                    setFormTrackedUrls((prev) =>
                                      prev.filter(
                                        (u) => normalizeSeriesUrl(u) !== targetKey,
                                      ),
                                    );
                                    setFormSources((prev) =>
                                      prev.filter(
                                        (s) => normalizeSeriesUrl(s.seriesUrl) !== targetKey,
                                      ),
                                    );
                                    if (
                                      formUrl &&
                                      normalizeSeriesUrl(extractSeriesUrl(formUrl)) ===
                                        targetKey
                                    ) {
                                      setFormUrl('');
                                    }
                                  }}
                                >
                                  Remove
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {formIgnoredUrls.length > 0 && (
                    <div className="modal-section">
                      <h4>Ignored Websites (Won't prompt)</h4>
                      <div className="site-list">
                        {formIgnoredUrls.map((siteUrl) => (
                          <div className="site-chip" key={siteUrl}>
                            <span title={siteUrl}>
                              {getSeriesHostname(siteUrl)} — {siteUrl}
                            </span>
                            <button
                              type="button"
                              className="btn btn-outline btn-sm"
                              onClick={() => {
                                const targetKey = normalizeSeriesUrl(siteUrl);
                                setFormIgnoredUrls((prev) =>
                                  prev.filter(
                                    (u) => normalizeSeriesUrl(u) !== targetKey,
                                  ),
                                );
                              }}
                            >
                              Stop ignoring
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={closeModal}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  {editingSeries ? 'Save Changes' : 'Check & Add Series'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Sweep Open Reading Tabs Modal (#3) */}
      {sweepModalOpen && (
        <div className="modal-backdrop" onClick={() => setSweepModalOpen(false)}>
          <div
            className="modal-card"
            style={{ maxWidth: 620 }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="sweep-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <h3 id="sweep-modal-title">Sweep Open Reading Tabs</h3>
                <p>Sync newer chapters, add untracked tabs, and optionally close duplicates.</p>
              </div>
              <button
                className="btn btn-ghost btn-icon"
                onClick={() => setSweepModalOpen(false)}
                aria-label="Close"
              >
                ×
              </button>
            </div>

            {sweepMessage && (
              <div className="toast-inline" style={{ marginBottom: 12 }}>
                {sweepMessage}
              </div>
            )}

            {isSweeping ? (
              <div className="empty-box">
                <h4>Scanning open tabs…</h4>
              </div>
            ) : sweepItems.length === 0 ? (
              <div className="empty-box">
                <h4>No supported reading tabs found</h4>
                <p>Open chapters on any supported site and click Sweep tabs again.</p>
              </div>
            ) : (
              <div className="site-list">
                {sweepItems.map((item) => {
                  const canSync = item.status === 'newer';
                  const canAdd = item.status === 'new';
                  const isSyncChecked = sweepSyncIds.includes(item.tabId);
                  const isAddChecked = sweepAddIds.includes(item.tabId);
                  const isCloseChecked = sweepCloseIds.includes(item.tabId);
                  const statusLabel =
                    item.status === 'newer'
                      ? `Newer · Ch ${item.savedChapter} → ${item.reading.chapter}`
                      : item.status === 'new'
                        ? `New · Ch ${item.reading.chapter}`
                        : item.status === 'duplicate'
                          ? `Duplicate tab · Ch ${item.reading.chapter}`
                          : item.status === 'synced'
                            ? `Synced · Ch ${item.reading.chapter}`
                            : item.status === 'behind'
                              ? `Behind · Ch ${item.reading.chapter} (Saved ${item.savedChapter})`
                              : `Title match · Ch ${item.reading.chapter}`;

                  return (
                    <div className="site-chip" key={item.tabId} style={{ padding: '10px 12px', alignItems: 'center' }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <strong style={{ display: 'block', color: 'var(--foreground)', fontSize: 12.5 }}>
                          {item.reading.title}
                        </strong>
                        <span style={{ fontSize: 11 }}>
                          {item.reading.website} · {statusLabel}
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: 10, flexShrink: 0, fontSize: 11.5 }}>
                        {canSync && (
                          <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', color: 'var(--chart-1)' }}>
                            <input
                              type="checkbox"
                              checked={isSyncChecked}
                              onChange={() =>
                                setSweepSyncIds((prev) =>
                                  prev.includes(item.tabId)
                                    ? prev.filter((id) => id !== item.tabId)
                                    : [...prev, item.tabId],
                                )
                              }
                            />
                            Sync
                          </label>
                        )}
                        {canAdd && (
                          <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', color: 'var(--chart-2)' }}>
                            <input
                              type="checkbox"
                              checked={isAddChecked}
                              onChange={() =>
                                setSweepAddIds((prev) =>
                                  prev.includes(item.tabId)
                                    ? prev.filter((id) => id !== item.tabId)
                                    : [...prev, item.tabId],
                                )
                              }
                            />
                            Add
                          </label>
                        )}
                        <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', color: 'var(--muted-foreground)' }}>
                          <input
                            type="checkbox"
                            checked={isCloseChecked}
                            onChange={() =>
                              setSweepCloseIds((prev) =>
                                prev.includes(item.tabId)
                                  ? prev.filter((id) => id !== item.tabId)
                                  : [...prev, item.tabId],
                              )
                            }
                          />
                          Close
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setSweepModalOpen(false)}>
                Close
              </button>
              <button
                className="btn btn-primary"
                disabled={
                  isSweeping ||
                  (sweepSyncIds.length === 0 &&
                    sweepAddIds.length === 0 &&
                    sweepCloseIds.length === 0)
                }
                onClick={() => void handleApplySweep()}
              >
                Apply ({sweepSyncIds.length + sweepAddIds.length} save · {sweepCloseIds.length} close)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Data & Backup Modal (#6) */}
      {backupModalOpen && (
        <div className="modal-backdrop" onClick={() => setBackupModalOpen(false)}>
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="backup-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <h3 id="backup-modal-title">Data & Backup</h3>
                <p>Export your library or import from ReadSync JSON, AniList, MAL XML, or CSV.</p>
              </div>
              <button
                className="btn btn-ghost btn-icon"
                onClick={() => setBackupModalOpen(false)}
                aria-label="Close"
              >
                ×
              </button>
            </div>

            <div className="form-stack">
              <div className="modal-section" style={{ paddingTop: 0, borderTop: 0 }}>
                <h4>Export Backup</h4>
                <div className="site-chip" style={{ padding: '10px 12px' }}>
                  <span style={{ color: 'var(--foreground)' }}>
                    {series.length} series · {history.length} history events
                  </span>
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() => downloadJsonBackup(series, history)}
                  >
                    Export JSON
                  </button>
                </div>
              </div>

              <div className="modal-section form-stack">
                <h4>Import Library</h4>
                <div className="segmented" style={{ alignSelf: 'flex-start' }}>
                  <button
                    type="button"
                    className={importMode === 'merge' ? 'active' : ''}
                    onClick={() => setImportMode('merge')}
                  >
                    Merge (keep higher ch.)
                  </button>
                  <button
                    type="button"
                    className={importMode === 'replace' ? 'active' : ''}
                    onClick={() => setImportMode('replace')}
                  >
                    Replace library
                  </button>
                </div>

                <input
                  type="file"
                  accept=".json,.xml,.csv"
                  onChange={(e) => void handleImportFileChange(e.target.files?.[0] ?? null)}
                  style={{ fontSize: 12, color: 'var(--muted-foreground)' }}
                />

                {importPreview && parsedImport && (
                  <div className="toast-inline">
                    <strong>{importFileName}</strong> ({parsedImport.format}) —{' '}
                    +{importPreview.toAdd.length} new, {importPreview.toUpdate.length} updated,{' '}
                    {importPreview.skipped} unchanged
                  </div>
                )}

                {importMessage && (
                  <div className="toast-inline">{importMessage}</div>
                )}

                {importPreview && (
                  <button
                    className="btn btn-primary"
                    onClick={() => void handleConfirmImport()}
                  >
                    Confirm Import
                  </button>
                )}
              </div>
            </div>

            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setBackupModalOpen(false)}>
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Tracking Settings & Domain Migration Modal */}
      {settingsModalOpen && (
        <div className="modal-backdrop" onClick={() => setSettingsModalOpen(false)}>
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <h3 id="settings-modal-title">Tracking Settings</h3>
                <p>Control smart chapter completion, scroll resume, and mirror migrations.</p>
              </div>
              <button
                className="btn btn-ghost btn-icon"
                onClick={() => setSettingsModalOpen(false)}
                aria-label="Close"
              >
                ×
              </button>
            </div>

            <div className="form-stack">
              <div className="modal-section" style={{ paddingTop: 0, borderTop: 0 }}>
                <h4>Smart Completion Threshold</h4>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {(['instant', 'balanced', 'strict'] as CompletionPreset[]).map((preset) => {
                    const info = COMPLETION_THRESHOLDS[preset];
                    const active = settings.completionPreset === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        className={active ? 'dup-option primary' : 'dup-option'}
                        style={{ marginBottom: 0 }}
                        onClick={() =>
                          void handleSaveSettings({
                            ...settings,
                            completionPreset: preset,
                          })
                        }
                      >
                        <strong>{info.label}</strong>
                        <span>{info.description}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="modal-section">
                <h4>Reading Behavior</h4>
                <div className="site-list">
                  <div className="site-chip">
                    <span style={{ color: 'var(--foreground)' }}>
                      Auto-resume scroll position inside chapter
                    </span>
                    <button
                      type="button"
                      className={settings.resumeScroll ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm'}
                      onClick={() =>
                        void handleSaveSettings({
                          ...settings,
                          resumeScroll: !settings.resumeScroll,
                        })
                      }
                    >
                      {settings.resumeScroll ? 'On' : 'Off'}
                    </button>
                  </div>
                  <div className="site-chip">
                    <span style={{ color: 'var(--foreground)' }}>
                      Skip auto-updating hidden/background tabs
                    </span>
                    <button
                      type="button"
                      className={settings.skipBackgroundTabs ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm'}
                      onClick={() =>
                        void handleSaveSettings({
                          ...settings,
                          skipBackgroundTabs: !settings.skipBackgroundTabs,
                        })
                      }
                    >
                      {settings.skipBackgroundTabs ? 'On' : 'Off'}
                    </button>
                  </div>
                </div>
              </div>

              <form className="modal-section form-stack" onSubmit={handleMigrateDomain}>
                <h4>Bulk Mirror / Domain Migration</h4>
                <p className="muted-copy" style={{ fontSize: 12 }}>
                  When a site rebrands (e.g. olddomain.com → newdomain.com), update every tracked series in one click.
                </p>
                <div className="field-row" style={{ gridTemplateColumns: '1fr 1fr' }}>
                  <div className="field">
                    <label htmlFor="mig-old">Old domain</label>
                    <input
                      id="mig-old"
                      value={migrateOldDomain}
                      onChange={(e) => setMigrateOldDomain(e.target.value)}
                      placeholder="asurascans.com"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="mig-new">New domain</label>
                    <input
                      id="mig-new"
                      value={migrateNewDomain}
                      onChange={(e) => setMigrateNewDomain(e.target.value)}
                      placeholder="asuracomic.net"
                    />
                  </div>
                </div>
                {migrateResult && (
                  <div className="toast-inline">{migrateResult}</div>
                )}
                <button
                  type="submit"
                  className="btn btn-outline"
                  disabled={!migrateOldDomain.trim() || !migrateNewDomain.trim()}
                >
                  Migrate domain across library
                </button>
              </form>
            </div>

            <div className="modal-footer">
              <button
                className="btn btn-primary"
                onClick={() => setSettingsModalOpen(false)}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Supported Sites Modal */}
      {sitesModalOpen && (
        <div className="modal-backdrop" onClick={() => setSitesModalOpen(false)}>
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="sites-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <h3 id="sites-modal-title">Supported Sites ({SITE_ADAPTERS.length})</h3>
                <p>Auto-detection and progress syncing work on all of these platforms.</p>
              </div>
              <button
                className="btn btn-ghost btn-icon"
                onClick={() => setSitesModalOpen(false)}
                aria-label="Close"
              >
                ×
              </button>
            </div>

            <div className="form-stack">
              <div className="modal-section" style={{ paddingTop: 0, borderTop: 0 }}>
                <h4>Manga, Manhwa & Webtoons</h4>
                <div className="site-list">
                  {SITE_ADAPTERS.filter((a) => a.category === 'comic').map((site) => (
                    <div className="site-chip" key={site.id}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        <strong style={{ color: 'var(--foreground)', fontSize: 12 }}>
                          {site.name}
                        </strong>
                        {site.accessNote && (
                          <span className="badge" style={{ fontSize: 9.5 }}>
                            {site.accessNote}
                          </span>
                        )}
                      </div>
                      <span>{site.domainsLabel}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="modal-section">
                <h4>Web Novels & Light Novels</h4>
                <div className="site-list">
                  {SITE_ADAPTERS.filter((a) => a.category === 'novel').map((site) => (
                    <div className="site-chip" key={site.id}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        <strong style={{ color: 'var(--foreground)', fontSize: 12 }}>
                          {site.name}
                        </strong>
                        {site.accessNote && (
                          <span className="badge" style={{ fontSize: 9.5 }}>
                            {site.accessNote}
                          </span>
                        )}
                      </div>
                      <span>{site.domainsLabel}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="modal-footer">
              <button
                className="btn btn-primary"
                onClick={() => setSitesModalOpen(false)}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Duplicate Resolution Modal */}
      {duplicateMatch && pendingSeries && (
        <div
          className="modal-backdrop"
          onClick={() => {
            setDuplicateMatch(null);
            setPendingSeries(null);
          }}
        >
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="dash-dup-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <h3 id="dash-dup-title">Existing title found</h3>
                <p>Choose how to handle this series across websites.</p>
              </div>
              <button
                className="btn btn-ghost btn-icon"
                onClick={() => {
                  setDuplicateMatch(null);
                  setPendingSeries(null);
                }}
              >
                ×
              </button>
            </div>

            <div className="dup-compare">
              <div className="dup-box">
                <strong>{duplicateMatch.title}</strong>
                <span>
                  Saved · {duplicateMatch.type} · Chapter {duplicateMatch.chapter}
                </span>
              </div>
              <div className="dup-box new">
                <strong>{pendingSeries.title}</strong>
                <span>
                  New · {pendingSeries.type} · Chapter {pendingSeries.chapter}
                </span>
              </div>
            </div>

            {pendingSeries.url && (
              <button className="dup-option primary" onClick={linkBothSources}>
                <strong>Track both websites (1 entry)</strong>
                <span>
                  Auto-sync future chapters from either site into this entry.
                </span>
              </button>
            )}

            <button className="dup-option" onClick={replaceExisting}>
              <strong>Only keep this website (replace)</strong>
              <span>
                Update this entry and stop prompting on the previous website.
              </span>
            </button>

            <div className="dup-separate">
              <strong style={{ fontSize: '13px' }}>
                Keep both as separate entries (2 entries)
              </strong>
              <input
                value={separateName}
                onChange={(e) => setSeparateName(e.target.value)}
                aria-label="Name for separate entry"
              />
              <button
                className="btn btn-primary"
                disabled={!separateName.trim()}
                onClick={saveAsSeparate}
              >
                Save separately
              </button>
            </div>

            <div className="modal-footer">
              <button
                className="btn btn-outline"
                onClick={() => {
                  setDuplicateMatch(null);
                  setPendingSeries(null);
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
