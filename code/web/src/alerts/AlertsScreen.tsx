import type { UseQueryResult } from '@tanstack/react-query'
import { BellOff, ChevronRight, Star, TriangleAlert } from 'lucide-react'
import type { AlertsResponse, Point } from '@/api/schema'
import { usePlaceForecasts } from '@/api/usePlaceForecasts'
import { ErrorNotice } from '@/components/ErrorNotice'
import { alertLevelOf } from '@/lib/alertLevel'
import { alertStateLabel, alertTypeLabel } from '@/lib/alerts'
import { cn } from '@/lib/cn'
import { describeLookupStatus, formatKstDateTime, formatKstTime } from '@/lib/format'
import { peakFrame, peakNote } from '@/lib/peak'
import { PlaceIcon } from '@/places/PlaceIcon'
import { DEMO_POINT } from '@/store/useViewStore'
import { usePlacesStore } from '@/store/usePlacesStore'

interface Props {
  query: UseQueryResult<AlertsResponse>
  /** 특보를 조회한 기준 위치 */
  basePoint: Point
  /** 누른 특보를 상세 맨 앞에 보여준다 */
  onOpenDetail: (alertId?: string) => void
  onGoPlaces: () => void
  onShowOnMap: (p: Point) => void
}

const sameAsDemo = (p: Point) => p.lat === DEMO_POINT.lat && p.lon === DEMO_POINT.lon

/** 알림: 지금 발효 중인 특보, 해제된 특보, 내 장소의 예상 수심 요약. */
export function AlertsScreen({ query, basePoint, onOpenDetail, onGoPlaces, onShowOnMap }: Props) {
  const places = usePlacesStore((s) => s.places)
  const forecasts = usePlaceForecasts(places)
  // 재조회 실패 시 남은 이전 응답은 쓰지 않는다
  const data = query.isSuccess ? query.data : undefined
  const all = data?.alerts ?? []
  const active = all.filter((a) => a.state === 'active')
  const ended = all.filter((a) => a.state !== 'active')
  const fixture = data?.data_mode === 'fixture'
  // 특보 조회가 no_data·out_of_coverage면 '특보 없음'이 아니라 '확인할 수 없음'으로 알린다.
  const statusText =
    data?.status === 'out_of_coverage'
      ? '이 위치는 특보 지원 범위 밖이에요. 공식 재난문자·방송을 확인하세요.'
      : data?.status === 'no_data'
        ? '이 위치의 특보 자료를 아직 확인할 수 없어요. 공식 재난문자·방송을 확인하세요.'
        : null

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-canvas">
      <div className="mx-auto max-w-2xl space-y-6 px-4 py-5 md:py-8">
        <div>
          <h1 className="text-[22px] font-extrabold">알림</h1>
          <p className="mt-1 text-[13px] text-muted tabular-nums">
            기준 위치 {sameAsDemo(basePoint) ? '시연 지점' : ''} {basePoint.lat.toFixed(4)},{' '}
            {basePoint.lon.toFixed(4)}
            {fixture && ' · 시연 데이터'}
          </p>
        </div>

        <section aria-labelledby="active-title" className="space-y-2.5">
          <h2 id="active-title" className="text-[15px] font-bold text-ink-soft">
            지금 발효 중
          </h2>
          {query.isPending && <div className="skeleton h-20 w-full" />}
          {query.isError && <ErrorNotice error={query.error} onRetry={() => query.refetch()} />}
          {query.isSuccess && active.length === 0 && (
            <div className="flex items-center gap-3 rounded-[var(--radius-card)] bg-surface p-4 shadow-[var(--shadow-float)]">
              <BellOff aria-hidden className="size-5 text-muted" />
              <div>
                <p className="text-sm text-ink-soft">
                  {statusText ?? '지금 발효 중인 특보가 없어요'}
                </p>
                {/* 정상 무특보는 확인 시각과 함께 보여 줘 오래된 응답과 구분한다 */}
                {data?.as_of && (
                  <p className="mt-0.5 text-[12px] text-muted tabular-nums">
                    {formatKstDateTime(data.as_of)} 확인
                  </p>
                )}
              </div>
            </div>
          )}
          {active.map((a) => {
            const warning = alertLevelOf(a) === 'warning'
            return (
              <button
                key={a.alert_id}
                type="button"
                onClick={() => onOpenDetail(a.alert_id)}
                className={cn(
                  'press flex w-full items-start gap-3 rounded-[var(--radius-card)] p-4 text-left shadow-[var(--shadow-float)]',
                  warning ? 'bg-alert text-white' : 'bg-advisory text-advisory-ink',
                )}
              >
                <TriangleAlert aria-hidden className="mt-0.5 size-6 shrink-0" strokeWidth={2.2} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[17px] font-bold">
                    {alertTypeLabel(a.type)} 발효 중
                  </span>
                  <span className="mt-0.5 block text-[13px] opacity-85">
                    {a.issuer} · {formatKstDateTime(a.issued_at)} 발표
                  </span>
                  <span className="mt-2 inline-flex items-center gap-0.5 text-[13px] font-bold">
                    지금 할 일 보기
                    <ChevronRight aria-hidden className="size-4" />
                  </span>
                </span>
              </button>
            )
          })}
        </section>

        <section aria-labelledby="places-title" className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 id="places-title" className="text-[15px] font-bold text-ink-soft">
              내 장소 예상
            </h2>
            {places.length > 0 && (
              <button
                type="button"
                onClick={onGoPlaces}
                className="min-h-11 px-1 text-[13px] font-semibold text-water-700 hover:underline"
              >
                전체 보기
              </button>
            )}
          </div>
          {places.length === 0 ? (
            <button
              type="button"
              onClick={onGoPlaces}
              className="press flex w-full items-center gap-3 rounded-[var(--radius-card)] border-2 border-dashed border-line bg-surface/60 p-4 text-left hover:bg-surface"
            >
              <Star aria-hidden className="size-5 text-water-500" />
              <span className="text-sm text-ink-soft">
                집·회사를 저장하면 여기서 예상 수심을 함께 보여 드려요
              </span>
            </button>
          ) : (
            <ul className="divide-y divide-line overflow-hidden rounded-[var(--radius-card)] bg-surface shadow-[var(--shadow-float)]">
              {places.map((p, i) => {
                const f = forecasts[i]
                const peak = peakFrame(f?.data)
                return (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => onShowOnMap(p.point)}
                      className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-2"
                    >
                      <PlaceIcon kind={p.kind} className="size-5 shrink-0 text-water-500" />
                      <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">
                        {p.name}
                      </span>
                      <span className="text-right text-[13px] tabular-nums">
                        {f?.isPending && <span className="text-muted">조회 중…</span>}
                        {f?.isError && <span className="text-alert">조회 실패</span>}
                        {peak &&
                          (peak.cm > 0 ? (
                            <span className="font-bold text-water-700">
                              {formatKstTime(peak.frame.valid_at)} {peak.depth.label} ·{' '}
                              {peakNote(peak)}
                            </span>
                          ) : (
                            <span className="text-muted">물 없음</span>
                          ))}
                        {f?.data && !peak && (
                          <span className="text-muted">
                            {describeLookupStatus(f.data.status) ?? '자료 없음'}
                          </span>
                        )}
                        {/* 시연 자료면 수심(0cm·미산출 포함)과 상관없이 표시 */}
                        {f?.data?.data_mode === 'fixture' && (
                          <span className="font-medium text-muted"> · 시연</span>
                        )}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </section>

        {ended.length > 0 && (
          <section aria-labelledby="ended-title" className="space-y-2.5">
            <h2 id="ended-title" className="text-[15px] font-bold text-ink-soft">
              해제·변경된 특보
            </h2>
            <ul className="divide-y divide-line rounded-[var(--radius-card)] bg-surface shadow-[var(--shadow-float)]">
              {ended.map((a) => (
                <li
                  key={a.alert_id}
                  className="flex items-center justify-between px-4 py-3 text-sm"
                >
                  <span>
                    {alertTypeLabel(a.type)} {alertStateLabel(a.state)}
                  </span>
                  <span className="text-muted tabular-nums">{formatKstDateTime(a.issued_at)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  )
}
