
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import './App.css';
import { browser } from 'wxt/browser';

import {
  getAllSeries,
  getAllHistory,
  saveSeries,
  saveSeriesWithHistory,
  deleteSeriesWithHistory,
  type Series,
  type SeriesType,
  type HistoryEntry,
} from '@/utils/storage';
import {
  extractSeriesUrl,
  findSeriesMatch,
  getBestChapterUrl,
  getSeriesHostname,
  getTrackedSeriesKeys,
  mergeCanonicalUrls,
  normalizeSeriesUrl,
  normalizeTitle,
  type DetectedReading,
} from '@/utils/reading';
import { isValidCoverUrl } from '@/utils/covers';

type Tab = 'library' | 'history';
type Theme = 'dark' | 'light';

const THEME_KEY = 'readsync_dashboard_theme';

function PopupCover({
  title,
  coverUrl,
  small = false,
}: {
  title: string;
  coverUrl?: string;
  small?: boolean;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [coverUrl]);

  const showImage = isValidCoverUrl(coverUrl) && !failed;
  return (
    <div className={small ? 'series-cover sm' : 'series-cover'}>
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

function App() {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });
  const [series, setSeries] = useState<Series[]>([]);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [search, setSearch] = useState('');
  const [activeTab, setActiveTab] = useState<Tab>('library');
  const [showForm, setShowForm] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [storageError, setStorageError] = useState('');

  const [title, setTitle] = useState('');
  const [type, setType] = useState<SeriesType>('Novel');
  const [chapter, setChapter] = useState('0');
  const [url, setUrl] = useState('');

  const [pendingSeries, setPendingSeries] = useState<Series | null>(null);
  const [duplicateMatch, setDuplicateMatch] = useState<Series | null>(null);
  const [separateName, setSeparateName] = useState('');

  const [detectedReading, setDetectedReading] = useState<DetectedReading | null>(null);

  const [detectionMessage, setDetectionMessage] = useState('');

  const [isDetecting, setIsDetecting] = useState(false);


  async function detectActiveReading() {
    setIsDetecting(true);
    setDetectionMessage('');

    try {
      const [tab] = await browser.tabs.query({
        active: true,
        currentWindow: true,
      });

      if (!tab?.id) {
        throw new Error('No active browser tab found.');
      }

      const result = await browser.tabs.sendMessage(
        tab.id,
        { type: 'READSYNC_GET_READING' },
      ) as DetectedReading | null;

      setDetectedReading(result ?? null);

      if (!result) {
        setDetectionMessage(
          'No supported chapter detected on this page.',
        );
      }
    } catch (error) {
      console.error('ReadSync detection error:', error);

      setDetectedReading(null);

      setDetectionMessage(
        'Open a supported chapter page and refresh it, then reopen ReadSync.',
      );
    } finally {
      setIsDetecting(false);
    }
  }

  async function loadLibraryData() {
    try {
      const [savedSeries, savedHistory] = await Promise.all([
        getAllSeries(),
        getAllHistory(),
      ]);
      setSeries(savedSeries);
      setHistory(savedHistory);
    } catch (error) {
      console.error('Could not load ReadSync:', error);
      setStorageError('Could not load your library. Please try again.');
    } finally {
      setIsLoading(false);
    }
  }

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

  useEffect(() => {
    void detectActiveReading();
    void loadLibraryData();

    const listener = (message: unknown) => {
      if (
        typeof message === 'object' &&
        message !== null &&
        'type' in message &&
        (message as { type?: string }).type === 'READSYNC_LIBRARY_UPDATED'
      ) {
        void loadLibraryData();
      }
    };

    browser.runtime.onMessage.addListener(listener);
    return () => {
      browser.runtime.onMessage.removeListener(listener);
    };
  }, []);

  const filteredSeries = useMemo(
    () =>
      series.filter((item) =>
        item.title.toLowerCase().includes(search.toLowerCase()),
      ),
    [series, search],
  );

  const detectedMatch = useMemo(
    () => (detectedReading ? findSeriesMatch(series, detectedReading) : null),
    [series, detectedReading],
  );

  function notifyTabsLibraryUpdated() {
    browser.runtime
      .sendMessage({ type: 'READSYNC_NOTIFY_UPDATED' })
      .catch(() => {});
  }

  function resetForm() {
    setTitle('');
    setType('Novel');
    setChapter('0');
    setUrl('');
    setShowForm(false);
  }

  async function refreshHistory() {
    const updatedHistory = await getAllHistory();
    setHistory(updatedHistory);
  }

  async function addSeries(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!title.trim()) return;

    const trimmedUrl = url.trim();
    const canonical = trimmedUrl ? extractSeriesUrl(trimmedUrl) : '';
    const newSeries: Series = {
      id: Date.now(),
      title: title.trim(),
      type,
      chapter: Math.max(0, Number(chapter) || 0),
      status: 'Reading',
      url: trimmedUrl,
      coverUrl:
        detectedReading &&
        normalizeTitle(detectedReading.title) === normalizeTitle(title)
          ? detectedReading.coverUrl
          : undefined,
      seriesUrl: canonical || undefined,
      seriesUrls: canonical ? [canonical] : [],
      ignoredUrls: [],
      updatedAt: new Date().toISOString(),
    };

    const normalizedTitle = normalizeTitle(newSeries.title);

    const duplicate = series.find(
      (item) => normalizeTitle(item.title) === normalizedTitle,
    );

    if (duplicate) {
      setPendingSeries(newSeries);
      setDuplicateMatch(duplicate);
      setSeparateName(
        trimmedUrl
          ? `${newSeries.title} (${getSeriesHostname(trimmedUrl)})`
          : '',
      );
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
      notifyTabsLibraryUpdated();
      resetForm();
      setStorageError('');
    } catch (error) {
      console.error('Could not add series:', error);
      setStorageError('Could not save this series. Please try again.');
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
      (entryUrl) => normalizeSeriesUrl(entryUrl) !== newKey,
    );
    const nextChapter = Math.max(duplicateMatch.chapter, pendingSeries.chapter);
    const usePendingUrl =
      pendingSeries.chapter >= duplicateMatch.chapter && Boolean(pendingSeries.url);

    const updated: Series = {
      ...duplicateMatch,
      chapter: nextChapter,
      url: usePendingUrl ? pendingSeries.url : duplicateMatch.url,
      seriesUrl: duplicateMatch.seriesUrl || newCanonical || undefined,
      seriesUrls: mergedTracked,
      ignoredUrls: filteredIgnored,
      updatedAt: new Date().toISOString(),
    };

    try {
      if (nextChapter !== duplicateMatch.chapter) {
        await saveSeriesWithHistory(updated, {
          seriesId: duplicateMatch.id,
          seriesTitle: updated.title,
          action: 'progress',
          previousChapter: duplicateMatch.chapter,
          newChapter: updated.chapter,
        });
      } else {
        await saveSeries(updated);
      }

      setSeries((current) =>
        current.map((item) =>
          item.id === duplicateMatch.id ? updated : item,
        ),
      );

      await refreshHistory();
      notifyTabsLibraryUpdated();
      setDuplicateMatch(null);
      setPendingSeries(null);
      resetForm();
      setStorageError('');
    } catch (error) {
      console.error('Could not link both websites:', error);
      setStorageError('Could not link both websites.');
    }
  }

  async function replaceExisting() {
    if (!pendingSeries || !duplicateMatch) return;

    const newCanonical =
      pendingSeries.seriesUrl ||
      (pendingSeries.url ? extractSeriesUrl(pendingSeries.url) : '');
    const newKey = normalizeSeriesUrl(newCanonical);

    // Move previously tracked URL(s) into ignoredUrls so the old website
    // stops popping up the duplicate prompt on every visit.
    const previousUrls = mergeCanonicalUrls(
      duplicateMatch.seriesUrls ?? [],
      duplicateMatch.seriesUrl,
      duplicateMatch.url,
    ).filter((entryUrl) => normalizeSeriesUrl(entryUrl) !== newKey);

    const nextIgnored = newKey
      ? mergeCanonicalUrls(
          duplicateMatch.ignoredUrls ?? [],
          ...previousUrls,
        ).filter((entryUrl) => normalizeSeriesUrl(entryUrl) !== newKey)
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
        seriesId: duplicateMatch.id,
        seriesTitle: updated.title,
        action: 'replaced',
        previousChapter: duplicateMatch.chapter,
        newChapter: updated.chapter,
      });

      setSeries((current) =>
        current.map((item) =>
          item.id === duplicateMatch.id ? updated : item,
        ),
      );

      await refreshHistory();
      notifyTabsLibraryUpdated();
      setDuplicateMatch(null);
      setPendingSeries(null);
      resetForm();
      setStorageError('');
    } catch (error) {
      console.error('Could not replace series:', error);
      setStorageError('Could not replace the existing entry.');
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
      notifyTabsLibraryUpdated();
      setDuplicateMatch(null);
      setPendingSeries(null);
      resetForm();
      setStorageError('');
    } catch (error) {
      console.error('Could not save separate entry:', error);
      setStorageError('Could not save the separate entry.');
    }
  }

  function cancelDuplicate() {
    setDuplicateMatch(null);
    setPendingSeries(null);
    setSeparateName('');
  }

  async function updateProgress(id: number, amount: number) {
    const existing = series.find((item) => item.id === id);
    if (!existing) return;

    const nextChapter = Math.max(0, existing.chapter + amount);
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
        current.map((item) => item.id === id ? updated : item),
      );

      await refreshHistory();
      setStorageError('');
    } catch (error) {
      console.error('Could not update progress:', error);
      setStorageError('Could not update progress. Please try again.');
    }
  }

  async function removeSeries(id: number) {
    const existing = series.find((item) => item.id === id);
    if (!existing) return;

    const confirmed = window.confirm(
      `Remove "${existing.title}" from your library? Its history will be retained.`,
    );

    if (!confirmed) return;

    try {
      await deleteSeriesWithHistory(id, {
        seriesId: existing.id,
        seriesTitle: existing.title,
        action: 'deleted',
        previousChapter: existing.chapter,
        newChapter: null,
      });

      setSeries((current) => current.filter((item) => item.id !== id));
      await refreshHistory();
      notifyTabsLibraryUpdated();
      setStorageError('');
    } catch (error) {
      console.error('Could not remove series:', error);
      setStorageError('Could not remove this series. Please try again.');
    }
  }

  function formatDate(timestamp: string) {
    return new Date(timestamp).toLocaleString([], {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  }

  function historyDescription(item: HistoryEntry) {
    switch (item.action) {
      case 'added':
        return `Added to library at Chapter ${item.newChapter ?? 0}`;
      case 'progress':
        return `Chapter ${item.previousChapter} → ${item.newChapter}`;
      case 'replaced':
        return `Progress replaced: Chapter ${item.previousChapter} → ${item.newChapter}`;
      case 'deleted':
        return `Removed from library at Chapter ${item.previousChapter}`;
    }
  }

  function openMatchDialog(match: Series) {
    if (!detectedReading) return;
    const canonical =
      detectedReading.seriesUrl || extractSeriesUrl(detectedReading.url);
    setPendingSeries({
      id: Date.now(),
      title: detectedReading.title,
      type: detectedReading.suggestedType,
      chapter: Math.max(0, detectedReading.chapter),
      status: 'Reading',
      url: detectedReading.url,
      coverUrl: detectedReading.coverUrl,
      seriesUrl: canonical || undefined,
      seriesUrls: canonical ? [canonical] : [],
      ignoredUrls: [],
      updatedAt: new Date().toISOString(),
    });
    setDuplicateMatch(match);
    setSeparateName(`${detectedReading.title} (${detectedReading.website})`);
  }

  function useDetectedReading() {
    if (!detectedReading) return;

    setTitle(detectedReading.title);
    setType(detectedReading.suggestedType);
    setChapter(String(detectedReading.chapter));
    setUrl(detectedReading.url);

    setActiveTab('library');
    setShowForm(true);
  }

  async function openDashboard(query = '') {
    const dashboardUrl = browser.runtime.getURL('/dashboard.html');
    const targetUrl = query ? `${dashboardUrl}?${query}` : dashboardUrl;
    try {
      const existingTabs = await browser.tabs.query({});
      const match = existingTabs.find((tab) =>
        tab.url?.startsWith(dashboardUrl),
      );
      if (match?.id !== undefined) {
        await browser.tabs.update(match.id, query ? { active: true, url: targetUrl } : { active: true });
        if (match.windowId !== undefined) {
          await browser.windows.update(match.windowId, { focused: true });
        }
        return;
      }
    } catch {
      // Fallback to creating a new tab.
    }
    await browser.tabs.create({ url: targetUrl });
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">R</div>
          <div>
            <h1>ReadSync</h1>
            <p>Reading tracker</p>
          </div>
        </div>
        <div className="topbar-actions">
          <button
            className="theme-icon-btn"
            onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            aria-label="Toggle theme"
          >
            {theme === 'dark' ? '☀' : '☾'}
          </button>
          <button
            className="dashboard-button"
            onClick={() => void openDashboard('action=sweep')}
            title="Scan & sync all open reading tabs"
          >
            Sweep
          </button>
          <button
            className="dashboard-button"
            onClick={() => void openDashboard()}
            title="Open full reading dashboard"
          >
            Dashboard ↗
          </button>
        </div>
      </header>

      <section className="library-section">
        {storageError && (
          <p className="storage-error">{storageError}</p>
        )}

        <div className="tabs">
          <button
            className={activeTab === 'library' ? 'tab active' : 'tab'}
            onClick={() => setActiveTab('library')}
          >
            My Library ({series.length})
          </button>
          <button
            className={activeTab === 'history' ? 'tab active' : 'tab'}
            onClick={() => setActiveTab('history')}
          >
            History
          </button>
        </div>

        {isLoading ? (
          <div className="no-results">Loading your library...</div>
        ) : activeTab === 'library' ? (
          <>

            <section className="detected-reading">
              <div className="detected-heading">
                <div>
                  <p className="eyebrow">BROWSER DETECTION</p>
                  <h3>Currently Reading</h3>
                </div>

                <button
                  className="refresh-detection"
                  onClick={detectActiveReading}
                  disabled={isDetecting}
                >
                  {isDetecting ? 'Checking...' : '↻ Refresh'}
                </button>
              </div>

              {detectedReading ? (
                <div className="detected-content">
                  <div className="detected-row">
                    <PopupCover
                      title={detectedReading.title}
                      coverUrl={detectedReading.coverUrl}
                      small
                    />
                    <div className="detected-meta">
                      <span className="detected-website">
                        {detectedReading.website}
                      </span>

                      <h3>{detectedReading.title}</h3>

                      <p>
                        Chapter {detectedReading.chapter}
                        {detectedReading.chapterTitle &&
                          detectedReading.website === 'Webnovel'
                          ? ` · ${detectedReading.chapterTitle}`
                          : ''}
                      </p>
                    </div>
                  </div>

                  {detectedMatch?.kind === 'exact-url' ? (
                    <div className="detected-status synced">
                      <span>
                        ✓ Auto-syncing with <strong>{detectedMatch.match.title}</strong> (Ch{' '}
                        {detectedMatch.match.chapter})
                      </span>
                    </div>
                  ) : detectedMatch?.kind === 'ignored-url' ? (
                    <div className="detected-status ignored">
                      <span>
                        This site is ignored for <strong>{detectedMatch.match.title}</strong>.
                      </span>
                      <button
                        className="secondary-button"
                        onClick={() => openMatchDialog(detectedMatch.match)}
                      >
                        Manage sync options
                      </button>
                    </div>
                  ) : detectedMatch?.kind === 'title-match' ? (
                    <div className="detected-status matched">
                      <span>
                        Matches <strong>{detectedMatch.match.title}</strong> (Ch{' '}
                        {detectedMatch.match.chapter} on{' '}
                        {detectedMatch.match.url
                          ? getSeriesHostname(detectedMatch.match.url)
                          : 'another site'}
                        )
                      </span>
                      <button
                        className="primary-button"
                        onClick={() => openMatchDialog(detectedMatch.match)}
                      >
                        Choose sync option
                      </button>
                    </div>
                  ) : (
                    <button
                      className="primary-button"
                      onClick={useDetectedReading}
                    >
                      Use detected chapter
                    </button>
                  )}
                </div>
              ) : (
                <p className="detection-message">
                  {isDetecting
                    ? 'Checking the active browser tab...'
                    : detectionMessage || 'Checking for a reading page...'}
                </p>
              )}
            </section>

            <div className="section-heading">
              <div>
                <h2>My Library</h2>
                <span className="series-count">
                  {series.length} {series.length === 1 ? 'series' : 'series'}
                </span>
              </div>

              <button
                className="primary-button"
                onClick={() => setShowForm((visible) => !visible)}
              >
                {showForm ? 'Cancel' : '+ Add Series'}
              </button>
            </div>


            {showForm && (
              <form className="add-form" onSubmit={addSeries}>
                <h3>Add to your library</h3>

                <label htmlFor="series-title">Series title</label>
                <input
                  id="series-title"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="Enter the title"
                  required
                  autoFocus
                />

                <div className="form-row">
                  <div>
                    <label htmlFor="series-type">Content type</label>
                    <select
                      id="series-type"
                      value={type}
                      onChange={(event) =>
                        setType(event.target.value as SeriesType)
                      }
                    >
                      <option>Novel</option>
                      <option>Manga</option>
                      <option>Manhwa</option>
                      <option>Manhua</option>
                      <option>Webtoon</option>
                    </select>
                  </div>

                  <div>
                    <label htmlFor="series-chapter">Current chapter</label>
                    <input
                      id="series-chapter"
                      type="number"
                      min="0"
                      value={chapter}
                      onChange={(event) => setChapter(event.target.value)}
                    />
                  </div>
                </div>

                <label htmlFor="series-url">
                  Reading website URL (optional)
                </label>
                <input
                  id="series-url"
                  type="url"
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                  placeholder="https://..."
                />

                <button className="primary-button submit-button" type="submit">
                  Check & Add Series
                </button>
              </form>
            )}

            {series.length > 0 && (
              <input
                className="search-input"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="⌕  Search your library..."
                aria-label="Search your library"
              />
            )}

            {series.length === 0 ? (
              <div className="empty-state">
                <div className="empty-icon">▤</div>
                <h3>Your library is waiting.</h3>
                <p>
                  Add the novels and comics you're reading to keep all your
                  progress together.
                </p>
                <button
                  className="secondary-button"
                  onClick={() => setShowForm(true)}
                >
                  + Add your first series
                </button>
              </div>
            ) : filteredSeries.length === 0 ? (
              <div className="no-results">No matching series found.</div>
            ) : (
              <div className="series-list">
                {filteredSeries.map((item) => (
                  <article className="series-card" key={item.id}>
                    <PopupCover title={item.title} coverUrl={item.coverUrl} />

                    <div className="series-info">
                      <h3>{item.title}</h3>
                      <div className="series-meta">
                        <span>{item.type}</span>
                        <span className="meta-dot">•</span>
                        <span>{item.status}</span>
                        {(() => {
                          const trackedCount = getTrackedSeriesKeys(item).length;
                          if (trackedCount === 0) return null;
                          return (
                            <>
                              <span className="meta-dot">•</span>
                              <span className="auto-sync-badge">
                                {trackedCount > 1
                                  ? `Auto-sync · ${trackedCount} sites`
                                  : 'Auto-sync'}
                              </span>
                            </>
                          );
                        })()}
                      </div>
                      <p className="chapter-label">
                        Chapter {item.chapter}
                        {typeof item.scrollPercent === 'number' &&
                          item.scrollPercent >= 5 &&
                          item.scrollPercent < 95 && (
                            <span style={{ marginLeft: 5, fontWeight: 400, color: 'var(--muted-foreground)' }}>
                              · {item.scrollPercent}%
                            </span>
                          )}
                      </p>
                      <div className="progress-controls">
                        <button
                          aria-label={`Decrease ${item.title} chapter`}
                          onClick={() => updateProgress(item.id, -1)}
                        >
                          −
                        </button>
                        <button
                          aria-label={`Increase ${item.title} chapter`}
                          onClick={() => updateProgress(item.id, 1)}
                        >
                          +
                        </button>
                        {getBestChapterUrl(item) && (
                          <a href={getBestChapterUrl(item)} target="_blank" rel="noreferrer">
                            Continue reading ↗
                          </a>
                        )}
                      </div>
                    </div>

                    <button
                      className="remove-button"
                      title="Remove series"
                      aria-label={`Remove ${item.title}`}
                      onClick={() => removeSeries(item.id)}
                    >
                      ×
                    </button>
                  </article>
                ))}
              </div>
            )}
          </>
        ) : (
          <div className="history-section">
            <div className="section-heading">
              <div>
                <h2>Reading History</h2>
                <span className="series-count">
                  {history.length} recorded {history.length === 1 ? 'event' : 'events'}
                </span>
              </div>
            </div>

            {history.length === 0 ? (
              <div className="empty-state">
                <div className="empty-icon">◷</div>
                <h3>No reading history yet.</h3>
                <p>
                  Add a series or update its chapter to start building your
                  reading history.
                </p>
              </div>
            ) : (
              <div className="history-list">
                {history.map((item) => (
                  <article className="history-card" key={item.id}>
                    <div className="history-marker">◷</div>
                    <div className="history-info">
                      <h3>{item.seriesTitle}</h3>
                      <p>{historyDescription(item)}</p>
                      <time>{formatDate(item.timestamp)}</time>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      <footer className="footer">
        <span>READ WITHOUT LOSING YOUR PLACE.</span>
        <span>READSYNC © 2026</span>
      </footer>

      {duplicateMatch && pendingSeries && (
        <div className="dialog-backdrop">
          <div
            className="duplicate-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="duplicate-title"
          >
            <div className="dialog-heading">
              <span className="dialog-icon">!</span>
              <div>
                <h2 id="duplicate-title">Possible duplicate found</h2>
                <p>We found an existing entry with this title.</p>
              </div>
            </div>

            <div className="duplicate-record">
              <PopupCover
                title={duplicateMatch.title}
                coverUrl={duplicateMatch.coverUrl}
                small
              />
              <div>
                <h3>{duplicateMatch.title}</h3>
                <p>
                  {duplicateMatch.type} · Chapter {duplicateMatch.chapter}
                </p>
              </div>
            </div>

            <div className="duplicate-record new-record">
              <PopupCover
                title={pendingSeries.title}
                coverUrl={pendingSeries.coverUrl}
                small
              />
              <div>
                <h3>{pendingSeries.title}</h3>
                <p>
                  New entry · {pendingSeries.type} · Chapter {pendingSeries.chapter}
                </p>
              </div>
            </div>

            <p className="dialog-question">How would you like to proceed?</p>

            {pendingSeries.url && (
              <button
                className="dialog-action link-both-action"
                onClick={linkBothSources}
              >
                <strong>Track both websites (1 entry)</strong>
                <span>
                  Keep one entry and auto-sync future chapters from either site.
                </span>
              </button>
            )}

            <button
              className="dialog-action replace-action"
              onClick={replaceExisting}
            >
              <strong>Only keep this website (replace)</strong>
              <span>
                Update to this chapter and site. The previous site won't prompt again.
              </span>
            </button>

            <div className="separate-action">
              <strong>Keep both as separate entries (2 entries)</strong>
              <span>Give this entry a different name. Both will auto-sync separately.</span>
              <input
                value={separateName}
                onChange={(event) => setSeparateName(event.target.value)}
                placeholder={`${pendingSeries.title} (Alternate)`}
                aria-label="Name for separate entry"
              />
              <button
                className="primary-button"
                disabled={!separateName.trim()}
                onClick={saveAsSeparate}
              >
                Save separately
              </button>
            </div>

            <button className="cancel-dialog" onClick={cancelDuplicate}>
              Cancel — make no changes
            </button>
          </div>
        </div>
      )}
    </main>
  );
}

export default App;
