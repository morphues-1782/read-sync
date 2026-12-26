import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { browser } from 'wxt/browser';
import {
  deleteSeriesWithHistory,
  getAllHistory,
  getAllSeries,
  saveSeries,
  saveSeriesWithHistory,
  type HistoryAction,
  type HistoryEntry,
  type ReadingStatus,
  type Series,
  type SeriesType,
} from '@/utils/storage';
import {
  extractSeriesUrl,
  getSeriesHostname,
  getTrackedSeriesKeys,
  mergeCanonicalUrls,
  normalizeSeriesUrl,
  normalizeTitle,
} from '@/utils/reading';

type View = 'overview' | 'library' | 'history';
type SortMode = 'recent' | 'title' | 'chapter' | 'status';
type LayoutMode = 'grid' | 'list';
type StatusFilter = 'All' | ReadingStatus;
type TypeFilter = 'All' | SeriesType;
type HistoryFilter = 'all' | HistoryAction;

const STATUS_OPTIONS: ReadingStatus[] = ['Reading', 'Plan to read', 'Completed'];
const TYPE_OPTIONS: SeriesType[] = ['Novel', 'Manga', 'Manhwa', 'Manhua', 'Webtoon'];

const STATUS_ORDER: Record<ReadingStatus, number> = {
  Reading: 0,
  'Plan to read': 1,
  Completed: 2,
};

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
  const ms =
    typeof timestamp === 'number'
      ? timestamp
      : new Date(timestamp).getTime();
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
  return new Date(ms).toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
  });
}

function formatTimeOnly(timestamp: string): string {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });
}

function getDateGroupLabel(timestamp: string): string {
  const date = new Date(timestamp);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round(
    (today.getTime() - target.getTime()) / (1000 * 60 * 60 * 24),
  );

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
  return mergeCanonicalUrls(
    series.seriesUrls ?? [],
    series.seriesUrl,
    series.url,
  );
}

function getStatusPillClass(status: ReadingStatus): string {
  switch (status) {
    case 'Reading':
      return 'pill status-reading';
    case 'Completed':
      return 'pill status-completed';
    case 'Plan to read':
      return 'pill status-plan';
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
      return `Added to library at Chapter ${item.newChapter ?? 0}`;
    case 'progress':
      return `Chapter ${item.previousChapter ?? 0} → Chapter ${item.newChapter ?? 0}`;
    case 'replaced':
      return `Replaced progress: Chapter ${item.previousChapter ?? 0} → Chapter ${item.newChapter ?? 0}`;
    case 'deleted':
      return `Removed from library at Chapter ${item.previousChapter ?? 0}`;
  }
}

export default function DashboardApp() {
  const [view, setView] = useState<View>('overview');
  const [series, setSeries] = useState<Series[]>([]);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');

  // Library filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('All');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('All');
  const [sortMode, setSortMode] = useState<SortMode>('recent');
  const [layoutMode, setLayoutMode] = useState<LayoutMode>('grid');

  // History filters
  const [historySearch, setHistorySearch] = useState('');
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all');

  // Add/Edit modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingSeries, setEditingSeries] = useState<Series | null>(null);
  const [formTitle, setFormTitle] = useState('');
  const [formType, setFormType] = useState<SeriesType>('Novel');
  const [formStatus, setFormStatus] = useState<ReadingStatus>('Reading');
  const [formChapter, setFormChapter] = useState('0');
  const [formUrl, setFormUrl] = useState('');
  const [formTrackedUrls, setFormTrackedUrls] = useState<string[]>([]);
  const [formIgnoredUrls, setFormIgnoredUrls] = useState<string[]>([]);

  // Duplicate conflict dialog state
  const [pendingSeries, setPendingSeries] = useState<Series | null>(null);
  const [duplicateMatch, setDuplicateMatch] = useState<Series | null>(null);
  const [separateName, setSeparateName] = useState('');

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

  // Derived stats
  const stats = useMemo(() => {
    const readingCount = series.filter((s) => s.status === 'Reading').length;
    const completedCount = series.filter((s) => s.status === 'Completed').length;
    const planCount = series.filter((s) => s.status === 'Plan to read').length;
    const totalChapters = series.reduce((sum, s) => sum + (s.chapter || 0), 0);
    const syncedCount = series.filter(
      (s) => getTrackedSeriesKeys(s).length > 0,
    ).length;

    return {
      total: series.length,
      reading: readingCount,
      completed: completedCount,
      plan: planCount,
      totalChapters,
      syncedCount,
    };
  }, [series]);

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
    const q = historySearch.trim().toLowerCase();
    const filtered = history.filter((item) => {
      if (historyFilter !== 'all' && item.action !== historyFilter) return false;
      if (q && !item.seriesTitle.toLowerCase().includes(q)) return false;
      return true;
    });

    const groups = new Map<string, HistoryEntry[]>();
    for (const entry of filtered) {
      const label = getDateGroupLabel(entry.timestamp);
      const list = groups.get(label);
      if (list) {
        list.push(entry);
      } else {
        groups.set(label, [entry]);
      }
    }

    return [...groups.entries()];
  }, [history, historySearch, historyFilter]);

  // Actions
  async function refreshHistory() {
    const updated = await getAllHistory();
    setHistory(updated);
  }

  function openAddModal() {
    setEditingSeries(null);
    setFormTitle('');
    setFormType('Novel');
    setFormStatus('Reading');
    setFormChapter('0');
    setFormUrl('');
    setFormTrackedUrls([]);
    setFormIgnoredUrls([]);
    setModalOpen(true);
  }

  function openEditModal(item: Series) {
    setEditingSeries(item);
    setFormTitle(item.title);
    setFormType(item.type);
    setFormStatus(item.status);
    setFormChapter(String(item.chapter));
    setFormUrl(item.url);
    setFormTrackedUrls(getTrackedUrlsList(item));
    setFormIgnoredUrls(item.ignoredUrls ?? []);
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
        seriesUrl: mergedTracked[0] || undefined,
        seriesUrls: mergedTracked,
        ignoredUrls: filteredIgnored,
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
      seriesUrl: canonical || undefined,
      seriesUrls: canonical ? [canonical] : [],
      ignoredUrls: [],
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
      seriesUrl: newCanonical || duplicateMatch.seriesUrl,
      seriesUrls: newCanonical
        ? [newCanonical]
        : duplicateMatch.seriesUrls ?? [],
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

  function renderSeriesCard(item: Series, compact = false) {
    const trackedCount = getTrackedUrlsList(item).length;

    return (
      <article className="series-card" key={item.id}>
        <div className="series-card-top">
          <div className={compact ? 'series-cover small' : 'series-cover'}>
            {item.title.charAt(0).toUpperCase()}
          </div>
          <div className="series-heading">
            <h4 title={item.title}>{item.title}</h4>
            <div className="pill-row">
              <span className="pill">{item.type}</span>
              <span className={getStatusPillClass(item.status)}>
                {item.status}
              </span>
              {trackedCount > 0 && (
                <span className="pill sync">
                  {trackedCount > 1
                    ? `Auto-sync · ${trackedCount} sites`
                    : 'Auto-sync'}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="series-chapter-row">
          <span className="chapter-main">Chapter {item.chapter}</span>
          <span className="chapter-time">
            {formatRelativeTime(item.updatedAt ?? item.id)}
          </span>
        </div>

        <div className="series-actions">
          <button
            className="stepper-btn"
            disabled={item.chapter <= 0}
            aria-label={`Decrease ${item.title} chapter`}
            onClick={() => updateProgress(item.id, -1)}
          >
            −
          </button>
          <button
            className="stepper-btn"
            aria-label={`Increase ${item.title} chapter`}
            onClick={() => updateProgress(item.id, 1)}
          >
            +
          </button>
          {item.url ? (
            <a
              className="continue-link"
              href={item.url}
              target="_blank"
              rel="noreferrer"
            >
              Continue ↗
            </a>
          ) : (
            <button
              className="continue-link"
              onClick={() => openEditModal(item)}
            >
              Add URL
            </button>
          )}
          <button
            className="icon-btn"
            title="Edit series & manage sites"
            aria-label={`Edit ${item.title}`}
            onClick={() => openEditModal(item)}
          >
            Edit
          </button>
          {!compact && (
            <button
              className="icon-btn danger"
              title="Remove series"
              aria-label={`Remove ${item.title}`}
              onClick={() => removeSeries(item)}
            >
              ×
            </button>
          )}
        </div>
      </article>
    );
  }

  return (
    <div className="dash-shell">
      <aside className="dash-sidebar">
        <div className="dash-brand">
          <div className="dash-logo">R</div>
          <div>
            <h1>ReadSync</h1>
            <p>Reading Dashboard</p>
          </div>
        </div>

        <button className="dash-add-cta" onClick={openAddModal}>
          + Add Series
        </button>

        <nav className="dash-nav" aria-label="Dashboard navigation">
          <button
            className={view === 'overview' ? 'dash-nav-item active' : 'dash-nav-item'}
            onClick={() => setView('overview')}
          >
            <span className="dash-nav-label">
              <span className="dash-nav-icon">⌂</span>
              Overview
            </span>
          </button>

          <button
            className={view === 'library' ? 'dash-nav-item active' : 'dash-nav-item'}
            onClick={() => setView('library')}
          >
            <span className="dash-nav-label">
              <span className="dash-nav-icon">▤</span>
              Library
            </span>
            <span className="dash-nav-count">{series.length}</span>
          </button>

          <button
            className={view === 'history' ? 'dash-nav-item active' : 'dash-nav-item'}
            onClick={() => setView('history')}
          >
            <span className="dash-nav-label">
              <span className="dash-nav-icon">◷</span>
              History
            </span>
            <span className="dash-nav-count">{history.length}</span>
          </button>
        </nav>

        <div className="dash-sidebar-footer">
          <span className="storage-pill">
            <span className="storage-dot" />
            Local browser storage
          </span>
          <p className="storage-hint">
            All progress is stored on this browser. Cross-device cloud sync can be plugged in next.
          </p>
        </div>
      </aside>

      <main className="dash-main">
        {error && <div className="error-banner">{error}</div>}

        {isLoading ? (
          <div className="empty-panel">
            <h3>Loading your reading dashboard...</h3>
          </div>
        ) : view === 'overview' ? (
          <>
            <header className="dash-header">
              <div>
                <p className="dash-eyebrow">Dashboard</p>
                <h2>Welcome back to your shelf.</h2>
                <p className="dash-subtitle">
                  Every novel, manga, and chapter you are tracking — all in one view.
                </p>
              </div>
              <button className="btn-secondary" onClick={() => setView('library')}>
                Browse Library
              </button>
            </header>

            <section className="stats-grid" aria-label="Reading summary">
              <div className="stat-card">
                <div className="stat-label">Total Series</div>
                <div className="stat-value">{stats.total}</div>
                <div className="stat-meta">{stats.syncedCount} auto-synced</div>
              </div>
              <div className="stat-card">
                <div className="stat-label">Currently Reading</div>
                <div className="stat-value">{stats.reading}</div>
                <div className="stat-meta">{stats.plan} plan to read</div>
              </div>
              <div className="stat-card">
                <div className="stat-label">Completed</div>
                <div className="stat-value">{stats.completed}</div>
                <div className="stat-meta">Finished series</div>
              </div>
              <div className="stat-card">
                <div className="stat-label">Chapters Logged</div>
                <div className="stat-value">{stats.totalChapters}</div>
                <div className="stat-meta">{history.length} recorded events</div>
              </div>
            </section>

            <section className="overview-grid">
              <div className="panel">
                <div className="panel-header">
                  <h3>Continue Reading</h3>
                  <button className="panel-link" onClick={() => setView('library')}>
                    View all →
                  </button>
                </div>

                {continueReading.length === 0 ? (
                  <div className="empty-panel">
                    <div className="empty-icon">▤</div>
                    <h3>Nothing in progress yet</h3>
                    <p>
                      Open a chapter on a supported site or add a series manually to start tracking.
                    </p>
                    <button className="btn-primary" onClick={openAddModal}>
                      + Add your first series
                    </button>
                  </div>
                ) : (
                  <div className="series-grid compact">
                    {continueReading.map((item) => renderSeriesCard(item, true))}
                  </div>
                )}
              </div>

              <div className="panel">
                <div className="panel-header">
                  <h3>Recent Activity</h3>
                  <button className="panel-link" onClick={() => setView('history')}>
                    Full history →
                  </button>
                </div>

                {history.length === 0 ? (
                  <div className="empty-panel">
                    <div className="empty-icon">◷</div>
                    <h3>No activity yet</h3>
                    <p>Progress updates will show up here automatically.</p>
                  </div>
                ) : (
                  <div className="activity-list">
                    {history.slice(0, 8).map((entry) => (
                      <article className="activity-item" key={entry.id}>
                        <div className={`activity-badge ${entry.action}`}>
                          {historyIcon(entry.action)}
                        </div>
                        <div className="activity-body">
                          <h4>{entry.seriesTitle}</h4>
                          <p>{historyText(entry)}</p>
                        </div>
                        <span className="activity-time">
                          {formatRelativeTime(entry.timestamp)}
                        </span>
                      </article>
                    ))}
                  </div>
                )}
              </div>
            </section>
          </>
        ) : view === 'library' ? (
          <>
            <header className="dash-header">
              <div>
                <p className="dash-eyebrow">Library</p>
                <h2>All Tracked Series</h2>
                <p className="dash-subtitle">
                  Filter, sort, update chapters, and manage linked or ignored websites.
                </p>
              </div>
              <button className="btn-primary" onClick={openAddModal}>
                + Add Series
              </button>
            </header>

            <div className="toolbar">
              <input
                className="search-box"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="⌕  Search by title or website..."
                aria-label="Search library"
              />
              <select
                className="select-input"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as TypeFilter)}
                aria-label="Filter by content type"
              >
                <option value="All">All types</option>
                {TYPE_OPTIONS.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <select
                className="select-input"
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as SortMode)}
                aria-label="Sort library"
              >
                <option value="recent">Sort: Recently read</option>
                <option value="title">Sort: Title (A–Z)</option>
                <option value="chapter">Sort: Highest chapter</option>
                <option value="status">Sort: Status</option>
              </select>
              <div className="view-toggle" role="group" aria-label="Layout mode">
                <button
                  className={layoutMode === 'grid' ? 'active' : ''}
                  onClick={() => setLayoutMode('grid')}
                >
                  Grid
                </button>
                <button
                  className={layoutMode === 'list' ? 'active' : ''}
                  onClick={() => setLayoutMode('list')}
                >
                  List
                </button>
              </div>
            </div>

            <div className="filter-pills">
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
                    statusFilter === status ? 'filter-pill active' : 'filter-pill'
                  }
                  onClick={() => setStatusFilter(status)}
                >
                  {status} <span>{count}</span>
                </button>
              ))}
            </div>

            {filteredLibrary.length === 0 ? (
              <div className="empty-panel">
                <div className="empty-icon">▤</div>
                <h3>
                  {series.length === 0
                    ? 'Your library is empty'
                    : 'No matching series found'}
                </h3>
                <p>
                  {series.length === 0
                    ? 'Add a novel, manga, or webtoon to begin tracking your progress.'
                    : 'Try clearing your search or switching filters.'}
                </p>
                {series.length === 0 && (
                  <button className="btn-primary" onClick={openAddModal}>
                    + Add your first series
                  </button>
                )}
              </div>
            ) : layoutMode === 'grid' ? (
              <div className="series-grid">
                {filteredLibrary.map((item) => renderSeriesCard(item))}
              </div>
            ) : (
              <div className="series-table">
                {filteredLibrary.map((item) => {
                  const hosts = getTrackedUrlsList(item).map(getSeriesHostname);
                  return (
                    <article className="series-row" key={item.id}>
                      <div className="row-title-cell">
                        <div className="series-cover small">
                          {item.title.charAt(0).toUpperCase()}
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <h4>{item.title}</h4>
                          <div className="row-sites">
                            {item.type}
                            {hosts.length > 0 ? ` · ${hosts.join(', ')}` : ''}
                          </div>
                        </div>
                      </div>

                      <div className="row-status">
                        <span className={getStatusPillClass(item.status)}>
                          {item.status}
                        </span>
                      </div>

                      <div className="row-chapter">
                        Chapter {item.chapter}
                        <span>{formatRelativeTime(item.updatedAt ?? item.id)}</span>
                      </div>

                      <div className="series-actions">
                        <button
                          className="stepper-btn"
                          disabled={item.chapter <= 0}
                          onClick={() => updateProgress(item.id, -1)}
                        >
                          −
                        </button>
                        <button
                          className="stepper-btn"
                          onClick={() => updateProgress(item.id, 1)}
                        >
                          +
                        </button>
                        {item.url && (
                          <a
                            className="continue-link"
                            href={item.url}
                            target="_blank"
                            rel="noreferrer"
                          >
                            Read ↗
                          </a>
                        )}
                        <button
                          className="icon-btn"
                          onClick={() => openEditModal(item)}
                        >
                          Edit
                        </button>
                        <button
                          className="icon-btn danger"
                          onClick={() => removeSeries(item)}
                        >
                          ×
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          <>
            <header className="dash-header">
              <div>
                <p className="dash-eyebrow">History</p>
                <h2>Reading Timeline</h2>
                <p className="dash-subtitle">
                  Every chapter read, added, replaced, or removed — grouped by day.
                </p>
              </div>
            </header>

            <div className="toolbar">
              <input
                className="search-box"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="⌕  Filter history by series title..."
                aria-label="Filter history"
              />
            </div>

            <div className="filter-pills">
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
                    historyFilter === key ? 'filter-pill active' : 'filter-pill'
                  }
                  onClick={() => setHistoryFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>

            {groupedHistory.length === 0 ? (
              <div className="empty-panel">
                <div className="empty-icon">◷</div>
                <h3>No matching history events</h3>
                <p>
                  Start reading a tracked chapter or update your library to build a timeline.
                </p>
              </div>
            ) : (
              groupedHistory.map(([dateLabel, entries]) => (
                <section className="history-group" key={dateLabel}>
                  <h3 className="history-date-heading">{dateLabel}</h3>
                  <div className="activity-list">
                    {entries.map((entry) => (
                      <article className="activity-item" key={entry.id}>
                        <div className={`activity-badge ${entry.action}`}>
                          {historyIcon(entry.action)}
                        </div>
                        <div className="activity-body">
                          <h4>{entry.seriesTitle}</h4>
                          <p>{historyText(entry)}</p>
                        </div>
                        <span className="activity-time">
                          {formatTimeOnly(entry.timestamp)}
                        </span>
                      </article>
                    ))}
                  </div>
                </section>
              ))
            )}
          </>
        )}
      </main>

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
                    ? 'Update progress details or manage tracked and ignored websites.'
                    : 'Add a novel or comic with its URL to enable automatic chapter tracking.'}
                </p>
              </div>
              <button className="modal-close" onClick={closeModal} aria-label="Close">
                ×
              </button>
            </div>

            <form className="form-stack" onSubmit={handleSubmitForm}>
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
                    onChange={(e) => setFormStatus(e.target.value as ReadingStatus)}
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

              {editingSeries && (formTrackedUrls.length > 0 || formIgnoredUrls.length > 0) && (
                <>
                  {formTrackedUrls.length > 0 && (
                    <div className="modal-section">
                      <h4>Tracked Websites (Auto-syncing)</h4>
                      <div className="site-list">
                        {formTrackedUrls.map((siteUrl) => (
                          <div className="site-chip" key={siteUrl}>
                            <span title={siteUrl}>
                              {getSeriesHostname(siteUrl)} — {siteUrl}
                            </span>
                            <button
                              type="button"
                              className="remove"
                              onClick={() => {
                                const targetKey = normalizeSeriesUrl(siteUrl);
                                setFormTrackedUrls((prev) =>
                                  prev.filter((u) => normalizeSeriesUrl(u) !== targetKey),
                                );
                                if (
                                  formUrl &&
                                  normalizeSeriesUrl(extractSeriesUrl(formUrl)) === targetKey
                                ) {
                                  setFormUrl('');
                                }
                              }}
                            >
                              Remove
                            </button>
                          </div>
                        ))}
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
                              onClick={() => {
                                const targetKey = normalizeSeriesUrl(siteUrl);
                                setFormIgnoredUrls((prev) =>
                                  prev.filter((u) => normalizeSeriesUrl(u) !== targetKey),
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
                <button type="button" className="btn-ghost" onClick={closeModal}>
                  Cancel
                </button>
                <button type="submit" className="btn-primary">
                  {editingSeries ? 'Save Changes' : 'Check & Add Series'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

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
                className="modal-close"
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
                <span>Auto-sync future chapters from either site into this entry.</span>
              </button>
            )}

            <button className="dup-option" onClick={replaceExisting}>
              <strong>Only keep this website (replace)</strong>
              <span>Update this entry and stop prompting on the previous website.</span>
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
                className="btn-primary"
                disabled={!separateName.trim()}
                onClick={saveAsSeparate}
              >
                Save separately
              </button>
            </div>

            <div className="modal-footer">
              <button
                className="btn-ghost"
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
