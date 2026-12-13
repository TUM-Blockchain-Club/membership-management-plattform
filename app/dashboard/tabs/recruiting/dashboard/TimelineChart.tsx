'use client'

// Applications over time: cumulative total (line + wash) above new applications per day
// (columns), sharing one day axis. Two panels instead of a dual axis. The closing date is a dashed
// reference line through both. Crosshair + tooltip on hover, arrow keys on focus, and a table view.
import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { formatDay, formatInteger, formatLongDay, plural } from './format'
import type { TimelineDay } from './metrics'
import { DashboardCard, VIZ } from './parts'

const PAD = { left: 30, right: 10, top: 18 }
const TOTAL_HEIGHT = 112
const GAP = 14
const DAILY_HEIGHT = 52
const AXIS_HEIGHT = 22
const HEIGHT = PAD.top + TOTAL_HEIGHT + GAP + DAILY_HEIGHT + AXIS_HEIGHT

/** 0, and a round top value with 2–4 steps. */
function niceTicks(max: number): number[] {
  if (max <= 0) return [0, 1]
  const rough = max / 3
  const magnitude = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 5, 10].map((factor) => factor * magnitude).find((value) => value >= rough) ?? magnitude * 10
  const ticks = [0]
  while (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step)
  return ticks
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(640)
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const update = () => setWidth(Math.max(260, Math.round(node.getBoundingClientRect().width)))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return { ref, width }
}

export function TimelineChart({ days, closesOn, total }: { days: TimelineDay[]; closesOn: string; total: number }) {
  const { ref, width } = useWidth()
  const [active, setActive] = useState<number | null>(null)

  const n = days.length
  const plotWidth = width - PAD.left - PAD.right
  const band = n ? plotWidth / n : plotWidth
  const xCenter = (index: number) => PAD.left + index * band + band / 2
  const totalTicks = niceTicks(days.at(-1)?.cumulative ?? 0)
  const totalMax = totalTicks.at(-1) as number
  const dailyMax = Math.max(1, ...days.map((day) => day.count))
  const yTotal = (value: number) => PAD.top + TOTAL_HEIGHT - (value / totalMax) * TOTAL_HEIGHT
  const dailyBase = PAD.top + TOTAL_HEIGHT + GAP + DAILY_HEIGHT
  const barWidth = Math.max(1, Math.min(24, band - 2))
  const closesIndex = days.findIndex((day) => day.date === closesOn)
  // The window closes at the end of that day: the line sits on the band's right edge.
  const closesX = closesIndex >= 0 ? PAD.left + (closesIndex + 1) * band : null

  const pick = useCallback((event: PointerEvent<SVGRectElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const index = Math.floor((event.clientX - box.left) / band)
    setActive(Math.max(0, Math.min(n - 1, index)))
  }, [band, n])

  const onKey = (event: KeyboardEvent<SVGSVGElement>) => {
    if (!n) return
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault()
      const step = event.key === 'ArrowRight' ? 1 : -1
      setActive((current) => Math.max(0, Math.min(n - 1, (current ?? (step > 0 ? -1 : n)) + step)))
    } else if (event.key === 'Escape') setActive(null)
  }

  // Day labels: first, last and the closing day, plus evenly spaced ones that do not collide.
  const labelIndexes: number[] = []
  if (n) {
    const fixed = [0, n - 1, ...(closesIndex >= 0 ? [closesIndex] : [])]
    const step = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(plotWidth / 70))))
    const candidates = [...fixed, ...Array.from({ length: n }, (_, index) => index).filter((index) => index % step === 0)]
    for (const index of candidates) {
      if (labelIndexes.includes(index)) continue
      if (labelIndexes.every((other) => Math.abs(xCenter(other) - xCenter(index)) >= 52)) labelIndexes.push(index)
    }
  }

  const linePath = days.map((day, index) => `${index ? 'L' : 'M'}${xCenter(index).toFixed(1)},${yTotal(day.cumulative).toFixed(1)}`).join(' ')
  const areaPath = n
    ? `${linePath} L${xCenter(n - 1).toFixed(1)},${yTotal(0)} L${xCenter(0).toFixed(1)},${yTotal(0)} Z`
    : ''
  const activeDay = active !== null ? days[active] : null
  const tooltipLeft = active !== null ? Math.min(Math.max(xCenter(active), 70), width - 70) : 0

  return (
    <DashboardCard
      id="timeline"
      title="Applications over time"
      description={n ? `${plural(total, 'application')} so far; new per day below the running total.` : undefined}
    >
      {n === 0 ? (
        <p className="text-sm text-muted-foreground">No applications yet. The chart starts when applications open.</p>
      ) : (
        <div className="flex flex-col gap-2">
          <div ref={ref} className="relative w-full">
            <svg
              width={width}
              height={HEIGHT}
              role="img"
              aria-label={`Applications per day from ${formatLongDay(days[0].date)} to ${formatLongDay(days[n - 1].date)}; ${plural(total, 'application')} in total. Use the table below for every value.`}
              tabIndex={0}
              onKeyDown={onKey}
              onBlur={() => setActive(null)}
              className="block rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {/* Gridlines and y ticks for the running total */}
              {totalTicks.map((tick) => (
                <g key={tick}>
                  <line x1={PAD.left} x2={width - PAD.right} y1={yTotal(tick)} y2={yTotal(tick)} stroke={tick === 0 ? VIZ.axis : VIZ.grid} strokeWidth={1} />
                  <text x={PAD.left - 6} y={yTotal(tick)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-[10px] tabular-nums">{formatInteger(tick)}</text>
                </g>
              ))}
              <text x={PAD.left} y={PAD.top - 7} className="fill-muted-foreground text-[10px]">Total</text>
              <path d={areaPath} fill={VIZ.series1} fillOpacity={0.1} />
              <path d={linePath} fill="none" stroke={VIZ.series1} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
              <circle cx={xCenter(n - 1)} cy={yTotal(days[n - 1].cumulative)} r={4} fill={VIZ.series1} stroke="var(--card)" strokeWidth={2} />

              {/* New per day */}
              <text x={PAD.left} y={dailyBase - DAILY_HEIGHT - 4} className="fill-muted-foreground text-[10px]">New per day</text>
              <text x={PAD.left - 6} y={dailyBase - DAILY_HEIGHT + 8} textAnchor="end" className="fill-muted-foreground text-[10px] tabular-nums">{formatInteger(dailyMax)}</text>
              <line x1={PAD.left} x2={width - PAD.right} y1={dailyBase} y2={dailyBase} stroke={VIZ.axis} strokeWidth={1} />
              {days.map((day, index) => {
                if (!day.count) return null
                const height = Math.max(2, (day.count / dailyMax) * DAILY_HEIGHT)
                const x = xCenter(index) - barWidth / 2
                const radius = Math.min(4, barWidth / 2, height)
                const top = dailyBase - height
                return (
                  <path
                    key={day.date}
                    d={`M${x},${dailyBase} V${top + radius} Q${x},${top} ${x + radius},${top} H${x + barWidth - radius} Q${x + barWidth},${top} ${x + barWidth},${top + radius} V${dailyBase} Z`}
                    fill={VIZ.series1}
                    fillOpacity={active === null || active === index ? 1 : 0.55}
                  />
                )
              })}

              {/* Closing date reference line */}
              {closesX !== null && (
                <g>
                  <line x1={closesX} x2={closesX} y1={PAD.top - 2} y2={dailyBase} stroke="currentColor" className="text-muted-foreground" strokeWidth={1.5} strokeDasharray="6 4" />
                  <text
                    x={closesX + (closesX > width - 90 ? -4 : 4)}
                    y={PAD.top + 8}
                    textAnchor={closesX > width - 90 ? 'end' : 'start'}
                    className="fill-muted-foreground text-[10px]"
                  >
                    Closes {formatDay(closesOn)}
                  </text>
                </g>
              )}

              {/* Day axis */}
              {labelIndexes.map((index) => (
                <text key={index} x={xCenter(index)} y={dailyBase + 15} textAnchor={index === 0 ? 'start' : index === n - 1 ? 'end' : 'middle'} dx={index === 0 ? -band / 2 : index === n - 1 ? band / 2 : 0} className="fill-muted-foreground text-[10px]">
                  {formatDay(days[index].date)}
                </text>
              ))}

              {/* Crosshair */}
              {active !== null && (
                <line x1={xCenter(active)} x2={xCenter(active)} y1={PAD.top} y2={dailyBase} stroke="var(--foreground)" strokeOpacity={0.35} strokeWidth={1} pointerEvents="none" />
              )}
              {active !== null && (
                <circle cx={xCenter(active)} cy={yTotal(days[active].cumulative)} r={4} fill={VIZ.series1} stroke="var(--card)" strokeWidth={2} pointerEvents="none" />
              )}
              <rect
                x={PAD.left}
                y={PAD.top}
                width={plotWidth}
                height={dailyBase - PAD.top}
                fill="transparent"
                onPointerMove={pick}
                onPointerDown={pick}
                onPointerLeave={() => setActive(null)}
              />
            </svg>
            {activeDay && (
              <div
                role="status"
                className="pointer-events-none absolute top-0 z-10 -translate-x-1/2 rounded-md bg-popover px-2.5 py-1.5 text-xs shadow-md ring-1 ring-foreground/10"
                style={{ left: tooltipLeft }}
              >
                <div className="font-medium text-foreground">{formatLongDay(activeDay.date)}</div>
                <div className="flex items-center gap-1.5 text-muted-foreground">
                  <span aria-hidden className="h-0.5 w-3 rounded-full" style={{ backgroundColor: VIZ.series1 }} />
                  <span className="font-semibold text-foreground tabular-nums">{formatInteger(activeDay.count)}</span> new
                </div>
                <div className="flex items-center gap-1.5 text-muted-foreground">
                  <span aria-hidden className="h-0.5 w-3 rounded-full" style={{ backgroundColor: VIZ.series1 }} />
                  <span className="font-semibold text-foreground tabular-nums">{formatInteger(activeDay.cumulative)}</span> total
                </div>
              </div>
            )}
          </div>
          <details className="text-sm">
            <summary className="w-fit cursor-pointer rounded-sm text-xs text-muted-foreground transition-colors duration-100 hover:text-foreground">Show as table</summary>
            <div className="mt-2 max-h-64 overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-card text-muted-foreground">
                  <tr><th className="py-1 text-left font-medium">Day</th><th className="py-1 text-right font-medium">New</th><th className="py-1 text-right font-medium">Total</th></tr>
                </thead>
                <tbody className="tabular-nums">
                  {days.map((day) => (
                    <tr key={day.date} className="border-t border-border">
                      <td className="py-1">{formatLongDay(day.date)}{day.date === closesOn && <span className="text-muted-foreground"> · closes</span>}</td>
                      <td className="py-1 text-right">{formatInteger(day.count)}</td>
                      <td className="py-1 text-right">{formatInteger(day.cumulative)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </div>
      )}
    </DashboardCard>
  )
}
