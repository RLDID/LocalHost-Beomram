import { useEffect, useRef, useState } from 'react'
import { BellRing, ChevronDown, ChevronUp, Volume2 } from 'lucide-react'
import type { FamilyState } from './api'
import type { useAlarmSound } from './useAlarmSound'
import './family-risk-alarm.css'

type Sound = Pick<ReturnType<typeof useAlarmSound>, 'supported' | 'ready' | 'play' | 'stop'>
type Response = 'heard' | 'closed'

// Keep only the most recent event per family role and site for this browser tab.
function remember(key: string, id: string, response: Response) {
  try {
    sessionStorage.setItem(key, JSON.stringify([id, response]))
  } catch {
    /* optional storage */
  }
}

function lastResponse(key: string, id: string): Response | null {
  try {
    const record = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    return record?.[0] === id ? record[1] : null
  } catch {
    return null
  }
}

export function FamilyRiskAlarm({ state, sound }: { state: FamilyState; sound: Sound }) {
  if (state.environment_mode !== 'scenario') return null
  const { phase, mock_alert_level: alertLevel, risk_alarm_id: id } = state.environment
  const site = state.ward_location
  if (!site || !id) return null
  const storeKey = ['beomram-risk-alarm', state.demo_id, state.role, site.site_id].join(':')
  return (
    <Alarm
      key={storeKey + ':' + id}
      storeKey={storeKey}
      id={id}
      sound={sound}
      site={site.label}
      depthCm={state.depth_cm}
      title={
        phase === 'danger'
          ? '침수 위험이 커졌어요'
          : alertLevel === 'warning'
            ? '호우 경보가 발효됐어요'
            : '호우 특보가 발효됐어요'
      }
      guardian={state.role === 'guardian'}
    />
  )
}

function Alarm({
  storeKey,
  id,
  sound,
  site,
  depthCm,
  title,
  guardian,
}: {
  storeKey: string
  id: string
  sound: Sound
  site: string
  depthCm: number | null
  title: string
  guardian: boolean
}) {
  const [previous] = useState(() => lastResponse(storeKey, id))
  const [closed, setClosed] = useState(previous === 'closed')
  const heard = useRef(previous === 'heard')
  const { ready, play, stop } = sound
  useEffect(() => {
    if (closed || !ready || heard.current) return
    const ring = () => {
      if (heard.current || !play()) return
      heard.current = true
      remember(storeKey, id, 'heard')
    }
    const timer = window.setTimeout(ring, 0)
    document.addEventListener('visibilitychange', ring)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', ring)
      stop()
    }
  }, [closed, ready, play, stop, storeKey, id])

  const fold = () => {
    stop()
    remember(storeKey, id, 'closed')
    setClosed(true)
  }
  const depthText = depthCm === null ? '시연 수심 자료 없음' : '시연 수심 ' + depthCm + ' cm'
  // 닫은 경보는 없애지 않고 작은 띠로 접어 둔다. 누르면 다시 펼쳐 볼 수 있다(경보음은 다시 울리지 않는다).
  if (closed)
    return (
      <button
        type="button"
        className="care-risk-alarm-mini"
        aria-label={site + ' · ' + title + ' · ' + depthText + ' · 경보 다시 보기'}
        onClick={() => {
          heard.current = true
          remember(storeKey, id, 'heard')
          setClosed(false)
        }}
      >
        <span className="care-alarm-mini-badge" aria-hidden="true">
          <BellRing size={18} />
        </span>
        <span className="care-alarm-mini-text" aria-hidden="true">
          <span className="care-alarm-mini-title">{title}</span>
          <span className="care-alarm-mini-sub">
            <span className="care-alarm-mini-site">{site} ·</span>
            <b>{depthCm === null ? '수심 미산출' : '수심 ' + depthCm + 'cm'}</b>
          </span>
        </span>
        <span className="care-alarm-mini-open" aria-hidden="true">
          <ChevronDown size={18} />
        </span>
      </button>
    )
  return (
    <section
      className="care-risk-alarm"
      role="alert"
      aria-label="등록 지점 위험 알림"
      aria-atomic="false"
    >
      {/* 윗줄 어디를 눌러도 접힌다(접힌 띠를 누르면 펼쳐지는 것과 짝). 키보드·화면 낭독기는 오른쪽 화살표 버튼('경보 닫기')을 쓴다. */}
      <div className="care-alarm-head" onClick={fold}>
        <span className="care-alarm-badge" aria-hidden="true">
          <BellRing size={22} />
        </span>
        <div className="care-alarm-heading">
          <p className="care-alarm-site">{site} · 시연 경보</p>
          <h2>{title}</h2>
        </div>
        <button type="button" className="care-alarm-close" aria-label="경보 닫기">
          <ChevronUp size={20} aria-hidden="true" />
        </button>
      </div>
      <p className="care-alarm-depth" aria-live="off">
        <span>시연 수심</span>{' '}
        <b>{depthCm === null ? '자료 없음' : depthCm + ' cm'}</b>
      </p>
      {!guardian && <p className="care-alarm-message">가족이 대피 카드를 보내면 이 화면에 바로 떠요.</p>}
      {sound.supported && !ready && (
        <p className="care-alarm-sound-hint">
          <Volume2 size={16} aria-hidden="true" />
          화면을 한 번 누르면 경보음이 울려요.
        </p>
      )}
    </section>
  )
}
