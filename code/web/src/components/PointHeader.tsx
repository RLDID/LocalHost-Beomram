import { Crosshair, MapPinned } from 'lucide-react'
import type { Point } from '@/api/schema'
import { DEMO_POINT } from '@/store/useViewStore'

const same = (a: Point, b: Point) => a.lat === b.lat && a.lon === b.lon

interface Props {
  point: Point | null
  /** '시연 지점' 버튼이 고르는 위치(현재 위치 또는 demo-01) */
  demoPoint: Point
  onDemo: () => void
}

export function PointHeader({ point, demoPoint, onDemo }: Props) {
  const title = !point
    ? '지점을 골라 주세요'
    : same(point, demoPoint)
      ? same(demoPoint, DEMO_POINT)
        ? '공통 시연 지점'
        : '내 위치 · 시연 지점'
      : '선택한 지점'
  return (
    <div className="flex items-center gap-3">
      <span className="grid size-10 shrink-0 place-items-center rounded-full bg-water-50 text-water-700">
        <MapPinned aria-hidden className="size-5" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[15px] font-bold text-ink">{title}</p>
        <p className="truncate text-xs text-muted tabular-nums">
          {point
            ? `${point.lat.toFixed(4)}, ${point.lon.toFixed(4)}`
            : '지도를 누르거나 내 위치를 사용하세요'}
        </p>
      </div>
      <button
        type="button"
        onClick={onDemo}
        className="press inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm font-semibold text-ink-soft hover:bg-surface-2"
      >
        <Crosshair aria-hidden className="size-4" />
        시연 지점
      </button>
    </div>
  )
}
