import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { Brand } from '@/components/Brand'
import type { WeatherSceneFrame } from './mapSlot'
import { ApiError, api, roles, type Account, type Session, type DemoState } from './api'
import { Guardian, Ward, Operator, type Act } from './RoleScreens'
import { FamilyRiskAlarm } from './FamilyRiskAlarm'
import { useAlarmSound } from './useAlarmSound'
import './guardian.css'

export default function GuardianDemo() {
  const [session, setSession] = useState<Session | null>(null)
  // 이 브라우저에 남아 있는 이전 세션. 첫 화면에서는 자동으로 들어가지 않고 ‘이어서 하기’로만 쓴다.
  const [resumable, setResumable] = useState<Session | null>(null)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [booting, setBooting] = useState(true)
  const [site, setSite] = useState('')
  const [state, setState] = useState<DemoState | null>(null)
  const [scene, setScene] = useState<WeatherSceneFrame | null>(null)
  const [version, refresh] = useState(0)
  const [actionError, setActionError] = useState('')
  const [networkError, setNetworkError] = useState('')
  const [working, setWorking] = useState(false)
  const [resetNotice, setResetNotice] = useState('')
  const busyRef = useRef<symbol | null>(null)
  const currentDemo = useRef('')
  const alarmSound = useAlarmSound(session?.role === 'guardian' || session?.role === 'ward')
  const enter = (s: Session) => {
    currentDemo.current = s.demo_id
    setSession(s)
    const url = new URL(window.location.href)
    url.searchParams.set('role', s.role)
    window.history.replaceState(null, '', url)
  }

  const changeRound = useCallback((previousId: string, nextId: string) => {
    if (currentDemo.current !== previousId || !nextId || previousId === nextId) return
    currentDemo.current = nextId
    busyRef.current = null
    setSession((previous) => previous && { ...previous, demo_id: nextId })
    setState(null)
    setScene(null)
    setSite('')
    setWorking(false)
    setActionError('')
    setNetworkError('')
    setResetNotice(nextId)
  }, [])
  useEffect(() => {
    if (!resetNotice) return
    const timeout = setTimeout(() => setResetNotice(''), 5000)
    return () => clearTimeout(timeout)
  }, [resetNotice])

  useEffect(() => {
    let canceled = false
    const setup = async () => {
      try {
        const result = await api<{ accounts: Account[] }>('/accounts')
        if (!canceled) setAccounts(result.accounts)
        const saved = await api<Session>('/session')
        // 첫 화면(`/`)은 여러 역할을 번갈아 여는 노트북에서도 항상 계정 선택을 보여 준다.
        // 앱 복귀 주소(`/guardian-demo`)나 같은 역할 주소(`?role=…`)에서는 이전 세션을 바로 복구한다.
        const hint = new URLSearchParams(window.location.search).get('role')
        const resumePath = window.location.pathname.replace(/\/$/, '') === '/guardian-demo'
        if (canceled) return
        if (hint === saved.role || (!hint && resumePath)) enter(saved)
        else setResumable(saved)
      } catch (err) {
        if (!canceled && !(err instanceof ApiError && err.status === 401))
          setActionError(message(err))
      } finally {
        if (!canceled) setBooting(false)
      }
    }
    void setup()
    return () => {
      canceled = true
    }
  }, [])

  useEffect(() => {
    if (!session) return
    const controller = new AbortController()
    const family = session.role !== 'operator'
    const query = family ? '?view=family' : site ? '?site_id=' + encodeURIComponent(site) : ''
    let timer: ReturnType<typeof setTimeout>
    let stream: EventSource | undefined
    let loading = false
    let queued = false
    let sceneLoading = false
    const pollScene = async () => {
      if (family || sceneLoading) return
      sceneLoading = true
      try {
        const frame = await api<WeatherSceneFrame>('/scene', 'GET', undefined, { signal: controller.signal })
        if (!controller.signal.aborted && currentDemo.current === session.demo_id) {
          setScene(frame.demo_id === session.demo_id ? frame : null)
        }
      } catch {
        if (!controller.signal.aborted) setScene(null)
      } finally {
        sceneLoading = false
      }
    }
    const poll = async () => {
      clearTimeout(timer)
      if (controller.signal.aborted || (family && document.hidden)) return
      if (loading) {
        queued = true
        return
      }
      loading = true
      try {
        void pollScene()
        const next = await api<DemoState>('/state' + query, 'GET', undefined, { signal: controller.signal })
        if (
          next.environment_mode === 'scenario' && next.role !== 'operator' &&
          next.depth_cm !== null &&
          (!Number.isFinite(next.depth_cm) || next.depth_cm < 0)
        ) {
          throw new Error('가족 수심 응답을 확인해 주세요.')
        }
        if (!controller.signal.aborted && currentDemo.current === session.demo_id) {
          if (next.demo_id !== session.demo_id) {
            changeRound(session.demo_id, next.demo_id)
            return
          }
          setState((previous) =>
            family &&
            previous?.role === next.role &&
            previous.demo_id === next.demo_id &&
            previous.revision > next.revision
              ? previous
              : next,
          )
          setNetworkError('')
          if (!document.hidden && !stream && typeof EventSource !== 'undefined') {
            const params = new URLSearchParams({ after: String(next.revision) })
            if (!family && site) params.set('site_id', site)
            stream = new EventSource('/demo-api/v1/events?' + params)
            stream.addEventListener('state.changed', (event) => {
              if (controller.signal.aborted || currentDemo.current !== session.demo_id) return
              const data = JSON.parse(event.data)
              if (data.demo_id && data.demo_id !== session.demo_id) changeRound(session.demo_id, data.demo_id)
              else void poll()
            })
            stream.onerror = poll
          }
        }
      } catch (err) {
        if (controller.signal.aborted || currentDemo.current !== session.demo_id) return
        setScene(null)
        if (err instanceof ApiError && err.status === 401) {
          setSession(null)
          // 끝난 세션으로 '이어서 하기'가 다시 뜨지 않게 함께 지운다.
          setResumable(null)
          setState(null)
          setNetworkError('')
          setActionError('세션이 만료되었습니다. 시연 계정을 다시 선택하세요.')
          return
        }
        setNetworkError('최신 시연 상태를 받을 수 없습니다. 서버에 다시 연결하고 있습니다.')
      } finally {
        loading = false
      }
      if (!controller.signal.aborted && !(family && document.hidden)) {
        const delay = queued ? 0 : family && stream?.readyState === 1 ? 5000 : 1200
        queued = false
        timer = setTimeout(poll, delay)
      }
    }
    const onVisibility = () => {
      if (document.hidden) {
        clearTimeout(timer)
        stream?.close()
        stream = undefined
      } else {
        void poll()
      }
    }
    if (family) document.addEventListener('visibilitychange', onVisibility)
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
      stream?.close()
      if (family) document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [session, site, version, changeRound])

  const act: Act = async (task) => {
    if (busyRef.current) return false
    const action = Symbol()
    busyRef.current = action
    setWorking(true)
    setActionError('')
    try {
      await task()
      if (busyRef.current === action) refresh((v) => v + 1)
      return true
    } catch (err) {
      if (busyRef.current === action) {
        setActionError(message(err))
        refresh((v) => v + 1)
      }
      return false
    } finally {
      if (busyRef.current === action) {
        busyRef.current = null
        setWorking(false)
      }
    }
  }
  function login(id: string) {
    if (!id) return
    if (accounts.some((account) => account.id === id && account.role !== 'operator')) {
      void alarmSound.enable()
    }
    void act(async () => enter(await api<Session>('/session', 'POST', { account_id: id })))
  }
  /** '이어서 하기': 서버에 세션이 아직 살아 있는지 먼저 확인한다. 끝났으면 버튼을 지우고 계정 선택을 안내한다. */
  function resume() {
    return act(async () => {
      try {
        enter(await api<Session>('/session'))
      } catch (err) {
        setResumable(null)
        if (err instanceof ApiError && err.status === 401)
          throw new Error('이전 세션이 끝났어요. 시연 계정을 다시 선택해 주세요.')
        throw err
      }
    })
  }
  async function logout() {
    await api<void>('/session', 'DELETE')
    alarmSound.release()
    currentDemo.current = ''
    setResetNotice('')
    setState(null)
    setScene(null)
    setSession(null)
    setResumable(null)
    const url = new URL(window.location.href)
    url.searchParams.delete('role')
    window.history.replaceState(null, '', url)
    setSite('')
    setNetworkError('')
  }
  const messages = <>
        {actionError && (
          <p className="care-error" role="alert">
            {actionError}
          </p>
        )}
        {networkError && (
          <p className="care-error" role="status">
            {networkError}
          </p>
        )}
  </>
  const content = () => {
    if (booting) return <p role="status">시연 세션을 확인하고 있습니다.</p>
    if (!session)
      return (
        <section className="care-panel care-login">
          <p className="care-brow">가족 안부 시연</p>
          <h1>계정 선택</h1>
          <p>이 기기에서 사용할 계정을 선택하면 바로 로그인됩니다.</p>
          {resumable && (
            <button
              type="button"
              className="care-primary"
              disabled={working}
              onClick={() => void resume()}
            >
              이어서 하기 · {resumable.label}({roles[resumable.role]})
            </button>
          )}
          <label>
            시연 계정
            <select
              value=""
              disabled={working || !accounts.length}
              onChange={(e) => login(e.target.value)}
            >
              <option value="">계정을 선택하세요</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label} · {roles[a.role]}
                </option>
              ))}
            </select>
          </label>
          {!accounts.length && (
            <button type="button" onClick={() => window.location.reload()}>
              연결 다시 시도
            </button>
          )}
        </section>
      )
    if (!state || state.role !== session.role)
      return <p role="status">시연 상태를 불러오는 중입니다.</p>
    const props = { act, working }
    if (state.role === 'operator') {
      const reset = () => void act(async () => {
        const result = await api<{demo_id: string}>('/reset', 'POST', {expected_demo_id: state.demo_id}, {demoId: state.demo_id})
        changeRound(state.demo_id, result.demo_id)
      })
      return <Operator key={state.demo_id} {...props} state={state} scene={scene} selectedSite={site} onSelect={setSite} onReset={reset} />
    }
    const alarm = state.environment_mode === 'scenario' && <FamilyRiskAlarm state={state} sound={alarmSound} />
    if (state.role === 'ward') {
      return <Ward key={state.demo_id} {...props} state={state} messages={messages}
        onArrival={alarmSound.ready || !alarmSound.supported ? alarmSound.notifyArrival : undefined}
        onStopArrival={alarmSound.stopArrival} soundLocked={alarmSound.supported && !alarmSound.ready}>{alarm}</Ward>
    }
    return (
      <Fragment key={state.demo_id}>
        {alarm}
        <Guardian {...props} state={state} />
      </Fragment>
    )
  }
  return (
    <div className="care-app">
      {/* 머리 막대 아무 곳이나 누르면 새로고침한다(로그아웃 영역 제외). */}
      <header className="care-header" onClick={() => window.location.reload()}>
        <button
          type="button"
          className="care-brand-btn"
          aria-label="범람 · 새로고침"
          onClick={(e) => {
            e.stopPropagation()
            window.location.reload()
          }}
        >
          <Brand />
        </button>
        {session && (
          <div onClick={(e) => e.stopPropagation()}>
            {resetNotice === session.demo_id && <span role="status">시연 초기화 완료</span>}
            <span>{roles[session.role]}</span>
            <button
              type="button"
              className="care-text-btn"
              disabled={working}
              onClick={() => void act(logout)}
            >
              로그아웃
            </button>
          </div>
        )}
      </header>
      <main
        className={
          'care-body' +
          (session?.role === 'operator' ? ' care-operator' : '') +
          (session?.role === 'guardian' ? ' care-has-tabs' : '') +
          (session?.role === 'ward' ? ' care-ward-view' : '')
        }
      >
        {!(session?.role === 'ward' && state?.role === 'ward') && messages}
        {content()}
      </main>
    </div>
  )
}

function message(error: unknown) {
  return error instanceof Error ? error.message : '시연 서버에 연결할 수 없습니다.'
}
