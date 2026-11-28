import { ExternalLink, Phone, Siren, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import type { Alert, DataMode } from '@/api/schema'
import { ACTION_GUIDE_SOURCE, actionGuideFor } from '@/lib/actionGuide'
import { alertStateLabel, alertTypeLabel } from '@/lib/alerts'
import { cn } from '@/lib/cn'
import { formatKstDateTime } from '@/lib/format'
import { FixtureBadge } from './FixtureBadge'

interface Props {
  open: boolean
  onClose: () => void
  alerts: Alert[]
  dataMode: DataMode | undefined
}

/**
 * 특보 상세: 발표 정보와 행동 요령.
 * 모바일은 아래에서 올라오는 시트, 넓은 화면은 가운데 창. 네이티브 dialog로 포커스 가둠과 Esc 닫기를 맡긴다.
 */
export function AlertDetail({ open, onClose, alerts, dataMode }: Props) {
  const ref = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])

  const [lead] = alerts
  // 맨 앞 특보(홍수 특보가 있으면 그것)의 종류에 맞는 안내만 보여준다.
  const guide = actionGuideFor(lead?.type)

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => {
        // 바깥 어두운 영역을 누르면 닫는다
        if (e.target === e.currentTarget) onClose()
      }}
      aria-labelledby="alert-detail-title"
      className={cn(
        'm-0 mt-auto w-full max-w-none overflow-hidden bg-transparent p-0 backdrop:bg-ink/45',
        'max-h-[92dvh] md:m-auto md:max-h-[85dvh] md:w-[560px]',
      )}
    >
      <div className="flex max-h-[92dvh] flex-col overflow-hidden rounded-t-[24px] bg-surface md:max-h-[85dvh] md:rounded-[var(--radius-card)]">
        {/* 머리: 특보 종류와 닫기 */}
        <header className="flex items-start gap-3 bg-alert px-5 pb-4 pt-5 text-white md:rounded-t-[var(--radius-card)]">
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-white/15">
            <Siren aria-hidden className="size-5" strokeWidth={2.4} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 id="alert-detail-title" className="text-xl font-bold leading-tight">
              {lead ? `${alertTypeLabel(lead.type)} ${alertStateLabel(lead.state)}` : '특보 정보'}
            </h2>
            <p className="mt-1 text-[13px] text-white/80">공식 특보와 행동 요령</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="특보 상세 닫기"
            className="press grid size-11 shrink-0 place-items-center rounded-full bg-white/15 hover:bg-white/25"
          >
            <X aria-hidden className="size-5" />
          </button>
        </header>

        <div className="flex-1 space-y-6 overflow-y-auto px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-5">
          {/* 발표 정보 */}
          <section aria-labelledby="alert-info-title" className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 id="alert-info-title" className="text-[15px] font-bold">
                발표 정보
              </h3>
              <FixtureBadge mode={dataMode} />
            </div>
            {alerts.map((a) => (
              <dl
                key={a.alert_id}
                className="grid grid-cols-[88px_1fr] gap-x-3 gap-y-2 rounded-[var(--radius-control)] bg-surface-2 p-4 text-sm"
              >
                <dt className="text-muted">종류</dt>
                <dd className="font-semibold">{alertTypeLabel(a.type)}</dd>
                <dt className="text-muted">상태</dt>
                <dd>
                  <span
                    className={cn(
                      'rounded-full px-2 py-0.5 text-xs font-bold',
                      a.state === 'active'
                        ? 'bg-alert-soft text-alert-strong'
                        : 'bg-line text-ink-soft',
                    )}
                  >
                    {alertStateLabel(a.state)}
                  </span>
                </dd>
                <dt className="text-muted">발령 기관</dt>
                <dd>{a.issuer}</dd>
                <dt className="text-muted">발표 시각</dt>
                <dd className="tabular-nums">{formatKstDateTime(a.issued_at)}</dd>
                <dt className="text-muted">적용 구역</dt>
                <dd className="break-all">{a.area_id}</dd>
              </dl>
            ))}
          </section>

          {/* 행동 요령: 이 특보 종류에 준비된 안내가 있을 때만 */}
          {guide && (
            <section aria-labelledby="action-guide-title" className="space-y-4">
              <h3 id="action-guide-title" className="text-[15px] font-bold">
                지금 할 일
              </h3>
              {guide.map((group) => (
                <div key={group.title}>
                  <p className="mb-2 text-[13px] font-semibold text-water-700">{group.title}</p>
                  <ol className="space-y-2">
                    {group.items.map((item, i) => (
                      <li key={item} className="flex gap-3 text-[15px] leading-relaxed text-ink">
                        <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-water-50 text-xs font-bold text-water-700 tabular-nums">
                          {i + 1}
                        </span>
                        {item}
                      </li>
                    ))}
                  </ol>
                </div>
              ))}
              <p className="text-xs text-muted">
                출처:{' '}
                <a
                  href={ACTION_GUIDE_SOURCE.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-0.5 underline underline-offset-2 hover:text-ink"
                >
                  {ACTION_GUIDE_SOURCE.name}
                  <ExternalLink aria-hidden className="size-3" />
                </a>{' '}
                요약
              </p>
            </section>
          )}

          <a
            href="tel:119"
            className="press flex min-h-12 items-center justify-center gap-2 rounded-[var(--radius-control)] bg-ink text-[15px] font-bold text-white hover:bg-ink-soft"
          >
            <Phone aria-hidden className="size-[18px]" />
            119 신고
          </a>
        </div>
      </div>
    </dialog>
  )
}
