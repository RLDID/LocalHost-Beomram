import { Map as MapIcon, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { ForecastResponse } from '@/api/schema'
import { frameDepthCm, waterLevelCm } from '@/lib/body'
import { cn } from '@/lib/cn'
import { depthColor } from '@/lib/depthScale'
import { describeLookupStatus, formatKstTime } from '@/lib/format'
import { peakFrame, peakNote } from '@/lib/peak'
import type { Place } from '@/store/usePlacesStore'
import { FixtureBadge } from '@/components/FixtureBadge'
import { KIND_LABEL } from './kinds'
import { PlaceIcon } from './PlaceIcon'

export interface PlaceForecast {
  data: ForecastResponse | undefined
  isPending: boolean
  isError: boolean
}

interface Props {
  place: Place
  forecast: PlaceForecast
  onShow: () => void
  onRemove: () => void
}

/** 내 장소 카드: 이름, 최고 예상 수심, 시간대별 막대, 지도에서 보기·삭제. */
export function PlaceCard({ place, forecast, onShow, onRemove }: Props) {
  const [confirming, setConfirming] = useState(false)
  const peak = peakFrame(forecast.data)
  const status = forecast.data ? describeLookupStatus(forecast.data.status) : null
  const frames = forecast.data?.status === 'ok' ? forecast.data.frames : []
  const wet = peak !== null && peak.cm > 0
  // 막대 높이 기준: 최고 수심과 50cm 중 큰 값 (작은 수심도 차이가 보이게)
  const scaleMax = Math.max(peak?.cm ?? 0, 50)

  return (
    <article className="rounded-[var(--radius-card)] bg-surface p-4 shadow-[var(--shadow-float)]">
      <div className="flex items-center gap-3">
        <span
          className={cn(
            'grid size-11 shrink-0 place-items-center rounded-[12px]',
            wet ? 'bg-water-50 text-water-700' : 'bg-surface-2 text-muted',
          )}
        >
          <PlaceIcon kind={place.kind} className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="flex items-center gap-2 text-[16px] font-bold">
            <span className="truncate">{place.name}</span>
            <FixtureBadge
              mode={forecast.data?.data_mode}
              className="shrink-0 px-2 py-0.5 text-[11px]"
            />
          </h3>
          <p className="text-[12px] text-muted tabular-nums">
            {KIND_LABEL[place.kind]} · {place.point.lat.toFixed(4)}, {place.point.lon.toFixed(4)}
          </p>
        </div>
        <div className="shrink-0 text-right">
          {forecast.isPending && <div className="skeleton h-6 w-14" />}
          {forecast.isError && <p className="text-[13px] text-alert">조회 실패</p>}
          {status && <p className="text-[13px] text-muted">{status}</p>}
          {!peak && frames.length > 0 && <p className="text-[13px] text-muted">수심 자료 없음</p>}
          {peak && (
            <>
              <p
                className={cn(
                  'text-xl font-extrabold tabular-nums',
                  wet ? 'text-water-700' : 'text-ink-soft',
                )}
              >
                {peak.depth.label}
              </p>
              <p className="text-[11px] text-muted">
                {wet ? `최고 ${formatKstTime(peak.frame.valid_at)} · ${peakNote(peak)}` : '물 없음'}
              </p>
            </>
          )}
        </div>
      </div>

      {frames.length > 0 && (
        <div className="mt-3 overflow-x-auto" aria-hidden>
          <div className="flex min-w-full items-end gap-1.5">
            {frames.map((f) => {
              // 미산출(null)은 0cm 막대로 그리지 않는다: 계산된 0cm와 자료 없음을 구분한다
              const cm = waterLevelCm(frameDepthCm(f))
              return (
                <span key={f.valid_at} className="flex min-w-14 flex-1 flex-col items-center gap-1">
                  <span className="flex h-9 w-full items-end">
                    {cm === null ? (
                      <span className="h-full w-full rounded-[4px] border border-dashed border-line" />
                    ) : (
                      <span
                        className="w-full rounded-[4px]"
                        style={{
                          height: `${Math.max(10, (Math.min(cm, scaleMax) / scaleMax) * 100)}%`,
                          background: depthColor(cm / 100),
                        }}
                      />
                    )}
                  </span>
                  <span className="whitespace-nowrap text-[10px] text-muted tabular-nums">
                    {formatKstTime(f.valid_at)}
                  </span>
                  <span className="whitespace-nowrap text-[10px] font-semibold text-ink-soft tabular-nums">
                    {frameDepthCm(f).label}
                  </span>
                </span>
              )
            })}
          </div>
        </div>
      )}

      <div className="mt-3 flex gap-2 border-t border-line pt-3">
        <button
          type="button"
          onClick={onShow}
          className="press inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-[var(--radius-control)] bg-surface-2 text-sm font-semibold text-ink hover:bg-line"
        >
          <MapIcon aria-hidden className="size-4" />
          지도에서 보기
        </button>
        {confirming ? (
          <>
            <button
              type="button"
              onClick={onRemove}
              className="press min-h-11 rounded-[var(--radius-control)] bg-alert px-3 text-sm font-bold text-white"
            >
              삭제
            </button>
            <button
              type="button"
              onClick={() => setConfirming(false)}
              className="press min-h-11 rounded-[var(--radius-control)] px-3 text-sm font-semibold text-ink-soft hover:bg-surface-2"
            >
              취소
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => setConfirming(true)}
            aria-label={`${place.name} 삭제`}
            className="press grid min-h-11 w-11 place-items-center rounded-[var(--radius-control)] text-muted hover:bg-surface-2 hover:text-alert"
          >
            <Trash2 aria-hidden className="size-4" />
          </button>
        )}
      </div>
    </article>
  )
}
