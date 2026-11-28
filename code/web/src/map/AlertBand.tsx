import type { UseQueryResult } from '@tanstack/react-query'
import { ChevronRight, FlaskConical, MapPin, RotateCw, TriangleAlert } from 'lucide-react'
import type { Alert, AlertsResponse } from '@/api/schema'
import { alertLevelOf } from '@/lib/alertLevel'
import { alertTypeLabel, isActiveFloodAlert } from '@/lib/alerts'
import { cn } from '@/lib/cn'
import { formatKstDateTime } from '@/lib/format'

interface Props {
  query: UseQueryResult<AlertsResponse>
  alerts: Alert[]
  /** 특보 상세 열기. 띠에 보이는 대표 특보를 맨 앞에 보여준다. */
  onOpenDetail: (alertId?: string) => void
  onLocate: () => void
  locating: boolean
}

/**
 * 화면 맨 위 특보 띠. 주의보는 노랑, 경보는 빨강.
 * 조회 중·실패도 띠로 보여줘 '특보 없음'과 구분하고, 시연 자료면 특보가 없어도 시연 표식을 남긴다.
 */
export function AlertBand({ query, alerts, onOpenDetail, onLocate, locating }: Props) {
  const lead = alerts[0]
  if (query.isPending) {
    return (
      <p role="status" className="shrink-0 bg-surface-2 px-4 py-2.5 text-[13px] text-muted md:px-6">
        특보 확인 중…
      </p>
    )
  }
  if (query.isError) {
    return (
      <section
        role="alert"
        className="flex shrink-0 items-center gap-2 bg-ink px-4 py-2 text-white md:px-6"
      >
        <TriangleAlert aria-hidden className="size-5 shrink-0" />
        <span className="min-w-0 flex-1 text-[14px] font-semibold">
          특보를 확인하지 못했어요. 공식 재난문자·방송도 함께 확인하세요.
        </span>
        <button
          type="button"
          onClick={() => query.refetch()}
          className="press inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-full bg-white/15 px-3.5 text-[13px] font-bold hover:bg-white/25"
        >
          <RotateCw aria-hidden className="size-4" />
          다시 시도
        </button>
      </section>
    )
  }
  // no_data·out_of_coverage는 '특보 없음'이 아니라 '확인할 수 없음'이다. 정상 무특보와 구분해 알린다.
  if (query.data.status !== 'ok') {
    const fixture = query.data.data_mode === 'fixture'
    return (
      <p
        role="status"
        className="flex shrink-0 items-center gap-2 bg-surface-2 px-4 py-2.5 text-[13px] font-semibold text-ink-soft md:px-6"
      >
        <TriangleAlert aria-hidden className="size-4 shrink-0" />
        {query.data.status === 'out_of_coverage'
          ? '이 위치는 특보 지원 범위 밖이에요. 공식 재난문자·방송을 확인하세요.'
          : '이 위치의 특보 자료를 아직 확인할 수 없어요. 공식 재난문자·방송을 확인하세요.'}
        {fixture && <span className="font-medium text-muted">· 시연 데이터</span>}
      </p>
    )
  }
  if (!lead) {
    // 정상 무특보: 확인 시각을 함께 보여 줘 오래된 응답과 구분한다. 시연 자료면 표식을 남긴다.
    const fixtureMode = query.data.data_mode === 'fixture'
    const checked = query.data.as_of ? `${formatKstDateTime(query.data.as_of)} 확인` : null
    return (
      <p
        className={cn(
          'flex shrink-0 items-center gap-2 px-4 py-2 text-[13px] font-semibold md:px-6',
          fixtureMode ? 'bg-fixture/25 text-fixture-ink' : 'bg-surface-2 text-ink-soft',
        )}
      >
        {fixtureMode && <FlaskConical aria-hidden className="size-4 shrink-0" />}
        <span>{fixtureMode && '시연 데이터 · '}지금 발효 중인 특보는 없어요</span>
        {checked && <span className="font-normal opacity-75 tabular-nums">· {checked}</span>}
      </p>
    )
  }
  // 띠 색과 대표 문구는 발효 중 특보 전체에서 가장 높은 단계로 정한다 (경보가 하나라도 있으면 빨강).
  // alerts의 정렬(홍수 특보 우선)은 '내 위치 침수 보기'와 상세용이라 여기서는 따로 판단한다.
  const top = alerts.find((a) => alertLevelOf(a) === 'warning') ?? lead
  const warning = alertLevelOf(top) === 'warning'
  const fixture = query.data.data_mode === 'fixture'
  const canLocate = alerts.some(isActiveFloodAlert)
  const others = alerts.length - 1

  return (
    <section
      aria-label="공식 특보"
      className={cn(
        'flex shrink-0 items-center gap-2 px-4 py-2 md:px-6',
        warning ? 'bg-alert text-white' : 'bg-advisory text-advisory-ink',
      )}
    >
      <button
        type="button"
        onClick={() => onOpenDetail(top.alert_id)}
        className="flex min-h-10 min-w-0 flex-1 items-center gap-2 text-left"
      >
        <TriangleAlert aria-hidden className="size-5 shrink-0" strokeWidth={2.4} />
        <span className="truncate text-[15px] font-bold">
          {alertTypeLabel(top.type)} 발효 중
          {others > 0 && <span className="font-medium"> 외 {others}건</span>}
          {fixture && <span className="font-medium"> · 시연 데이터</span>}
        </span>
        <span className="hidden truncate text-[13px] opacity-80 lg:inline">
          {top.issuer} · {formatKstDateTime(top.issued_at)} 발표
        </span>
        <span className="sr-only">자세히 보기</span>
        <ChevronRight aria-hidden className="size-4 shrink-0 opacity-70" />
      </button>
      {canLocate && (
        <button
          type="button"
          onClick={onLocate}
          disabled={locating}
          className={cn(
            'press inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-bold',
            warning ? 'bg-white/20 hover:bg-white/30' : 'bg-white/60 hover:bg-white/80',
          )}
        >
          <MapPin aria-hidden className="size-4" />
          <span className="max-sm:hidden">{locating ? '위치 확인 중…' : '내 위치 침수 보기'}</span>
          <span className="sm:hidden">{locating ? '확인 중…' : '내 위치'}</span>
        </button>
      )}
    </section>
  )
}
