export type CompletionPreset = 'instant' | 'balanced' | 'strict';

export type ReadSyncSettings = {
  completionPreset: CompletionPreset;
  resumeScroll: boolean;
  skipBackgroundTabs: boolean;
};

export const DEFAULT_SETTINGS: ReadSyncSettings = {
  completionPreset: 'instant',
  resumeScroll: true,
  skipBackgroundTabs: true,
};

export const COMPLETION_THRESHOLDS: Record<
  CompletionPreset,
  { scrollPercent: number; dwellMs: number; label: string; description: string }
> = {
  instant: {
    scrollPercent: 0,
    dwellMs: 0,
    label: 'Instant',
    description: 'Update as soon as a chapter opens',
  },
  balanced: {
    scrollPercent: 65,
    dwellMs: 25_000,
    label: 'Balanced',
    description: '65% scroll or 25s visible reading',
  },
  strict: {
    scrollPercent: 85,
    dwellMs: 45_000,
    label: 'Strict',
    description: '85% scroll or 45s visible reading',
  },
};

const SETTINGS_KEY = 'readsync_settings';

export function getSettingsSync(): ReadSyncSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<ReadSyncSettings>;
    return {
      completionPreset:
        parsed.completionPreset === 'instant' ||
        parsed.completionPreset === 'balanced' ||
        parsed.completionPreset === 'strict'
          ? parsed.completionPreset
          : DEFAULT_SETTINGS.completionPreset,
      resumeScroll:
        typeof parsed.resumeScroll === 'boolean'
          ? parsed.resumeScroll
          : DEFAULT_SETTINGS.resumeScroll,
      skipBackgroundTabs:
        typeof parsed.skipBackgroundTabs === 'boolean'
          ? parsed.skipBackgroundTabs
          : DEFAULT_SETTINGS.skipBackgroundTabs,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettingsSync(next: ReadSyncSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors.
  }
}
