import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { GuardianState } from '../../../simulator/guardian-scene.js'
import type { ScenePoint } from '../../../simulator/scene-data.js'
import type { FamilySceneFrame } from './mapSlot'
import './family-scene.css'

type Scene = ReturnType<typeof import('../../../simulator/family-scene.js').mountFamilyScene>
type Reading = ReturnType<Scene['getReading']>
const centimetres = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 1 })

function readingLabel(reading: NonNullable<Reading>) {
  if (reading.quality === 'range_only' && reading.rangeCm) {
    return `시연 수심 ${reading.rangeCm.map((value) => centimetres.format(value)).join('~')}cm`
  }
  if (reading.quality === 'estimated' && reading.depthCm !== null) {
    return `시연 수심 ${centimetres.format(reading.depthCm)}cm`
  }
  return '수심 미산출'
}

function depthText(frame: GuardianState) {
  const risk = frame.risk
  if (risk.quality === 'range_only') {
    const range = 'depth_range_cm' in risk ? risk.depth_range_cm : risk.depth_range_m?.map((m) => m * 100)
    return range ? `수심 ${centimetres.format(range[0])}~${centimetres.format(range[1])}cm` : '수심 미산출'
  }
  const value = 'depth_cm' in risk ? risk.depth_cm : risk.depth_m === null ? null : risk.depth_m * 100
  return risk.quality === 'estimated' && value !== null ? `수심 ${centimetres.format(value)}cm` : '수심 미산출'
}

export function FamilyScene({
  frame,
  heightCm,
  point,
  profile,
  children,
}: {
  frame: FamilySceneFrame | null | undefined
  heightCm: number
  point?: ScenePoint | null
  profile: 'home' | 'ward'
  children: ReactNode
}) {
  const host = useRef<HTMLDivElement>(null)
  const [scene, setScene] = useState<{ element: HTMLDivElement; view: Scene } | null>(null)
  const [error, setError] = useState(false)
  const available = Boolean(frame)
  const [reading, setReading] = useState<Reading>(null)
  const ownReading = point && reading?.point?.lat === point.lat && reading.point.lon === point.lon ? reading : null
  const avatar = profile === 'home' ? 'adult-male' : 'elderly-female'

  useEffect(() => {
    const element = host.current
    if (!available || !element) return
    let visible = true
    let stopped = false
    let view: Scene | undefined
    const activity = () => view?.setActive(visible && !document.hidden)
    const observer = typeof IntersectionObserver === 'undefined' ? null :
      new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; activity() })
    observer?.observe(element)
    document.addEventListener('visibilitychange', activity)
    void import('../../../simulator/family-scene.js')
      .then(({ mountFamilyScene }) => {
        if (stopped) return
        view = mountFamilyScene(element, {
          active: visible && !document.hidden,
          creditsPlacement: 'page',
          quality: 'low',
          onReading: (next) => { if (!stopped) setReading(next) },
        })
        view.setViewpoint('overview')
        setScene({ element, view })
        setError(false)
      })
      .catch(() => { if (!stopped) setError(true) })
    return () => {
      stopped = true
      observer?.disconnect()
      document.removeEventListener('visibilitychange', activity)
      view?.dispose()
    }
  }, [available])

  useEffect(() => {
    if (!scene || scene.element !== host.current || !frame) return
    scene.view.setState(frame, point !== undefined
      ? { avatar, heightCm, samplePoint: point, locationLabel: '내 위치' }
      : { avatar, heightCm })
  }, [scene, frame, point, avatar, heightCm])

  if (!frame) return <>
    <p className="care-muted px-3 py-6" role="status">
      {frame === undefined ? '장면 자료를 불러오는 중이에요.' : '장면 자료를 다시 불러오는 중이에요.'}
    </p>
    {children}
  </>
  const useAnchor = point === undefined
  const label = profile === 'ward' ? '고정 시연 지점 · ' + (frame.ward_sample?.label ?? frame.ward_location.label)
    : point === null ? '내 위치 미확인' : point ? '내 위치' : '시연 위치 · ' + frame.ward_location.label
  return (
    <div>
      <div className="care-family-map">
        <div ref={host} className="care-family-scene-host" aria-label={label + ' 지도와 인물'} />
        {error && <p className="care-family-scene-error" role="status">3D 장면을 표시할 수 없어요.</p>}
      </div>
      {children}
      {profile === 'home' && (
        <div className="care-family-reading">
          <strong>{label}</strong>
          {frame.environment_mode === 'scenario' && <>
            <span>{useAnchor ? depthText(frame) : ownReading ? readingLabel(ownReading) : '수심 미산출'}</span>
            {ownReading?.quality === 'unavailable' && ownReading.reason && <small>{ownReading.reason}</small>}
            {useAnchor && frame.environment.data_mode === 'fixture' && <small>시연 자료</small>}
          </>}
        </div>
      )}
    </div>
  )
}
