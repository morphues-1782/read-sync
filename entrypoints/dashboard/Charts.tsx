import { useMemo, useState } from 'react';
import type { HistoryEntry, Series } from '@/utils/storage';
import { extractSeriesUrl, getSeriesHostname, mergeCanonicalUrls } from '@/utils/reading';

// Authentic shadcn/ui new-york-v4 chart variables (auto-adapt to light & dark theme)
export const CHART_COLORS = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
  '#64748b',
];

export type VelocityRange = 7 | 14 | 30;

function toDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getChapterDelta(entry: HistoryEntry): number {
  if (entry.action === 'progress' || entry.action === 'replaced') {
    const prev = entry.previousChapter ?? 0;
    const next = entry.newChapter ?? 0;
    return Math.max(0, next - prev);
  }
  return 0;
}

export function getEventWeight(entry: HistoryEntry): number {
  const delta = getChapterDelta(entry);
  if (delta > 0) return delta;
  if (entry.action === 'added') return 1;
  return 0;
}

export function computeDailyActivity(history: HistoryEntry[]) {
  const byDay = new Map<string, { chapters: number; events: number }>();

  for (const entry of history) {
    const date = new Date(entry.timestamp);
    if (Number.isNaN(date.getTime())) continue;
    const key = toDayKey(date);
    const existing = byDay.get(key) ?? { chapters: 0, events: 0 };
    existing.chapters += getEventWeight(entry);
    existing.events += 1;
    byDay.set(key, existing);
  }

  return byDay;
}

export function computeStreak(byDay: Map<string, { chapters: number; events: number }>) {
  const activeDays = [...byDay.entries()]
    .filter(([, value]) => value.events > 0)
    .map(([key]) => key)
    .sort();

  if (activeDays.length === 0) {
    return { current: 0, best: 0, activeTotal: 0 };
  }

  // Best streak
  let best = 1;
  let run = 1;
  for (let i = 1; i < activeDays.length; i++) {
    const prev = new Date(`${activeDays[i - 1]}T00:00:00`);
    const curr = new Date(`${activeDays[i]}T00:00:00`);
    const diffDays = Math.round((curr.getTime() - prev.getTime()) / 86400000);
    if (diffDays === 1) {
      run += 1;
      if (run > best) best = run;
    } else if (diffDays > 1) {
      run = 1;
    }
  }

  // Current streak (counts through today or yesterday)
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today.getTime() - 86400000);
  const todayKey = toDayKey(today);
  const yesterdayKey = toDayKey(yesterday);

  let cursor: Date | null = null;
  if (byDay.has(todayKey)) cursor = today;
  else if (byDay.has(yesterdayKey)) cursor = yesterday;

  let current = 0;
  if (cursor) {
    while (byDay.has(toDayKey(cursor))) {
      current += 1;
      cursor = new Date(cursor.getTime() - 86400000);
    }
  }

  return { current, best, activeTotal: activeDays.length };
}

/* ---------------- Mini Sparkline (KPI card) ---------------- */

export function Sparkline({
  values,
  color = 'var(--chart-1)',
}: {
  values: number[];
  color?: string;
}) {
  const width = 88;
  const height = 28;
  const max = Math.max(1, ...values);

  const points = values.map((v, i) => {
    const x = values.length === 1 ? width / 2 : (i / (values.length - 1)) * width;
    const y = height - 3 - (v / max) * (height - 6);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const polyline = points.join(' ');
  const area = `0,${height} ${polyline} ${width},${height}`;
  const gradId = `sp-${color.replace(/[^a-zA-Z0-9]/g, '')}`;

  return (
    <svg
      className="sparkline"
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.22" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={area} fill={`url(#${gradId})`} />
      <polyline
        points={polyline}
        fill="none"
        stroke={color}
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/* ---------------- Reading Velocity Area Chart ---------------- */

export function VelocityChart({
  byDay,
  range,
}: {
  byDay: Map<string, { chapters: number; events: number }>;
  range: VelocityRange;
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const data = useMemo(() => {
    const result: Array<{ key: string; label: string; shortLabel: string; chapters: number; events: number }> = [];
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    for (let i = range - 1; i >= 0; i--) {
      const date = new Date(today.getTime() - i * 86400000);
      const key = toDayKey(date);
      const stats = byDay.get(key) ?? { chapters: 0, events: 0 };
      result.push({
        key,
        label: date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }),
        shortLabel: date.toLocaleDateString([], { month: 'short', day: 'numeric' }),
        chapters: stats.chapters,
        events: stats.events,
      });
    }
    return result;
  }, [byDay, range]);

  const width = 640;
  const height = 210;
  const padL = 36;
  const padR = 14;
  const padT = 16;
  const padB = 30;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const rawMax = Math.max(0, ...data.map((d) => d.chapters));
  const yMax = rawMax <= 4 ? 4 : Math.ceil(rawMax / 4) * 4;
  const yTicks = [0, yMax / 4, yMax / 2, (yMax * 3) / 4, yMax];

  const coords = data.map((d, i) => {
    const x = padL + (data.length === 1 ? plotW / 2 : (i / (data.length - 1)) * plotW);
    const y = padT + plotH - (d.chapters / yMax) * plotH;
    return { x, y, ...d };
  });

  // Smooth cubic bezier path
  const linePath = coords.reduce((acc, pt, i, arr) => {
    if (i === 0) return `M ${pt.x} ${pt.y}`;
    const prev = arr[i - 1]!;
    const cx = (prev.x + pt.x) / 2;
    return `${acc} C ${cx} ${prev.y}, ${cx} ${pt.y}, ${pt.x} ${pt.y}`;
  }, '');

  const areaPath =
    coords.length > 0
      ? `${linePath} L ${coords[coords.length - 1]!.x} ${padT + plotH} L ${coords[0]!.x} ${padT + plotH} Z`
      : '';

  const labelStep = range <= 7 ? 1 : range <= 14 ? 2 : 5;
  const hovered = hoveredIdx !== null ? coords[hoveredIdx] : null;
  const periodTotal = data.reduce((s, d) => s + d.chapters, 0);

  return (
    <div className="chart-wrap">
      <div className="chart-svg-box">
        <svg viewBox={`0 0 ${width} ${height}`} className="chart-svg" role="img" aria-label="Chapters read per day">
          <defs>
            <linearGradient id="velocity-grad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--chart-1)" stopOpacity="0.3" />
              <stop offset="100%" stopColor="var(--chart-1)" stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {yTicks.map((tick) => {
            const y = padT + plotH - (tick / yMax) * plotH;
            return (
              <g key={tick}>
                <line
                  x1={padL}
                  y1={y}
                  x2={width - padR}
                  y2={y}
                  stroke="var(--border)"
                  strokeDasharray={tick === 0 ? undefined : '3 4'}
                />
                <text
                  x={padL - 8}
                  y={y + 4}
                  textAnchor="end"
                  className="axis-text"
                >
                  {Math.round(tick)}
                </text>
              </g>
            );
          })}

          {areaPath && <path d={areaPath} fill="url(#velocity-grad)" />}
          {linePath && (
            <path
              d={linePath}
              fill="none"
              stroke="var(--chart-1)"
              strokeWidth="2"
              strokeLinecap="round"
            />
          )}

          {coords.map((pt, i) => {
            const showLabel = i % labelStep === 0 || i === coords.length - 1;
            const isHovered = hoveredIdx === i;
            return (
              <g key={pt.key}>
                {showLabel && (
                  <text
                    x={pt.x}
                    y={height - 8}
                    textAnchor="middle"
                    className="axis-text"
                  >
                    {pt.shortLabel}
                  </text>
                )}
                {isHovered && (
                  <line
                    x1={pt.x}
                    y1={padT}
                    x2={pt.x}
                    y2={padT + plotH}
                    stroke="var(--muted-foreground)"
                    strokeOpacity="0.45"
                    strokeDasharray="3 3"
                  />
                )}
                {(pt.chapters > 0 || isHovered) && (
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={isHovered ? 4.5 : 2.8}
                    fill="var(--chart-1)"
                    stroke="var(--card)"
                    strokeWidth="2"
                  />
                )}
                <rect
                  x={pt.x - plotW / Math.max(2, coords.length * 2)}
                  y={padT}
                  width={plotW / Math.max(1, coords.length)}
                  height={plotH}
                  fill="transparent"
                  onMouseEnter={() => setHoveredIdx(i)}
                  onMouseLeave={() => setHoveredIdx(null)}
                />
              </g>
            );
          })}
        </svg>

        {hovered && (
          <div
            className="chart-tooltip"
            style={{
              left: `${Math.min(82, Math.max(12, (hovered.x / width) * 100))}%`,
            }}
          >
            <strong>{hovered.label}</strong>
            <span>
              {hovered.chapters} {hovered.chapters === 1 ? 'chapter' : 'chapters'} ·{' '}
              {hovered.events} {hovered.events === 1 ? 'event' : 'events'}
            </span>
          </div>
        )}
      </div>

      <div className="chart-footnote">
        <span>
          <strong className="num">{periodTotal}</strong>{' '}
          {periodTotal === 1 ? 'chapter' : 'chapters'} in the last {range} days
        </span>
        <span>
          Avg <strong className="num">{(periodTotal / range).toFixed(1)}</strong> / day
        </span>
      </div>
    </div>
  );
}

/* ---------------- Donut Breakdown Chart ---------------- */

export type DonutSlice = {
  label: string;
  value: number;
  color: string;
};

export function DonutChart({
  slices,
  centerLabel,
}: {
  slices: DonutSlice[];
  centerLabel: string;
}) {
  const [activeLabel, setActiveLabel] = useState<string | null>(null);

  const total = slices.reduce((s, x) => s + x.value, 0);
  const nonZero = slices.filter((s) => s.value > 0);
  const activeSlice = nonZero.find((s) => s.label === activeLabel) ?? null;

  const size = 156;
  const radius = 58;
  const strokeW = 18;
  const circumference = 2 * Math.PI * radius;

  let offset = 0;

  return (
    <div className="donut-layout">
      <div className="donut-svg-wrap">
        <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} role="img" aria-label={centerLabel}>
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="var(--muted)"
            strokeWidth={strokeW}
          />
          {nonZero.map((slice) => {
            const frac = total > 0 ? slice.value / total : 0;
            const dash = Math.max(0, frac * circumference - (nonZero.length > 1 ? 2.5 : 0));
            const currentOffset = offset;
            offset += frac * circumference;
            const isActive = activeLabel === slice.label;

            return (
              <circle
                key={slice.label}
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="none"
                stroke={slice.color}
                strokeWidth={isActive ? strokeW + 3 : strokeW}
                strokeDasharray={`${dash} ${circumference}`}
                strokeDashoffset={-currentOffset}
                strokeLinecap="butt"
                transform={`rotate(-90 ${size / 2} ${size / 2})`}
                opacity={activeLabel && !isActive ? 0.35 : 1}
                style={{ transition: 'opacity 140ms ease, stroke-width 140ms ease', cursor: 'pointer' }}
                onMouseEnter={() => setActiveLabel(slice.label)}
                onMouseLeave={() => setActiveLabel(null)}
              />
            );
          })}
        </svg>

        <div className="donut-center">
          <strong className="num">
            {activeSlice ? activeSlice.value : total}
          </strong>
          <span>{activeSlice ? activeSlice.label : centerLabel}</span>
        </div>
      </div>

      <div className="donut-legend">
        {nonZero.length === 0 ? (
          <p className="muted-copy">No series yet.</p>
        ) : (
          nonZero.map((slice) => {
            const pct = total > 0 ? Math.round((slice.value / total) * 100) : 0;
            const isActive = activeLabel === slice.label;
            return (
              <button
                key={slice.label}
                type="button"
                className={isActive ? 'legend-row active' : 'legend-row'}
                onMouseEnter={() => setActiveLabel(slice.label)}
                onMouseLeave={() => setActiveLabel(null)}
              >
                <span className="legend-dot" style={{ background: slice.color }} />
                <span className="legend-name">{slice.label}</span>
                <span className="legend-val num">
                  {slice.value} <small>{pct}%</small>
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

/* ---------------- 16-Week Activity Heatmap ---------------- */

export function ActivityHeatmap({
  byDay,
}: {
  byDay: Map<string, { chapters: number; events: number }>;
}) {
  const [tip, setTip] = useState<{ label: string; chapters: number; events: number } | null>(null);

  const weeks = useMemo(() => {
    const numWeeks = 16;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    // Align end to Saturday so columns are full Sun–Sat weeks
    const end = new Date(today.getTime());
    const start = new Date(end.getTime() - (numWeeks * 7 - 1 - (6 - end.getDay())) * 86400000);

    const grid: Array<Array<{ key: string; label: string; chapters: number; events: number; future: boolean }>> = [];
    const cursor = new Date(start.getTime());

    for (let w = 0; w < numWeeks; w++) {
      const col: Array<{ key: string; label: string; chapters: number; events: number; future: boolean }> = [];
      for (let d = 0; d < 7; d++) {
        const key = toDayKey(cursor);
        const stats = byDay.get(key) ?? { chapters: 0, events: 0 };
        col.push({
          key,
          label: cursor.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }),
          chapters: stats.chapters,
          events: stats.events,
          future: cursor.getTime() > today.getTime(),
        });
        cursor.setDate(cursor.getDate() + 1);
      }
      grid.push(col);
    }

    return grid;
  }, [byDay]);

  const maxVal = Math.max(
    1,
    ...weeks.flatMap((w) => w.map((cell) => cell.chapters)),
  );

  function levelFor(chapters: number, future: boolean): number {
    if (future) return -1;
    if (chapters === 0) return 0;
    const ratio = chapters / maxVal;
    if (ratio <= 0.25) return 1;
    if (ratio <= 0.5) return 2;
    if (ratio <= 0.75) return 3;
    return 4;
  }

  return (
    <div className="heatmap-wrap">
      <div className="heatmap-grid-scroll">
        <div className="heatmap-days" aria-hidden="true">
          <span>Mon</span>
          <span>Wed</span>
          <span>Fri</span>
        </div>
        <div className="heatmap-cols" role="img" aria-label="16-week reading activity heatmap">
          {weeks.map((week, wi) => (
            <div className="heatmap-col" key={wi}>
              {week.map((cell) => {
                const lvl = levelFor(cell.chapters, cell.future);
                return (
                  <button
                    key={cell.key}
                    type="button"
                    disabled={cell.future}
                    className={`heat-cell level-${lvl}`}
                    aria-label={`${cell.label}: ${cell.chapters} chapters`}
                    onMouseEnter={() =>
                      setTip({
                        label: cell.label,
                        chapters: cell.chapters,
                        events: cell.events,
                      })
                    }
                    onMouseLeave={() => setTip(null)}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>

      <div className="heatmap-footer">
        <span className="heatmap-tip">
          {tip
            ? `${tip.label} · ${tip.chapters} ${tip.chapters === 1 ? 'chapter' : 'chapters'} (${tip.events} ${tip.events === 1 ? 'event' : 'events'})`
            : 'Hover a day to inspect reading activity'}
        </span>
        <div className="heatmap-scale" aria-hidden="true">
          <span>Less</span>
          <i className="heat-cell level-0" />
          <i className="heat-cell level-1" />
          <i className="heat-cell level-2" />
          <i className="heat-cell level-3" />
          <i className="heat-cell level-4" />
          <span>More</span>
        </div>
      </div>
    </div>
  );
}

/* ---------------- Top Series Bar Chart ---------------- */

export function TopSeriesBars({
  series,
  onSelect,
}: {
  series: Series[];
  onSelect: (item: Series) => void;
}) {
  const ranked = useMemo(
    () =>
      [...series]
        .sort((a, b) => b.chapter - a.chapter)
        .slice(0, 6),
    [series],
  );

  const max = Math.max(1, ...ranked.map((s) => s.chapter));

  if (ranked.length === 0) {
    return <p className="muted-copy">Add series to compare chapter progress.</p>;
  }

  return (
    <div className="bars-list">
      {ranked.map((item, idx) => {
        const pct = Math.max(4, Math.round((item.chapter / max) * 100));
        const color = CHART_COLORS[idx % CHART_COLORS.length]!;
        return (
          <button
            type="button"
            className="bar-row"
            key={item.id}
            onClick={() => onSelect(item)}
          >
            <div className="bar-meta">
              <span className="bar-rank num">{String(idx + 1).padStart(2, '0')}</span>
              <span className="bar-title">{item.title}</span>
              <span className="bar-count num">Ch {item.chapter}</span>
            </div>
            <div className="bar-track">
              <div
                className="bar-fill"
                style={{ width: `${pct}%`, background: color }}
              />
            </div>
          </button>
        );
      })}
    </div>
  );
}

/* ---------------- Source Distribution ---------------- */

export function SourceBreakdown({ series }: { series: Series[] }) {
  const sources = useMemo(() => {
    const counts = new Map<string, number>();

    for (const item of series) {
      const urls = mergeCanonicalUrls(
        item.seriesUrls ?? [],
        item.seriesUrl,
        item.url ? extractSeriesUrl(item.url) : undefined,
      );
      if (urls.length === 0) {
        counts.set('Manual (no URL)', (counts.get('Manual (no URL)') ?? 0) + 1);
      } else {
        for (const u of urls) {
          const host = getSeriesHostname(u);
          counts.set(host, (counts.get(host) ?? 0) + 1);
        }
      }
    }

    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([host, count], i) => ({
        host,
        count,
        color: CHART_COLORS[i % CHART_COLORS.length]!,
      }));
  }, [series]);

  const total = sources.reduce((s, x) => s + x.count, 0);

  if (sources.length === 0) {
    return <p className="muted-copy">No tracked websites yet.</p>;
  }

  return (
    <div className="source-wrap">
      <div className="stacked-bar" role="img" aria-label="Tracked source distribution">
        {sources.map((src) => (
          <div
            key={src.host}
            className="stacked-seg"
            style={{
              width: `${(src.count / total) * 100}%`,
              background: src.color,
            }}
            title={`${src.host}: ${src.count}`}
          />
        ))}
      </div>
      <div className="source-list">
        {sources.map((src) => (
          <div className="source-row" key={src.host}>
            <span className="legend-dot" style={{ background: src.color }} />
            <span className="source-host">{src.host}</span>
            <span className="source-count num">
              {src.count} {src.count === 1 ? 'link' : 'links'}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
