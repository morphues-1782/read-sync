import type { Series, SeriesType } from './storage';

export type SupportedWebsite = 'Webnovel' | 'Asura Scans';

export type DetectedReading = {
  website: SupportedWebsite;
  title: string;
  chapter: number;
  chapterTitle: string;
  url: string;
  seriesUrl: string;
  suggestedType: SeriesType;
};

export type CheckReadingResult =
  | { status: 'auto-updated'; series: Series; previousChapter: number }
  | { status: 'already-synced'; series: Series }
  | { status: 'behind-saved'; series: Series }
  | { status: 'ignored-url'; series: Series }
  | { status: 'needs-replace'; match: Series }
  | { status: 'needs-add' };

export type ActionResult =
  | { ok: true; series: Series }
  | { ok: false; error: string };

export function normalizeTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, ' ');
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
    const parsed = new URL(trimmed);
    const hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');

    // Asura Scans: /comics/<slug>/chapter/<num> or /novels/<slug>/chapter/<num>
    if (hostname.includes('asurascans.com')) {
      const match = parsed.pathname.match(/^\/(comics|novels)\/([^/]+)/i);
      if (match?.[1] && match[2]) {
        return `${parsed.origin}/${match[1]}/${match[2]}`;
      }
    }

    // Webnovel: /book/<slug-or-id>/<chapter-id>
    if (hostname.includes('webnovel.com')) {
      const match = parsed.pathname.match(/^\/book\/([^/]+)/i);
      if (match?.[1]) {
        return `${parsed.origin}/book/${match[1]}`;
      }
    }

    // Generic fallback: strip trailing /chapter/... segment if present
    const stripped = parsed.pathname
      .replace(/\/chapter[s]?\/[^/]+.*$/i, '')
      .replace(/\/+$/, '');

    return `${parsed.origin}${stripped}`;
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

export type SeriesMatch =
  | { kind: 'exact-url'; match: Series }
  | { kind: 'ignored-url'; match: Series }
  | { kind: 'title-match'; match: Series }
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
    const titleMatch = seriesList.find(
      (item) => normalizeTitle(item.title) === targetTitle,
    );
    if (titleMatch) {
      return { kind: 'title-match', match: titleMatch };
    }
  }

  return { kind: 'none' };
}
