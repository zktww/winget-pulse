import type { DailyThroughputPoint } from '../../shared/types';

export function ThroughputChart({ series }: { series: DailyThroughputPoint[] }) {
  if (series.length === 0) {
    return (
      <div className="h-36 flex items-center justify-center text-xs text-[var(--muted)]">
        暂无吞吐趋势数据
      </div>
    );
  }

  const maxVal = Math.max(
    60,
    ...series.map((d) => Math.max(d.mergedCount, d.openedCount))
  );
  const groupWidth = 54;
  const svgWidth = series.length * groupWidth + 28;
  const chartHeight = 128;

  return (
    <div className="w-full overflow-x-auto pt-1">
      <svg viewBox={`0 0 ${svgWidth} ${chartHeight + 26}`} className="w-full min-w-[330px] h-auto">
        <line
          x1={14}
          y1={chartHeight}
          x2={svgWidth - 8}
          y2={chartHeight}
          stroke="var(--border)"
          strokeWidth={1}
        />
        <line
          x1={14}
          y1={Math.round(chartHeight / 2)}
          x2={svgWidth - 8}
          y2={Math.round(chartHeight / 2)}
          stroke="var(--border)"
          strokeDasharray="3 3"
          strokeWidth={1}
        />

        {series.map((point, idx) => {
          const xBase = 20 + idx * groupWidth;
          const hMerged = Math.max(4, Math.round((point.mergedCount / maxVal) * (chartHeight - 26)));
          const hOpened = Math.max(4, Math.round((point.openedCount / maxVal) * (chartHeight - 26)));
          const yMerged = chartHeight - hMerged;
          const yOpened = chartHeight - hOpened;

          return (
            <g key={point.date}>
              <title>{`${point.date} · Merged: ${point.mergedCount} | Opened: ${point.openedCount}`}</title>
              <rect
                x={xBase}
                y={yMerged}
                width={14}
                height={hMerged}
                rx={3}
                fill="var(--success)"
              />
              <rect
                x={xBase + 16}
                y={yOpened}
                width={14}
                height={hOpened}
                rx={3}
                fill="var(--primary)"
                opacity={0.72}
              />
              <text
                x={xBase + 15}
                y={chartHeight + 17}
                textAnchor="middle"
                fill="var(--muted)"
                fontSize={12}
              >
                {point.label}
              </text>
              <text
                x={xBase + 7}
                y={Math.max(12, yMerged - 5)}
                textAnchor="middle"
                fill="var(--fg)"
                fontSize={12}
                fontFamily="monospace"
              >
                {point.mergedCount}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
