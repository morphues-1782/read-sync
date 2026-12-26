import { browser } from 'wxt/browser';
import {
  getAllSeries,
  saveSeries,
  saveSeriesWithHistory,
  type Series,
} from '@/utils/storage';
import {
  extractSeriesUrl,
  findSeriesMatch,
  mergeCanonicalUrls,
  normalizeSeriesUrl,
  type ActionResult,
  type CheckReadingResult,
  type DetectedReading,
} from '@/utils/reading';

function notifyLibraryUpdated(tabId?: number) {
  browser.runtime
    .sendMessage({ type: 'READSYNC_LIBRARY_UPDATED' })
    .catch(() => {
      // Popup is likely closed; ignore.
    });

  const notified = new Set<number>();

  if (tabId !== undefined) {
    notified.add(tabId);
    browser.tabs
      .sendMessage(tabId, { type: 'READSYNC_LIBRARY_UPDATED' })
      .catch(() => {
        // Content script not injected on this tab.
      });
  }

  browser.tabs
    .query({ active: true, currentWindow: true })
    .then((tabs) => {
      for (const tab of tabs) {
        if (tab.id !== undefined && !notified.has(tab.id)) {
          browser.tabs
            .sendMessage(tab.id, { type: 'READSYNC_LIBRARY_UPDATED' })
            .catch(() => {
              // Content script not injected on this tab.
            });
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

    await actionApi.setBadgeBackgroundColor({ tabId, color: '#7c5ccf' });
    await actionApi.setBadgeText({ tabId, text });
    setTimeout(() => {
      actionApi.setBadgeText({ tabId, text: '' }).catch(() => {});
    }, 5000);
  } catch {
    // Ignore badge API errors on unsupported environments.
  }
}

async function handleCheckReading(
  detected: DetectedReading,
  tabId?: number,
): Promise<CheckReadingResult> {
  const allSeries = await getAllSeries();
  const matched = findSeriesMatch(allSeries, detected);

  if (matched.kind === 'exact-url') {
    const existing = matched.match;
    const trackedUrls = mergeCanonicalUrls(
      existing.seriesUrls ?? [],
      existing.seriesUrl,
      existing.url,
      detected.seriesUrl || extractSeriesUrl(detected.url),
    );
    const trackedSeriesUrl = existing.seriesUrl || trackedUrls[0] || '';

    // Always auto-update when a newer chapter is detected across any tracked URL.
    if (detected.chapter > existing.chapter) {
      const updated: Series = {
        ...existing,
        chapter: detected.chapter,
        url: detected.url,
        seriesUrl: trackedSeriesUrl,
        seriesUrls: trackedUrls,
        updatedAt: new Date().toISOString(),
      };

      await saveSeriesWithHistory(updated, {
        seriesId: updated.id,
        seriesTitle: updated.title,
        action: 'progress',
        previousChapter: existing.chapter,
        newChapter: updated.chapter,
      });

      notifyLibraryUpdated(tabId);
      void flashTabBadge(tabId, String(updated.chapter));

      return {
        status: 'auto-updated',
        series: updated,
        previousChapter: existing.chapter,
      };
    }

    // Same chapter: refresh URL metadata silently without history spam.
    if (detected.chapter === existing.chapter) {
      const needsUrlsSync =
        existing.url !== detected.url ||
        !existing.seriesUrl ||
        (existing.seriesUrls?.length ?? 0) !== trackedUrls.length;

      if (needsUrlsSync) {
        const updated: Series = {
          ...existing,
          url: detected.url,
          seriesUrl: trackedSeriesUrl,
          seriesUrls: trackedUrls,
          updatedAt: new Date().toISOString(),
        };
        await saveSeries(updated);
        notifyLibraryUpdated(tabId);
        return { status: 'already-synced', series: updated };
      }

      return { status: 'already-synced', series: existing };
    }

    // Older chapter opened: do not downgrade saved progress automatically.
    return { status: 'behind-saved', series: existing };
  }

  if (matched.kind === 'ignored-url') {
    return { status: 'ignored-url', series: matched.match };
  }

  if (matched.kind === 'title-match') {
    return { status: 'needs-replace', match: matched.match };
  }

  return { status: 'needs-add' };
}

async function handleConfirmAdd(
  detected: DetectedReading,
  customTitle?: string,
  tabId?: number,
): Promise<ActionResult> {
  try {
    const now = new Date().toISOString();
    const canonical = detected.seriesUrl || extractSeriesUrl(detected.url);
    const newSeries: Series = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      title: (customTitle?.trim() || detected.title).trim(),
      type: detected.suggestedType,
      chapter: Math.max(0, detected.chapter),
      status: 'Reading',
      url: detected.url,
      seriesUrl: canonical,
      seriesUrls: canonical ? [canonical] : [],
      ignoredUrls: [],
      updatedAt: now,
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
    const nextChapter = Math.max(existing.chapter, Math.max(0, detected.chapter));
    const useDetectedUrl = detected.chapter >= existing.chapter;

    const updated: Series = {
      ...existing,
      chapter: nextChapter,
      url: useDetectedUrl ? detected.url : existing.url,
      seriesUrl: existing.seriesUrl || newCanonical,
      seriesUrls: mergedTracked,
      ignoredUrls: filteredIgnored,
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

    // Move previously tracked URL(s) into ignoredUrls so the user won't keep
    // seeing duplicate prompts when revisiting the website they opted out of.
    const previousUrls = mergeCanonicalUrls(
      existing.seriesUrls ?? [],
      existing.seriesUrl,
      existing.url,
    ).filter((url) => normalizeSeriesUrl(url) !== newKey);

    const nextIgnored = mergeCanonicalUrls(
      existing.ignoredUrls ?? [],
      ...previousUrls,
    ).filter((url) => normalizeSeriesUrl(url) !== newKey);

    const updated: Series = {
      ...existing,
      chapter: Math.max(0, detected.chapter),
      url: detected.url,
      seriesUrl: newCanonical,
      seriesUrls: newCanonical ? [newCanonical] : [],
      ignoredUrls: nextIgnored,
      updatedAt: new Date().toISOString(),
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

    return { ok: true, series: updated };
  } catch (error) {
    console.error('ReadSync failed to replace series:', error);
    return { ok: false, error: 'Could not update the existing entry.' };
  }
}

export default defineBackground(() => {
  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const tabId = sender.tab?.id;

    if (message?.type === 'READSYNC_NOTIFY_UPDATED') {
      notifyLibraryUpdated(tabId);
      sendResponse({ ok: true });
      return false;
    }

    if (message?.type === 'READSYNC_CHECK_READING' && message.reading) {
      handleCheckReading(message.reading as DetectedReading, tabId)
        .then(sendResponse)
        .catch((error) => {
          console.error('ReadSync check error:', error);
          sendResponse(null);
        });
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

    return false;
  });
});
