export type SeriesType =
  | 'Novel'
  | 'Manga'
  | 'Manhwa'
  | 'Manhua'
  | 'Webtoon';

export type ReadingStatus =
  | 'Reading'
  | 'Plan to read'
  | 'Completed';

export type SourceEntry = {
  seriesUrl: string;
  chapterUrl: string;
  host: string;
  lastSeenChapter: number;
  lastCheckedAt?: string;
  status?: 'ok' | 'unreachable';
};

export type Series = {
  id: number;
  title: string;
  type: SeriesType;
  chapter: number;
  status: ReadingStatus;
  url: string;
  coverUrl?: string;
  seriesUrl?: string;
  seriesUrls?: string[];
  ignoredUrls?: string[];
  updatedAt?: string;

  // Wave 1 (#1 Scroll position & smart completion)
  scrollPercent?: number;
  scrollUrl?: string;

  // Wave 1 (#2 Title aliases & cross-format pairing)
  aliases?: string[];
  linkedSeriesId?: number;
  linkedOffsetNote?: string;

  // Wave 1 (#4 Multi-source best chapter & mirror health)
  sources?: SourceEntry[];

  // Wave 2 (#5 Catch-up & release tracking)
  latestReleasedChapter?: number;
  lastReleaseCheckAt?: string;

  // Wave 3 (#7 Personal notes)
  notes?: string;
};

export type HistoryAction =
  | 'added'
  | 'progress'
  | 'replaced'
  | 'deleted';

export type HistoryEntry = {
  id: string;
  seriesId: number;
  seriesTitle: string;
  action: HistoryAction;
  previousChapter: number | null;
  newChapter: number | null;
  timestamp: string;
};

const DB_NAME = 'ReadSyncDB';
const DB_VERSION = 2;
const SERIES_STORE = 'series';
const HISTORY_STORE = 'history';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains(SERIES_STORE)) {
        db.createObjectStore(SERIES_STORE, { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains(HISTORY_STORE)) {
        db.createObjectStore(HISTORY_STORE, { keyPath: 'id' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function createHistoryEntry(
  data: Omit<HistoryEntry, 'id' | 'timestamp'>,
): HistoryEntry {
  return {
    ...data,
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
  };
}

export async function getAllSeries(): Promise<Series[]> {
  const db = await openDatabase();

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(SERIES_STORE, 'readonly');
    const request = transaction.objectStore(SERIES_STORE).getAll();

    request.onsuccess = () => resolve(request.result as Series[]);
    request.onerror = () => reject(request.error);

    transaction.oncomplete = () => db.close();
    transaction.onerror = () => db.close();
  });
}

export async function saveSeries(series: Series): Promise<void> {
  const db = await openDatabase();

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(SERIES_STORE, 'readwrite');

    transaction.objectStore(SERIES_STORE).put(series);

    transaction.oncomplete = () => {
      db.close();
      resolve();
    };

    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };

    transaction.onabort = () => {
      db.close();
      reject(transaction.error);
    };
  });
}

export async function saveAllSeries(seriesList: Series[]): Promise<void> {
  if (seriesList.length === 0) return;
  const db = await openDatabase();

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(SERIES_STORE, 'readwrite');
    const store = transaction.objectStore(SERIES_STORE);

    for (const item of seriesList) {
      store.put(item);
    }

    transaction.oncomplete = () => {
      db.close();
      resolve();
    };

    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };

    transaction.onabort = () => {
      db.close();
      reject(transaction.error);
    };
  });
}

export async function replaceAllData(
  seriesList: Series[],
  historyList?: HistoryEntry[],
): Promise<void> {
  const db = await openDatabase();

  return new Promise((resolve, reject) => {
    const stores = historyList ? [SERIES_STORE, HISTORY_STORE] : [SERIES_STORE];
    const transaction = db.transaction(stores, 'readwrite');

    const seriesStore = transaction.objectStore(SERIES_STORE);
    seriesStore.clear();
    for (const item of seriesList) {
      seriesStore.put(item);
    }

    if (historyList) {
      const historyStore = transaction.objectStore(HISTORY_STORE);
      historyStore.clear();
      for (const entry of historyList) {
        historyStore.put(entry);
      }
    }

    transaction.oncomplete = () => {
      db.close();
      resolve();
    };

    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };

    transaction.onabort = () => {
      db.close();
      reject(transaction.error);
    };
  });
}

export async function deleteSeries(id: number): Promise<void> {
  const db = await openDatabase();

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(SERIES_STORE, 'readwrite');

    transaction.objectStore(SERIES_STORE).delete(id);

    transaction.oncomplete = () => {
      db.close();
      resolve();
    };

    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };

    transaction.onabort = () => {
      db.close();
      reject(transaction.error);
    };
  });
}

export async function addHistory(
  data: Omit<HistoryEntry, 'id' | 'timestamp'>,
): Promise<void> {
  const db = await openDatabase();
  const entry = createHistoryEntry(data);

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(HISTORY_STORE, 'readwrite');

    transaction.objectStore(HISTORY_STORE).add(entry);

    transaction.oncomplete = () => {
      db.close();
      resolve();
    };

    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };

    transaction.onabort = () => {
      db.close();
      reject(transaction.error);
    };
  });
}

export async function getAllHistory(): Promise<HistoryEntry[]> {
  const db = await openDatabase();

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(HISTORY_STORE, 'readonly');
    const request = transaction.objectStore(HISTORY_STORE).getAll();

    request.onsuccess = () => {
      const entries = request.result as HistoryEntry[];

      entries.sort(
        (a, b) =>
          new Date(b.timestamp).getTime() -
          new Date(a.timestamp).getTime(),
      );

      resolve(entries);
    };

    request.onerror = () => reject(request.error);

    transaction.oncomplete = () => db.close();
    transaction.onerror = () => db.close();
  });
}

export async function saveSeriesWithHistory(
  series: Series,
  historyData: Omit<HistoryEntry, 'id' | 'timestamp'>,
): Promise<void> {
  const db = await openDatabase();
  const entry = createHistoryEntry(historyData);

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(
      [SERIES_STORE, HISTORY_STORE],
      'readwrite',
    );

    transaction.objectStore(SERIES_STORE).put(series);
    transaction.objectStore(HISTORY_STORE).add(entry);

    transaction.oncomplete = () => {
      db.close();
      resolve();
    };

    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };

    transaction.onabort = () => {
      db.close();
      reject(transaction.error);
    };
  });
}

export async function deleteSeriesWithHistory(
  id: number,
  historyData: Omit<HistoryEntry, 'id' | 'timestamp'>,
): Promise<void> {
  const db = await openDatabase();
  const entry = createHistoryEntry(historyData);

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(
      [SERIES_STORE, HISTORY_STORE],
      'readwrite',
    );

    transaction.objectStore(SERIES_STORE).delete(id);
    transaction.objectStore(HISTORY_STORE).add(entry);

    transaction.oncomplete = () => {
      db.close();
      resolve();
    };

    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };

    transaction.onabort = () => {
      db.close();
      reject(transaction.error);
    };
  });
}
