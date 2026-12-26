import { browser } from 'wxt/browser';
import {
  extractSeriesUrl,
  getSeriesHostname,
  normalizeSeriesUrl,
  type ActionResult,
  type CheckReadingResult,
  type DetectedReading,
} from '@/utils/reading';
import type { Series } from '@/utils/storage';

const HOST_ID = 'readsync-prompt-host';
const DISMISSED_KEY = 'readsync_dismissed_series';

const BANNER_CSS = `
  :host {
    all: initial;
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }

  *, *::before, *::after {
    box-sizing: border-box;
  }

  .rs-banner {
    position: fixed;
    right: 20px;
    bottom: 20px;
    z-index: 2147483647;
    width: min(340px, calc(100vw - 32px));
    padding: 15px 16px;
    border: 1px solid #433763;
    border-radius: 14px;
    background: linear-gradient(155deg, rgba(31, 25, 46, 0.98), rgba(20, 18, 29, 0.98));
    color: #eeedf5;
    box-shadow: 0 18px 46px rgba(0, 0, 0, 0.52), 0 0 0 1px rgba(167, 139, 250, 0.12) inset;
    backdrop-filter: blur(12px);
    animation: rs-slide-up 220ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  .rs-banner.rs-toast {
    padding: 12px 14px;
  }

  @keyframes rs-slide-up {
    from {
      opacity: 0;
      transform: translateY(14px) scale(0.98);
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
    border-radius: 7px;
    background: linear-gradient(140deg, #a78bfa, #7253c7);
    color: #fff;
    font-size: 12px;
    font-weight: 800;
  }

  .rs-eyebrow {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.7px;
    text-transform: uppercase;
    color: #b79cf8;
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
    color: #8f8ba1;
    font-size: 17px;
    line-height: 1;
    cursor: pointer;
    display: grid;
    place-items: center;
  }

  .rs-close:hover {
    background: rgba(255, 255, 255, 0.08);
    color: #fff;
  }

  .rs-title {
    margin: 0 0 4px;
    font-size: 13px;
    font-weight: 700;
    line-height: 1.35;
    color: #f3f1fa;
    overflow-wrap: anywhere;
  }

  .rs-chapter {
    margin: 0;
    font-size: 12px;
    color: #cfc1f5;
    font-weight: 600;
  }

  .rs-note {
    margin: 8px 0 0;
    font-size: 11px;
    line-height: 1.45;
    color: #a49eb5;
  }

  .rs-compare {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 8px;
    padding: 8px 10px;
    border: 1px solid #39324d;
    border-radius: 8px;
    background: rgba(17, 15, 25, 0.7);
    font-size: 11px;
    color: #c8c2d8;
  }

  .rs-compare strong {
    color: #f2eefc;
  }

  .rs-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 13px;
  }

  .rs-btn {
    flex: 1 1 auto;
    min-height: 32px;
    padding: 7px 12px;
    border-radius: 8px;
    border: 1px solid transparent;
    font: inherit;
    font-size: 11px;
    font-weight: 650;
    cursor: pointer;
    transition: background 140ms ease, border-color 140ms ease, opacity 140ms ease;
  }

  .rs-btn:disabled {
    opacity: 0.55;
    cursor: wait;
  }

  .rs-btn-primary {
    background: #8b6bd6;
    color: #fff;
  }

  .rs-btn-primary:hover:not(:disabled) {
    background: #9f81ea;
  }

  .rs-btn-secondary {
    background: #2b243f;
    border-color: #4b3f69;
    color: #e1d7fa;
  }

  .rs-btn-secondary:hover:not(:disabled) {
    background: #382f52;
  }

  .rs-btn-ghost {
    flex: 0 0 auto;
    background: transparent;
    border-color: #3a344c;
    color: #aba5bd;
  }

  .rs-btn-ghost:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.06);
    color: #fff;
  }

  .rs-separate-box {
    display: flex;
    flex-direction: column;
    gap: 7px;
    margin-top: 10px;
    padding-top: 10px;
    border-top: 1px solid #352e47;
  }

  .rs-input {
    width: 100%;
    padding: 8px 10px;
    border: 1px solid #49405f;
    border-radius: 7px;
    background: #12111b;
    color: #f3f1fa;
    font: inherit;
    font-size: 11px;
    outline: none;
  }

  .rs-input:focus {
    border-color: #9e7ff0;
  }

  .rs-error {
    margin: 8px 0 0;
    padding: 7px 9px;
    border-radius: 7px;
    border: 1px solid #75404a;
    background: #351f27;
    color: #ffabb7;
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
    color: #b79cf8;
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
  const url = window.location.href;
  const hostname = window.location.hostname;

  // ASURA SCANS DETECTOR
  if (hostname.includes('asurascans.com')) {
    const match = window.location.pathname.match(/\/chapter\/(\d+)/i);
    if (!match?.[1]) return null;

    const chapter = Number(match[1]);
    const isNovel = window.location.pathname.toLowerCase().includes('/novels/');

    let title = document.title
      .replace(/\s+Chapter\s+\d+.*$/i, '')
      .replace(/\s+-\s+Read Online.*$/i, '')
      .replace(/\s+-\s+Asura\s*Scans.*$/i, '')
      .trim();

    if (!title) {
      title = 'Unknown title';
    }

    return {
      website: 'Asura Scans',
      title,
      chapter,
      chapterTitle: `Chapter ${chapter}`,
      url,
      seriesUrl: extractSeriesUrl(url),
      suggestedType: isNovel ? 'Novel' : 'Manhwa',
    };
  }

  // WEBNOVEL DETECTOR
  if (hostname.includes('webnovel.com')) {
    const heading = document.querySelector('h1')?.textContent?.trim() || '';
    const chapterMatch = heading.match(/Chapter\s+(\d+)\s*:?\s*(.*)/i);
    if (!chapterMatch?.[1]) return null;

    const chapter = Number(chapterMatch[1]);
    const chapterTitle = chapterMatch[2]?.trim() ?? '';

    const titleMatch = document.title.match(/^(.*?)\s+Chapter\s+\d+/i);
    const title = titleMatch?.[1]?.trim() || 'Unknown title';

    return {
      website: 'Webnovel',
      title,
      chapter,
      chapterTitle,
      url,
      seriesUrl: extractSeriesUrl(url),
      suggestedType: 'Novel',
    };
  }

  return null;
}

export default defineContentScript({
  matches: [
    'https://www.webnovel.com/book/*',
    'https://asurascans.com/comics/*',
    'https://www.asurascans.com/comics/*',
    'https://www.asurascans.com/novels/*',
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

    function showToast(title: string, detail: string, durationMs = 4000) {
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

      const close = createEl('button', 'rs-close', '×');
      close.type = 'button';
      close.setAttribute('aria-label', 'Close ReadSync notice');
      close.addEventListener('click', removePrompt);

      row.append(body, close);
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
      card.append(
        header,
        createEl('h3', 'rs-title', reading.title),
        createEl('p', 'rs-chapter', chapterText),
        note,
        errorBox,
        actions,
      );
      shadow.appendChild(card);
    }

    function showReplacePrompt(reading: DetectedReading, match: Series) {
      const shadow = mountShadow();
      const card = createEl('div', 'rs-banner');
      card.setAttribute('role', 'dialog');
      card.setAttribute('aria-label', 'ReadSync duplicate match prompt');

      const header = createEl('div', 'rs-header');
      const brand = createEl('div', 'rs-brand');
      brand.append(
        createEl('div', 'rs-logo', 'R'),
        createEl('span', 'rs-eyebrow', 'ReadSync • Existing Match'),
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

    async function runDetection(force = false) {
      const reading = detectReading();
      if (!reading) return;

      const signature = `${reading.url}|${reading.chapter}`;
      if (!force && signature === lastCheckedSignature) return;
      lastCheckedSignature = signature;

      try {
        const result = (await browser.runtime.sendMessage({
          type: 'READSYNC_CHECK_READING',
          reading,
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

        if (
          result.status === 'already-synced' ||
          result.status === 'behind-saved' ||
          result.status === 'ignored-url'
        ) {
          if (hasOpenDialog()) {
            removePrompt();
          }
          return;
        }

        if (isSeriesDismissed(reading.seriesUrl)) {
          return;
        }

        if (result.status === 'needs-replace') {
          showReplacePrompt(reading, result.match);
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
        sendResponse(detectReading());
      } else if (message?.type === 'READSYNC_LIBRARY_UPDATED') {
        if (hasOpenDialog()) {
          removePrompt();
          lastCheckedSignature = '';
          void runDetection(true);
        }
      }
    });
  },
});
