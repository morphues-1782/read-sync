import type { SeriesType } from './storage';
import { isValidCoverUrl } from './covers';

export type SiteCategory = 'comic' | 'novel';

export type AdapterDetection = {
  title: string;
  chapter: number;
  chapterTitle: string;
  suggestedType?: SeriesType;
  seriesUrl?: string;
  coverUrl?: string;
};

export type SiteAdapter = {
  id: string;
  name: string;
  category: SiteCategory;
  hosts: string[];
  domainsLabel: string;
  accessNote?: string;
  defaultType: SeriesType;
  coverSelectors?: string[];
  extractSeriesUrl: (parsed: URL) => string | null;
  detect: (doc: Document, parsed: URL) => AdapterDetection | null;
};

/* ---------------- Shared parsing helpers ---------------- */

function parseChapterNumber(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const num = Number.parseFloat(raw);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

function cleanText(raw: string | undefined | null): string {
  return (raw ?? '').replace(/\s+/g, ' ').trim();
}

function extractChapterFromText(text: string): { chapter: number; chapterTitle: string } | null {
  const match = text.match(/(?:chapter|ch\.?|episode|ep\.?)\s*(\d+(?:\.\d+)?)\s*[:\-–—]?\s*(.*)/i);
  const chapter = parseChapterNumber(match?.[1]);
  if (chapter === null) return null;
  return {
    chapter,
    chapterTitle: cleanText(match?.[2]),
  };
}

function extractSlugTitle(slug: string | undefined | null): string {
  if (!slug) return '';
  return cleanText(
    decodeURIComponent(slug)
      .replace(/^\d+[-_]/, '')
      .replace(/[-_]\d+$/, '')
      .replace(/[-_]+/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase()),
  );
}

function stripSiteSuffix(title: string, sitePatterns: RegExp[]): string {
  let result = cleanText(title);
  for (const pattern of sitePatterns) {
    result = result.replace(pattern, '');
  }
  return cleanText(result) || 'Unknown title';
}

function firstText(doc: Document, selectors: string[]): string {
  for (const selector of selectors) {
    const text = cleanText(doc.querySelector(selector)?.textContent);
    if (text) return text;
  }
  return '';
}

function firstLinkHref(doc: Document, selectors: string[], baseUrl: string): string | null {
  for (const selector of selectors) {
    const href = doc.querySelector<HTMLAnchorElement>(selector)?.getAttribute('href');
    if (href) {
      try {
        return new URL(href, baseUrl).href;
      } catch {
        // Ignore malformed link
      }
    }
  }
  return null;
}

export function extractCoverFromDocument(
  doc: Document,
  pageUrl: string,
  extraSelectors: string[] = [],
): string | undefined {
  const candidates: string[] = [];

  for (const selector of [
    'meta[property="og:image:secure_url"]',
    'meta[property="og:image"]',
    'meta[name="twitter:image"]',
  ]) {
    const content = doc.querySelector(selector)?.getAttribute('content');
    if (content) candidates.push(content);
  }

  for (const selector of extraSelectors) {
    const img = doc.querySelector<HTMLImageElement>(selector);
    if (img?.src) candidates.push(img.src);
  }

  for (const raw of candidates) {
    try {
      const absolute = new URL(raw, pageUrl).href;
      if (isValidCoverUrl(absolute)) return absolute;
    } catch {
      // Ignore malformed URL
    }
  }

  return undefined;
}

/* ---------------- Site Adapters (17 platforms) ---------------- */

export const SITE_ADAPTERS: SiteAdapter[] = [
  // 1. Asura Scans (comics + novels + mirror domain)
  {
    id: 'asura',
    name: 'Asura Scans',
    category: 'comic',
    hosts: ['asurascans.com', 'asuracomic.net'],
    domainsLabel: 'asurascans.com · asuracomic.net',
    defaultType: 'Manhwa',
    coverSelectors: [
      'img[src*="storage.asurascans.com"][src*="cover"]',
      'img[alt*="poster" i]',
      'img[alt*="cover" i]',
    ],
    extractSeriesUrl(parsed) {
      const match = parsed.pathname.match(/^\/(comics|series|novels)\/([^/]+)/i);
      return match?.[1] && match[2] ? `${parsed.origin}/${match[1]}/${match[2]}` : null;
    },
    detect(doc, parsed) {
      const match = parsed.pathname.match(/\/chapter\/(\d+(?:\.\d+)?)/i);
      const chapter = parseChapterNumber(match?.[1]);
      if (chapter === null) return null;

      const isNovel = parsed.pathname.toLowerCase().includes('/novels/');
      const title = stripSiteSuffix(doc.title, [
        /\s+Chapter\s+\d+(?:\.\d+)?.*$/i,
        /\s*[-–|]\s*Read Online.*$/i,
        /\s*[-–|]\s*Asura\s*(?:Scans|Comic).*$/i,
      ]);

      return {
        title,
        chapter,
        chapterTitle: `Chapter ${chapter}`,
        suggestedType: isNovel ? 'Novel' : 'Manhwa',
      };
    },
  },

  // 2. MangaDex
  {
    id: 'mangadex',
    name: 'MangaDex',
    category: 'comic',
    hosts: ['mangadex.org'],
    domainsLabel: 'mangadex.org',
    accessNote: 'API-backed',
    defaultType: 'Manga',
    coverSelectors: ['img[src*="uploads.mangadex.org/covers"]'],
    extractSeriesUrl(parsed) {
      const match = parsed.pathname.match(/^\/title\/([0-9a-f-]+)/i);
      return match?.[1] ? `${parsed.origin}/title/${match[1]}` : null;
    },
    detect(doc, parsed) {
      if (!parsed.pathname.startsWith('/chapter/')) return null;

      const seriesHref = firstLinkHref(doc, ['a[href*="/title/"]'], parsed.href);
      const seriesUrl = seriesHref
        ? this.extractSeriesUrl(new URL(seriesHref)) ?? undefined
        : undefined;

      // Handles:
      //   "1 | Chapter 42 - Series Title - MangaDex"
      //   "Vol. 1 Ch. 42 - Series Title - MangaDex"
      //   "Ch. 42 (en) - Series Title - MangaDex"
      const docTitleClean = cleanText(doc.title).replace(/^\d+\s*\|\s*/, '');
      const titleMatch = docTitleClean.match(
        /^(?:Vol\.?\s*\d+(?:\.\d+)?\s*)?(?:Chapter|Ch\.?)\s*(\d+(?:\.\d+)?)(?:\s*\([^)]*\))?\s*[-–:|]\s*(.+?)\s*[-–|]\s*MangaDex/i,
      );

      const heading = firstText(doc, [
        'a.reader--meta.chapter',
        '.reader--meta.chapter',
        'h1',
        'h2',
      ]);
      const chFromTitle = parseChapterNumber(titleMatch?.[1]);
      const chFromHeading = extractChapterFromText(heading);
      const chFromFallback = extractChapterFromText(docTitleClean);
      const chapter = chFromTitle ?? chFromHeading?.chapter ?? chFromFallback?.chapter ?? null;
      if (chapter === null) return null;

      const linkTitle = firstText(doc, [
        'a.reader--meta.manga',
        '.reader--meta.manga',
        'a.text-primary[href*="/title/"]',
        'a[href*="/title/"]',
      ]);
      const rawTitle = linkTitle || titleMatch?.[2] || '';
      const title = stripSiteSuffix(rawTitle, [
        /^\d+\s*\|\s*/,
        /^(?:Vol\.?\s*\d+\s*)?(?:Chapter|Ch\.?)\s*\d+(?:\.\d+)?\s*[-–:|]?\s*/i,
        /\s*[-–|]\s*MangaDex.*$/i,
      ]);

      return {
        title,
        chapter,
        chapterTitle: chFromHeading?.chapterTitle ?? '',
        seriesUrl,
      };
    },
  },

  // 3. WEBTOON
  {
    id: 'webtoons',
    name: 'WEBTOON',
    category: 'comic',
    hosts: ['webtoons.com'],
    domainsLabel: 'webtoons.com',
    accessNote: 'Login for locked eps',
    defaultType: 'Webtoon',
    coverSelectors: ['img[src*="webtoon-phinf.pstatic.net"]'],
    extractSeriesUrl(parsed) {
      const titleNo = parsed.searchParams.get('title_no');
      const match = parsed.pathname.match(/^(\/[a-z-]+\/[^/]+\/[^/]+)/i);
      if (match?.[1] && titleNo) {
        return `${parsed.origin}${match[1]}/list?title_no=${titleNo}`;
      }
      return match?.[1] ? `${parsed.origin}${match[1]}` : null;
    },
    detect(doc, parsed) {
      if (!parsed.pathname.includes('/viewer')) return null;

      const epParam = parseChapterNumber(parsed.searchParams.get('episode_no'));
      const epHeading = extractChapterFromText(firstText(doc, ['h1.subj_episode', '.subj_info h1']));
      const chapter = epParam ?? epHeading?.chapter ?? null;
      if (chapter === null) return null;

      const rawTitle =
        firstText(doc, ['.subj_info a.subj', 'a.subj']) ||
        doc.title.replace(/^.+?\s*-\s*/, '');

      const title = stripSiteSuffix(rawTitle, [
        /\s*\|\s*WEBTOON.*$/i,
        /\s*[-–]\s*Ep(?:isode)?\.?\s*\d+.*$/i,
      ]);

      return {
        title,
        chapter,
        chapterTitle: epHeading?.chapterTitle ?? `Episode ${chapter}`,
      };
    },
  },

  // 4. Tapas
  {
    id: 'tapas',
    name: 'Tapas',
    category: 'comic',
    hosts: ['tapas.io'],
    domainsLabel: 'tapas.io',
    accessNote: 'Login for locked eps',
    defaultType: 'Webtoon',
    extractSeriesUrl(parsed) {
      const match = parsed.pathname.match(/^\/series\/([^/]+)/i);
      return match?.[1] ? `${parsed.origin}/series/${match[1]}` : null;
    },
    detect(doc, parsed) {
      if (!parsed.pathname.startsWith('/episode/')) return null;

      const seriesHref = firstLinkHref(doc, ['a[href*="/series/"]'], parsed.href);
      const seriesUrl = seriesHref
        ? this.extractSeriesUrl(new URL(seriesHref)) ?? undefined
        : undefined;

      const heading = firstText(doc, ['.viewer-header__title', 'h1', 'h2']);
      const fromHeading = extractChapterFromText(heading);
      const fromTitle = extractChapterFromText(doc.title);
      const chapter = fromHeading?.chapter ?? fromTitle?.chapter ?? null;
      if (chapter === null) return null;

      const rawTitle =
        firstText(doc, ['a.series-title', '.viewer-header__series-title', 'a[href*="/series/"]']) ||
        doc.title;

      const title = stripSiteSuffix(rawTitle, [
        /\s*\|\s*Tapas.*$/i,
        /\s*[-–]\s*(?:Episode|Ep\.?|Chapter|Ch\.?)\s*\d+.*$/i,
      ]);

      return {
        title,
        chapter,
        chapterTitle: fromHeading?.chapterTitle ?? '',
        seriesUrl,
      };
    },
  },

  // 5. MangaPlus (Shueisha)
  {
    id: 'mangaplus',
    name: 'MangaPlus',
    category: 'comic',
    hosts: ['mangaplus.shueisha.co.jp'],
    domainsLabel: 'mangaplus.shueisha.co.jp',
    defaultType: 'Manga',
    extractSeriesUrl(parsed) {
      const match = parsed.pathname.match(/^\/titles\/(\d+)/i);
      return match?.[1] ? `${parsed.origin}/titles/${match[1]}` : null;
    },
    detect(doc, parsed) {
      if (!parsed.pathname.startsWith('/viewer/')) return null;

      const seriesHref = firstLinkHref(doc, ['a[href*="/titles/"]'], parsed.href);
      const seriesUrl = seriesHref
        ? this.extractSeriesUrl(new URL(seriesHref)) ?? undefined
        : undefined;

      const heading = firstText(doc, ['h1', '[class*="chapterName"]', '[class*="title"]']);
      const fromTitle = doc.title.match(/#(\d+(?:\.\d+)?)\s*[-–:]?\s*(.+?)\s*\|\s*MANGA Plus/i);
      const chFromHash = parseChapterNumber(fromTitle?.[1]);
      const chFromHeading = extractChapterFromText(heading);
      const chapter = chFromHash ?? chFromHeading?.chapter ?? null;
      if (chapter === null) return null;

      const title = stripSiteSuffix(fromTitle?.[2] || doc.title, [
        /\s*#\d+.*$/i,
        /\s*\|\s*MANGA Plus.*$/i,
      ]);

      return {
        title,
        chapter,
        chapterTitle: chFromHeading?.chapterTitle ?? '',
        seriesUrl,
      };
    },
  },

  // 6. Bato.to
  {
    id: 'bato',
    name: 'Bato.to',
    category: 'comic',
    hosts: ['bato.to', 'dto.to', 'mto.to'],
    domainsLabel: 'bato.to · dto.to · mto.to',
    defaultType: 'Manhwa',
    extractSeriesUrl(parsed) {
      const match = parsed.pathname.match(/^\/title\/([^/]+)/i);
      return match?.[1] ? `${parsed.origin}/title/${match[1]}` : null;
    },
    detect(doc, parsed) {
      if (!/^\/(chapter|title\/[^/]+\/\d+)/i.test(parsed.pathname)) return null;

      const seriesHref = firstLinkHref(doc, ['a[href^="/title/"]'], parsed.href);
      const seriesUrl = seriesHref
        ? this.extractSeriesUrl(new URL(seriesHref)) ?? undefined
        : undefined;

      const chMatch =
        extractChapterFromText(doc.title) ??
        extractChapterFromText(firstText(doc, ['h3', 'h2', 'h1']));
      if (!chMatch) return null;

      const title = stripSiteSuffix(
        firstText(doc, ['h3 a[href^="/title/"]', 'a[href^="/title/"]']) || doc.title,
        [
          /\s*[-–]\s*(?:Chapter|Ch\.?)\s*\d+.*$/i,
          /\s*[-–|]\s*Bato\.?to.*$/i,
        ],
      );

      return {
        title,
        chapter: chMatch.chapter,
        chapterTitle: chMatch.chapterTitle,
        seriesUrl,
      };
    },
  },

  // 7. ComicK
  {
    id: 'comick',
    name: 'ComicK',
    category: 'comic',
    hosts: ['comick.io'],
    domainsLabel: 'comick.io',
    defaultType: 'Manga',
    extractSeriesUrl(parsed) {
      const match = parsed.pathname.match(/^\/comic\/([^/]+)/i);
      return match?.[1] ? `${parsed.origin}/comic/${match[1]}` : null;
    },
    detect(doc, parsed) {
      const match = parsed.pathname.match(/^\/comic\/([^/]+)\/[^/]*?(?:chap|chapter)-(\d+(?:\.\d+)?)/i);
      const chapter =
        parseChapterNumber(match?.[2]) ??
        extractChapterFromText(doc.title)?.chapter ??
        null;
      if (chapter === null || !parsed.pathname.startsWith('/comic/')) return null;

      const title = stripSiteSuffix(
        doc.title || extractSlugTitle(match?.[1]),
        [
          /\s*[-–]?\s*(?:Chapter|Ch\.?)\s*\d+(?:\.\d+)?.*$/i,
          /\s*\|\s*ComicK.*$/i,
        ],
      );

      return {
        title,
        chapter,
        chapterTitle: `Chapter ${chapter}`,
      };
    },
  },

  // 8. Flame Comics (URLs often use random chapter hashes, not chapter numbers)
  {
    id: 'flamecomics',
    name: 'Flame Comics',
    category: 'comic',
    hosts: ['flamecomics.xyz', 'flamecomics.me', 'flamecomics.com'],
    domainsLabel: 'flamecomics.xyz · flamecomics.me',
    defaultType: 'Manhwa',
    extractSeriesUrl(parsed) {
      const match = parsed.pathname.match(/^\/series\/([^/]+)/i);
      return match?.[1] ? `${parsed.origin}/series/${match[1]}` : null;
    },
    detect(doc, parsed) {
      if (!/^\/series\/[^/]+\/[^/]+/i.test(parsed.pathname)) return null;

      let nextDataChapter: number | null = null;
      let nextDataTitle = '';
      try {
        const nextEl = doc.getElementById('__NEXT_DATA__');
        if (nextEl?.textContent) {
          const data = JSON.parse(nextEl.textContent) as {
            props?: {
              pageProps?: {
                chapter?: { chapter?: string | number; title?: string };
                series?: { title?: string };
              };
            };
          };
          const chRaw = data.props?.pageProps?.chapter?.chapter;
          nextDataChapter = chRaw !== undefined ? parseChapterNumber(String(chRaw)) : null;
          nextDataTitle = cleanText(data.props?.pageProps?.series?.title);
        }
      } catch {
        // Ignore invalid JSON.
      }

      // Check title, headings, active select option, and chapter indicator elements
      const docTitleClean = cleanText(doc.title);
      const selectedOption = cleanText(
        doc.querySelector<HTMLOptionElement>('select option:checked')?.textContent,
      );
      const chInfo =
        extractChapterFromText(docTitleClean) ??
        extractChapterFromText(firstText(doc, ['h1', 'h2', '[class*="chapter"]', 'button[aria-haspopup]'])) ??
        extractChapterFromText(selectedOption);

      const chapter = nextDataChapter ?? chInfo?.chapter ?? null;
      if (chapter === null) return null;

      const rawTitle =
        nextDataTitle ||
        firstText(doc, ['a[href^="/series/"] h1', 'a[href^="/series/"]', 'h1']) ||
        docTitleClean;

      const title = stripSiteSuffix(rawTitle, [
        /^Flame\s*Comics\s*[-–|]\s*/i,
        /\s*[-–|]?\s*(?:Chapter|Ch\.?)\s*\d+(?:\.\d+)?.*$/i,
        /\s*[-–|]\s*Flame\s*Comics.*$/i,
      ]);

      return {
        title,
        chapter,
        chapterTitle: chInfo?.chapterTitle ?? '',
      };
    },
  },

  // 9. Reaper Scans
  {
    id: 'reaperscans',
    name: 'Reaper Scans',
    category: 'comic',
    hosts: ['reaperscans.com'],
    domainsLabel: 'reaperscans.com',
    defaultType: 'Manhwa',
    extractSeriesUrl(parsed) {
      const match = parsed.pathname.match(/^\/series\/([^/]+)/i);
      return match?.[1] ? `${parsed.origin}/series/${match[1]}` : null;
    },
    detect(doc, parsed) {
      const match = parsed.pathname.match(/\/chapter-(\d+(?:\.\d+)?)/i);
      const chapter =
        parseChapterNumber(match?.[1]) ??
        extractChapterFromText(doc.title)?.chapter ??
        null;
      if (chapter === null || !parsed.pathname.startsWith('/series/')) return null;

      const title = stripSiteSuffix(doc.title, [
        /\s*[-–]?\s*Chapter\s+\d+(?:\.\d+)?.*$/i,
        /\s*[-–|]\s*Reaper\s*Scans.*$/i,
      ]);

      return {
        title,
        chapter,
        chapterTitle: `Chapter ${chapter}`,
      };
    },
  },

  // 10. Manganato / Mangakakalot
  {
    id: 'manganato',
    name: 'Manganato',
    category: 'comic',
    hosts: ['chapmanganato.to', 'manganato.com', 'mangakakalot.com'],
    domainsLabel: 'manganato.com · mangakakalot.com',
    defaultType: 'Manga',
    extractSeriesUrl(parsed) {
      const match = parsed.pathname.match(/^(\/(?:manga-[^/]+|chapter\/[^/]+))/i);
      return match?.[1] ? `${parsed.origin}${match[1]}` : null;
    },
    detect(doc, parsed) {
      const match = parsed.pathname.match(/chapter[-_](\d+(?:\.\d+)?)/i);
      const chapter = parseChapterNumber(match?.[1]);
      if (chapter === null) return null;

      const title = stripSiteSuffix(doc.title, [
        /\s+Chapter\s+\d+(?:\.\d+)?.*$/i,
        /\s*[-–|]\s*(?:Manganato|Mangakakalot).*$/i,
      ]);

      return {
        title,
        chapter,
        chapterTitle: `Chapter ${chapter}`,
      };
    },
  },

  // 11. Webnovel
  {
    id: 'webnovel',
    name: 'Webnovel',
    category: 'novel',
    hosts: ['webnovel.com'],
    domainsLabel: 'webnovel.com',
    accessNote: 'Login for locked ch.',
    defaultType: 'Novel',
    coverSelectors: ['.j_book_cover img', 'img.g_thumb', 'img[src*="bookcover.yuewen.com"]'],
    extractSeriesUrl(parsed) {
      const match = parsed.pathname.match(/^\/book\/([^/]+)/i);
      return match?.[1] ? `${parsed.origin}/book/${match[1]}` : null;
    },
    detect(doc) {
      const heading = firstText(doc, ['h1']);
      const chapterInfo = extractChapterFromText(heading);
      if (!chapterInfo) return null;

      const titleMatch = doc.title.match(/^(.*?)\s+Chapter\s+\d+/i);
      const title = cleanText(titleMatch?.[1]) || 'Unknown title';

      return {
        title,
        chapter: chapterInfo.chapter,
        chapterTitle: chapterInfo.chapterTitle,
      };
    },
  },

  // 12. Royal Road
  {
    id: 'royalroad',
    name: 'Royal Road',
    category: 'novel',
    hosts: ['royalroad.com'],
    domainsLabel: 'royalroad.com',
    defaultType: 'Novel',
    coverSelectors: ['img.thumbnail', 'img[src*="royalroadcdn.com/public/covers"]'],
    extractSeriesUrl(parsed) {
      const match = parsed.pathname.match(/^\/fiction\/(\d+(?:\/[^/]+)?)/i);
      return match?.[1] ? `${parsed.origin}/fiction/${match[1]}` : null;
    },
    detect(doc, parsed) {
      if (!parsed.pathname.includes('/chapter/')) return null;

      const heading = firstText(doc, ['h1.font-white', 'h1']);
      const chInfo =
        extractChapterFromText(heading) ??
        extractChapterFromText(doc.title);
      if (!chInfo) return null;

      const rawTitle =
        firstText(doc, ['h2.font-white a', 'a[href*="/fiction/"]']) ||
        doc.title.replace(/^.+?\s*-\s*/, '');

      const title = stripSiteSuffix(rawTitle, [
        /\s*\|\s*Royal Road.*$/i,
        /\s*[-–]\s*Chapter\s+\d+.*$/i,
      ]);

      return {
        title,
        chapter: chInfo.chapter,
        chapterTitle: chInfo.chapterTitle,
      };
    },
  },

  // 13. Wuxiaworld
  {
    id: 'wuxiaworld',
    name: 'Wuxiaworld',
    category: 'novel',
    hosts: ['wuxiaworld.com'],
    domainsLabel: 'wuxiaworld.com',
    defaultType: 'Novel',
    extractSeriesUrl(parsed) {
      const match = parsed.pathname.match(/^\/novel\/([^/]+)/i);
      return match?.[1] ? `${parsed.origin}/novel/${match[1]}` : null;
    },
    detect(doc, parsed) {
      if (!parsed.pathname.startsWith('/novel/')) return null;
      const slugMatch = parsed.pathname.match(/chapter-(\d+(?:\.\d+)?)/i);
      const heading = firstText(doc, ['h4', 'h1']);
      const fromHeading = extractChapterFromText(heading);
      const chapter = parseChapterNumber(slugMatch?.[1]) ?? fromHeading?.chapter ?? null;
      if (chapter === null) return null;

      const novelSlug = parsed.pathname.split('/')[2];
      const title = stripSiteSuffix(
        firstText(doc, ['a[href^="/novel/"] h4', 'a[href^="/novel/"]']) ||
          extractSlugTitle(novelSlug),
        [/\s*[-–|]\s*Wuxiaworld.*$/i, /\s+Chapter\s+\d+.*$/i],
      );

      return {
        title,
        chapter,
        chapterTitle: fromHeading?.chapterTitle ?? '',
      };
    },
  },

  // 14. Scribble Hub
  {
    id: 'scribblehub',
    name: 'Scribble Hub',
    category: 'novel',
    hosts: ['scribblehub.com'],
    domainsLabel: 'scribblehub.com',
    defaultType: 'Novel',
    coverSelectors: ['img[src*="cdn.scribblehub.com/images"]'],
    extractSeriesUrl(parsed) {
      const match = parsed.pathname.match(/^\/read\/([^/]+)/i);
      return match?.[1] ? `${parsed.origin}/series/${match[1]}` : null;
    },
    detect(doc, parsed) {
      if (!parsed.pathname.startsWith('/read/')) return null;

      const heading = firstText(doc, ['.chapter-title', 'h1']);
      const chInfo =
        extractChapterFromText(heading) ??
        extractChapterFromText(doc.title);
      if (!chInfo) return null;

      const title = stripSiteSuffix(
        firstText(doc, ['.chp_byauthor a', 'a[href*="/series/"]']) || doc.title,
        [/\s*\|\s*Scribble Hub.*$/i, /\s*[-–]\s*Chapter\s+\d+.*$/i],
      );

      return {
        title,
        chapter: chInfo.chapter,
        chapterTitle: chInfo.chapterTitle,
      };
    },
  },

  // 15. NovelBin
  {
    id: 'novelbin',
    name: 'NovelBin',
    category: 'novel',
    hosts: ['novelbin.com', 'novelbin.me'],
    domainsLabel: 'novelbin.com · novelbin.me',
    defaultType: 'Novel',
    extractSeriesUrl(parsed) {
      const match = parsed.pathname.match(/^\/b\/([^/]+)/i);
      return match?.[1] ? `${parsed.origin}/b/${match[1]}` : null;
    },
    detect(doc, parsed) {
      if (!parsed.pathname.startsWith('/b/')) return null;
      const slugMatch = parsed.pathname.match(/chapter-(\d+(?:\.\d+)?)/i);
      const fromHeading = extractChapterFromText(firstText(doc, ['.chr-title', 'h2', 'h1']));
      const chapter = parseChapterNumber(slugMatch?.[1]) ?? fromHeading?.chapter ?? null;
      if (chapter === null) return null;

      const title = stripSiteSuffix(
        firstText(doc, ['a.novel-title', '.novel-title']) ||
          extractSlugTitle(parsed.pathname.split('/')[2]),
        [/\s*[-–|]\s*NovelBin.*$/i, /\s+Chapter\s+\d+.*$/i],
      );

      return {
        title,
        chapter,
        chapterTitle: fromHeading?.chapterTitle ?? '',
      };
    },
  },

  // 16. FreeWebNovel
  {
    id: 'freewebnovel',
    name: 'FreeWebNovel',
    category: 'novel',
    hosts: ['freewebnovel.com'],
    domainsLabel: 'freewebnovel.com',
    defaultType: 'Novel',
    extractSeriesUrl(parsed) {
      const match = parsed.pathname.match(/^\/novel\/([^/]+)/i);
      return match?.[1] ? `${parsed.origin}/novel/${match[1]}` : null;
    },
    detect(doc, parsed) {
      const match = parsed.pathname.match(/chapter-(\d+(?:\.\d+)?)/i);
      const chapter = parseChapterNumber(match?.[1]);
      if (chapter === null) return null;

      const fromHeading = extractChapterFromText(firstText(doc, ['span.chapter', 'h1']));
      const slugPart = parsed.pathname.startsWith('/novel/')
        ? parsed.pathname.split('/')[2]
        : parsed.pathname.split('/')[1];

      const title = stripSiteSuffix(
        firstText(doc, ['h1.tit a', '.tit a']) || extractSlugTitle(slugPart),
        [/\s*[-–|]\s*FreeWebNovel.*$/i, /\s+Chapter\s+\d+.*$/i],
      );

      return {
        title,
        chapter,
        chapterTitle: fromHeading?.chapterTitle ?? '',
      };
    },
  },

  // 17. LightNovelWorld / NovelPub
  {
    id: 'lightnovelworld',
    name: 'LightNovelWorld',
    category: 'novel',
    hosts: ['lightnovelworld.co', 'novelpub.com'],
    domainsLabel: 'lightnovelworld.co · novelpub.com',
    defaultType: 'Novel',
    extractSeriesUrl(parsed) {
      const match = parsed.pathname.match(/^\/novel\/([^/]+)/i);
      return match?.[1] ? `${parsed.origin}/novel/${match[1]}` : null;
    },
    detect(doc, parsed) {
      const match = parsed.pathname.match(/chapter-(\d+(?:\.\d+)?)/i);
      const chapter = parseChapterNumber(match?.[1]);
      if (chapter === null) return null;

      const fromHeading = extractChapterFromText(firstText(doc, ['h2', 'span.chapter-title', 'h1']));
      const title = stripSiteSuffix(
        firstText(doc, ['a.booktitle', 'h1 .booktitle', 'h1']) ||
          extractSlugTitle(parsed.pathname.split('/')[2]),
        [
          /\s*[-–|]\s*(?:Light Novel World|NovelPub).*$/i,
          /\s+Chapter\s+\d+.*$/i,
        ],
      );

      return {
        title,
        chapter,
        chapterTitle: fromHeading?.chapterTitle ?? '',
      };
    },
  },
];

export function findAdapterByHostname(hostname: string): SiteAdapter | null {
  const lower = hostname.toLowerCase();
  return (
    SITE_ADAPTERS.find((adapter) =>
      adapter.hosts.some((host) => lower === host || lower.endsWith(`.${host}`)),
    ) ?? null
  );
}

export function extractSeriesUrlWithAdapters(parsed: URL): string {
  const adapter = findAdapterByHostname(parsed.hostname);
  if (adapter) {
    const canonical = adapter.extractSeriesUrl(parsed);
    if (canonical) return canonical;
  }

  // Generic fallback: strip trailing /chapter/... or /chapter-123 segment
  const stripped = parsed.pathname
    .replace(/\/chapter[s]?\/[^/]+.*$/i, '')
    .replace(/\/chapter[-_]\d+.*$/i, '')
    .replace(/\/+$/, '');

  return `${parsed.origin}${stripped}`;
}
