import type { UseQueryResult } from '@tanstack/react-query'
import { ChevronRight, MapPin, Siren } from 'lucide-react'
import type { AlertsResponse } from '@/api/schema'
import { alertTypeLabel, isActiveFloodAlert } from '@/lib/alerts'
import { describeLookupStatus, formatKstDateTime } from '@/lib/format'
import { ErrorNotice } from './ErrorNotice'

interface Props {
  query: UseQueryResult<AlertsResponse>
  onLocate: () => void
  locating: boolean
  /** 지점을 고른 뒤에는 지도를 가리지 않게 한 줄로 줄인다. */
  compact?: boolean
  /** 특보를 누르면 상세(발표 정보·행동 요령)를 연다. */
  onOpenDetail?: () => void
}

/** 공식 특보. 발효 중인 홍수 특보가 있을 때만 '내 위치 침수 보기'를 연다. */
export function AlertBanner({ query, onLocate, locating, compact = false, onOpenDetail }: Props) {
  if (query.isPending) {
    return (
      <div className="rounded-[var(--radius-card)] bg-surface p-4 shadow-[var(--shadow-float)]">
        <div className="skeleton h-4 w-32" />
        <div className="skeleton mt-2 h-3 w-48" />
      </div>
    )
  }
  if (query.isError) return <ErrorNotice error={query.error} onRetry={() => query.refetch()} />

  const statusText = describeLookupStatus(query.data.status)
  const active = query.data.alerts.filter((a) => a.state === 'active')

  if (statusText || active.length === 0) {
    return (
      <div className="flex items-center gap-3 rounded-[var(--radius-card)] bg-surface p-4 shadow-[var(--shadow-float)]">
        <span className="grid size-9 place-items-center rounded-full bg-surface-2 text-muted">
          <Siren aria-hidden className="size-5" />
        </span>
        <p className="text-sm font-medium text-ink-soft">
          {statusText ?? '현재 적용 중인 특보가 없습니다'}
        </p>
      </div>
    )
  }

  // 다른 종류의 특보도 보여주되, 침수 조회 흐름은 홍수 특보에서만 연다.
  const canLocate = active.some(isActiveFloodAlert)
  const lead = active.find(isActiveFloodAlert) ?? active[0]
  if (compact) {
    return (
      <section
        aria-label="공식 특보"
        className="flex items-center gap-2 rounded-full bg-alert py-1.5 pl-3 pr-1.5 text-white shadow-[var(--shadow-float)]"
      >
        <button
          type="button"
          onClick={onOpenDetail}
          aria-label={`${alertTypeLabel(lead.type)} 발효 중, 자세히 보기`}
          className="flex min-h-9 min-w-0 flex-1 items-center gap-2 text-left"
        >
          <Siren aria-hidden className="size-4 shrink-0" strokeWidth={2.4} />
          <span className="min-w-0 flex-1 truncate text-sm font-bold">
            {alertTypeLabel(lead.type)} 발효 중
          </span>
          <ChevronRight aria-hidden className="size-4 shrink-0 opacity-80" />
        </button>
        {canLocate && (
          <button
            type="button"
            onClick={onLocate}
            disabled={locating}
            className="press inline-flex min-h-9 items-center gap-1 rounded-full bg-white/15 px-3 text-[13px] font-semibold hover:bg-white/25"
          >
            <MapPin aria-hidden className="size-3.5" />
            {locating ? '확인 중…' : '내 위치'}
          </button>
        )}
      </section>
    )
  }
  return (
    <section
      aria-label="공식 특보"
      className="enter overflow-hidden rounded-[var(--radius-card)] bg-alert text-white shadow-[var(--shadow-float)]"
    >
      <button
        type="button"
        onClick={onOpenDetail}
        className="flex w-full items-start gap-3 p-4 text-left transition-colors hover:bg-white/5"
      >
        <span className="relative grid size-10 shrink-0 place-items-center rounded-full bg-white/15">
          <span
            aria-hidden
            className="absolute inset-0 rounded-full bg-white/30 motion-safe:animate-[pulse-ring_2.4s_ease-out_infinite]"
          />
          <Siren aria-hidden className="relative size-5" strokeWidth={2.4} />
        </span>
        <span className="block min-w-0 flex-1">
          <span className="block text-[17px] font-bold leading-tight">
            {alertTypeLabel(lead.type)} 발효 중
          </span>
          <span className="block mt-1 text-[13px] text-white/80">
            {lead.issuer} · {formatKstDateTime(lead.issued_at)} 발표
          </span>
          {active.length > 1 && (
            <span className="block mt-1 text-[13px] text-white/80">
              외 특보 {active.length - 1}건
            </span>
          )}
        </span>
        <span className="sr-only">자세히 보기</span>
        <ChevronRight aria-hidden className="mt-2.5 size-5 shrink-0 text-white/90" />
      </button>
      {canLocate && (
        <button
          type="button"
          onClick={onLocate}
          disabled={locating}
          className="press flex min-h-12 w-full items-center justify-center gap-2 border-t border-white/15 bg-alert-strong text-[15px] font-bold hover:bg-[#931812] disabled:opacity-70"
        >
          <MapPin aria-hidden className="size-[18px]" strokeWidth={2.4} />
          {locating ? '위치 확인 중…' : '내 위치 침수 보기'}
        </button>
      )}
    </section>
  )
}
