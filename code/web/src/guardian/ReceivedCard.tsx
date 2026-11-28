import { useEffect, useRef, useState } from 'react'
import { api, type CareGuide, type CurrentWeather, type EnvironmentMode, type FamilyNotification, type Risk } from './api'
import { alertLabelOf } from './evacuation'
import { EvacuationCard, WardConfirm } from './EvacuationCard'
import { CardDialog } from './CardDialog'
import { WeatherCard } from './WeatherCard'
import type { Act } from './RoleScreens'

const storageKey = 'beomram.ward.latest-card'
const lastShown = new Map<string, string>()

function firstPresentation(scope: string, id: string) {
  const key = storageKey + ':' + scope
  try {
    if (window.localStorage.getItem(key) === id) return false
    window.localStorage.setItem(key, id)
  } catch {
    if (lastShown.get(key) === id) return false
  }
  lastShown.set(key, id)
  return true
}

function receipt(demoId: string, mode: EnvironmentMode, id: string, status: 'delivered' | 'opened' | 'confirmed') {
  return api<FamilyNotification | undefined>('/notifications/' + encodeURIComponent(id) + '/receipt', 'POST', { status }, {
    demoId, mode, key: status + '-' + id,
  })
}

export function ReceivedCard({ demoId, mode, weather, notice, siteLabel, sentSiteLabel, risk, guide, cleared, working, act, onArrival, onStopArrival, soundLocked }: {
  demoId: string
  mode: EnvironmentMode
  weather: CurrentWeather
  notice: FamilyNotification
  siteLabel: string
  sentSiteLabel: string | null
  risk: Risk
  guide: CareGuide | null
  cleared: boolean
  working: boolean
  act: Act
  onArrival?: () => void
  onStopArrival?: () => void
  soundLocked?: boolean
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [newArrival, setNewArrival] = useState(false)
  const [confirmError, setConfirmError] = useState('')
  const opened = useRef(false)
  const presented = useRef(false)
  const [receiptError, setReceiptError] = useState(false)
  const [saved, setSaved] = useState<{ confirmedAt: string | null } | null>(null)
  const id = notice.notification_id
  const confirmed = !!saved || notice.status === 'confirmed' || Boolean(notice.confirmed_at)
  const pending = !confirmed && notice.status === 'sent'

  useEffect(() => {
    if (confirmed) return
    const present = () => {
      if (document.visibilityState !== 'visible') return
      presented.current = true
      if (!firstPresentation(demoId + ':' + mode, id)) return
      setNewArrival(true)
      setOpen(true)
    }
    present()
    document.addEventListener('visibilitychange', present)
    return () => document.removeEventListener('visibilitychange', present)
  }, [confirmed, demoId, mode, id])

  useEffect(() => {
    if (confirmed || !onArrival) return
    let first: number | undefined
    let repeat: number | undefined
    let lastBeat = 0
    const interval = 1600
    const ring = () => {
      lastBeat = Date.now()
      onArrival()
    }
    const sync = () => {
      if (!presented.current) return
      if (repeat === undefined) {
        first = window.setTimeout(ring, 0)
        repeat = window.setInterval(ring, interval)
      } else if (document.visibilityState === 'visible' && lastBeat && Date.now() - lastBeat >= interval) {
        window.clearInterval(repeat)
        ring()
        repeat = window.setInterval(ring, interval)
      }
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      document.removeEventListener('visibilitychange', sync)
      window.clearTimeout(first)
      window.clearInterval(repeat)
      onStopArrival?.()
    }
  }, [confirmed, id, mode, onArrival, onStopArrival])

  useEffect(() => {
    if (!pending) return
    let canceled = false
    let sending = false
    let acknowledged = false
    let retry: ReturnType<typeof setTimeout>
    async function deliver() {
      if (canceled || sending || acknowledged || document.visibilityState !== 'visible') return
      sending = true
      clearTimeout(retry)
      try {
        await receipt(demoId, mode, id, 'delivered')
        acknowledged = true
        if (!canceled) setReceiptError(false)
      } catch {
        if (!canceled) {
          setReceiptError(true)
          retry = setTimeout(deliver, 4000)
        }
      } finally {
        sending = false
      }
    }
    retry = setTimeout(deliver, 0)
    document.addEventListener('visibilitychange', deliver)
    return () => {
      canceled = true
      clearTimeout(retry)
      document.removeEventListener('visibilitychange', deliver)
    }
  }, [demoId, mode, id, pending])

  const markOpened = () => {
    if (opened.current || notice.opened_at || confirmed) return
    opened.current = true
    void act(() => receipt(demoId, mode, id, 'opened')).then((ok) => { opened.current = ok })
  }
  const confirm = () => void act(async () => {
    setConfirmError('')
    try {
      const result = await receipt(demoId, mode, id, 'confirmed')
      setSaved({ confirmedAt: result?.confirmed_at ?? null })
    } catch (cause) {
      setConfirmError(cause instanceof Error ? cause.message : '확인을 저장하지 못했어요. 다시 눌러 주세요.')
      throw cause
    }
  })
  const confirmedAt = notice.confirmed_at ?? saved?.confirmedAt ?? null
  const soundHint = !confirmed && soundLocked && <p className="care-muted">화면을 한 번 누르면 카드 알림음이 켜져요.</p>

  return (
    <section className="care-panel care-card-inbox" aria-label="받은 가족 카드 안내">
      <h2>가족이 보낸 카드</h2>
      <p>{confirmed ? '확인함' : '확인 대기'}</p>
      <button ref={trigger} type="button" className="care-primary" aria-haspopup="dialog"
        onClick={() => { setOpen(true); markOpened() }}>받은 카드 보기</button>
      {soundHint}
      {pending && receiptError && <p role="status">알림 수신 확인을 다시 보내는 중입니다.</p>}
      <CardDialog open={open} title="받은 가족 카드" returnFocus={trigger} arrival={newArrival}
        onClose={() => { setOpen(false); setNewArrival(false) }} error={confirmError}>
        {mode === 'scenario' ? <EvacuationCard
          guide={notice.card ?? null} siteLabel={siteLabel} sentSiteLabel={sentSiteLabel}
          risk={risk} alertLabel={alertLabelOf(guide?.mock_alert_level)} rainMm={guide?.rain_mm ?? null}
          notification={saved ? { ...notice, status: 'confirmed', confirmed_at: confirmedAt } : notice}
          animateCheck={!!saved} mode="ward" cleared={cleared} confirming={working}
          onConfirm={confirm}
        /> : <>
          <WeatherCard weather={weather} sentAt={notice.sent_at} />
          <WardConfirm confirmed={confirmed} confirmedAt={confirmedAt} confirming={working}
            animateCheck={!!saved} sender="가족" onConfirm={confirm} />
        </>}
        {soundHint}
      </CardDialog>
    </section>
  )
}
