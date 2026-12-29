import type { SeriesType } from './storage';

const ANILIST_ENDPOINT = 'https://graphql.anilist.co';
const MANGADEX_ENDPOINT = 'https://api.mangadex.org/manga';

const MAX_ALIASES = 15;

export type SeriesMetadata = {
  coverUrl: string | null;
  aliases: string[];
};

function cleanTitleForSearch(title: string): string {
  return title
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 2);
}

function titlesMatchRoughly(query: string, candidate: string): boolean {
  const qNorm = query.toLowerCase().trim();
  const cNorm = candidate.toLowerCase().trim();
  if (!qNorm || !cNorm) return false;
  if (cNorm.includes(qNorm) || qNorm.includes(cNorm)) return true;

  const qTokens = tokenize(qNorm);
  const cSet = new Set(tokenize(cNorm));
  if (qTokens.length === 0) return false;

  const shared = qTokens.filter((token) => cSet.has(token)).length;
  return shared / qTokens.length >= 0.5;
}

export function dedupeAliases(primaryTitle: string, rawAliases: Array<string | null | undefined>): string[] {
  const primaryNorm = primaryTitle.trim().toLowerCase().replace(/\s+/g, ' ');
  const seen = new Set<string>([primaryNorm]);
  const result: string[] = [];

  for (const raw of rawAliases) {
    if (!raw) continue;
    const cleaned = raw.trim().replace(/\s+/g, ' ');
    if (cleaned.length < 2 || cleaned.length > 120) continue;
    const norm = cleaned.toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    result.push(cleaned);
    if (result.length >= MAX_ALIASES) break;
  }

  return result;
}

export function isValidCoverUrl(raw: string | undefined | null): raw is string {
  if (!raw) return false;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('https://') && !trimmed.startsWith('http://')) {
    return false;
  }
  const lower = trimmed.toLowerCase();
  if (
    lower.endsWith('.svg') ||
    lower.endsWith('.ico') ||
    lower.includes('favicon') ||
    lower.includes('logo')
  ) {
    return false;
  }
  return true;
}

async function fetchMetadataFromAniList(title: string): Promise<SeriesMetadata | null> {
  const query = `
    query ($search: String) {
      Page(page: 1, perPage: 3) {
        media(search: $search, type: MANGA) {
          title {
            romaji
            english
            native
          }
          synonyms
          coverImage {
            extraLarge
            large
          }
        }
      }
    }
  `;

  try {
    const response = await fetch(ANILIST_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ query, variables: { search: title } }),
    });

    if (!response.ok) return null;

    const json = (await response.json()) as {
      data?: {
        Page?: {
          media?: Array<{
            title?: { romaji?: string | null; english?: string | null; native?: string | null };
            synonyms?: Array<string | null> | null;
            coverImage?: { extraLarge?: string | null; large?: string | null };
          }>;
        };
      };
    };

    const items = json.data?.Page?.media ?? [];
    for (const item of items) {
      const candidates = [
        item.title?.english,
        item.title?.romaji,
        item.title?.native,
        ...(item.synonyms ?? []),
      ].filter((t): t is string => Boolean(t));

      if (!candidates.some((c) => titlesMatchRoughly(title, c))) {
        continue;
      }

      const cover = item.coverImage?.extraLarge || item.coverImage?.large;
      return {
        coverUrl: isValidCoverUrl(cover) ? cover : null,
        aliases: dedupeAliases(title, candidates),
      };
    }
  } catch (error) {
    console.warn('ReadSync AniList metadata lookup failed:', error);
  }

  return null;
}

async function fetchMetadataFromMangaDex(title: string): Promise<SeriesMetadata | null> {
  try {
    const url = new URL(MANGADEX_ENDPOINT);
    url.searchParams.set('title', title);
    url.searchParams.set('limit', '3');
    url.searchParams.append('includes[]', 'cover_art');

    const response = await fetch(url.toString(), {
      headers: { Accept: 'application/json' },
    });

    if (!response.ok) return null;

    const json = (await response.json()) as {
      data?: Array<{
        id: string;
        attributes?: {
          title?: Record<string, string>;
          altTitles?: Array<Record<string, string>>;
        };
        relationships?: Array<{
          type?: string;
          attributes?: { fileName?: string };
        }>;
      }>;
    };

    for (const manga of json.data ?? []) {
      const titleValues: string[] = [];
      if (manga.attributes?.title) {
        titleValues.push(...Object.values(manga.attributes.title));
      }
      for (const alt of manga.attributes?.altTitles ?? []) {
        titleValues.push(...Object.values(alt));
      }

      if (!titleValues.some((t) => titlesMatchRoughly(title, t))) {
        continue;
      }

      const coverRel = manga.relationships?.find((r) => r.type === 'cover_art');
      const fileName = coverRel?.attributes?.fileName;
      const coverUrl = fileName
        ? `https://uploads.mangadex.org/covers/${manga.id}/${fileName}.512.jpg`
        : null;

      return {
        coverUrl,
        aliases: dedupeAliases(title, titleValues),
      };
    }
  } catch (error) {
    console.warn('ReadSync MangaDex metadata lookup failed:', error);
  }

  return null;
}

/**
 * Fetches both high-res cover thumbnail and alternate title aliases
 * from public APIs (AniList first, then MangaDex).
 */
export async function fetchSeriesMetadata(
  rawTitle: string,
  _type?: SeriesType,
): Promise<SeriesMetadata> {
  const cleaned = cleanTitleForSearch(rawTitle);
  if (!cleaned) return { coverUrl: null, aliases: [] };

  const anilist = await fetchMetadataFromAniList(cleaned);
  const mangadex =
    !anilist?.coverUrl || (anilist?.aliases.length ?? 0) === 0
      ? await fetchMetadataFromMangaDex(cleaned)
      : null;

  const coverUrl = anilist?.coverUrl ?? mangadex?.coverUrl ?? null;
  const aliases = dedupeAliases(rawTitle, [
    ...(anilist?.aliases ?? []),
    ...(mangadex?.aliases ?? []),
  ]);

  return { coverUrl, aliases };
}

export async function fetchCoverFromPublicApis(
  rawTitle: string,
  type?: SeriesType,
): Promise<string | null> {
  const meta = await fetchSeriesMetadata(rawTitle, type);
  return meta.coverUrl;
}
