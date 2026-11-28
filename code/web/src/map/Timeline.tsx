import { Pause, Play } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Frame } from '@/api/schema'
import { cn } from '@/lib/cn'
import { formatKstTime } from '@/lib/format'

interface Props {
  frames: Frame[]
  index: number
  onSelect: (index: number) => void
}

const relLabel = (frames: Frame[], i: number) => {
  if (i === 0) return '첫 예측'
  const h = (Date.parse(frames[i].valid_at) - Date.parse(frames[0].valid_at)) / 3_600_000
  return `+${Number(h.toFixed(1))}시간`
}

/** 아래 시간 막대. 같은 회차의 프레임을 고르고, 재생하면 1.5초마다 다음 시각으로 넘어간다. */
export function Timeline({ frames, index, onSelect }: Props) {
  const [playing, setPlaying] = useState(false)

  useEffect(() => {
    if (!playing || frames.length < 2) return
    const id = window.setInterval(() => onSelect((index + 1) % frames.length), 1500)
    return () => window.clearInterval(id)
  }, [playing, index, frames.length, onSelect])

  const pct = frames.length > 1 ? (index / (frames.length - 1)) * 100 : 0

  return (
    <div className="flex items-center gap-4 rounded-[var(--radius-card)] bg-surface px-4 py-3 shadow-[var(--shadow-float)] md:px-6">
      <button
        type="button"
        onClick={() => setPlaying((p) => !p)}
        disabled={frames.length < 2}
        aria-label={playing ? '재생 멈춤' : '시간대 재생'}
        className="press grid size-12 shrink-0 place-items-center rounded-full bg-water-700 text-white hover:bg-water-900 disabled:opacity-40"
      >
        {playing ? (
          <Pause aria-hidden className="size-5" />
        ) : (
          <Play aria-hidden className="ml-0.5 size-5" />
        )}
      </button>
      {/* 프레임이 많아 폭이 모자라면 가로로 스크롤한다 (좁은 모바일에서도 뒤쪽 시각을 고를 수 있게) */}
      <div className="min-w-0 flex-1 overflow-x-auto pt-1">
        <div className="relative min-w-max">
          <div className="absolute inset-x-3 top-[13px] h-1 rounded-full bg-surface-2">
            <div
              className="h-1 rounded-full bg-water-500 transition-all duration-500"
              style={{ width: `${pct}%` }}
            />
          </div>
          <div
            role="tablist"
            aria-label="예측 시각"
            className="relative flex justify-between gap-2"
          >
            {frames.map((f, i) => {
              const selected = i === index
              return (
                <button
                  key={f.valid_at}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => {
                    setPlaying(false)
                    onSelect(i)
                  }}
                  className="group flex min-w-14 flex-col items-center gap-1.5"
                >
                  <span
                    className={cn(
                      'size-[22px] rounded-full border-[3px] bg-surface transition-colors',
                      selected
                        ? 'border-water-700 ring-4 ring-water-100'
                        : 'border-water-300 group-hover:border-water-500',
                    )}
                  />
                  <span
                    className={cn(
                      'rounded-full px-2.5 py-0.5 text-sm font-bold tabular-nums',
                      selected ? 'bg-water-700 text-white' : 'text-ink-soft',
                    )}
                  >
                    {formatKstTime(f.valid_at)}
                  </span>
                  <span className="text-[11px] text-muted">{relLabel(frames, i)}</span>
                </button>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
