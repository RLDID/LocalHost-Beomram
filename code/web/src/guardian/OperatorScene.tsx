import { useLayoutEffect, useRef } from 'react'
import { mountOperatorWorld } from '../../../simulator/operator-world.js'
import type { WeatherSceneFrame } from './mapSlot'

export default function OperatorScene({ frame }: { frame: WeatherSceneFrame }) {
  const map = useRef<HTMLDivElement>(null)
  const person = useRef<HTMLDivElement>(null)
  const view = useRef<ReturnType<typeof mountOperatorWorld> | null>(null)
  const { site_id: siteId } = frame.ward_location

  useLayoutEffect(() => {
    const scene = mountOperatorWorld({ map: map.current!, person: person.current!, quality: 'auto', creditsPlacement: 'page' })
    scene.selectLocation(siteId)
    view.current = scene
    return () => {
      scene.dispose()
      view.current = null
    }
  }, [siteId])

  useLayoutEffect(() => {
    view.current?.setState(frame)
  }, [frame])

  return (
    <div className="care-scene-views">
      <div ref={map} data-testid="operator-scene-map" className="care-scene-map"
        aria-label={frame.environment_mode === 'scenario' ? '등록 지점의 지형과 침수 구역' : '해운대 지형과 현재 날씨'} />
      <div ref={person} data-testid="operator-scene-person" className="care-scene-person" />
    </div>
  )
}
