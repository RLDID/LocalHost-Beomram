import { lazy, Suspense, useRef, useState, type ReactNode } from 'react'
import type { WeatherSceneFrame } from './mapSlot'
import {
  api,
  phases,
  timeText,
  type Phase,
  type EnvironmentMode,
  type Environment,
  type FamilyEnvironment,
  type FamilyState,
  type OperatorState,
} from './api'
import { House, Users } from 'lucide-react'
import { riskOf, useCareGuide } from './careGuide'
import { GuardianHome } from './GuardianHome'
import { RainfallReading } from './RainfallReading'
import { useGuardianLocation } from './useGuardianLocation'
import { ReceivedCard } from './ReceivedCard'
import { CardComposer, MapSlot, RainPanel } from './GuardianExtras'
import { PatternControl, RainAndClock } from './WeatherControls'

export type Act = (task: () => Promise<unknown>) => Promise<boolean>
type Props = { working: boolean; act: Act }
type FamilyProps = Props & { state: FamilyState }
const OperatorScene = lazy(() => import('./OperatorScene'))
const stageDate = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric' })

function Stage({ env }: { env: FamilyEnvironment | Environment }) {
  return (
    <div className={'care-stage' + (env.phase === 'danger' ? ' is-danger' : '')}>
      <span>
        모의 강수 예보 · {phases[env.phase]}
        {'rain_mm' in env && (
          <small>
            {env.interval_min}분 강수량 {env.rain_mm} mm
          </small>
        )}
      </span>
      <span>{stageDate.format(new Date(env.simulated_at))} {timeText(env.simulated_at)} KST · 가상 시연</span>
    </div>
  )
}
type GuardianTab = 'home' | 'family'
const TAB_KEY = 'beomram.guardian-tab'

/** 보호자 화면: 아래 탭 막대로 ‘홈’(내 위치 지도)과 ‘가족’(가족 카드·어머니 위치)을 나눈다. */
export function Guardian(props: FamilyProps) {
  const [tab, setTab] = useState<GuardianTab>(() => {
    try {
      return window.localStorage.getItem(TAB_KEY) === 'family' ? 'family' : 'home'
    } catch {
      return 'home'
    }
  })
  const location = useGuardianLocation(tab === 'home')
  const choose = (next: GuardianTab) => {
    setTab(next)
    window.scrollTo({ top: 0 })
    try {
      window.localStorage.setItem(TAB_KEY, next)
    } catch {
      /* 저장이 막혀도 이번 방문 동안은 쓴다 */
    }
  }
  return (
    <>
      {tab === 'home'
        ? <GuardianHome state={props.state} {...location} />
        : <GuardianFamily {...props} />}
      <nav className="care-tabbar" aria-label="보호자 메뉴">
        <button
          type="button"
          aria-current={tab === 'home' ? 'page' : undefined}
          onClick={() => choose('home')}
        >
          <House className="size-5" aria-hidden />홈
        </button>
        <button
          type="button"
          aria-current={tab === 'family' ? 'page' : undefined}
          onClick={() => choose('family')}
        >
          <Users className="size-5" aria-hidden />
          가족
        </button>
      </nav>
    </>
  )
}

function GuardianFamily({ state, working, act }: FamilyProps) {
  const guide = useCareGuide(state)
  const scenario = state.environment_mode === 'scenario'
  return (
    <>
      <h1 className="sr-only">가족 소식</h1>
      <CardComposer key={state.environment_mode} state={state} guide={guide} working={working} act={act} />
      <section className="care-panel">
        <h2>어머니 위치</h2>
        <MapSlot state={state} />
      </section>
      {scenario && <RainPanel state={state} guide={guide} />}
    </>
  )
}

type WardProps = FamilyProps & {
  children?: ReactNode
  messages?: ReactNode
  onArrival?: () => void
  onStopArrival?: () => void
  soundLocked?: boolean
}

export function Ward({ state, working, act, children, messages, onArrival, onStopArrival, soundLocked }: WardProps) {
  const guide = useCareGuide(state)
  const site = state.ward_location
  const scenario = state.environment_mode === 'scenario'
  const latest = state.notifications.at(-1)
  const notice = scenario || !latest?.card ? latest : undefined
  const label = (siteId: string) => state.sites.find((item) => item.site_id === siteId)?.label ?? siteId
  return (
    <>
      <div className="care-title"><h1>우리 가족 소식</h1></div>
      {scenario && children}
      {messages}
      {notice ? (
        <ReceivedCard key={[state.demo_id, state.environment_mode, notice.notification_id].join(':')}
          demoId={state.demo_id} mode={state.environment_mode} weather={state.current_weather} notice={notice}
          onArrival={onArrival} onStopArrival={onStopArrival} soundLocked={soundLocked}
          siteLabel={site?.label ?? label(notice.site_id)}
          sentSiteLabel={site && notice.site_id !== site.site_id ? label(notice.site_id) : null}
          risk={riskOf(state, guide)} guide={guide}
          cleared={scenario && state.environment.phase === 'cleared'}
          working={working} act={act} />
      ) : (
        <section className="care-panel care-ward">
          <h2>{scenario ? '아직 받은 대피 카드가 없어요' : '아직 받은 카드가 없어요'}</h2>
          <p>가족이 보내면 이 화면에 바로 떠요.</p>
        </section>
      )}
      {!scenario && <RainfallReading mode="current" weather={state.current_weather} />}
    </>
  )
}

export function Operator({
  state,
  scene,
  selectedSite,
  onSelect,
  onReset,
  working,
  act,
}: Props & { state: OperatorState; scene: WeatherSceneFrame | null; selectedSite: string; onSelect: (v: string) => void; onReset: () => void }) {
  const activeMode = state.environment_mode ?? 'current'
  const activeScene = scene?.demo_id === state.demo_id && scene.environment_mode === activeMode ? scene : null
  const scenario = activeMode === 'scenario'
  const env = state.environment
  const siteId = scenario ? selectedSite || env.site_id : scene?.ward_location.site_id ?? ''
  const resetDialog = useRef<HTMLDialogElement>(null)
  const update = (values: object) =>
    act(async () => {
      await api('/environment', 'PATCH', { site_id: siteId, ...values }, { demoId: state.demo_id })
    })
  const isChangingSite = scenario && siteId !== env.site_id
  const disabled = working || isChangingSite
  const weatherProps = { env, catalog: state.weather_controls, disabled, update }
  const changeMode = (mode: EnvironmentMode) =>
    act(() => api('/environment-mode', 'PUT', { environment_mode: mode }, { demoId: state.demo_id }))
  return (
    <>
      <div className="care-operator-heading">
        <div className="care-title">
          <h1>{scenario ? '가상 환경 제어' : '현재 날씨'}</h1>
        </div>
        <div className="care-mode-switch" role="group" aria-label="환경 모드">
          {(['current', 'scenario'] as const).map((mode) => (
            <button key={mode} type="button" aria-pressed={mode === activeMode}
              disabled={working} onClick={() => {
                if (mode !== activeMode) void changeMode(mode)
              }}>
              {mode === 'current' ? '현재 날씨' : '가상 시나리오'}
            </button>
          ))}
        </div>
        {scenario && <Stage env={env} />}
      </div>
      <div className={'care-operator-grid' + (scenario ? '' : ' is-current')}>
        <section className="care-scene-panel" aria-label="가족 등록 지점 3D 장면">
          {activeScene ? (
            <Suspense fallback={<p role="status">3D 장면을 불러오는 중입니다.</p>}>
              <OperatorScene key={activeScene.demo_id + ':' + activeScene.ward_location.site_id} frame={activeScene} />
            </Suspense>
          ) : (
            <p role="status">등록 지점의 장면을 불러올 수 없습니다. 다시 연결하고 있습니다.</p>
          )}
          <RainfallReading mode={activeMode} weather={state.current_weather} scenarioMm={activeScene?.environment?.rain_mm} />
          {activeScene && activeScene.ward_location.site_id !== siteId && (
            <p className="care-scene-notice" role="status">환경 제어 지점과 가족 등록 지점이 다릅니다.</p>
          )}
        </section>
        {scenario && <div className="care-operator-controls">
          <section className="care-panel">
            <div className="care-panel-heading">
              <h2>환경 선택</h2>
              <button className="care-reset-trigger" disabled={working} onClick={() => resetDialog.current?.showModal()}>
                전체 초기화
              </button>
            </div>
            <dialog className="care-reset-dialog" ref={resetDialog} aria-labelledby="care-reset-title" aria-describedby="care-reset-description">
              <h2 id="care-reset-title">시연을 처음부터 시작할까요?</h2>
              <p id="care-reset-description">
                보호자와 피보호자의 안부·알림·대피 카드·모의 연락 기록을 지웁니다.
                날씨와 시계도 처음으로 돌아갑니다. 세 기기의 로그인은 유지됩니다.
              </p>
              <div className="care-actions">
                <button type="button" autoFocus onClick={() => resetDialog.current?.close()}>취소</button>
                <button type="button" className="care-danger" disabled={working} onClick={() => {
                  resetDialog.current?.close()
                  onReset()
                }}>초기화하기</button>
              </div>
            </dialog>
            <label className="care-control-row">
              <span>시연 지점</span>
              <select
                value={siteId}
                onChange={(e) => onSelect(e.target.value)}
              >
                {state.sites.map((s) => (
                  <option key={s.site_id} value={s.site_id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            <PatternControl {...weatherProps} />
            <div className="care-phase" role="group" aria-label="기본 단계로 이동">
              {(Object.entries(phases) as [Phase, string][]).map(([value, label]) => (
                <button
                  key={value}
                  disabled={disabled}
                  aria-pressed={env.phase === value}
                  onClick={() => void update({ phase: value })}
                >
                  {label}
                </button>
              ))}
            </div>
          </section>
          <RainAndClock key={env.site_id} {...weatherProps} />
        </div>}
      </div>
    </>
  )
}
