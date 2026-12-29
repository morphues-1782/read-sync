import { browser } from 'wxt/browser';
import {
  extractSeriesUrl,
  getSeriesHostname,
  normalizeSeriesUrl,
  type ActionResult,
  type CheckReadingResult,
  type DetectedReading,
} from '@/utils/reading';
import {
  extractCoverFromDocument,
  findAdapterByHostname,
} from '@/utils/siteAdapters';
import { isValidCoverUrl } from '@/utils/covers';
import {
  COMPLETION_THRESHOLDS,
  DEFAULT_SETTINGS,
  type ReadSyncSettings,
} from '@/utils/settings';
import type { Series } from '@/utils/storage';

const HOST_ID = 'readsync-prompt-host';
const DISMISSED_KEY = 'readsync_dismissed_series';

const BANNER_CSS = `
  :host {
    all: initial;
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  }

  *, *::before, *::after {
    box-sizing: border-box;
  }

  .rs-banner {
    position: fixed;
    right: 20px;
    bottom: 20px;
    z-index: 2147483647;
    width: min(344px, calc(100vw - 32px));
    padding: 15px 16px;
    border: 1px solid #27272a;
    border-radius: 12px;
    background: rgba(12, 12, 15, 0.96);
    color: #fafafa;
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.6);
    backdrop-filter: blur(12px);
    animation: rs-slide-up 200ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  .rs-banner.rs-toast {
    padding: 12px 14px;
  }

  @keyframes rs-slide-up {
    from {
      opacity: 0;
      transform: translateY(12px) scale(0.98);
    }
    to {
      opacity: 1;
      transform: translateY(0) scale(1);
    }
  }

  .rs-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 10px;
  }

  .rs-brand {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .rs-logo {
    width: 22px;
    height: 22px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    border-radius: 6px;
    background: #fafafa;
    color: #18181b;
    font-size: 12px;
    font-weight: 700;
  }

  .rs-eyebrow {
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.4px;
    text-transform: uppercase;
    color: #a1a1aa;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .rs-close {
    width: 24px;
    height: 24px;
    flex-shrink: 0;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: #a1a1aa;
    font-size: 17px;
    line-height: 1;
    cursor: pointer;
    display: grid;
    place-items: center;
  }

  .rs-close:hover {
    background: #27272a;
    color: #fafafa;
  }

  .rs-title {
    margin: 0 0 3px;
    font-size: 13px;
    font-weight: 600;
    line-height: 1.35;
    color: #fafafa;
    overflow-wrap: anywhere;
  }

  .rs-chapter {
    margin: 0;
    font-size: 12px;
    color: #a1a1aa;
    font-weight: 500;
  }

  .rs-note {
    margin: 9px 0 0;
    font-size: 11.5px;
    line-height: 1.45;
    color: #a1a1aa;
  }

  .rs-compare {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 8px;
    padding: 7px 10px;
    border: 1px solid #27272a;
    border-radius: 7px;
    background: #18181b;
    font-size: 11.5px;
    color: #a1a1aa;
  }

  .rs-compare strong {
    color: #fafafa;
  }

  .rs-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 12px;
  }

  .rs-btn {
    flex: 1 1 auto;
    min-height: 30px;
    padding: 0 11px;
    border-radius: 6px;
    border: 1px solid transparent;
    font: inherit;
    font-size: 11.5px;
    font-weight: 500;
    cursor: pointer;
    transition: background 120ms ease, border-color 120ms ease, opacity 120ms ease;
  }

  .rs-btn:disabled {
    opacity: 0.5;
    cursor: wait;
  }

  .rs-btn-primary {
    background: #fafafa;
    color: #18181b;
  }

  .rs-btn-primary:hover:not(:disabled) {
    opacity: 0.9;
  }

  .rs-btn-secondary {
    background: #18181b;
    border-color: #27272a;
    color: #fafafa;
  }

  .rs-btn-secondary:hover:not(:disabled) {
    background: #27272a;
  }

  .rs-btn-ghost {
    flex: 0 0 auto;
    background: transparent;
    border-color: #27272a;
    color: #a1a1aa;
  }

  .rs-btn-ghost:hover:not(:disabled) {
    background: #27272a;
    color: #fafafa;
  }

  .rs-separate-box {
    display: flex;
    flex-direction: column;
    gap: 7px;
    margin-top: 10px;
    padding-top: 10px;
    border-top: 1px solid #27272a;
  }

  .rs-input {
    width: 100%;
    height: 32px;
    padding: 0 10px;
    border: 1px solid #27272a;
    border-radius: 6px;
    background: #09090b;
    color: #fafafa;
    font: inherit;
    font-size: 11.5px;
    outline: none;
  }

  .rs-input:focus {
    border-color: #d4d4d8;
  }

  .rs-error {
    margin: 8px 0 0;
    padding: 7px 9px;
    border-radius: 6px;
    border: 1px solid rgba(239, 68, 68, 0.4);
    background: rgba(239, 68, 68, 0.14);
    color: #fca5a5;
    font-size: 11px;
  }

  .rs-toast-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .rs-toast-body {
    display: flex;
    align-items: center;
    gap: 9px;
    min-width: 0;
  }

  .rs-toast-text {
    min-width: 0;
  }

  .rs-toast-text .rs-title {
    margin: 0 0 1px;
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .rs-toast-text .rs-chapter {
    font-size: 11px;
    color: #3b82f6;
  }

  .rs-reading-row {
    display: flex;
    align-items: flex-start;
    gap: 10px;
  }

  .rs-cover {
    width: 38px;
    height: 54px;
    flex-shrink: 0;
    border-radius: 5px;
    border: 1px solid #27272a;
    object-fit: cover;
    display: block;
    background: #18181b;
  }

  .rs-reading-meta {
    flex: 1;
    min-width: 0;
  }
`;

function getDismissedSet(): Set<string> {
  try {
    const raw = sessionStorage.getItem(DISMISSED_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed) : new Set();
  } catch {
    return new Set();
  }
}

function dismissSeries(seriesUrl: string) {
  const key = normalizeSeriesUrl(seriesUrl);
  if (!key) return;
  try {
    const set = getDismissedSet();
    set.add(key);
    sessionStorage.setItem(DISMISSED_KEY, JSON.stringify([...set]));
  } catch {
    // Ignore storage errors (e.g., restricted iframes).
  }
}

function isSeriesDismissed(seriesUrl: string): boolean {
  const key = normalizeSeriesUrl(seriesUrl);
  return key ? getDismissedSet().has(key) : false;
}

function detectReading(): DetectedReading | null {
  let parsed: URL;
  try {
    parsed = new URL(window.location.href);
  } catch {
    return null;
  }

  const adapter = findAdapterByHostname(parsed.hostname);
  if (!adapter) return null;

  const detected = adapter.detect(document, parsed);
  if (!detected) return null;

  const coverUrl =
    detected.coverUrl ??
    extractCoverFromDocument(document, parsed.href, adapter.coverSelectors);

  return {
    website: adapter.name,
    title: detected.title,
    chapter: detected.chapter,
    chapterTitle: detected.chapterTitle,
    url: parsed.href,
    seriesUrl: detected.seriesUrl || extractSeriesUrl(parsed.href),
    suggestedType: detected.suggestedType ?? adapter.defaultType,
    coverUrl,
  };
}

export default defineContentScript({
  // Static match patterns required by WXT at build time (mirrors utils/siteAdapters.ts)
  matches: [
    'https://asurascans.com/*',
    'https://www.asurascans.com/*',
    'https://asuracomic.net/*',
    'https://www.asuracomic.net/*',
    'https://mangadex.org/chapter/*',
    'https://www.webtoons.com/*',
    'https://tapas.io/episode/*',
    'https://mangaplus.shueisha.co.jp/viewer/*',
    'https://bato.to/*',
    'https://dto.to/*',
    'https://mto.to/*',
    'https://comick.io/comic/*',
    'https://flamecomics.xyz/series/*',
    'https://flamecomics.me/series/*',
    'https://flamecomics.com/series/*',
    'https://reaperscans.com/series/*',
    'https://chapmanganato.to/*',
    'https://manganato.com/*',
    'https://mangakakalot.com/chapter/*',
    'https://www.webnovel.com/book/*',
    'https://www.royalroad.com/fiction/*',
    'https://www.wuxiaworld.com/novel/*',
    'https://www.scribblehub.com/read/*',
    'https://novelbin.com/b/*',
    'https://novelbin.me/b/*',
    'https://freewebnovel.com/*',
    'https://www.lightnovelworld.co/novel/*',
    'https://www.novelpub.com/novel/*',
  ],

  main() {
    let lastCheckedSignature = '';
    let autoHideTimer: number | null = null;
    let checkTimer: number | null = null;
    let retryTimer: number | null = null;

    function clearAutoHide() {
      if (autoHideTimer !== null) {
        window.clearTimeout(autoHideTimer);
        autoHideTimer = null;
      }
    }

    function removePrompt() {
      clearAutoHide();
      document.getElementById(HOST_ID)?.remove();
    }

    function hasOpenDialog(): boolean {
      const host = document.getElementById(HOST_ID);
      return Boolean(host?.shadowRoot?.querySelector('[role="dialog"]'));
    }

    function mountShadow(): ShadowRoot {
      removePrompt();
      const host = document.createElement('div');
      host.id = HOST_ID;
      const shadow = host.attachShadow({ mode: 'open' });

      const style = document.createElement('style');
      style.textContent = BANNER_CSS;
      shadow.appendChild(style);

      document.documentElement.appendChild(host);
      return shadow;
    }

    function createEl<K extends keyof HTMLElementTagNameMap>(
      tag: K,
      className?: string,
      text?: string,
    ): HTMLElementTagNameMap[K] {
      const el = document.createElement(tag);
      if (className) el.className = className;
      if (text !== undefined) el.textContent = text;
      return el;
    }

    function showToast(
      title: string,
      detail: string,
      durationMs = 4000,
      action?: { label: string; onClick: () => void },
    ) {
      const shadow = mountShadow();
      const card = createEl('div', 'rs-banner rs-toast');
      card.setAttribute('role', 'status');
      card.setAttribute('aria-live', 'polite');

      const row = createEl('div', 'rs-toast-row');
      const body = createEl('div', 'rs-toast-body');
      const logo = createEl('div', 'rs-logo', 'R');
      const text = createEl('div', 'rs-toast-text');
      text.append(
        createEl('p', 'rs-title', title),
        createEl('p', 'rs-chapter', detail),
      );
      body.append(logo, text);

      const right = createEl('div');
      right.style.display = 'flex';
      right.style.alignItems = 'center';
      right.style.gap = '6px';

      if (action) {
        const actionBtn = createEl('button', 'rs-btn rs-btn-secondary', action.label);
        actionBtn.type = 'button';
        actionBtn.style.minHeight = '24px';
        actionBtn.style.padding = '0 8px';
        actionBtn.style.flex = '0 0 auto';
        actionBtn.addEventListener('click', () => {
          action.onClick();
          removePrompt();
        });
        right.appendChild(actionBtn);
      }

      const close = createEl('button', 'rs-close', '×');
      close.type = 'button';
      close.setAttribute('aria-label', 'Close ReadSync notice');
      close.addEventListener('click', removePrompt);
      right.appendChild(close);

      row.append(body, right);
      card.appendChild(row);
      shadow.appendChild(card);

      autoHideTimer = window.setTimeout(removePrompt, durationMs);
    }

    function showAddPrompt(reading: DetectedReading) {
      const shadow = mountShadow();
      const card = createEl('div', 'rs-banner');
      card.setAttribute('role', 'dialog');
      card.setAttribute('aria-label', 'ReadSync add series prompt');

      const header = createEl('div', 'rs-header');
      const brand = createEl('div', 'rs-brand');
      brand.append(
        createEl('div', 'rs-logo', 'R'),
        createEl('span', 'rs-eyebrow', `ReadSync • ${reading.website}`),
      );

      const close = createEl('button', 'rs-close', '×');
      close.type = 'button';
      close.setAttribute('aria-label', 'Dismiss ReadSync prompt');
      close.addEventListener('click', () => {
        dismissSeries(reading.seriesUrl);
        removePrompt();
      });

      header.append(brand, close);

      const chapterText =
        reading.chapterTitle && reading.website === 'Webnovel'
          ? `Chapter ${reading.chapter} · ${reading.chapterTitle}`
          : `Chapter ${reading.chapter}`;

      const note = createEl(
        'p',
        'rs-note',
        'Add this series once and ReadSync will automatically update your progress on future chapters.',
      );

      const errorBox = createEl('p', 'rs-error');
      errorBox.hidden = true;

      const actions = createEl('div', 'rs-actions');
      const addBtn = createEl('button', 'rs-btn rs-btn-primary', 'Add to Library');
      addBtn.type = 'button';

      const dismissBtn = createEl('button', 'rs-btn rs-btn-ghost', 'Not now');
      dismissBtn.type = 'button';

      dismissBtn.addEventListener('click', () => {
        dismissSeries(reading.seriesUrl);
        removePrompt();
      });

      addBtn.addEventListener('click', async () => {
        addBtn.disabled = true;
        dismissBtn.disabled = true;
        addBtn.textContent = 'Saving...';
        errorBox.hidden = true;

        try {
          const result = (await browser.runtime.sendMessage({
            type: 'READSYNC_CONFIRM_ADD',
            reading,
          })) as ActionResult | undefined;

          if (result?.ok) {
            showToast(
              `Added ${result.series.title}`,
              `Synced at Ch ${result.series.chapter} · auto-sync on`,
            );
          } else {
            throw new Error(result?.error || 'Could not save this series.');
          }
        } catch (err) {
          addBtn.disabled = false;
          dismissBtn.disabled = false;
          addBtn.textContent = 'Add to Library';
          errorBox.textContent =
            err instanceof Error ? err.message : 'Could not save this series.';
          errorBox.hidden = false;
        }
      });

      actions.append(addBtn, dismissBtn);

      const readingRow = createEl('div', 'rs-reading-row');
      if (isValidCoverUrl(reading.coverUrl)) {
        const img = document.createElement('img');
        img.className = 'rs-cover';
        img.src = reading.coverUrl;
        img.alt = '';
        img.referrerPolicy = 'no-referrer';
        img.addEventListener('error', () => img.remove());
        readingRow.appendChild(img);
      }
      const readingMeta = createEl('div', 'rs-reading-meta');
      readingMeta.append(
        createEl('h3', 'rs-title', reading.title),
        createEl('p', 'rs-chapter', chapterText),
      );
      readingRow.appendChild(readingMeta);

      card.append(
        header,
        readingRow,
        note,
        errorBox,
        actions,
      );
      shadow.appendChild(card);
    }

    function showReplacePrompt(
      reading: DetectedReading,
      match: Series,
      matchReason?: 'alias' | 'fuzzy' | 'title',
    ) {
      const shadow = mountShadow();
      const card = createEl('div', 'rs-banner');
      card.setAttribute('role', 'dialog');
      card.setAttribute('aria-label', 'ReadSync duplicate match prompt');

      const eyebrowText =
        matchReason === 'alias'
          ? 'ReadSync • Alias Match'
          : matchReason === 'fuzzy'
            ? 'ReadSync • Similar Title'
            : 'ReadSync • Existing Match';

      const header = createEl('div', 'rs-header');
      const brand = createEl('div', 'rs-brand');
      brand.append(
        createEl('div', 'rs-logo', 'R'),
        createEl('span', 'rs-eyebrow', eyebrowText),
      );

      const close = createEl('button', 'rs-close', '×');
      close.type = 'button';
      close.setAttribute('aria-label', 'Dismiss ReadSync prompt');
      close.addEventListener('click', () => {
        dismissSeries(reading.seriesUrl);
        removePrompt();
      });

      header.append(brand, close);

      const compare = createEl('div', 'rs-compare');
      const savedText = createEl('span');
      savedText.append('Saved: ', createEl('strong', undefined, `Ch ${match.chapter}`));
      const sep = createEl('span', undefined, '·');
      const detectedText = createEl('span');
      detectedText.append(
        'Here: ',
        createEl('strong', undefined, `Ch ${reading.chapter}`),
      );
      compare.append(savedText, sep, detectedText);

      const savedHost = match.url ? getSeriesHostname(match.url) : 'another site';
      const note = createEl(
        'p',
        'rs-note',
        `Already tracked on ${savedHost}. Track both websites on one entry, switch to only this site, or keep 2 separate entries.`,
      );

      const errorBox = createEl('p', 'rs-error');
      errorBox.hidden = true;

      const actions = createEl('div', 'rs-actions');
      const linkBothBtn = createEl('button', 'rs-btn rs-btn-primary', 'Track both sites');
      linkBothBtn.type = 'button';

      const replaceBtn = createEl('button', 'rs-btn rs-btn-secondary', 'Only this site');
      replaceBtn.type = 'button';

      const separateBtn = createEl('button', 'rs-btn rs-btn-secondary', 'Keep 2 entries');
      separateBtn.type = 'button';

      const dismissBtn = createEl('button', 'rs-btn rs-btn-ghost', 'Not now');
      dismissBtn.type = 'button';

      const separateBox = createEl('div', 'rs-separate-box');
      separateBox.hidden = true;

      const nameInput = createEl('input', 'rs-input');
      nameInput.type = 'text';
      nameInput.value = `${reading.title} (${reading.website})`;
      nameInput.setAttribute('aria-label', 'Title for separate entry');

      const saveSeparateBtn = createEl(
        'button',
        'rs-btn rs-btn-primary',
        'Save separate entry',
      );
      saveSeparateBtn.type = 'button';

      separateBox.append(nameInput, saveSeparateBtn);

      const setBusy = (busy: boolean) => {
        linkBothBtn.disabled = busy;
        replaceBtn.disabled = busy;
        separateBtn.disabled = busy;
        dismissBtn.disabled = busy;
        saveSeparateBtn.disabled = busy;
      };

      dismissBtn.addEventListener('click', () => {
        dismissSeries(reading.seriesUrl);
        removePrompt();
      });

      separateBtn.addEventListener('click', () => {
        separateBox.hidden = !separateBox.hidden;
        if (!separateBox.hidden) nameInput.focus();
      });

      linkBothBtn.addEventListener('click', async () => {
        setBusy(true);
        linkBothBtn.textContent = 'Linking...';
        errorBox.hidden = true;

        try {
          const result = (await browser.runtime.sendMessage({
            type: 'READSYNC_CONFIRM_LINK_BOTH',
            existingId: match.id,
            reading,
          })) as ActionResult | undefined;

          if (result?.ok) {
            showToast(
              `Synced ${result.series.title}`,
              `Tracking both sites · Ch ${result.series.chapter}`,
            );
          } else {
            throw new Error(result?.error || 'Could not link both websites.');
          }
        } catch (err) {
          setBusy(false);
          linkBothBtn.textContent = 'Track both sites';
          errorBox.textContent =
            err instanceof Error
              ? err.message
              : 'Could not link both websites.';
          errorBox.hidden = false;
        }
      });

      replaceBtn.addEventListener('click', async () => {
        setBusy(true);
        replaceBtn.textContent = 'Switching...';
        errorBox.hidden = true;

        try {
          const result = (await browser.runtime.sendMessage({
            type: 'READSYNC_CONFIRM_REPLACE',
            existingId: match.id,
            reading,
          })) as ActionResult | undefined;

          if (result?.ok) {
            showToast(
              `Switched ${result.series.title}`,
              `Only tracking ${reading.website} · Ch ${result.series.chapter}`,
            );
          } else {
            throw new Error(result?.error || 'Could not update existing entry.');
          }
        } catch (err) {
          setBusy(false);
          replaceBtn.textContent = 'Only this site';
          errorBox.textContent =
            err instanceof Error
              ? err.message
              : 'Could not update existing entry.';
          errorBox.hidden = false;
        }
      });

      saveSeparateBtn.addEventListener('click', async () => {
        const customTitle = nameInput.value.trim();
        if (!customTitle) {
          nameInput.focus();
          return;
        }

        setBusy(true);
        saveSeparateBtn.textContent = 'Saving...';
        errorBox.hidden = true;

        try {
          const result = (await browser.runtime.sendMessage({
            type: 'READSYNC_CONFIRM_ADD',
            reading,
            customTitle,
          })) as ActionResult | undefined;

          if (result?.ok) {
            showToast(
              `Added ${result.series.title}`,
              `Synced at Ch ${result.series.chapter} · auto-sync on`,
            );
          } else {
            throw new Error(result?.error || 'Could not save separate entry.');
          }
        } catch (err) {
          setBusy(false);
          saveSeparateBtn.textContent = 'Save separate entry';
          errorBox.textContent =
            err instanceof Error
              ? err.message
              : 'Could not save separate entry.';
          errorBox.hidden = false;
        }
      });

      actions.append(linkBothBtn, replaceBtn, separateBtn, dismissBtn);
      card.append(
        header,
        createEl('h3', 'rs-title', reading.title),
        compare,
        note,
        separateBox,
        errorBox,
        actions,
      );
      shadow.appendChild(card);
    }

    // Smart completion & scroll tracking state
    let activeSettings: ReadSyncSettings = DEFAULT_SETTINGS;
    let activeReading: DetectedReading | null = null;
    let pendingCommitReading: DetectedReading | null = null;
    let hasCommittedCurrent = false;
    let resumedUrlSignature = '';
    let dwellTimer: number | null = null;
    let scrollSaveTimer: number | null = null;

    function getScrollPercent(): number {
      const docEl = document.documentElement;
      const scrollTop = window.scrollY || docEl.scrollTop || 0;
      const scrollable = Math.max(0, docEl.scrollHeight - window.innerHeight);
      if (scrollable <= 120) return 100;
      return Math.max(0, Math.min(100, Math.round((scrollTop / scrollable) * 100)));
    }

    function clearDwellTimer() {
      if (dwellTimer !== null) {
        window.clearTimeout(dwellTimer);
        dwellTimer = null;
      }
    }

    function clearScrollSaveTimer() {
      if (scrollSaveTimer !== null) {
        window.clearTimeout(scrollSaveTimer);
        scrollSaveTimer = null;
      }
    }

    async function loadSettings(): Promise<ReadSyncSettings> {
      try {
        const result = (await browser.runtime.sendMessage({
          type: 'READSYNC_GET_SETTINGS',
        })) as ReadSyncSettings | undefined;
        if (result) activeSettings = result;
      } catch {
        // Fallback to defaults.
      }
      return activeSettings;
    }

    function maybeResumeScroll(reading: DetectedReading, percent: number | undefined) {
      if (!activeSettings.resumeScroll || !percent || percent < 5 || percent >= 95) {
        return;
      }
      const sig = `${reading.url}|${reading.chapter}`;
      if (resumedUrlSignature === sig) return;
      resumedUrlSignature = sig;

      window.setTimeout(() => {
        const docEl = document.documentElement;
        const scrollable = Math.max(0, docEl.scrollHeight - window.innerHeight);
        if (scrollable > 200) {
          const targetY = Math.round((percent / 100) * scrollable);
          window.scrollTo({ top: targetY, behavior: 'smooth' });
          showToast(
            `Resumed Ch ${reading.chapter}`,
            `At ${percent}% of chapter`,
            5500,
            {
              label: 'Top',
              onClick: () => window.scrollTo({ top: 0, behavior: 'smooth' }),
            },
          );
        }
      }, 650);
    }

    async function commitPendingChapter() {
      if (!pendingCommitReading || hasCommittedCurrent) return;
      if (activeSettings.skipBackgroundTabs && document.visibilityState !== 'visible') {
        return;
      }
      hasCommittedCurrent = true;
      clearDwellTimer();

      const readingToCommit = pendingCommitReading;
      pendingCommitReading = null;

      try {
        const result = (await browser.runtime.sendMessage({
          type: 'READSYNC_CHECK_READING',
          reading: readingToCommit,
          reason: 'commit',
        })) as CheckReadingResult | null;

        if (result?.status === 'auto-updated') {
          showToast(
            `Synced ${result.series.title}`,
            `Ch ${result.previousChapter} → Ch ${result.series.chapter}`,
            3800,
          );
        }
      } catch (err) {
        hasCommittedCurrent = false;
        console.error('ReadSync commit failed:', err);
      }
    }

    function armSmartCompletion(reading: DetectedReading) {
      pendingCommitReading = reading;
      hasCommittedCurrent = false;
      clearDwellTimer();

      const threshold = COMPLETION_THRESHOLDS[activeSettings.completionPreset];
      if (threshold.dwellMs <= 0 && threshold.scrollPercent <= 0) {
        void commitPendingChapter();
        return;
      }

      if (getScrollPercent() >= threshold.scrollPercent && document.visibilityState === 'visible') {
        void commitPendingChapter();
        return;
      }

      const startTimer = () => {
        clearDwellTimer();
        if (hasCommittedCurrent || !pendingCommitReading) return;
        if (activeSettings.skipBackgroundTabs && document.visibilityState !== 'visible') {
          return;
        }
        dwellTimer = window.setTimeout(() => {
          void commitPendingChapter();
        }, threshold.dwellMs);
      };

      startTimer();
    }

    function saveScrollPositionNow() {
      if (!activeReading || document.visibilityState !== 'visible') return;
      const pct = getScrollPercent();
      browser.runtime
        .sendMessage({
          type: 'READSYNC_UPDATE_SCROLL',
          reading: activeReading,
          scrollPercent: pct,
        })
        .catch(() => {});
    }

    function handleScrollActivity() {
      if (pendingCommitReading && !hasCommittedCurrent) {
        const threshold = COMPLETION_THRESHOLDS[activeSettings.completionPreset];
        if (
          getScrollPercent() >= threshold.scrollPercent &&
          (!activeSettings.skipBackgroundTabs || document.visibilityState === 'visible')
        ) {
          void commitPendingChapter();
        }
      }

      if (!activeReading) return;
      clearScrollSaveTimer();
      scrollSaveTimer = window.setTimeout(() => {
        saveScrollPositionNow();
      }, 2200);
    }

    window.addEventListener('scroll', handleScrollActivity, { passive: true });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        saveScrollPositionNow();
        clearDwellTimer();
      } else if (pendingCommitReading && !hasCommittedCurrent) {
        armSmartCompletion(pendingCommitReading);
      }
    });
    window.addEventListener('pagehide', () => {
      if (!activeReading) return;
      const pct = getScrollPercent();
      browser.runtime
        .sendMessage({
          type: 'READSYNC_UPDATE_SCROLL',
          reading: activeReading,
          scrollPercent: pct,
        })
        .catch(() => {});
    });

    async function resolveCurrentReading(): Promise<DetectedReading | null> {
      const domReading = detectReading();
      if (domReading && domReading.title !== 'Unknown title') {
        return domReading;
      }

      // Fallback for MangaDex (/chapter/<uuid>) where chapter # is not in URL
      const mdMatch = window.location.pathname.match(/^\/chapter\/([0-9a-f-]+)/i);
      if (window.location.hostname.includes('mangadex.org') && mdMatch?.[1]) {
        try {
          const apiReading = (await browser.runtime.sendMessage({
            type: 'READSYNC_RESOLVE_MANGADEX_CHAPTER',
            chapterId: mdMatch[1],
          })) as DetectedReading | null;

          if (apiReading) {
            return {
              ...apiReading,
              url: window.location.href,
              coverUrl: apiReading.coverUrl ?? domReading?.coverUrl,
            };
          }
        } catch {
          // Fall through to DOM reading if API fails.
        }
      }

      return domReading;
    }

    async function runDetection(force = false) {
      const reading = await resolveCurrentReading();
      if (!reading) return;

      const signature = `${reading.url}|${reading.chapter}`;
      if (!force && signature === lastCheckedSignature) return;
      lastCheckedSignature = signature;
      activeReading = reading;
      pendingCommitReading = null;
      hasCommittedCurrent = false;
      clearDwellTimer();

      await loadSettings();

      const threshold = COMPLETION_THRESHOLDS[activeSettings.completionPreset];
      const isInstant = threshold.dwellMs <= 0 && threshold.scrollPercent <= 0;
      const isHidden = activeSettings.skipBackgroundTabs && document.visibilityState !== 'visible';
      const initialReason = isInstant && !isHidden ? 'commit' : 'preview';

      try {
        const result = (await browser.runtime.sendMessage({
          type: 'READSYNC_CHECK_READING',
          reading,
          reason: initialReason,
        })) as CheckReadingResult | null;

        if (!result) return;

        if (result.status === 'auto-updated') {
          showToast(
            `Synced ${result.series.title}`,
            `Ch ${result.previousChapter} → Ch ${result.series.chapter}`,
            3800,
          );
          return;
        }

        if (result.status === 'pending-threshold') {
          if (hasOpenDialog()) removePrompt();
          armSmartCompletion(reading);
          if (threshold.dwellMs > 0 && document.visibilityState === 'visible') {
            showToast(
              `${reading.title} · Ch ${reading.chapter}`,
              `Syncs at ${threshold.scrollPercent}% scroll or ${Math.round(threshold.dwellMs / 1000)}s`,
              6000,
              {
                label: 'Sync now',
                onClick: () => {
                  void commitPendingChapter();
                },
              },
            );
          }
          return;
        }

        if (
          result.status === 'already-synced' ||
          result.status === 'behind-saved' ||
          result.status === 'ignored-url'
        ) {
          if (hasOpenDialog()) {
            removePrompt();
          }
          if (result.status !== 'ignored-url') {
            maybeResumeScroll(reading, result.resumeScrollPercent);
          }
          return;
        }

        if (isSeriesDismissed(reading.seriesUrl)) {
          return;
        }

        if (result.status === 'needs-replace') {
          showReplacePrompt(reading, result.match, result.matchReason);
          return;
        }

        if (result.status === 'needs-add') {
          showAddPrompt(reading);
        }
      } catch (error) {
        console.error('ReadSync check failed:', error);
      }
    }

    function scheduleDetection(retryOnMiss = true) {
      if (checkTimer !== null) {
        window.clearTimeout(checkTimer);
      }
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }

      checkTimer = window.setTimeout(() => {
        const hadReading = detectReading() !== null;
        void runDetection();
        // SPAs sometimes update URL before <h1> / <title> finishes rendering.
        if (!hadReading && retryOnMiss) {
          retryTimer = window.setTimeout(() => {
            void runDetection();
          }, 1200);
        }
      }, 450);
    }

    // Initial check
    void runDetection();

    // SPA navigation listeners (Next Chapter without full reload)
    let lastHref = window.location.href;
    window.setInterval(() => {
      if (window.location.href !== lastHref) {
        lastHref = window.location.href;
        scheduleDetection(true);
      }
    }, 1000);

    window.addEventListener('popstate', () => scheduleDetection(true));
    window.addEventListener('hashchange', () => scheduleDetection(true));

    const titleEl = document.querySelector('title');
    if (titleEl) {
      const titleObserver = new MutationObserver(() => {
        if (window.location.href !== lastHref) {
          lastHref = window.location.href;
          scheduleDetection(true);
        } else {
          scheduleDetection(false);
        }
      });
      titleObserver.observe(titleEl, { childList: true });
    }

    // Keep popup manual inspection working and close dialogs when popup updates DB
    browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.type === 'READSYNC_GET_READING') {
        resolveCurrentReading()
          .then(sendResponse)
          .catch(() => sendResponse(detectReading()));
        return true;
      } else if (message?.type === 'READSYNC_LIBRARY_UPDATED') {
        if (hasOpenDialog()) {
          removePrompt();
          lastCheckedSignature = '';
          void runDetection(true);
        }
      }
      return false;
    });
  },
});
