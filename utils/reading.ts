import type { Series, SeriesType, SourceEntry } from './storage';
import { extractSeriesUrlWithAdapters } from './siteAdapters';

export type SupportedWebsite = string;

export type DetectedReading = {
  website: SupportedWebsite;
  title: string;
  chapter: number;
  chapterTitle: string;
  url: string;
  seriesUrl: string;
  suggestedType: SeriesType;
  coverUrl?: string;
};

export type CheckReadingReason = 'preview' | 'commit';

export type CheckReadingResult =
  | { status: 'auto-updated'; series: Series; previousChapter: number }
  | { status: 'already-synced'; series: Series; resumeScrollPercent?: number }
  | { status: 'pending-threshold'; series: Series; resumeScrollPercent?: number }
  | { status: 'behind-saved'; series: Series; resumeScrollPercent?: number }
  | { status: 'ignored-url'; series: Series }
  | { status: 'needs-replace'; match: Series; matchReason?: 'alias' | 'fuzzy' | 'title' }
  | { status: 'needs-add' };

export type ActionResult =
  | { ok: true; series: Series }
  | { ok: false; error: string };

export type SweepTabStatus =
  | 'newer'
  | 'synced'
  | 'behind'
  | 'duplicate'
  | 'title-match'
  | 'new';

export type SweepTabItem = {
  tabId: number;
  tabTitle: string;
  reading: DetectedReading;
  status: SweepTabStatus;
  matchedSeriesId?: number;
  matchedSeriesTitle?: string;
  savedChapter?: number;
};

export type SweepApplyResult = {
  ok: boolean;
  syncedCount: number;
  addedCount: number;
  closedCount: number;
};

export type ReleaseCheckResult = {
  ok: boolean;
  checkedCount: number;
  updatedCount: number;
  withUnreadCount: number;
};

export function normalizeTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, ' ');
}

function titleTokens(title: string): string[] {
  return normalizeTitle(title)
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(official|raw|eng|english|the|a|an|manga|manhwa|manhua|novel|webtoon)\b/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 2);
}

/**
 * High-precision Jaccard similarity for fuzzy cross-site duplicate detection.
 * Only used to PROMPT the user — never for silent auto-merging.
 */
export function isFuzzyTitleMatch(a: string, b: string): boolean {
  const tokA = titleTokens(a);
  const tokB = titleTokens(b);
  if (tokA.length < 2 || tokB.length < 2) return false;

  const setA = new Set(tokA);
  const setB = new Set(tokB);
  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection += 1;
  }

  const union = setA.size + setB.size - intersection;
  if (union === 0) return false;
  return intersection >= 2 && intersection / union >= 0.72;
}

export function normalizeSeriesUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';

  try {
    const parsed = new URL(trimmed);
    const hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const pathname = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    return `${hostname}${pathname}`;
  } catch {
    return trimmed.replace(/\/+$/, '').toLowerCase();
  }
}

export function extractSeriesUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';

  try {
    return extractSeriesUrlWithAdapters(new URL(trimmed));
  } catch {
    return trimmed;
  }
}

export function getSeriesHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return rawUrl;
  }
}

export function getTrackedSeriesKeys(series: Series): string[] {
  const keys = new Set<string>();

  if (Array.isArray(series.seriesUrls)) {
    for (const url of series.seriesUrls) {
      const key = normalizeSeriesUrl(url);
      if (key) keys.add(key);
    }
  }

  if (Array.isArray(series.sources)) {
    for (const src of series.sources) {
      const key = normalizeSeriesUrl(src.seriesUrl);
      if (key) keys.add(key);
    }
  }

  if (series.seriesUrl) {
    const key = normalizeSeriesUrl(series.seriesUrl);
    if (key) keys.add(key);
  }

  if (series.url) {
    const key = normalizeSeriesUrl(extractSeriesUrl(series.url));
    if (key) keys.add(key);
  }

  return [...keys];
}

export function getTrackedSeriesKey(series: Series): string {
  return getTrackedSeriesKeys(series)[0] ?? '';
}

export function getIgnoredSeriesKeys(series: Series): string[] {
  const keys = new Set<string>();

  if (Array.isArray(series.ignoredUrls)) {
    for (const url of series.ignoredUrls) {
      const key = normalizeSeriesUrl(url);
      if (key) keys.add(key);
    }
  }

  return [...keys];
}

export function mergeCanonicalUrls(
  existingUrls: string[],
  ...urlsToAdd: Array<string | undefined>
): string[] {
  const byKey = new Map<string, string>();

  for (const raw of [...existingUrls, ...urlsToAdd]) {
    if (!raw) continue;
    const canonical = extractSeriesUrl(raw);
    const key = normalizeSeriesUrl(canonical);
    if (key && !byKey.has(key)) {
      byKey.set(key, canonical);
    }
  }

  return [...byKey.values()];
}

/* ---------------- Wave 1 (#4): Multi-source health & best chapter ---------------- */

export function getNormalizedSources(series: Series): SourceEntry[] {
  const byKey = new Map<string, SourceEntry>();

  for (const src of series.sources ?? []) {
    const key = normalizeSeriesUrl(src.seriesUrl);
    if (!key) continue;
    byKey.set(key, {
      ...src,
      host: src.host || getSeriesHostname(src.seriesUrl),
      status: src.status ?? 'ok',
    });
  }

  // Seed legacy records that don't yet have series.sources populated
  const fallbackUrls = mergeCanonicalUrls(
    series.seriesUrls ?? [],
    series.seriesUrl,
    series.url ? extractSeriesUrl(series.url) : undefined,
  );

  for (const canonical of fallbackUrls) {
    const key = normalizeSeriesUrl(canonical);
    if (!key || byKey.has(key)) continue;

    const matchesMainUrl =
      Boolean(series.url) && normalizeSeriesUrl(extractSeriesUrl(series.url)) === key;

    byKey.set(key, {
      seriesUrl: canonical,
      chapterUrl: matchesMainUrl ? series.url : canonical,
      host: getSeriesHostname(canonical),
      lastSeenChapter: matchesMainUrl ? series.chapter : 0,
      lastCheckedAt: series.updatedAt,
      status: 'ok',
    });
  }

  return [...byKey.values()];
}

export function upsertSourceEntry(
  series: Series,
  incoming: {
    seriesUrl: string;
    chapterUrl: string;
    chapter: number;
    status?: 'ok' | 'unreachable';
  },
): SourceEntry[] {
  const canonical = extractSeriesUrl(incoming.seriesUrl || incoming.chapterUrl);
  const key = normalizeSeriesUrl(canonical);
  const sources = getNormalizedSources(series);
  if (!key) return sources;

  const existingIdx = sources.findIndex((s) => normalizeSeriesUrl(s.seriesUrl) === key);
  const now = new Date().toISOString();

  if (existingIdx >= 0) {
    const current = sources[existingIdx]!;
    const nextChapter = Math.max(current.lastSeenChapter, incoming.chapter);
    sources[existingIdx] = {
      ...current,
      seriesUrl: canonical,
      chapterUrl:
        incoming.chapter >= current.lastSeenChapter
          ? incoming.chapterUrl
          : current.chapterUrl,
      host: getSeriesHostname(canonical),
      lastSeenChapter: nextChapter,
      lastCheckedAt: now,
      status: incoming.status ?? current.status ?? 'ok',
    };
    return sources;
  }

  sources.push({
    seriesUrl: canonical,
    chapterUrl: incoming.chapterUrl,
    host: getSeriesHostname(canonical),
    lastSeenChapter: Math.max(0, incoming.chapter),
    lastCheckedAt: now,
    status: incoming.status ?? 'ok',
  });

  return sources;
}

/**
 * Picks the best working source (highest lastSeenChapter among status !== 'unreachable').
 */
export function getBestSource(series: Series): SourceEntry | null {
  const sources = getNormalizedSources(series);
  if (sources.length === 0) return null;

  const working = sources.filter((s) => s.status !== 'unreachable');
  const pool = working.length > 0 ? working : sources;

  return [...pool].sort((a, b) => {
    if (b.lastSeenChapter !== a.lastSeenChapter) {
      return b.lastSeenChapter - a.lastSeenChapter;
    }
    const ta = a.lastCheckedAt ? new Date(a.lastCheckedAt).getTime() : 0;
    const tb = b.lastCheckedAt ? new Date(b.lastCheckedAt).getTime() : 0;
    return tb - ta;
  })[0] ?? null;
}

export function getBestChapterUrl(series: Series): string {
  const best = getBestSource(series);
  if (best?.chapterUrl) return best.chapterUrl;
  return series.url;
}

export function replaceDomainInUrl(rawUrl: string, oldDomain: string, newDomain: string): string {
  if (!rawUrl) return rawUrl;
  const oldNorm = oldDomain.trim().toLowerCase().replace(/^www\./, '').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const newNorm = newDomain.trim().toLowerCase().replace(/^www\./, '').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!oldNorm || !newNorm) return rawUrl;

  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host === oldNorm) {
      const keepWww = parsed.hostname.toLowerCase().startsWith('www.');
      parsed.hostname = keepWww ? `www.${newNorm}` : newNorm;
      return parsed.href;
    }
  } catch {
    // Return unchanged
  }
  return rawUrl;
}

/* ---------------- Match Logic (URL → Ignored → Title → Alias → Fuzzy) ---------------- */

export type SeriesMatch =
  | { kind: 'exact-url'; match: Series }
  | { kind: 'ignored-url'; match: Series }
  | { kind: 'title-match'; match: Series; reason: 'title' | 'alias' | 'fuzzy' }
  | { kind: 'none' };

export function findSeriesMatch(
  seriesList: Series[],
  detected: DetectedReading,
): SeriesMatch {
  const targetUrlKey = normalizeSeriesUrl(
    detected.seriesUrl || extractSeriesUrl(detected.url),
  );

  if (targetUrlKey) {
    const urlMatch = seriesList.find((item) =>
      getTrackedSeriesKeys(item).includes(targetUrlKey),
    );
    if (urlMatch) {
      return { kind: 'exact-url', match: urlMatch };
    }

    const ignoredMatch = seriesList.find((item) =>
      getIgnoredSeriesKeys(item).includes(targetUrlKey),
    );
    if (ignoredMatch) {
      return { kind: 'ignored-url', match: ignoredMatch };
    }
  }

  const targetTitle = normalizeTitle(detected.title);
  if (targetTitle) {
    // 1. Exact primary title match
    const primaryMatch = seriesList.find(
      (item) => normalizeTitle(item.title) === targetTitle,
    );
    if (primaryMatch) {
      return { kind: 'title-match', match: primaryMatch, reason: 'title' };
    }

    // 2. Exact alias match (from AniList / MangaDex / custom aliases)
    const aliasMatch = seriesList.find((item) =>
      (item.aliases ?? []).some((alias) => normalizeTitle(alias) === targetTitle),
    );
    if (aliasMatch) {
      return { kind: 'title-match', match: aliasMatch, reason: 'alias' };
    }

    // 3. Fuzzy token overlap match (prompt-only, never silent merge)
    const fuzzyMatch = seriesList.find(
      (item) =>
        isFuzzyTitleMatch(item.title, detected.title) ||
        (item.aliases ?? []).some((alias) => isFuzzyTitleMatch(alias, detected.title)),
    );
    if (fuzzyMatch) {
      return { kind: 'title-match', match: fuzzyMatch, reason: 'fuzzy' };
    }
  }

  return { kind: 'none' };
}
