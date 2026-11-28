import {
  Check,
  CloudRain,
  FlaskConical,
  MapPin,
  Package,
  Route,
  TriangleAlert,
  Users,
} from 'lucide-react'
import { useId, type ReactNode } from 'react'
import { cn } from '@/lib/cn'
import type { AppNotification, CardGuide, Risk } from './api'
import {
  ELDER_WALK_LIMIT_CM,
  GUIDANCE_TEXT,
  bodyWord,
  currentFrame,
  dangerWindow,
  frameCm,
  frameLabel,
  peakOf,
} from './evacuation'
import { DepthTimeline, ElderFigure } from './Figures'
import { hhmm, koTime } from './time'

/**
 * 대피 카드 화면 (PNG 대신 웹 UI). 보호자 미리보기와 피보호자 ‘수심 보기’ 페이지가 같은 컴포넌트를 쓴다.
 * 안내(언제·어디로·누구와)는 보낼 때의 값, 수심·인물은 열어 둔 동안 최신 프레임으로 바뀐다.
 * 맨 아래 ‘확인했어요’ 체크로 피보호자가 상황을 인식했는지 보호자에게 알린다.
 */
export function EvacuationCard({
  guide: sentGuide,
  siteLabel,
  sentSiteLabel = null,
  risk,
  alertLabel,
  rainMm,
  notification,
  mode,
  cleared = false,
  onConfirm,
  confirming,
  animateCheck = false,
}: {
  guide: CardGuide | null
  siteLabel: string
  /** 현재 등록지가 발송 당시와 다를 때만 그때의 장소를 전달한다. */
  sentSiteLabel?: string | null
  risk: Risk | null | undefined
  alertLabel: string | null
  rainMm: number | null
  notification?: AppNotification
  mode: 'preview' | 'ward'
  /** 특보 해제: 이전 대피 안내 대신 해제 소식을 크게 보여 준다. */
  cleared?: boolean
  onConfirm?: () => void
  confirming?: boolean
  animateCheck?: boolean
}) {
  const frames = risk?.frames ?? []
  const now = currentFrame(risk)
  const nowCm = now ? frameCm(now) : null
  const peak = peakOf(frames)
  const win = dangerWindow(frames)
  // 보낸 뒤 집 앞 물이 이미 걷기 위험 수심을 넘었으면 '일찍 나가세요'를 위층 대피로 바꿔 보여 준다.
  const guide = sentSiteLabel ? null : sentGuide
  const flooded = nowCm !== null && nowCm >= ELDER_WALK_LIMIT_CM
  const changed = !!guide && flooded && guide.guidance === 'leave_early'
  const shown: CardGuide | null = changed
    ? {
        ...guide!,
        guidance: 'stay_upstairs',
        departure_at: null,
        destination: null,
        destination_detail: null,
      }
    : guide
  const g = shown ? GUIDANCE_TEXT[shown.guidance] : null
  const confirmed = notification?.status === 'confirmed' || Boolean(notification?.confirmed_at)
  const recipient = sentGuide?.recipient ?? '어머니'
  const sender = sentGuide?.sent_by ?? '아들'
  const ward = mode === 'ward'
  // 피보호자 화면은 줄바꿈 대신 띄어쓰기로 이어 써서 제목이 두 줄을 넘지 않게 한다.
  const br = ward ? ' ' : <br />

  const chips = (rainMm !== null || alertLabel) && (
    <div className="flex flex-wrap gap-1.5">
      {rainMm !== null && (
        <span className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2.5 py-1 text-sm font-bold text-ink-soft">
          <CloudRain aria-hidden className="size-4" />비 시간당 {rainMm}mm
        </span>
      )}
      {alertLabel && (
        <span className="rounded-full bg-alert-soft px-2.5 py-1 text-sm font-bold text-alert">
          {alertLabel}
        </span>
      )}
    </div>
  )

  return (
    <article
      className={cn(
        'care-card overflow-hidden rounded-[20px] bg-white text-ink shadow-float',
        ward && 'care-card-ward',
      )}
      aria-label="대피 카드"
    >
      <header
        className={cn(
          'flex flex-col gap-3 px-5 pt-4 pb-5 text-white',
          sentSiteLabel ? 'bg-ink-soft' : cleared ? 'bg-[#1f8a4c]' : 'bg-alert',
        )}
      >
        <div className="flex items-center justify-between gap-2 text-sm font-semibold">
          <span>
            {sentSiteLabel ?? siteLabel} · {sender}이 보냄{notification ? ` ${koTime(notification.sent_at)}` : ''}
          </span>
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-fixture px-2.5 py-1 text-xs font-extrabold whitespace-nowrap text-fixture-ink">
            <FlaskConical aria-hidden className="size-3.5" strokeWidth={2.5} />
            가상 시연
          </span>
        </div>
        {/* 피보호자 화면은 제목을 한두 줄로 줄여 아래 인물 그림과 '확인했어요'가 첫 화면에 더 보이게 한다. */}
        <h2 className="m-0 text-[2rem] leading-tight font-black tracking-tight text-balance">
          {sentSiteLabel ? (
            <>{sentSiteLabel} 기준으로 보낸 이전 카드</>
          ) : cleared ? (
            <>
              {recipient},{br}특보가 해제됐어요
            </>
          ) : shown?.guidance === 'leave_early' && shown.departure_at ? (
            <>
              {recipient},{br}
              <mark className="rounded-xl bg-white px-2 text-alert">
                {koTime(shown.departure_at)}
              </mark>
              까지{br}나가셔야 해요
            </>
          ) : g ? (
            <>
              {recipient},{br}
              {ward ? <mark className="care-card-ward-order">{g.title}</mark> : g.title}
            </>
          ) : (
            <>
              {siteLabel}
              {br}침수 상황 예시
            </>
          )}
        </h2>
        {changed && !cleared && (
          <p className="m-0 w-fit rounded-lg bg-white/20 px-2 py-1 text-base font-bold">
            도로에 물이 이미 차서 안내를 바꿨어요
          </p>
        )}
        {/* 물 차는 시각·최고 수심 요약은 어르신께 부담이라 피보호자 화면에서는 뺀다(보호자 미리보기에는 남긴다). */}
        {(sentSiteLabel || cleared || !ward) && (
          <p className="m-0 text-lg leading-snug font-semibold">
            {sentSiteLabel
              ? `이 알림은 ${sentSiteLabel} 기준이에요. 현재 등록한 ${siteLabel}의 수심을 표시합니다.`
              : cleared
                ? '비가 그쳤어요. 도로의 물이 다 빠질 때까지 서두르지 마세요.'
                : summaryLine(win, peak)}
          </p>
        )}
      </header>

      <div aria-label="받은 안내 상세" className="flex flex-col gap-6 px-5 py-5">
        <section className="flex flex-col gap-3" aria-live="polite">
          <SectionTitle>
            {sentSiteLabel ? `현재 등록지 · ${siteLabel} 수심` : `${siteLabel} 현재 수심`}
            {now?.valid_at ? ` · ${koTime(now.valid_at)}` : ''}
          </SectionTitle>
          <div
            className={cn(
              'grid items-center gap-3',
              mode === 'ward'
                ? 'grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)]'
                : 'grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)]',
            )}
          >
            <div className="overflow-hidden rounded-2xl bg-water-50">
              <ElderFigure
                levelCm={nowCm}
                label={
                  mode === 'ward' && nowCm !== null
                    ? `${siteLabel} 침수 상황 예시 ${nowCm} cm`
                    : undefined
                }
              />
            </div>
            <div className="flex min-w-0 flex-col gap-3">
              <p className="m-0 text-base font-semibold text-ink-soft">
                예상 수심
                <b className="block text-[1.6rem] leading-tight font-black text-water-700">
                  {now ? frameLabel(now) : '자료 없음'}
                  {nowCm !== null && (
                    <>
                      <br />
                      {bodyWord(nowCm)}
                    </>
                  )}
                </b>
              </p>
              {mode === 'ward' ? (
                // 피보호자는 인물 그림 바로 옆에서 '확인했어요'를 누른다.
                <WardConfirm
                  confirmed={confirmed}
                  confirming={confirming}
                  animateCheck={animateCheck}
                  onConfirm={onConfirm}
                  sender={sender}
                  confirmedAt={notification?.confirmed_at ?? null}
                />
              ) : (
                chips
              )}
            </div>
          </div>
          {mode === 'ward' && chips}
          {now?.quality === 'unavailable' && now.reason && (
            <p className="m-0 text-sm text-muted">{now.reason}</p>
          )}
          {peak && (
            <p className="m-0 text-base font-bold text-ink-soft">
              가장 깊을 때 {koTime(peak.valid_at)} · 약 {peak.cm}cm({bodyWord(peak.cm)})
            </p>
          )}
          {!sentSiteLabel && <p className="m-0 flex items-start gap-2 rounded-xl border border-[#efb1ac] bg-alert-soft px-3 py-2.5 text-base leading-snug font-bold text-alert-strong">
            <TriangleAlert aria-hidden className="mt-0.5 size-5 shrink-0" strokeWidth={2.5} />
            <span>
              어르신은 물이{' '}
              <b className="font-black underline decoration-2 underline-offset-2">20~30cm</b>만 차도
              걷기 어려워요. 물이 차기 전에 움직이세요.
            </span>
          </p>}
        </section>

        {/* 시간별 수심 그래프는 보호자 미리보기에만 둔다. 어르신 화면은 지금 수심과 해야 할 일만 보여 준다. */}
        {!ward && <section className="flex flex-col gap-3">
          <SectionTitle>{siteLabel} 예상 수심 변화</SectionTitle>
          {frames.length ? (
            <div className="rounded-2xl bg-surface-2 px-2 pt-3 pb-1">
              <DepthTimeline
                series={frames}
                departureAt={
                  !cleared && shown?.guidance === 'leave_early' ? shown.departure_at : null
                }
              />
            </div>
          ) : (
            <p className="m-0 rounded-2xl bg-surface-2 p-4 text-base font-semibold text-ink-soft">
              이 장소의 예상 수심 흐름 자료가 없어요.
            </p>
          )}
        </section>}

        {!cleared && shown && g && (!ward || shown.destination || shown.companion || (shown.belongings ?? []).length > 0) && (
          <section className="flex flex-col gap-3">
            {/* 피보호자는 맨 위 제목에서 같은 행동 안내를 이미 크게 본다. */}
            {!ward && (
              <Row icon={<Route aria-hidden className="size-5" />} label="어떻게">
                {g.title}
                <small className="block text-base font-semibold text-ink-soft">{g.detail}</small>
              </Row>
            )}
            {shown.destination && (
              <Row icon={<MapPin aria-hidden className="size-5" />} label="어디로">
                {shown.destination}
                {shown.destination_detail && (
                  <small className="block text-base font-semibold text-ink-soft">
                    {shown.destination_detail}
                  </small>
                )}
              </Row>
            )}
            {shown.companion && (
              <Row icon={<Users aria-hidden className="size-5" />} label="누구와">
                {shown.companion}
              </Row>
            )}
            {(shown.belongings ?? []).length > 0 && (
              <Row icon={<Package aria-hidden className="size-5" />} label="챙길 것">
                {(shown.belongings ?? []).join(' · ')}
              </Row>
            )}
          </section>
        )}

        {mode !== 'ward' && (
          <section
            className={cn(
              'grid gap-4 rounded-2xl border-[3px] border-dashed p-4',
              confirmed ? 'border-[#1f8a4c] bg-[#e3f5ea]' : 'border-water-500',
            )}
            aria-live="polite"
          >
            <div className="flex items-center gap-4">
              <CheckBox checked={confirmed} />
              <b className="text-xl font-black">
                {!notification
                  ? '보내면 여기서 확인 여부를 볼 수 있어요'
                  : confirmed
                    ? `${recipient}가 확인했어요`
                    : '아직 확인하지 않았어요'}
              </b>
            </div>
            {notification && mode === 'preview' && (
              <dl className="m-0 grid grid-cols-2 gap-1.5 text-center">
                <Stamp label="보냄" time={notification.sent_at} />
                <Stamp label="기기 전달" time={notification.delivered_at ?? null} />
                <Stamp label="열어봄" time={notification.opened_at ?? null} />
                <Stamp label="확인함" time={notification.confirmed_at ?? null} strong />
              </dl>
            )}
          </section>
        )}
      </div>
    </article>
  )
}

function summaryLine(
  win: { from: string | null; to: string | null },
  peak: { valid_at: string; cm: number } | null,
) {
  if (!win.from) return '이 지점의 물 높이는 걷기 위험한 정도까지 오르지 않을 것으로 보여요.'
  const range = win.to ? `${koTime(win.from)}부터 ${koTime(win.to)}까지` : `${koTime(win.from)}부터`
  const top = peak
    ? ` ${koTime(peak.valid_at)}에는 ${bodyWord(peak.cm)}(약 ${peak.cm}cm)까지 올라요.`
    : ''
  return `${range} 이 지점에 물이 차요.${top}`
}

function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="m-0 text-sm font-extrabold tracking-wide text-muted">{children}</h3>
}

function Row({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-baseline gap-3">
      <span className="inline-flex items-center gap-1.5 text-base font-extrabold text-muted">
        {icon}
        {label}
      </span>
      <div className="text-xl leading-snug font-extrabold">{children}</div>
    </div>
  )
}

export function WardConfirm({
  confirmed,
  confirming,
  animateCheck,
  onConfirm,
  sender,
  confirmedAt,
}: {
  confirmed: boolean
  confirming?: boolean
  animateCheck: boolean
  onConfirm?: () => void
  sender: string
  confirmedAt: string | null
}) {
  const description = useId()
  return (
    <div
      className={cn(
        'rounded-2xl border-[3px] p-2.5',
        confirmed ? 'border-[#1f8a4c] bg-[#e3f5ea]' : 'border-dashed border-water-500 bg-white',
      )}
      aria-live="polite"
    >
      <button
        type="button"
        onClick={onConfirm}
        disabled={confirmed || confirming || !onConfirm}
        aria-pressed={confirmed}
        aria-label="확인했어요"
        aria-describedby={description}
        className={cn('care-check press flex w-full flex-col items-center gap-1 rounded-xl text-center', animateCheck && 'is-saved')}
      >
        <CheckBox checked={confirmed} small />
        <b className="text-[1.25rem] leading-tight font-black whitespace-nowrap">
          {confirming && !confirmed ? '보내는 중…' : '확인했어요'}
        </b>
        <span id={description} className="text-[13px] leading-snug font-semibold break-keep text-ink-soft">
          {confirmed
            ? `${sender}에게 알렸어요${confirmedAt ? ` · ${koTime(confirmedAt)}` : ''}`
            : `눌러서 ${sender}에게 알려 주세요`}
        </span>
      </button>
    </div>
  )
}

function CheckBox({ checked, small = false }: { checked: boolean; small?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        'grid flex-none place-items-center border-4 bg-white transition-colors',
        small ? 'size-9 rounded-xl' : 'size-16 rounded-2xl',
        checked ? 'border-[#1f8a4c] bg-[#1f8a4c] text-white' : 'border-water-500',
      )}
    >
      {checked && <Check className={small ? 'size-6' : 'size-10'} strokeWidth={3.5} />}
    </span>
  )
}

function Stamp({ label, time, strong }: { label: string; time: string | null; strong?: boolean }) {
  return (
    <div className="rounded-xl bg-white/70 px-1 py-2">
      <dt className="text-xs font-bold text-muted">{label}</dt>
      <dd
        className={cn(
          'm-0 text-base font-extrabold',
          time ? (strong ? 'text-[#1f8a4c]' : 'text-ink') : 'text-line',
        )}
      >
        {time ? hhmm(time) : '—'}
      </dd>
    </div>
  )
}
