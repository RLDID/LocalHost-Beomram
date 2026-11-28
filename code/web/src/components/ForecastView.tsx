import type { UseQueryResult } from '@tanstack/react-query'
import { CircleSlash, Layers, MapPinOff, Wind } from 'lucide-react'
import type { ForecastResponse } from '@/api/schema'
import { describeDepth, describeExtent, describeLookupStatus, formatKstTime } from '@/lib/format'
import { DepthGauge } from './DepthGauge'
import { ErrorNotice } from './ErrorNotice'
import { Notice } from './Notice'
import { TimeSelector } from './TimeSelector'

interface Props {
  query: UseQueryResult<ForecastResponse>
  frameIndex: number
  onSelectFrame: (index: number) => void
}

export function ForecastView({ query, frameIndex, onSelectFrame }: Props) {
  if (query.isPending) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label="침수 예측 조회 중">
        <div className="skeleton h-11 w-full" />
        <div className="flex gap-4">
          <div className="skeleton h-[160px] w-[120px]" />
          <div className="flex-1 space-y-2 pt-4">
            <div className="skeleton h-3 w-24" />
            <div className="skeleton h-10 w-28" />
          </div>
        </div>
      </div>
    )
  }
  if (query.isError) return <ErrorNotice error={query.error} onRetry={() => query.refetch()} />

  const { data } = query
  const statusText = describeLookupStatus(data.status)
  if (statusText) {
    return (
      <Notice icon={<MapPinOff className="size-5" />} title={statusText}>
        다른 지점을 지도에서 눌러 다시 조회하세요.
      </Notice>
    )
  }

  const frame = data.frames[frameIndex]
  if (!frame) {
    return <Notice icon={<CircleSlash className="size-5" />} title="예측 프레임이 없습니다" />
  }

  const depth = describeDepth(frame)
  const extent = describeExtent(frame.extent)
  const time = formatKstTime(frame.valid_at)

  return (
    <div className="space-y-4">
      <TimeSelector frames={data.frames} index={frameIndex} onSelect={onSelectFrame} />

      <div className="flex items-end gap-4">
        <DepthGauge depth={depth} />
        <div className="min-w-0 flex-1 pb-3">
          <p className="text-[13px] font-medium text-muted">{time} 예상 수심 · 지면 기준</p>
          <p
            aria-live="polite"
            className={
              depth.kind === 'unavailable'
                ? 'mt-1 text-xl font-bold text-ink-soft'
                : 'mt-0.5 text-[44px] font-extrabold leading-none tracking-tight text-ink tabular-nums'
            }
          >
            {depth.label}
          </p>
          {depth.kind === 'range' && (
            <p className="mt-1.5 text-[13px] text-muted">정확한 값 대신 가능 범위로 예측했습니다</p>
          )}
          {depth.kind === 'unavailable' && (
            <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{depth.reason}</p>
          )}
          {frame.risk_types.includes('wind') && (
            <p className="mt-2 inline-flex items-center gap-1 rounded-full bg-surface-2 px-2.5 py-1 text-xs font-semibold text-ink-soft">
              <Wind aria-hidden className="size-3.5" /> 강풍 복합 위험
            </p>
          )}
        </div>
      </div>

      <p className="flex items-center gap-2 border-t border-line pt-3 text-[13px] text-ink-soft">
        <Layers aria-hidden className="size-4 text-muted" />
        {extent.label}
      </p>
    </div>
  )
}
