import type {
  HistoryEntry,
  ReadingStatus,
  Series,
  SeriesType,
} from './storage';
import { extractSeriesUrl, normalizeTitle } from './reading';
import { isValidCoverUrl } from './covers';

export type ReadSyncBackupPayload = {
  app: 'ReadSync';
  version: 1;
  exportedAt: string;
  series: Series[];
  history: HistoryEntry[];
};

export type ParsedImportResult = {
  format: 'readsync-json' | 'anilist-json' | 'mal-xml' | 'csv';
  series: Series[];
  history: HistoryEntry[];
};

export type ImportPreview = {
  toAdd: Series[];
  toUpdate: Series[];
  skipped: number;
};

export function buildBackupPayload(
  series: Series[],
  history: HistoryEntry[],
): ReadSyncBackupPayload {
  return {
    app: 'ReadSync',
    version: 1,
    exportedAt: new Date().toISOString(),
    series,
    history,
  };
}

export function downloadJsonBackup(
  series: Series[],
  history: HistoryEntry[],
): void {
  const payload = buildBackupPayload(series, history);
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const dateStamp = new Date().toISOString().slice(0, 10);

  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `readsync-backup-${dateStamp}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function normalizeStatus(raw: string | undefined | null): ReadingStatus {
  const lower = (raw ?? '').toLowerCase().trim();
  if (lower.includes('complete') || lower === 'finished') return 'Completed';
  if (lower.includes('plan') || lower.includes('hold') || lower === 'planning') {
    return 'Plan to read';
  }
  return 'Reading';
}

function normalizeType(raw: string | undefined | null): SeriesType {
  const lower = (raw ?? '').toLowerCase().trim();
  if (lower.includes('webtoon')) return 'Webtoon';
  if (lower.includes('manhwa')) return 'Manhwa';
  if (lower.includes('manhua')) return 'Manhua';
  if (lower.includes('manga') || lower.includes('comic') || lower.includes('one_shot')) {
    return 'Manga';
  }
  return 'Novel';
}

function safeChapter(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(0, raw);
  }
  if (typeof raw === 'string') {
    const parsed = Number.parseFloat(raw.replace(/[^\d.]/g, ''));
    if (Number.isFinite(parsed)) return Math.max(0, parsed);
  }
  return 0;
}

function makeImportedSeries(
  base: {
    id?: number;
    title: string;
    type?: string;
    status?: string;
    chapter?: unknown;
    url?: string;
    coverUrl?: string;
    aliases?: string[];
    notes?: string;
    updatedAt?: string;
  },
  index: number,
): Series {
  const trimmedUrl = (base.url ?? '').trim();
  const canonical = trimmedUrl ? extractSeriesUrl(trimmedUrl) : '';
  return {
    id:
      typeof base.id === 'number' && Number.isFinite(base.id)
        ? base.id
        : Date.now() + index * 7 + Math.floor(Math.random() * 5),
    title: base.title.trim(),
    type: normalizeType(base.type),
    status: normalizeStatus(base.status),
    chapter: safeChapter(base.chapter),
    url: trimmedUrl,
    coverUrl: isValidCoverUrl(base.coverUrl) ? base.coverUrl : undefined,
    seriesUrl: canonical || undefined,
    seriesUrls: canonical ? [canonical] : [],
    ignoredUrls: [],
    aliases: Array.isArray(base.aliases) ? base.aliases.filter(Boolean) : [],
    notes: base.notes?.trim() || undefined,
    updatedAt: base.updatedAt || new Date().toISOString(),
  };
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseCsv(content: string): ParsedImportResult {
  const lines = content
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    throw new Error('CSV file needs a header row and at least one series row.');
  }

  const headers = parseCsvLine(lines[0]!).map((h) => h.toLowerCase());
  const findCol = (names: string[]) =>
    headers.findIndex((h) => names.some((n) => h.includes(n)));

  const titleIdx = findCol(['title', 'name', 'series']);
  if (titleIdx === -1) {
    throw new Error('CSV must include a "title" (or "name" / "series") column.');
  }

  const typeIdx = findCol(['type', 'format', 'category']);
  const statusIdx = findCol(['status', 'state']);
  const chapterIdx = findCol(['chapter', 'progress', 'read', 'episode']);
  const urlIdx = findCol(['url', 'link', 'site']);
  const notesIdx = findCol(['note', 'comment']);

  const series: Series[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]!);
    const title = cols[titleIdx]?.trim();
    if (!title) continue;
    series.push(
      makeImportedSeries(
        {
          title,
          type: typeIdx >= 0 ? cols[typeIdx] : undefined,
          status: statusIdx >= 0 ? cols[statusIdx] : undefined,
          chapter: chapterIdx >= 0 ? cols[chapterIdx] : 0,
          url: urlIdx >= 0 ? cols[urlIdx] : '',
          notes: notesIdx >= 0 ? cols[notesIdx] : undefined,
        },
        i,
      ),
    );
  }

  return { format: 'csv', series, history: [] };
}

function parseMalXml(content: string): ParsedImportResult {
  const doc = new DOMParser().parseFromString(content, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('Invalid MAL XML file.');
  }

  const nodes = [...doc.querySelectorAll('manga')];
  if (nodes.length === 0) {
    throw new Error('No <manga> entries found in MAL XML file.');
  }

  const series: Series[] = [];
  nodes.forEach((node, idx) => {
    const title = node.querySelector('manga_title')?.textContent?.trim();
    if (!title) return;
    const chapter = node.querySelector('my_read_chapters')?.textContent;
    const status = node.querySelector('my_status')?.textContent;
    const id = node.querySelector('manga_mangadb_id')?.textContent?.trim();
    const notes = node.querySelector('my_comments')?.textContent?.trim();

    series.push(
      makeImportedSeries(
        {
          title,
          type: 'Manga',
          status,
          chapter,
          url: id ? `https://myanimelist.net/manga/${id}` : '',
          notes,
        },
        idx,
      ),
    );
  });

  return { format: 'mal-xml', series, history: [] };
}

function parseAniListJson(raw: unknown): ParsedImportResult | null {
  if (!Array.isArray(raw)) return null;
  // Support AniList list export array [{ media: { title, format, ... }, progress, status }]
  const looksLikeAniList = raw.some(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      'media' in entry &&
      typeof (entry as { media?: unknown }).media === 'object',
  );
  if (!looksLikeAniList) return null;

  const series: Series[] = [];
  raw.forEach((entry, idx) => {
    if (typeof entry !== 'object' || entry === null) return;
    const rec = entry as {
      progress?: number;
      status?: string;
      notes?: string;
      media?: {
        id?: number;
        format?: string;
        countryOfOrigin?: string;
        title?: { english?: string; romaji?: string; native?: string };
        synonyms?: string[];
        coverImage?: { extraLarge?: string; large?: string };
      };
    };
    const title =
      rec.media?.title?.english ||
      rec.media?.title?.romaji ||
      rec.media?.title?.native;
    if (!title) return;

    const inferredType =
      rec.media?.format === 'NOVEL'
        ? 'Novel'
        : rec.media?.countryOfOrigin === 'KR'
          ? 'Manhwa'
          : rec.media?.countryOfOrigin === 'CN'
            ? 'Manhua'
            : 'Manga';

    series.push(
      makeImportedSeries(
        {
          title,
          type: inferredType,
          status: rec.status,
          chapter: rec.progress ?? 0,
          url: rec.media?.id ? `https://anilist.co/manga/${rec.media.id}` : '',
          coverUrl: rec.media?.coverImage?.extraLarge || rec.media?.coverImage?.large,
          aliases: [
            rec.media?.title?.romaji ?? '',
            rec.media?.title?.native ?? '',
            ...(rec.media?.synonyms ?? []),
          ].filter(Boolean),
          notes: rec.notes,
        },
        idx,
      ),
    );
  });

  return { format: 'anilist-json', series, history: [] };
}

export function parseImportFile(fileName: string, content: string): ParsedImportResult {
  const lowerName = fileName.toLowerCase();
  const trimmed = content.trim();

  if (lowerName.endsWith('.xml') || trimmed.startsWith('<?xml') || trimmed.startsWith('<myanimelist')) {
    return parseMalXml(content);
  }

  if (lowerName.endsWith('.csv') || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) {
    return parseCsv(content);
  }

  const parsed = JSON.parse(content) as unknown;

  // ReadSync native backup format
  if (
    typeof parsed === 'object' &&
    parsed !== null &&
    'series' in parsed &&
    Array.isArray((parsed as { series?: unknown }).series)
  ) {
    const obj = parsed as { series: Series[]; history?: HistoryEntry[] };
    const cleanSeries = obj.series
      .filter((item) => item && typeof item.title === 'string' && item.title.trim())
      .map((item, idx) =>
        item.id && item.type && item.status
          ? item
          : makeImportedSeries(item, idx),
      );
    const cleanHistory = Array.isArray(obj.history) ? obj.history : [];
    return {
      format: 'readsync-json',
      series: cleanSeries,
      history: cleanHistory,
    };
  }

  const anilist = parseAniListJson(parsed);
  if (anilist) return anilist;

  // Generic JSON array of series objects
  if (Array.isArray(parsed)) {
    const series = parsed
      .filter(
        (item): item is Record<string, unknown> =>
          typeof item === 'object' && item !== null && typeof (item as { title?: unknown }).title === 'string',
      )
      .map((item, idx) =>
        makeImportedSeries(
          {
            title: String(item.title),
            type: typeof item.type === 'string' ? item.type : undefined,
            status: typeof item.status === 'string' ? item.status : undefined,
            chapter: item.chapter,
            url: typeof item.url === 'string' ? item.url : '',
            coverUrl: typeof item.coverUrl === 'string' ? item.coverUrl : undefined,
            notes: typeof item.notes === 'string' ? item.notes : undefined,
          },
          idx,
        ),
      );

    return { format: 'csv', series, history: [] };
  }

  throw new Error('Unrecognized file format. Use ReadSync JSON, AniList JSON, MAL XML, or CSV.');
}

export function computeImportPreview(
  existingList: Series[],
  incomingList: Series[],
  mode: 'merge' | 'replace',
): ImportPreview {
  if (mode === 'replace') {
    return { toAdd: incomingList, toUpdate: [], skipped: 0 };
  }

  const byTitle = new Map<string, Series>();
  for (const item of existingList) {
    byTitle.set(normalizeTitle(item.title), item);
  }

  const toAdd: Series[] = [];
  const toUpdate: Series[] = [];
  let skipped = 0;

  for (const incoming of incomingList) {
    const existing = byTitle.get(normalizeTitle(incoming.title));
    if (!existing) {
      toAdd.push(incoming);
      continue;
    }

    const nextChapter = Math.max(existing.chapter, incoming.chapter);
    const nextCover = existing.coverUrl || incoming.coverUrl;
    const nextUrl = existing.url || incoming.url;
    const nextNotes = existing.notes || incoming.notes;

    const changed =
      nextChapter !== existing.chapter ||
      nextCover !== existing.coverUrl ||
      nextUrl !== existing.url ||
      nextNotes !== existing.notes;

    if (changed) {
      toUpdate.push({
        ...existing,
        chapter: nextChapter,
        coverUrl: nextCover,
        url: nextUrl,
        notes: nextNotes,
        updatedAt: new Date().toISOString(),
      });
    } else {
      skipped += 1;
    }
  }

  return { toAdd, toUpdate, skipped };
}
