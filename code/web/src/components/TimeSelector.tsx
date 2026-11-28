import type { Frame } from '@/api/schema'
import { cn } from '@/lib/cn'
import { formatKstTime } from '@/lib/format'

interface Props {
  frames: Frame[]
  index: number
  onSelect: (index: number) => void
}

/** 같은 회차 안의 예측 시각. 바꾸면 지도와 3D가 함께 바뀐다. */
export function TimeSelector({ frames, index, onSelect }: Props) {
  return (
    <div
      role="tablist"
      aria-label="예측 시각"
      className="flex gap-1 rounded-[14px] bg-surface-2 p-1"
    >
      {frames.map((f, i) => {
        const selected = i === index
        return (
          <button
            key={f.valid_at}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onSelect(i)}
            className={cn(
              'press min-h-11 flex-1 rounded-[10px] px-3 text-[15px] font-semibold tabular-nums',
              selected
                ? 'bg-surface text-ink shadow-[0_1px_3px_rgb(14_23_38/0.14)]'
                : 'text-muted hover:text-ink',
            )}
          >
            {formatKstTime(f.valid_at)}
          </button>
        )
      })}
    </div>
  )
}
