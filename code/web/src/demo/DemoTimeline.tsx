import type { Frame } from '@/api/schema'
import { cn } from '@/lib/cn'
import { GAUGE_MAX_M, depthColor } from '@/lib/depthScale'
import { describeDepth, formatKstTime } from '@/lib/format'

interface Props {
  frames: Frame[]
  index: number
  onSelect: (index: number) => void
}

/** 회차 안의 모든 예측 시각을 한 줄로 보여주는 시간대 띠. 막대 높이 = 예상 수심. */
export function DemoTimeline({ frames, index, onSelect }: Props) {
  return (
    <div role="tablist" aria-label="예측 시각" className="flex h-full items-end gap-3">
      {frames.map((f, i) => {
        const depth = describeDepth(f)
        const m =
          depth.kind === 'value' ? depth.depthM : depth.kind === 'range' ? depth.range[1] : 0
        const h = Math.max(6, (Math.min(m, GAUGE_MAX_M) / GAUGE_MAX_M) * 100)
        const selected = i === index
        return (
          <button
            key={f.valid_at}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onSelect(i)}
            className={cn(
              'press group flex h-full min-w-28 flex-1 items-end gap-3 rounded-[14px] border px-4 py-3 text-left',
              selected
                ? 'border-water-500 bg-water-50'
                : 'border-line bg-surface hover:bg-surface-2',
            )}
          >
            <span className="relative h-full w-3 overflow-hidden rounded-full bg-surface-2">
              <span
                className="absolute inset-x-0 bottom-0 rounded-full transition-all duration-500"
                style={{
                  height: depth.kind === 'unavailable' ? '0%' : `${h}%`,
                  background: depthColor(m),
                }}
              />
            </span>
            <span>
              <span
                className={cn(
                  'block text-[22px] font-bold tabular-nums',
                  selected ? 'text-ink' : 'text-ink-soft',
                )}
              >
                {formatKstTime(f.valid_at)}
              </span>
              <span className="block text-sm text-muted tabular-nums">{depth.label}</span>
            </span>
          </button>
        )
      })}
    </div>
  )
}
