import { browser } from 'wxt/browser';
import {
  getAllSeries,
  saveAllSeries,
  saveSeries,
  saveSeriesWithHistory,
  type Series,
  type SeriesType,
} from '@/utils/storage';
import {
  extractSeriesUrl,
  findSeriesMatch,
  getBestChapterUrl,
  mergeCanonicalUrls,
  normalizeSeriesUrl,
  replaceDomainInUrl,
  upsertSourceEntry,
  type ActionResult,
  type CheckReadingReason,
  type CheckReadingResult,
  type DetectedReading,
  type ReleaseCheckResult,
  type SweepApplyResult,
  type SweepTabItem,
} from '@/utils/reading';
import {
  dedupeAliases,
  fetchSeriesMetadata,
  isValidCoverUrl,
} from '@/utils/covers';
import {
  DEFAULT_SETTINGS,
  type ReadSyncSettings,
} from '@/utils/settings';

const SETTINGS_STORAGE_KEY = 'readsync_settings';

async function readSettings(): Promise<ReadSyncSettings> {
  try {
    const res = await browser.storage.local.get(SETTINGS_STORAGE_KEY);
    const saved = res[SETTINGS_STORAGE_KEY] as Partial<ReadSyncSettings> | undefined;
    if (!saved) return DEFAULT_SETTINGS;
    return {
      completionPreset:
        saved.completionPreset === 'instant' ||
        saved.completionPreset === 'balanced' ||
        saved.completionPreset === 'strict'
          ? saved.completionPreset
          : DEFAULT_SETTINGS.completionPreset,
      resumeScroll:
        typeof saved.resumeScroll === 'boolean'
          ? saved.resumeScroll
          : DEFAULT_SETTINGS.resumeScroll,
      skipBackgroundTabs:
        typeof saved.skipBackgroundTabs === 'boolean'
          ? saved.skipBackgroundTabs
          : DEFAULT_SETTINGS.skipBackgroundTabs,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

async function writeSettings(next: ReadSyncSettings): Promise<ReadSyncSettings> {
  const sanitized: ReadSyncSettings = {
    completionPreset:
      next.completionPreset === 'instant' ||
      next.completionPreset === 'balanced' ||
      next.completionPreset === 'strict'
        ? next.completionPreset
        : DEFAULT_SETTINGS.completionPreset,
    resumeScroll: Boolean(next.resumeScroll),
    skipBackgroundTabs: Boolean(next.skipBackgroundTabs),
  };
  await browser.storage.local.set({ [SETTINGS_STORAGE_KEY]: sanitized });
  return sanitized;
}

function notifyLibraryUpdated(tabId?: number) {
  browser.runtime
    .sendMessage({ type: 'READSYNC_LIBRARY_UPDATED' })
    .catch(() => {
      // Popup/dashboard may be closed.
    });

  const notified = new Set<number>();

  if (tabId !== undefined) {
    notified.add(tabId);
    browser.tabs
      .sendMessage(tabId, { type: 'READSYNC_LIBRARY_UPDATED' })
      .catch(() => {});
  }

  browser.tabs
    .query({ active: true, currentWindow: true })
    .then((tabs) => {
      for (const tab of tabs) {
        if (tab.id !== undefined && !notified.has(tab.id)) {
          browser.tabs
            .sendMessage(tab.id, { type: 'READSYNC_LIBRARY_UPDATED' })
            .catch(() => {});
        }
      }
    })
    .catch(() => {});
}

async function flashTabBadge(tabId: number | undefined, text: string) {
  if (tabId === undefined) return;
  try {
    const actionApi = browser.action ?? browser.browserAction;
    if (!actionApi) return;

    await actionApi.setBadgeBackgroundColor({ tabId, color: '#2563eb' });
    await actionApi.setBadgeText({ tabId, text });
    setTimeout(() => {
      actionApi.setBadgeText({ tabId, text: '' }).catch(() => {});
    }, 5000);
  } catch {
    // Ignore badge API errors.
  }
}

async function ensureSeriesMetadata(series: Series, tabId?: number) {
  const needsCover = !isValidCoverUrl(series.coverUrl);
  const needsAliases = !Array.isArray(series.aliases) || series.aliases.length === 0;
  if (!needsCover && !needsAliases) return;

  const meta = await fetchSeriesMetadata(series.title, series.type);
  if (!meta.coverUrl && meta.aliases.length === 0) return;

  const latest = (await getAllSeries()).find((item) => item.id === series.id);
  if (!latest) return;

  const nextCover = latest.coverUrl || meta.coverUrl || undefined;
  const nextAliases = dedupeAliases(latest.title, [
    ...(latest.aliases ?? []),
    ...meta.aliases,
  ]);

  const changed =
    nextCover !== latest.coverUrl ||
    nextAliases.length !== (latest.aliases?.length ?? 0);
  if (!changed) return;

  await saveSeries({ ...latest, coverUrl: nextCover, aliases: nextAliases });
  notifyLibraryUpdated(tabId);
}

function getResumePercent(existing: Series, detectedUrl: string): number | undefined {
  if (
    existing.scrollUrl &&
    normalizeSeriesUrl(existing.scrollUrl) === normalizeSeriesUrl(detectedUrl) &&
    typeof existing.scrollPercent === 'number' &&
    existing.scrollPercent >= 5 &&
    existing.scrollPercent < 95
  ) {
    return existing.scrollPercent;
  }
  return undefined;
}

async function handleCheckReading(
  detected: DetectedReading,
  reason: CheckReadingReason,
  tabId?: number,
): Promise<CheckReadingResult> {
  const allSeries = await getAllSeries();
  const matched = findSeriesMatch(allSeries, detected);

  if (matched.kind === 'exact-url') {
    const existing = matched.match;
    const canonical = detected.seriesUrl || extractSeriesUrl(detected.url);
    const trackedUrls = mergeCanonicalUrls(
      existing.seriesUrls ?? [],
      existing.seriesUrl,
      existing.url,
      canonical,
    );
    const trackedSeriesUrl = existing.seriesUrl || trackedUrls[0] || '';
    const nextCoverUrl =
      existing.coverUrl ||
      (isValidCoverUrl(detected.coverUrl) ? detected.coverUrl : undefined);
    const resumeScrollPercent = getResumePercent(existing, detected.url);

    // Update per-source tracking info even if previewing
    const updatedSources = upsertSourceEntry(existing, {
      seriesUrl: canonical,
      chapterUrl: detected.url,
      chapter: detected.chapter,
      status: 'ok',
    });

    if (detected.chapter > existing.chapter) {
      // Smart completion: hold off advancing progress until threshold met
      if (reason === 'preview') {
        return { status: 'pending-threshold', series: existing, resumeScrollPercent };
      }

      const nextSeriesBase: Series = {
        ...existing,
        chapter: detected.chapter,
        url: detected.url,
        coverUrl: nextCoverUrl,
        seriesUrl: trackedSeriesUrl,
        seriesUrls: trackedUrls,
        sources: updatedSources,
        // Reset scroll anchor when advancing to a newer chapter
        scrollPercent: 0,
        scrollUrl: detected.url,
        updatedAt: new Date().toISOString(),
      };

      await saveSeriesWithHistory(nextSeriesBase, {
        seriesId: nextSeriesBase.id,
        seriesTitle: nextSeriesBase.title,
        action: 'progress',
        previousChapter: existing.chapter,
        newChapter: nextSeriesBase.chapter,
      });

      notifyLibraryUpdated(tabId);
      void flashTabBadge(tabId, String(nextSeriesBase.chapter));
      if (!nextSeriesBase.coverUrl || !(nextSeriesBase.aliases?.length)) {
        void ensureSeriesMetadata(nextSeriesBase, tabId);
      }

      return {
        status: 'auto-updated',
        series: nextSeriesBase,
        previousChapter: existing.chapter,
      };
    }

    if (detected.chapter === existing.chapter) {
      const needsSave =
        existing.url !== detected.url ||
        !existing.seriesUrl ||
        (!existing.coverUrl && Boolean(nextCoverUrl)) ||
        (existing.seriesUrls?.length ?? 0) !== trackedUrls.length ||
        (existing.sources?.length ?? 0) !== updatedSources.length;

      if (needsSave) {
        const updated: Series = {
          ...existing,
          url: detected.url,
          coverUrl: nextCoverUrl,
          seriesUrl: trackedSeriesUrl,
          seriesUrls: trackedUrls,
          sources: updatedSources,
          updatedAt: new Date().toISOString(),
        };
        await saveSeries(updated);
        notifyLibraryUpdated(tabId);
        if (!updated.coverUrl || !(updated.aliases?.length)) {
          void ensureSeriesMetadata(updated, tabId);
        }
        return { status: 'already-synced', series: updated, resumeScrollPercent };
      }

      if (!existing.coverUrl || !(existing.aliases?.length)) {
        void ensureSeriesMetadata(existing, tabId);
      }

      return { status: 'already-synced', series: existing, resumeScrollPercent };
    }

    return { status: 'behind-saved', series: existing, resumeScrollPercent };
  }

  if (matched.kind === 'ignored-url') {
    return { status: 'ignored-url', series: matched.match };
  }

  if (matched.kind === 'title-match') {
    return {
      status: 'needs-replace',
      match: matched.match,
      matchReason: matched.reason,
    };
  }

  return { status: 'needs-add' };
}

async function handleUpdateScroll(
  detected: DetectedReading,
  scrollPercent: number,
): Promise<boolean> {
  const clamped = Math.max(0, Math.min(100, Math.round(scrollPercent)));
  const allSeries = await getAllSeries();
  const matched = findSeriesMatch(allSeries, detected);
  if (matched.kind !== 'exact-url') return false;

  const existing = matched.match;
  // Only store scroll position for the current chapter (avoid overwriting newer chapter progress)
  if (detected.chapter < existing.chapter) return false;
  if (
    existing.scrollUrl === detected.url &&
    existing.scrollPercent !== undefined &&
    Math.abs(existing.scrollPercent - clamped) < 3
  ) {
    return false;
  }

  await saveSeries({
    ...existing,
    scrollPercent: clamped,
    scrollUrl: detected.url,
  });
  return true;
}

async function handleConfirmAdd(
  detected: DetectedReading,
  customTitle?: string,
  tabId?: number,
): Promise<ActionResult> {
  try {
    const now = new Date().toISOString();
    const canonical = detected.seriesUrl || extractSeriesUrl(detected.url);
    const title = (customTitle?.trim() || detected.title).trim();

    const base: Series = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      title,
      type: detected.suggestedType,
      chapter: Math.max(0, detected.chapter),
      status: 'Reading',
      url: detected.url,
      coverUrl: isValidCoverUrl(detected.coverUrl) ? detected.coverUrl : undefined,
      seriesUrl: canonical,
      seriesUrls: canonical ? [canonical] : [],
      ignoredUrls: [],
      aliases: [],
      sources: [],
      scrollPercent: 0,
      scrollUrl: detected.url,
      updatedAt: now,
    };

    const newSeries: Series = {
      ...base,
      sources: upsertSourceEntry(base, {
        seriesUrl: canonical,
        chapterUrl: detected.url,
        chapter: base.chapter,
        status: 'ok',
      }),
    };

    await saveSeriesWithHistory(newSeries, {
      seriesId: newSeries.id,
      seriesTitle: newSeries.title,
      action: 'added',
      previousChapter: null,
      newChapter: newSeries.chapter,
    });

    notifyLibraryUpdated(tabId);
    void flashTabBadge(tabId, '✓');
    void ensureSeriesMetadata(newSeries, tabId);

    return { ok: true, series: newSeries };
  } catch (error) {
    console.error('ReadSync failed to add series:', error);
    return { ok: false, error: 'Could not save this series. Please try again.' };
  }
}

async function handleConfirmLinkBoth(
  existingId: number,
  detected: DetectedReading,
  tabId?: number,
): Promise<ActionResult> {
  try {
    const allSeries = await getAllSeries();
    const existing = allSeries.find((item) => item.id === existingId);

    if (!existing) {
      return { ok: false, error: 'Existing entry was not found.' };
    }

    const newCanonical = detected.seriesUrl || extractSeriesUrl(detected.url);
    const newKey = normalizeSeriesUrl(newCanonical);
    const mergedTracked = mergeCanonicalUrls(
      existing.seriesUrls ?? [],
      existing.seriesUrl,
      existing.url,
      newCanonical,
    );
    const filteredIgnored = (existing.ignoredUrls ?? []).filter(
      (url) => normalizeSeriesUrl(url) !== newKey,
    );
    const updatedSources = upsertSourceEntry(existing, {
      seriesUrl: newCanonical,
      chapterUrl: detected.url,
      chapter: detected.chapter,
      status: 'ok',
    });
    const nextChapter = Math.max(existing.chapter, Math.max(0, detected.chapter));
    const useDetectedUrl = detected.chapter >= existing.chapter;
    const aliases = dedupeAliases(existing.title, [
      ...(existing.aliases ?? []),
      detected.title,
    ]);

    const updated: Series = {
      ...existing,
      chapter: nextChapter,
      url: useDetectedUrl ? detected.url : getBestChapterUrl({ ...existing, sources: updatedSources }),
      coverUrl:
        existing.coverUrl ||
        (isValidCoverUrl(detected.coverUrl) ? detected.coverUrl : undefined),
      seriesUrl: existing.seriesUrl || newCanonical,
      seriesUrls: mergedTracked,
      ignoredUrls: filteredIgnored,
      sources: updatedSources,
      aliases,
      updatedAt: new Date().toISOString(),
    };

    if (nextChapter !== existing.chapter) {
      await saveSeriesWithHistory(updated, {
        seriesId: updated.id,
        seriesTitle: updated.title,
        action: 'progress',
        previousChapter: existing.chapter,
        newChapter: updated.chapter,
      });
    } else {
      await saveSeries(updated);
    }

    notifyLibraryUpdated(tabId);
    void flashTabBadge(tabId, '✓');
    void ensureSeriesMetadata(updated, tabId);

    return { ok: true, series: updated };
  } catch (error) {
    console.error('ReadSync failed to link both sources:', error);
    return { ok: false, error: 'Could not link both websites.' };
  }
}

async function handleConfirmReplace(
  existingId: number,
  detected: DetectedReading,
  tabId?: number,
): Promise<ActionResult> {
  try {
    const allSeries = await getAllSeries();
    const existing = allSeries.find((item) => item.id === existingId);

    if (!existing) {
      return { ok: false, error: 'Existing entry was not found.' };
    }

    const newCanonical = detected.seriesUrl || extractSeriesUrl(detected.url);
    const newKey = normalizeSeriesUrl(newCanonical);

    const previousUrls = mergeCanonicalUrls(
      existing.seriesUrls ?? [],
      existing.seriesUrl,
      existing.url,
    ).filter((url) => normalizeSeriesUrl(url) !== newKey);

    const nextIgnored = mergeCanonicalUrls(
      existing.ignoredUrls ?? [],
      ...previousUrls,
    ).filter((url) => normalizeSeriesUrl(url) !== newKey);

    const aliases = dedupeAliases(existing.title, [
      ...(existing.aliases ?? []),
      detected.title,
    ]);

    const updatedBase: Series = {
      ...existing,
      chapter: Math.max(0, detected.chapter),
      url: detected.url,
      coverUrl:
        existing.coverUrl ||
        (isValidCoverUrl(detected.coverUrl) ? detected.coverUrl : undefined),
      seriesUrl: newCanonical,
      seriesUrls: newCanonical ? [newCanonical] : [],
      ignoredUrls: nextIgnored,
      aliases,
      sources: [],
      scrollPercent: 0,
      scrollUrl: detected.url,
      updatedAt: new Date().toISOString(),
    };

    const updated: Series = {
      ...updatedBase,
      sources: upsertSourceEntry(updatedBase, {
        seriesUrl: newCanonical,
        chapterUrl: detected.url,
        chapter: updatedBase.chapter,
        status: 'ok',
      }),
    };

    await saveSeriesWithHistory(updated, {
      seriesId: updated.id,
      seriesTitle: updated.title,
      action: 'replaced',
      previousChapter: existing.chapter,
      newChapter: updated.chapter,
    });

    notifyLibraryUpdated(tabId);
    void flashTabBadge(tabId, '✓');
    void ensureSeriesMetadata(updated, tabId);

    return { ok: true, series: updated };
  } catch (error) {
    console.error('ReadSync failed to replace series:', error);
    return { ok: false, error: 'Could not update the existing entry.' };
  }
}

async function handleMigrateDomain(
  oldDomain: string,
  newDomain: string,
  tabId?: number,
): Promise<{ ok: boolean; migratedCount: number }> {
  const allSeries = await getAllSeries();
  const toSave: Series[] = [];

  for (const item of allSeries) {
    const nextUrl = replaceDomainInUrl(item.url, oldDomain, newDomain);
    const nextSeriesUrl = item.seriesUrl
      ? replaceDomainInUrl(item.seriesUrl, oldDomain, newDomain)
      : item.seriesUrl;
    const nextScrollUrl = item.scrollUrl
      ? replaceDomainInUrl(item.scrollUrl, oldDomain, newDomain)
      : item.scrollUrl;
    const nextSeriesUrls = (item.seriesUrls ?? []).map((u) =>
      replaceDomainInUrl(u, oldDomain, newDomain),
    );
    const nextIgnoredUrls = (item.ignoredUrls ?? []).map((u) =>
      replaceDomainInUrl(u, oldDomain, newDomain),
    );
    const nextSources = (item.sources ?? []).map((src) => {
      const migratedSeries = replaceDomainInUrl(src.seriesUrl, oldDomain, newDomain);
      const migratedChapter = replaceDomainInUrl(src.chapterUrl, oldDomain, newDomain);
      if (migratedSeries !== src.seriesUrl || migratedChapter !== src.chapterUrl) {
        return {
          ...src,
          seriesUrl: migratedSeries,
          chapterUrl: migratedChapter,
          host: newDomain.trim().toLowerCase().replace(/^www\./, '').replace(/^https?:\/\//, '').replace(/\/.*$/, ''),
        };
      }
      return src;
    });

    const changed =
      nextUrl !== item.url ||
      nextSeriesUrl !== item.seriesUrl ||
      nextScrollUrl !== item.scrollUrl ||
      nextSeriesUrls.some((u, i) => u !== (item.seriesUrls ?? [])[i]) ||
      nextIgnoredUrls.some((u, i) => u !== (item.ignoredUrls ?? [])[i]) ||
      nextSources.some((s, i) => s !== (item.sources ?? [])[i]);

    if (changed) {
      toSave.push({
        ...item,
        url: nextUrl,
        seriesUrl: nextSeriesUrl,
        scrollUrl: nextScrollUrl,
        seriesUrls: nextSeriesUrls,
        ignoredUrls: nextIgnoredUrls,
        sources: nextSources,
        updatedAt: new Date().toISOString(),
      });
    }
  }

  if (toSave.length > 0) {
    await saveAllSeries(toSave);
    notifyLibraryUpdated(tabId);
  }

  return { ok: true, migratedCount: toSave.length };
}

async function handleSweepTabs(): Promise<SweepTabItem[]> {
  const tabs = await browser.tabs.query({});
  const allSeries = await getAllSeries();

  const detectedTabs: Array<{
    tabId: number;
    tabTitle: string;
    reading: DetectedReading;
  }> = [];

  await Promise.all(
    tabs.map(async (tab) => {
      if (tab.id === undefined) return;
      try {
        const res = (await browser.tabs.sendMessage(tab.id, {
          type: 'READSYNC_GET_READING',
        })) as DetectedReading | null;
        if (res && typeof res.chapter === 'number' && res.title) {
          detectedTabs.push({
            tabId: tab.id,
            tabTitle: tab.title || res.title,
            reading: res,
          });
        }
      } catch {
        // Non-reading tab or content script not injected.
      }
    }),
  );

  // Track highest open chapter per series key to flag duplicate open tabs
  const highestBySeriesKey = new Map<string, { chapter: number; tabId: number }>();

  for (const dt of detectedTabs) {
    const key = normalizeSeriesUrl(dt.reading.seriesUrl || dt.reading.url);
    if (!key) continue;
    const prev = highestBySeriesKey.get(key);
    if (!prev || dt.reading.chapter > prev.chapter) {
      highestBySeriesKey.set(key, { chapter: dt.reading.chapter, tabId: dt.tabId });
    }
  }

  return detectedTabs
    .map((dt): SweepTabItem => {
      const matched = findSeriesMatch(allSeries, dt.reading);
      const seriesKey = normalizeSeriesUrl(dt.reading.seriesUrl || dt.reading.url);
      const bestOpen = seriesKey ? highestBySeriesKey.get(seriesKey) : undefined;
      const isDuplicateTab = bestOpen && bestOpen.tabId !== dt.tabId;

      if (matched.kind === 'exact-url') {
        if (isDuplicateTab) {
          return {
            ...dt,
            status: 'duplicate',
            matchedSeriesId: matched.match.id,
            matchedSeriesTitle: matched.match.title,
            savedChapter: matched.match.chapter,
          };
        }
        if (dt.reading.chapter > matched.match.chapter) {
          return {
            ...dt,
            status: 'newer',
            matchedSeriesId: matched.match.id,
            matchedSeriesTitle: matched.match.title,
            savedChapter: matched.match.chapter,
          };
        }
        if (dt.reading.chapter === matched.match.chapter) {
          return {
            ...dt,
            status: 'synced',
            matchedSeriesId: matched.match.id,
            matchedSeriesTitle: matched.match.title,
            savedChapter: matched.match.chapter,
          };
        }
        return {
          ...dt,
          status: 'behind',
          matchedSeriesId: matched.match.id,
          matchedSeriesTitle: matched.match.title,
          savedChapter: matched.match.chapter,
        };
      }

      if (matched.kind === 'title-match') {
        return {
          ...dt,
          status: 'title-match',
          matchedSeriesId: matched.match.id,
          matchedSeriesTitle: matched.match.title,
          savedChapter: matched.match.chapter,
        };
      }

      if (isDuplicateTab) {
        return { ...dt, status: 'duplicate' };
      }

      return { ...dt, status: 'new' };
    })
    .sort((a, b) => {
      const order: Record<SweepTabItem['status'], number> = {
        newer: 0,
        'title-match': 1,
        new: 2,
        synced: 3,
        duplicate: 4,
        behind: 5,
      };
      return order[a.status] - order[b.status];
    });
}

async function handleSweepApply(payload: {
  syncReadings?: Array<{ tabId: number; reading: DetectedReading }>;
  addReadings?: Array<{ tabId: number; reading: DetectedReading }>;
  closeTabIds?: number[];
}): Promise<SweepApplyResult> {
  let syncedCount = 0;
  let addedCount = 0;
  let closedCount = 0;

  for (const item of payload.syncReadings ?? []) {
    const res = await handleCheckReading(item.reading, 'commit', item.tabId);
    if (res.status === 'auto-updated') syncedCount += 1;
  }

  for (const item of payload.addReadings ?? []) {
    const res = await handleConfirmAdd(item.reading, undefined, item.tabId);
    if (res.ok) addedCount += 1;
  }

  const closeIds = (payload.closeTabIds ?? []).filter(
    (id): id is number => typeof id === 'number',
  );
  if (closeIds.length > 0) {
    try {
      await browser.tabs.remove(closeIds);
      closedCount = closeIds.length;
    } catch {
      // Ignore already-closed tabs.
    }
  }

  if (syncedCount > 0 || addedCount > 0) {
    notifyLibraryUpdated();
  }

  return { ok: true, syncedCount, addedCount, closedCount };
}

async function fetchLatestChapterForSeries(series: Series): Promise<number | null> {
  // 1. Official MangaDex feed API if tracked on MangaDex
  const candidateUrls = [
    ...(series.seriesUrls ?? []),
    series.seriesUrl ?? '',
    series.url ?? '',
  ];
  for (const raw of candidateUrls) {
    const match = raw.match(/mangadex\.org\/title\/([0-9a-f-]+)/i);
    if (match?.[1]) {
      try {
        const res = await fetch(
          `https://api.mangadex.org/manga/${match[1]}/feed?translatedLanguage[]=en&order[chapter]=desc&limit=1`,
          { headers: { Accept: 'application/json' } },
        );
        if (res.ok) {
          const json = (await res.json()) as {
            data?: Array<{ attributes?: { chapter?: string | null } }>;
          };
          const chRaw = json.data?.[0]?.attributes?.chapter;
          const num = chRaw ? Number.parseFloat(chRaw) : NaN;
          if (Number.isFinite(num) && num > 0) return num;
        }
      } catch {
        // Fallback to AniList below.
      }
    }
  }

  // 2. AniList GraphQL chapters count (best-effort for completed / catalogued titles)
  const query = `
    query ($search: String) {
      Media(search: $search, type: MANGA) {
        chapters
        title {
          romaji
          english
        }
      }
    }
  `;

  try {
    const res = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ query, variables: { search: series.title } }),
    });
    if (res.ok) {
      const json = (await res.json()) as {
        data?: { Media?: { chapters?: number | null } | null };
      };
      const ch = json.data?.Media?.chapters;
      if (typeof ch === 'number' && ch > 0) return ch;
    }
  } catch {
    // Ignore transient API errors.
  }

  return null;
}

async function handleCheckReleases(tabId?: number): Promise<ReleaseCheckResult> {
  const all = await getAllSeries();
  const active = all.filter((s) => s.status === 'Reading' || s.status === 'Plan to read');
  let updatedCount = 0;
  let withUnreadCount = 0;
  const now = new Date().toISOString();

  for (const item of active) {
    const latest = await fetchLatestChapterForSeries(item);
    const nextLatest =
      latest !== null
        ? Math.max(item.latestReleasedChapter ?? 0, latest)
        : item.latestReleasedChapter;

    if (nextLatest !== undefined && nextLatest > item.chapter) {
      withUnreadCount += 1;
    }

    if (latest !== null && latest !== item.latestReleasedChapter) {
      await saveSeries({
        ...item,
        latestReleasedChapter: nextLatest,
        lastReleaseCheckAt: now,
      });
      updatedCount += 1;
    } else {
      await saveSeries({
        ...item,
        lastReleaseCheckAt: now,
      });
    }

    // Gentle pacing against public APIs.
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  notifyLibraryUpdated(tabId);
  return {
    ok: true,
    checkedCount: active.length,
    updatedCount,
    withUnreadCount,
  };
}

export default defineBackground(() => {
  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const tabId = sender.tab?.id;

    if (message?.type === 'READSYNC_NOTIFY_UPDATED') {
      notifyLibraryUpdated(tabId);
      sendResponse({ ok: true });
      return false;
    }

    if (message?.type === 'READSYNC_GET_SETTINGS') {
      readSettings()
        .then(sendResponse)
        .catch(() => sendResponse(DEFAULT_SETTINGS));
      return true;
    }

    if (message?.type === 'READSYNC_SAVE_SETTINGS' && message.settings) {
      writeSettings(message.settings as ReadSyncSettings)
        .then((saved) => {
          notifyLibraryUpdated(tabId);
          sendResponse({ ok: true, settings: saved });
        })
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    if (message?.type === 'READSYNC_CHECK_READING' && message.reading) {
      const reason: CheckReadingReason =
        message.reason === 'preview' ? 'preview' : 'commit';
      handleCheckReading(message.reading as DetectedReading, reason, tabId)
        .then(sendResponse)
        .catch((error) => {
          console.error('ReadSync check error:', error);
          sendResponse(null);
        });
      return true;
    }

    if (
      message?.type === 'READSYNC_UPDATE_SCROLL' &&
      message.reading &&
      typeof message.scrollPercent === 'number'
    ) {
      handleUpdateScroll(message.reading as DetectedReading, message.scrollPercent)
        .then((updated) => sendResponse({ ok: true, updated }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    if (message?.type === 'READSYNC_CONFIRM_ADD' && message.reading) {
      handleConfirmAdd(
        message.reading as DetectedReading,
        typeof message.customTitle === 'string' ? message.customTitle : undefined,
        tabId,
      )
        .then(sendResponse)
        .catch((error) => {
          console.error('ReadSync add error:', error);
          sendResponse({ ok: false, error: 'Could not save this series.' });
        });
      return true;
    }

    if (
      message?.type === 'READSYNC_CONFIRM_LINK_BOTH' &&
      typeof message.existingId === 'number' &&
      message.reading
    ) {
      handleConfirmLinkBoth(
        message.existingId,
        message.reading as DetectedReading,
        tabId,
      )
        .then(sendResponse)
        .catch((error) => {
          console.error('ReadSync link error:', error);
          sendResponse({ ok: false, error: 'Could not link both websites.' });
        });
      return true;
    }

    if (
      message?.type === 'READSYNC_CONFIRM_REPLACE' &&
      typeof message.existingId === 'number' &&
      message.reading
    ) {
      handleConfirmReplace(
        message.existingId,
        message.reading as DetectedReading,
        tabId,
      )
        .then(sendResponse)
        .catch((error) => {
          console.error('ReadSync replace error:', error);
          sendResponse({ ok: false, error: 'Could not update this series.' });
        });
      return true;
    }

    if (
      message?.type === 'READSYNC_FETCH_COVER' &&
      typeof message.title === 'string'
    ) {
      fetchSeriesMetadata(
        message.title,
        message.seriesType as SeriesType | undefined,
      )
        .then((meta) => sendResponse({ coverUrl: meta.coverUrl, aliases: meta.aliases }))
        .catch(() => sendResponse({ coverUrl: null, aliases: [] }));
      return true;
    }

    if (message?.type === 'READSYNC_BACKFILL_COVERS') {
      (async () => {
        const all = await getAllSeries();
        const missing = all.filter(
          (item) =>
            !isValidCoverUrl(item.coverUrl) ||
            !Array.isArray(item.aliases) ||
            item.aliases.length === 0,
        );
        let updatedCount = 0;

        for (const item of missing) {
          const meta = await fetchSeriesMetadata(item.title, item.type);
          const nextCover = item.coverUrl || meta.coverUrl || undefined;
          const nextAliases = dedupeAliases(item.title, [
            ...(item.aliases ?? []),
            ...meta.aliases,
          ]);
          const changed =
            nextCover !== item.coverUrl ||
            nextAliases.length !== (item.aliases?.length ?? 0);

          if (changed) {
            await saveSeries({
              ...item,
              coverUrl: nextCover,
              aliases: nextAliases,
            });
            updatedCount += 1;
          }
          await new Promise((resolve) => setTimeout(resolve, 250));
        }

        if (updatedCount > 0) {
          notifyLibraryUpdated(tabId);
        }

        return { ok: true, updatedCount, checkedCount: missing.length };
      })()
        .then(sendResponse)
        .catch(() => sendResponse({ ok: false, updatedCount: 0, checkedCount: 0 }));
      return true;
    }

    if (
      message?.type === 'READSYNC_RESOLVE_MANGADEX_CHAPTER' &&
      typeof message.chapterId === 'string'
    ) {
      (async () => {
        const chapterId = message.chapterId as string;
        const url = `https://api.mangadex.org/chapter/${encodeURIComponent(chapterId)}?includes[]=manga`;
        const response = await fetch(url, { headers: { Accept: 'application/json' } });
        if (!response.ok) return null;

        const json = (await response.json()) as {
          data?: {
            attributes?: { chapter?: string | null; title?: string | null };
            relationships?: Array<{
              id: string;
              type: string;
              attributes?: { title?: Record<string, string> };
            }>;
          };
        };

        const attrs = json.data?.attributes;
        const mangaRel = json.data?.relationships?.find((r) => r.type === 'manga');
        const chapterNum = attrs?.chapter ? Number.parseFloat(attrs.chapter) : NaN;
        if (!Number.isFinite(chapterNum) || !mangaRel) return null;

        const titles = mangaRel.attributes?.title ?? {};
        const title =
          titles.en ||
          titles['ja-ro'] ||
          titles['ko-ro'] ||
          Object.values(titles)[0] ||
          'Unknown title';

        return {
          website: 'MangaDex',
          title,
          chapter: chapterNum,
          chapterTitle: attrs?.title?.trim() ?? '',
          url: `https://mangadex.org/chapter/${chapterId}`,
          seriesUrl: `https://mangadex.org/title/${mangaRel.id}`,
          suggestedType: 'Manga' as SeriesType,
        };
      })()
        .then(sendResponse)
        .catch(() => sendResponse(null));
      return true;
    }

    if (message?.type === 'READSYNC_SWEEP_TABS') {
      handleSweepTabs()
        .then(sendResponse)
        .catch(() => sendResponse([]));
      return true;
    }

    if (message?.type === 'READSYNC_SWEEP_APPLY' && message.payload) {
      handleSweepApply(
        message.payload as {
          syncReadings?: Array<{ tabId: number; reading: DetectedReading }>;
          addReadings?: Array<{ tabId: number; reading: DetectedReading }>;
          closeTabIds?: number[];
        },
      )
        .then(sendResponse)
        .catch(() =>
          sendResponse({ ok: false, syncedCount: 0, addedCount: 0, closedCount: 0 }),
        );
      return true;
    }

    if (message?.type === 'READSYNC_CHECK_RELEASES') {
      handleCheckReleases(tabId)
        .then(sendResponse)
        .catch(() =>
          sendResponse({
            ok: false,
            checkedCount: 0,
            updatedCount: 0,
            withUnreadCount: 0,
          }),
        );
      return true;
    }

    if (
      message?.type === 'READSYNC_MIGRATE_DOMAIN' &&
      typeof message.oldDomain === 'string' &&
      typeof message.newDomain === 'string'
    ) {
      handleMigrateDomain(message.oldDomain, message.newDomain, tabId)
        .then(sendResponse)
        .catch(() => sendResponse({ ok: false, migratedCount: 0 }));
      return true;
    }

    return false;
  });
});
