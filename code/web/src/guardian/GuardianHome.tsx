import { Crosshair } from 'lucide-react'
import type { FamilyState } from './api'
import { FamilyScene } from './FamilyScene'
import { RainfallReading } from './RainfallReading'
import { HeightInput } from './HeightParts'
import { useStoredHeight } from './heightStore'
import { useFamilyScene } from './mapSlot'
import type { useGuardianLocation } from './useGuardianLocation'

type Props = { state: FamilyState } & ReturnType<typeof useGuardianLocation>

const locationText = {
  demo: '시연 위치 · 해운대센트럴호텔',
  locating: '내 위치를 확인하는 동안 해운대 시연 위치를 표시합니다',
  denied: '위치 권한이 꺼져 있어 해운대 시연 위치를 표시합니다. 브라우저 설정에서 허용한 뒤 다시 시도하세요.',
  unavailable: '현재 위치를 확인할 수 없어 해운대 시연 위치를 표시합니다',
}

export function GuardianHome({ state, location, locate, showDemo }: Props) {
  const [height, changeHeight] = useStoredHeight('beomram.height-cm', 170)
  const scenario = state.environment_mode === 'scenario'
  const frame = useFamilyScene('home', state.demo_id, state.environment_mode)
  const point = location.status === 'found' ? location.point : undefined
  return (
    <>
      <div className="care-title">
        <p className="care-brow">홈</p>
        <h1>{scenario ? '내 위치 침수 보기' : '내 위치 지도'}</h1>
      </div>
      <section className="care-panel !p-0 overflow-hidden">
        <div className="flex items-center justify-between gap-2 px-3 py-1.5 text-sm">
          <span className="text-muted">
            {location.status === 'found'
              ? `내 위치${Number.isFinite(location.accuracyM) ? ' · 정확도 반경 ' + Math.round(location.accuracyM) + 'm' : ''}`
              : locationText[location.status]}
          </span>
          <button type="button" className="care-text-btn !min-h-[36px]" disabled={location.status === 'locating'} onClick={locate}>
            <Crosshair className="mr-1 inline size-4" aria-hidden />
            {location.status === 'locating' ? '확인 중…' : location.status === 'found' ? '다시 찾기' : '내 위치 사용'}
          </button>
        </div>
        <FamilyScene frame={frame} point={point} heightCm={height} profile="home">
          <RainfallReading mode={state.environment_mode} weather={state.current_weather} scenarioMm={frame?.environment.rain_mm} />
        </FamilyScene>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-3 py-2">
          <HeightInput label="내 키" value={height} onChange={changeHeight} />
          {location.status === 'found' && (
            <button type="button" className="care-text-btn !min-h-[36px]" onClick={showDemo}>
              시연 위치로 보기
            </button>
          )}
        </div>
      </section>
    </>
  )
}
