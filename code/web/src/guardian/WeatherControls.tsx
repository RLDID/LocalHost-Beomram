import { useState } from 'react'
import type { Environment, WeatherControls as Catalog } from './api'

type WeatherProps = {
  env: Environment
  catalog: Catalog
  disabled: boolean
  update: (values: Record<string, unknown>) => Promise<boolean>
}

const timeFormat = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})
const dayFormat = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric',
})
const timeJumps = [
  { minutes: 5, label: '5분' },
  { minutes: 60, label: '1시간' },
  { minutes: 360, label: '6시간' },
]

function localMinuteKst(ms: number) {
  return new Date(ms + 9 * 3_600_000).toISOString().slice(0, 16)
}

export function PatternControl({ env, catalog, disabled, update }: WeatherProps) {
  const entry = catalog.patterns.find((pattern) => pattern.id === env.weather_pattern)
  const manual = env.weather_pattern === 'manual'
  const elapsed = env.pattern_started_at
    ? Math.floor((Date.parse(env.simulated_at) - Date.parse(env.pattern_started_at)) / 60_000)
    : 0
  const timed = entry && entry.id !== 'baseline' && entry.duration_minutes > 0
  const atClockEnd = Date.parse(env.simulated_at) >= Date.parse(catalog.clock_end)
  return (
    <>
      <label className="care-control-row">
        <span>시나리오</span>
        <select aria-label="강수 시나리오" disabled={disabled || atClockEnd}
          value={env.weather_pattern} onChange={(e) => void update({ weather_pattern: e.target.value })}>
          {manual && <option value="manual" disabled>직접 설정한 강수</option>}
          {catalog.patterns.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      {timed && (
        <div className="care-pattern-info">
          <div>
            <span>{elapsed >= entry.duration_minutes ? '시나리오 종료' : `진행 ${elapsed} / ${entry.duration_minutes}분`}</span>
            <button type="button" disabled={disabled || atClockEnd}
              onClick={() => void update({ weather_pattern: entry.id })}>다시 시작</button>
          </div>
          <details key={entry.id}>
            <summary>{entry.source ? '관측 강수 · 합성 수심' : '강수 변화 보기'}</summary>
            <p>{entry.description}</p>
            {entry.source && <a href={entry.source.url} target="_blank" rel="noreferrer">{entry.source.label}</a>}
          </details>
        </div>
      )}
    </>
  )
}

export function RainAndClock({ env, catalog, disabled, update }: WeatherProps) {
  const [rain, setRain] = useState<{ pattern: string; value: string } | null>(null)
  const [target, setTarget] = useState('')
  const now = Date.parse(env.simulated_at)
  const end = Date.parse(catalog.clock_end)
  const start = Date.parse(catalog.clock_start)
  const remaining = Math.max(0, end - now)
  const finished = remaining === 0
  const timeDisabled = disabled || finished
  const targetMs = target ? Date.parse(target + '+09:00') : NaN
  const canSeek = !timeDisabled && targetMs > now && targetMs <= end
  const rainInput = rain?.pattern === env.weather_pattern ? rain.value : String(env.rain_mm)
  const editRain = (value: string) => setRain({ pattern: env.weather_pattern, value })
  const submitRain = async (value: string) => {
    if (value.trim() && await update({ rain_mm: Number(value) })) setRain(null)
  }
  return (
    <section className="care-panel care-weather-panel">
      <h2>강수와 시간</h2>
      <form className="care-rain-adjust" onSubmit={(e) => { e.preventDefault(); void submitRain(rainInput) }}>
        <label htmlFor="care-rain-slider">{env.interval_min}분 강수량</label>
        <input id="care-rain-slider" type="range" min="0" max={catalog.rain_max_mm} step="1"
          aria-label="시간당 강수량 조절" disabled={disabled} value={Number(rainInput)}
          onChange={(e) => editRain(e.target.value)}
          onPointerUp={(e) => void submitRain(e.currentTarget.value)}
          onKeyUp={(e) => {
            if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key))
              void submitRain(e.currentTarget.value)
          }} />
        <input type="number" aria-label="강수량 (mm)" min="0" max={catalog.rain_max_mm} step="0.1"
          disabled={disabled} value={rainInput} onChange={(e) => editRain(e.target.value)} />
        <span aria-hidden="true">mm</span>
        <button disabled={disabled || !rainInput.trim()}>적용</button>
      </form>
      <div className="care-sim-clock">
        <div>
          <span>{dayFormat.format(now)} KST</span>
          <strong><time dateTime={env.simulated_at}>{timeFormat.format(now)}</time></strong>
        </div>
        <span className="care-play-state">{finished ? '시계 종료' : env.playing ? '재생 중' : '일시정지'}</span>
      </div>
      <div className="care-clock-play">
        <label className="care-control-row"><span>재생 배속</span>
          <select disabled={timeDisabled} value={env.speed} onChange={(e) => void update({ speed: Number(e.target.value) })}>
            {catalog.speeds.map((speed) => <option key={speed} value={speed}>{speed}배속</option>)}
          </select>
        </label>
        <button type="button" disabled={timeDisabled} onClick={() => void update({ playing: !env.playing })}>
          {env.playing ? '일시정지' : '시간 재생'}
        </button>
      </div>
      <div className="care-time-jumps" role="group" aria-label="가상 시간 진행">
        {timeJumps.map(({ minutes, label }) => (
          <button type="button" key={minutes} aria-label={`가상 시간 ${label} 진행`}
            disabled={timeDisabled || minutes > catalog.max_advance_minutes}
            onClick={() => void update({ advance_minutes: minutes })}>+{label}</button>
        ))}
      </div>
      <details className="care-time-seek">
        <summary>날짜·시각으로 이동</summary>
        <form onSubmit={async (e) => {
          e.preventDefault()
          if (canSeek && await update({ simulated_at: new Date(targetMs).toISOString() })) setTarget('')
        }}>
          <label htmlFor="care-seek-target">이동할 날짜와 시각 (KST)</label>
          <input id="care-seek-target" type="datetime-local" required step="60" disabled={timeDisabled}
            min={localMinuteKst(Math.min(end, (Math.floor(now / 60_000) + 1) * 60_000))}
            max={localMinuteKst(end)} value={target} onChange={(e) => setTarget(e.target.value)} />
          <button type="submit" disabled={!canSeek}>이동</button>
        </form>
        <p>{dayFormat.format(start)} {timeFormat.format(start).slice(0, 5)} ~ {dayFormat.format(end)} {timeFormat.format(end).slice(0, 5)} KST</p>
      </details>
    </section>
  )
}
