import type { UseQueryResult } from '@tanstack/react-query'
import { Crosshair, Info, LocateFixed, LocateOff, MapPinOff, Star, Waves, Wind } from 'lucide-react'
import type { Alert, DataMode, ForecastResponse, Frame, Point } from '@/api/schema'
import { ErrorNotice } from '@/components/ErrorNotice'
import { DepthLegend } from '@/components/MapLegend'
import { bodyPartFor, frameDepthCm } from '@/lib/body'
import { describeExtent, describeLookupStatus, formatKstTime } from '@/lib/format'

interface Props {
  point: Point | null
  forecast: UseQueryResult<ForecastResponse>
  frame: Frame | null
  dataMode: DataMode | undefined
  activeAlerts: Alert[]
  locationFailed: boolean
  onLocate: () => void
  onDemo: () => void
  /** 고른 위치를 내 장소로 저장 */
  onSave: () => void
}

/** 지도 왼쪽 위 수치 카드: 시간당 강수량, 예상 침수 깊이. 지점 선택 전에는 시작 안내. */
export function StatCard(props: Props) {
  const { point, forecast, frame, dataMode, locationFailed, onLocate, onDemo, onSave } = props

  if (!point) {
    return (
      <div className="w-full rounded-[var(--radius-card)] bg-surface p-4 shadow-[var(--shadow-float)]">
        <p className="text-[17px] font-bold leading-snug">어디의 침수 위험을 볼까요?</p>
        <p className="mt-1 text-[13px] text-muted">
          지도를 누르거나 아래 버튼으로 위치를 고르세요.
        </p>
        {locationFailed && (
          <p className="mt-2 rounded-[10px] bg-[#fff6db] p-2.5 text-[13px] text-fixture-ink">
            위치를 가져올 수 없습니다. 지도에서 지점을 눌러 선택하세요.
          </p>
        )}
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onLocate}
            className="press inline-flex min-h-11 items-center justify-center gap-1.5 rounded-[var(--radius-control)] bg-water-700 text-sm font-bold text-white hover:bg-water-900"
          >
            <LocateFixed aria-hidden className="size-4" />내 위치
          </button>
          <button
            type="button"
            onClick={onDemo}
            className="press inline-flex min-h-11 items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-line text-sm font-semibold text-ink-soft hover:bg-surface-2"
          >
            <Crosshair aria-hidden className="size-4" />
            시연 지점
          </button>
        </div>
      </div>
    )
  }

  const statusText = forecast.isSuccess ? describeLookupStatus(forecast.data.status) : null
  const depth = frame ? frameDepthCm(frame) : null
  const extent = frame ? describeExtent(frame.extent) : null

  return (
    <div className="w-full divide-y divide-line rounded-[var(--radius-card)] bg-surface shadow-[var(--shadow-float)]">
      {locationFailed && (
        <p className="flex items-start gap-2 rounded-t-[var(--radius-card)] bg-[#fff6db] px-4 py-2.5 text-[13px] text-fixture-ink">
          <LocateOff aria-hidden className="mt-0.5 size-4 shrink-0" />
          위치를 가져올 수 없습니다. 지도에서 지점을 눌러 선택하세요.
        </p>
      )}

      <Row
        icon={<Waves className="size-7" />}
        label={frame ? `${formatKstTime(frame.valid_at)} 예상 침수 깊이` : '예상 침수 깊이'}
      >
        {forecast.isPending && <div className="skeleton mt-1 h-8 w-24" />}
        {forecast.isError && (
          <div className="mt-1">
            <ErrorNotice error={forecast.error} onRetry={() => forecast.refetch()} />
          </div>
        )}
        {statusText && (
          <span className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-ink-soft">
            <MapPinOff aria-hidden className="size-4" />
            {statusText}
          </span>
        )}
        {forecast.isSuccess && !statusText && !frame && (
          <span className="mt-1 block text-sm font-semibold text-ink-soft">예측 시각이 없어요</span>
        )}
        {depth && (
          <>
            <span
              aria-live="polite"
              className={
                depth.kind === 'unavailable'
                  ? 'text-lg font-bold text-ink-soft'
                  : 'text-[30px] font-extrabold leading-none text-water-700 tabular-nums'
              }
            >
              {depth.label}
            </span>
            <span className="mt-1 block text-[13px] text-muted">
              {depth.kind === 'value' && bodyPartFor(depth.cm)}
              {depth.kind === 'range' && '가능 범위로 예측'}
              {depth.kind === 'unavailable' && depth.reason}
            </span>
            {/* 주변 침수 범위는 지점 수심(quality)과 별개로 판정한다 */}
            {extent && <span className="mt-0.5 block text-[13px] text-muted">{extent.label}</span>}
            {frame?.risk_types.includes('wind') && (
              <span className="mt-2 inline-flex items-center gap-1 rounded-full bg-surface-2 px-2.5 py-1 text-xs font-semibold text-ink-soft">
                <Wind aria-hidden className="size-3.5" />
                강풍 복합 위험
              </span>
            )}
          </>
        )}
      </Row>

      {extent?.kind === 'present' && (
        <div className="px-4 py-2.5">
          <DepthLegend />
        </div>
      )}

      <div className="flex items-center gap-2 px-4 py-1.5">
        <p className="flex min-w-0 flex-1 items-center gap-1.5 text-[12px] text-muted">
          <Info aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">
            {dataMode === 'fixture'
              ? '가상 시나리오 · 시연 데이터'
              : dataMode === 'live'
                ? '실시간 예측'
                : '자료 확인 중'}
          </span>
        </p>
        <button
          type="button"
          onClick={onSave}
          className="press inline-flex min-h-11 shrink-0 items-center gap-1 rounded-[10px] px-2 text-[13px] font-semibold text-water-700 hover:bg-water-50"
        >
          <Star aria-hidden className="size-4" />
          저장
        </button>
      </div>
    </div>
  )
}

function Row({
  icon,
  label,
  children,
}: {
  icon: React.ReactNode
  label: string
  children: React.ReactNode
}) {
  return (
    <div className="flex items-start gap-3 px-4 py-3.5">
      <span aria-hidden className="mt-1 text-water-500">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-semibold text-ink-soft">{label}</p>
        <div className="mt-1">{children}</div>
      </div>
    </div>
  )
}
