import { CloudRain, Send } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/cn'
import {
  actionKey,
  api,
  type AppNotification,
  type CardGuide,
  type CareGuide,
  type FamilyState,
} from './api'
import { CardDialog } from './CardDialog'
import { WeatherCard } from './WeatherCard'
import { EvacuationCard } from './EvacuationCard'
import {
  GUIDANCE_TEXT,
  defaultGuidance,
  suggestDeparture,
  alertLabelOf,
  frameLabel,
} from './evacuation'
import { riskOf } from './careGuide'
import { FamilyScene } from './FamilyScene'
import { RainfallReading } from './RainfallReading'
import { HeightInput } from './HeightParts'
import { useStoredHeight } from './heightStore'
import { useFamilyScene } from './mapSlot'
import type { Act } from './RoleScreens'
import { hhmm, koTime } from './time'

type PanelProps = { state: FamilyState; guide: CareGuide | null }

export function MapSlot({ state }: { state: FamilyState }) {
  const site = state.ward_location
  const scenario = state.environment_mode === 'scenario'
  const frame = useFamilyScene('ward', state.demo_id, state.environment_mode, site)
  const [heightCm, setHeight] = useStoredHeight('beomram.ward-height-cm', 155)
  if (!site) return <p className="care-muted" role="status">어머니의 고정 지점을 불러오는 중이에요.</p>
  const sample = frame?.ward_sample
  const cm = sample ? (sample.quality === 'estimated' ? sample.depth_cm : null) : state.depth_cm
  const depth = sample?.quality === 'range_only' && sample.depth_range_cm
    ? frameLabel(sample)
    : cm === null ? '미산출' : `${cm}cm`
  return (
    <>
      <div className="relative mt-2 overflow-hidden rounded-2xl border border-line">
        <FamilyScene frame={frame} heightCm={heightCm} profile="ward">
          <RainfallReading mode={state.environment_mode} weather={state.current_weather} scenarioMm={frame?.environment.rain_mm} />
        </FamilyScene>
        <div className="care-family-reading">
          <strong>고정 시연 지점 · {sample?.label ?? site.label}</strong>
          {scenario && <span>수심 {depth}</span>}
          {scenario && cm === null && sample?.reason && <small>{sample.reason}</small>}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <HeightInput label="어머니 키" value={heightCm} onChange={setHeight} />
        {scenario && cm !== null && <span className="text-sm text-ink-soft">키의 약 {Math.min(100, Math.round(cm / heightCm * 100))}%까지 차요</span>}
      </div>
    </>
  )
}

// ── 강수 현황 ─────────────────────────────────────────

export function RainPanel({ state, guide }: PanelProps) {
  const rain = riskOf(state, guide).rain
  if (!guide) return null
  const env = guide
  const alert = alertLabelOf(env.mock_alert_level)
  const series = rain?.series ?? []
  const max = Math.max(20, ...series.map((r) => r.mm))
  const level =
    env.rain_mm >= 50
      ? '매우 강한 비'
      : env.rain_mm >= 30
        ? '강한 비'
        : env.rain_mm >= 10
          ? '비'
          : env.rain_mm > 0
            ? '약한 비'
            : '비 없음'
  return (
    <section className="care-panel">
      <h2 className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5">
          <CloudRain className="size-5 text-water-500" aria-hidden /> {state.ward_location?.label} 강수 현황
        </span>
        <span
          className={cn(
            'rounded-full px-2.5 py-1 text-xs font-extrabold',
            alert
              ? env.mock_alert_level === 'warning'
                ? 'bg-alert text-white'
                : 'bg-fixture text-fixture-ink'
              : 'bg-surface-2 text-muted',
          )}
        >
          {alert ?? '특보 없음'}
        </span>
      </h2>
      <div className="grid grid-cols-2 gap-3">
        <Stat
          label="가상 강수 강도"
          value={level}
          strong={env.rain_mm >= 30}
        />
        <Stat
          label="오늘 누적 강수량(가상)"
          value={`${rain?.cumulative_mm ?? 0}mm`}
          sub="모의 강수 · 가상 시연"
        />
      </div>
      {series.length > 0 && (
        <>
          <div
            className="mt-3 flex h-28 items-end gap-2"
            role="img"
            aria-label={series
              .map((r) => `${hhmm(r.at)} ${r.mm}mm${r.observed ? '' : ' 예보'}`)
              .join(', ')}
          >
            {series.map((r) => (
              <div key={r.at} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                <span className="text-xs font-bold tabular-nums">{r.mm}</span>
                <div
                  className={cn(
                    'w-full rounded-t-md',
                    r.observed
                      ? 'bg-water-500'
                      : 'border-2 border-dashed border-water-300 bg-water-50',
                  )}
                  style={{ height: `${Math.max(4, (r.mm / max) * 72)}px` }}
                />
                <span className="text-[11px] text-muted tabular-nums">{hhmm(r.at)}</span>
              </div>
            ))}
          </div>
          <p className="care-muted">한 시간 강수량(mm) · 진한 막대는 관측, 점선은 예보</p>
        </>
      )}
    </section>
  )
}

function Stat({
  label,
  value,
  sub,
  strong,
}: {
  label: string
  value: string
  sub?: string
  strong?: boolean
}) {
  return (
    <div className="rounded-2xl bg-surface-2 px-3 py-2.5">
      <p className="m-0 text-xs font-bold text-muted">{label}</p>
      <p className={cn('m-0 text-2xl font-black tabular-nums', strong && 'text-alert')}>{value}</p>
      {sub && <p className="m-0 truncate text-xs text-ink-soft">{sub}</p>}
    </div>
  )
}

// ── 대피 카드 보내기 ───────────────────────────────────

export function CardComposer({
  state,
  guide: careGuide,
  working,
  act,
}: {
  state: FamilyState
  guide: CareGuide | null
  working: boolean
  act: Act
}) {
  const site = state.ward_location
  const risk = riskOf(state, careGuide)
  const scenario = state.environment_mode === 'scenario'
  const frames = risk.frames
  const simNow = Date.parse(state.environment.simulated_at)
  const suggested = suggestDeparture(frames)
  const shelter = careGuide?.shelters?.[0] ?? null
  const [note, setNote] = useState('')

  // 걷기 위험 수심에 닿는 예측이 있을 때만 대피 안내를 담는다. 해제·약한 비에는 현재 상황만 보낸다.
  const cleared = state.environment.phase === 'cleared'
  const needsEvac = scenario && suggested !== null && !cleared
  const effGuidance = defaultGuidance(suggested, simNow)
  const guide = useMemo<CardGuide | null>(() => {
    if (!needsEvac) return null
    const outside = effGuidance === 'leave_early'
    return {
      guidance: effGuidance,
      departure_at: outside ? suggested : null,
      destination: outside ? (shelter?.name ?? null) : null,
      destination_detail:
        outside && shelter
          ? `걸어서 ${shelter.walk_min}분${shelter.step_free ? ' · 계단 없는 길' : ''}`
          : null,
      companion: null,
      belongings: [],
      sent_by: '아들',
      recipient: '어머니',
    }
  }, [needsEvac, effGuidance, suggested, shelter])
  const latest: AppNotification | undefined = state.notifications?.at(-1)

  const [preview, setPreview] = useState<'new' | AppNotification | null>(null)
  const [error, setError] = useState('')
  const attempt = useRef<{ payload: string; key: string } | null>(null)
  const sent = latest?.site_id === site?.site_id && (scenario || !latest?.card) ? latest : undefined
  const resend = preview && preview !== 'new' ? preview : null
  const sendLabel = !scenario ? '현재 날씨 카드 보내기' : needsEvac
    ? '어머니에게 대피 알림 보내기'
    : cleared
      ? '어머니에게 해제 소식 보내기'
      : '어머니에게 지금 상황 보내기'
  const send = async () => {
    const ok = await act(async () => {
      setError('')
      const path = resend ? '/check-ins/' + encodeURIComponent(resend.check_in_id) + '/reminders' : '/notifications'
      const body = resend ? {} : { card: scenario ? guide : null }
      const payload = JSON.stringify([state.environment_mode, path, body])
      if (attempt.current?.payload !== payload) attempt.current = { payload, key: actionKey() }
      try {
        await api(path, 'POST', body, { key: attempt.current.key, demoId: state.demo_id, mode: state.environment_mode })
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : '카드를 보내지 못했어요. 다시 시도해 주세요.')
        throw cause
      }
      attempt.current = null
      setNote('어머니 웹앱에 알림을 보냈어요.')
    })
    if (ok) setPreview(null)
  }
  const openPreview = (kind: 'new' | AppNotification) => { setError(''); setPreview(kind) }

  return (
    <section className="care-panel">
      <h2 className="inline-flex items-center gap-1.5">
        <Send className="size-5 text-alert" aria-hidden /> {scenario ? '대피 카드 보내기' : '가족 카드 보내기'}
      </h2>
      {!site ? (
        <p>어머니의 고정 지점을 불러오면 카드를 보낼 수 있어요.</p>
      ) : (
        <div className="flex flex-col gap-4">
          {/* 대피 방법은 출발 마감 계산으로 자동으로 정한다. 마감 전이면 일찍 대피, 지났으면 위층 대피. */}
          {scenario && <div className="rounded-2xl bg-water-50 px-4 py-3">
            <p className="!m-0 text-sm font-bold text-muted">자동 안내</p>
            <p className="!m-0 text-lg font-black text-water-700">
              {needsEvac ? GUIDANCE_TEXT[effGuidance].title : '대피 안내 없음'}
            </p>
            <p className="care-muted !m-0">
              {cleared
                ? '특보가 해제됐어요. 지금 도로 상황을 보내요'
                : !suggested
                  ? '걷기 위험 수심까지 오르지 않는 예측이라 지금 도로 상황을 보내요'
                  : Date.parse(suggested) <= simNow
                    ? `출발 마감(${koTime(suggested)})이 지나 위층 대피를 안내해요`
                    : `${koTime(suggested)}까지 밖으로 대피하도록 안내해요`}
            </p>
          </div>}
          {/* 카드 미리보기는 공간을 많이 차지해서 모달로 연다. 모달에서 확인하고 보낸다. */}
          <button className="care-primary" disabled={working} onClick={() => openPreview('new')}>
            {sendLabel}
          </button>
          {note && (
            <p role="status" className="care-muted !m-0">
              {note}
            </p>
          )}
          {sent && (
            <p className="care-muted !m-0">
              마지막 알림 {hhmm(sent.sent_at)} ·{' '}
              {sent.confirmed_at
                ? `어머니가 확인함 ${hhmm(sent.confirmed_at)}`
                : sent.opened_at
                  ? `어머니가 열어봄 ${hhmm(sent.opened_at)} · 확인 대기`
                  : sent.delivered_at
                    ? `기기 전달 ${hhmm(sent.delivered_at)} · 열람 대기`
                    : '보냄 · 기기 전달 대기'}
            </p>
          )}
          {sent && <button type="button" disabled={working} onClick={() => openPreview(sent)}>같은 카드 다시 보내기</button>}
          <CardDialog
            open={!!preview}
            title="어머니 화면 미리보기"
            error={error}
            onClose={() => setPreview(null)}
            footer={
              <>
                <button type="button" onClick={() => setPreview(null)}>
                  닫기
                </button>
                <button className="care-primary" disabled={working} onClick={() => void send()}>
                  {resend ? '다시 보내기' : '이대로 보내기'}
                </button>
              </>
            }
          >
            {scenario ? <EvacuationCard
              guide={resend ? resend.card ?? null : guide}
              siteLabel={site.label}
              risk={risk}
              alertLabel={alertLabelOf(careGuide?.mock_alert_level)}
              rainMm={careGuide?.rain_mm ?? null}
              notification={resend ?? sent}
              mode="preview"
              cleared={cleared}
            /> : <WeatherCard weather={state.current_weather} />}
          </CardDialog>
        </div>
      )}
    </section>
  )
}
