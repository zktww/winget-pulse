import { useState, type PointerEvent } from 'react';

const DAY = 86_400_000;
const dateOf = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);
const shortDate = (day: number) => dateOf(day).slice(5).replace('-', '/');
const number = (value: number) => value.toLocaleString('en-US');

export function RankTrend({ points, locale }: {
  points: { at: string; rank: number }[];
  locale: 'zh' | 'en';
}) {
  const zh = locale === 'zh';
  const [days, setDays] = useState(7);
  const [selectedDay, select] = useState<number | null>(null);
  const today = Math.floor(Date.now() / DAY);
  const start = today - days + 1;
  const series = points.map(p => ({ day: Math.floor(Date.parse(p.at) / DAY), rank: p.rank }))
    .filter(p => p.day >= start && p.day <= today && Number.isSafeInteger(p.rank) && p.rank > 0);
  const first = series[0];
  const last = series.at(-1);
  const change = first && last ? first.rank - last.rank : 0;
  const gaps = first && last ? last.day - first.day + 1 - series.length : 0;
  const delta = number(Math.abs(change));
  const movement = change > 0 ? (zh ? `净前进 ${delta} 位` : `Up ${delta} ${change === 1 ? 'place' : 'places'}`)
    : change < 0 ? (zh ? `净后退 ${delta} 位` : `Down ${delta} ${change === -1 ? 'place' : 'places'}`)
    : (zh ? '排名持平' : 'No net change');

  // A fixed UTC time axis keeps sparse samples in their actual date slots.
  const best = Math.min(...series.map(p => p.rank));
  const worst = Math.max(...series.map(p => p.rank));
  const x = (day: number) => `${100 * (day - start) / (days - 1)}%`;
  const y = (rank: number) => best === worst ? '50%' : `${10 + 80 * (rank - best) / (worst - best)}%`;
  const index = series.findIndex(p => p.day === selectedDay);
  const cursor = index < 0 ? series.length - 1 : index;
  const active = series[cursor];
  const title = zh ? '排名趋势' : 'Rank history';
  const readout = active ? `${dateOf(active.day)} UTC · #${number(active.rank)}` : '';

  function inspect(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const day = start + (event.clientX - rect.left) / rect.width * (days - 1);
    select(series.reduce((a, b) => Math.abs(day - a.day) < Math.abs(day - b.day) ? a : b).day);
  }

  return (
    <section aria-label={title} className="mt-4 rounded-3xl bg-[var(--s1)] px-4 sm:px-6 py-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h2 className="text-sm font-semibold">{title}</h2>
        <div className="flex gap-1" role="group" aria-label={zh ? '观测时段' : 'Observation window'}>
          {[7, 30].map(n => (
            <button key={n} type="button" aria-pressed={n === days}
              onClick={() => { setDays(n); select(null); }}
              className={`cursor-pointer text-xs font-medium px-3 py-2 rounded-full ${days === n ? 'tint-brand' : 'text-[var(--muted)]'}`}>
              {n} {zh ? '天' : 'days'}
            </button>
          ))}
        </div>
      </div>
      {series.length < 2 ? (
        <p className="mt-2 text-xs leading-5 text-[var(--muted)]">
          {last ? <><span className="mono text-[var(--ink)]">{readout}</span> · {zh
            ? '已观测 1 天，有第二天的记录后即可查看变化。'
            : 'One day recorded. Another day of data will show the change.'}</>
            : (zh ? '这段时间暂无有效排名记录。' : 'No verified ranks in this period.')}
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1.5 mt-2 text-xs">
            <strong className="text-base num">{movement}</strong>
            <span className="text-[var(--muted)]">{zh ? `观测 ${series.length} 天` : `${series.length} days observed`}</span>
            <span className="sm:ml-auto mono text-[var(--brand)]">{readout}</span>
          </div>
          <div className="mt-3 mr-1 flex gap-3 mono num text-[11px] text-[var(--muted)]">
            <div aria-hidden="true" className="relative h-24 text-right">
              <span className="invisible">#{number(worst)}</span>
              <div className="absolute right-0 -translate-y-1/2" style={{top: y(best)}}>#{number(best)}</div>
              {best !== worst && <div className="absolute right-0 top-[90%] -translate-y-1/2">#{number(worst)}</div>}
            </div>
            <div className="min-w-0 flex-1">
              <div role="slider" tabIndex={0} aria-label={zh ? '按日期查看排名' : 'Explore ranks by date'}
                aria-valuemin={1} aria-valuemax={series.length} aria-valuenow={cursor + 1} aria-valuetext={readout}
                className="h-24 cursor-crosshair touch-pan-y rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--brand)]"
                onKeyDown={event => {
                  const next = event.key === 'Home' ? 0 : event.key === 'End' ? series.length - 1
                    : ['ArrowRight', 'ArrowUp'].includes(event.key) ? cursor + 1
                    : ['ArrowLeft', 'ArrowDown'].includes(event.key) ? cursor - 1 : null;
                  if (next == null) return;
                  event.preventDefault();
                  select(series[Math.max(0, Math.min(series.length - 1, next))].day);
                }}
                onPointerDown={event => {
                  event.currentTarget.setPointerCapture(event.pointerId);
                  inspect(event);
                }}
                onPointerMove={inspect}>
                <svg width="100%" height="100%" className="overflow-visible" aria-hidden="true">
                  {[10, 50, 90].map(n => <line key={n} x2="100%" y1={`${n}%`} y2={`${n}%`} stroke="var(--line)" />)}
                  <line x1={x(active.day)} x2={x(active.day)} y2="100%" stroke="var(--brand)" strokeDasharray="3 3" opacity=".55" />
                  {series.map(({ day, rank }, i) => {
                    const prev = series[i - 1];
                    return <g key={day}>
                      {prev && day - prev.day === 1 && (
                        <line x1={x(prev.day)} y1={y(prev.rank)} x2={x(day)} y2={y(rank)} stroke="var(--brand)" strokeWidth="2" />
                      )}
                      <circle cx={x(day)} cy={y(rank)} r={days === 7 ? 3 : 2} fill="var(--brand)" />
                    </g>;
                  })}
                  <circle cx={x(active.day)} cy={y(active.rank)} r="5" fill="var(--brand)" stroke="var(--s1)" strokeWidth="2" />
                </svg>
              </div>
              <div aria-hidden="true" className="mt-1 flex justify-between">
                <span>{shortDate(start)}</span><span>{shortDate(today)}</span>
              </div>
            </div>
          </div>
          <p className="mt-2 text-xs text-[var(--muted)] leading-5">
            {zh ? '排名越靠前，位置越高。拖动或用方向键查看记录。' : 'Higher points are closer to the front. Drag or use the arrow keys to explore.'}
            {gaps > 0 && (zh ? ` 中间缺少 ${gaps} 天记录，图中留空。` : ` Gaps mark ${gaps} missing ${gaps === 1 ? 'day' : 'days'} between observations.`)}
          </p>
        </>
      )}
    </section>
  );
}
