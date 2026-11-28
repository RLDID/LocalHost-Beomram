import { Check } from 'lucide-react'
import { cn } from '@/lib/cn'

const steps = ['특보 확인', '지점 선택', '시간 전환'] as const

/** 시연 진행 단계. 발표자가 지금 어디까지 왔는지 한눈에 보이게 한다. */
export function StepTracker({ current }: { current: 0 | 1 | 2 }) {
  return (
    <ol className="flex items-center gap-2" aria-label="시연 단계">
      {steps.map((label, i) => {
        const done = i < current
        const active = i === current
        return (
          <li key={label} className="flex items-center gap-2">
            {i > 0 && (
              <span
                aria-hidden
                className={cn('h-px w-6', done || active ? 'bg-water-500' : 'bg-line')}
              />
            )}
            <span
              aria-current={active ? 'step' : undefined}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-semibold',
                active && 'bg-water-700 text-white',
                done && 'bg-water-50 text-water-700',
                !active && !done && 'bg-surface-2 text-muted',
              )}
            >
              <span
                className={cn(
                  'grid size-5 place-items-center rounded-full text-[11px] tabular-nums',
                  active ? 'bg-white/20' : done ? 'bg-water-100' : 'bg-line',
                )}
              >
                {done ? <Check aria-hidden className="size-3" strokeWidth={3} /> : i + 1}
              </span>
              {label}
            </span>
          </li>
        )
      })}
    </ol>
  )
}
