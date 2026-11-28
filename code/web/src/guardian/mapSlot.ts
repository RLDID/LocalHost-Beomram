import { useEffect, useState } from 'react'
import type { GuardianState } from '../../../simulator/guardian-scene.js'
import { api, type DepthFrameCm, type EnvironmentContext, type EnvironmentMode, type Site } from './api'

type SceneView = 'home' | 'ward'
interface WardSample extends Omit<DepthFrameCm, 'valid_at'> {
  point: GuardianState['ward_location']['point']
  label: string
  source: string
}
export type WeatherSceneFrame = GuardianState & EnvironmentContext
export type FamilySceneFrame = WeatherSceneFrame & { ward_sample?: WardSample | null }

/** Poll the active tab only. Location responses are scoped to the current round and registered site. */
export function useFamilyScene(view: SceneView, demoId: string, mode: EnvironmentMode, site?: Site | null) {
  const siteId = site?.site_id
  const label = site?.label
  const query = JSON.stringify([view, demoId, mode, siteId, label])
  const [result, setResult] = useState<{ query: string; frame: FamilySceneFrame | null } | null>(null)

  useEffect(() => {
    if (view === 'ward' && !siteId) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let reading = false
    async function poll() {
      if (controller.signal.aborted || document.hidden || reading) return
      reading = true
      try {
        const frame = await api<FamilySceneFrame>('/guardian-scene?view=' + view, 'GET', undefined, {
          signal: controller.signal,
          demoId,
        })
        // The crossing shares the hotel site ID. Its display name comes from the sample.
        const matchesSite = frame.ward_location.site_id === siteId &&
          (mode === 'current' || (frame.ward_sample?.label ?? frame.ward_location.label) === label)
        if (!controller.signal.aborted) {
          const matches = frame.demo_id === demoId && frame.environment_mode === (mode ?? 'current') && (view === 'home' || matchesSite)
          setResult({ query, frame: matches ? frame : null })
        }
      } catch {
        if (!controller.signal.aborted) setResult({ query, frame: null })
      } finally {
        reading = false
        if (!controller.signal.aborted && !document.hidden) timer = setTimeout(poll, 1500)
      }
    }
    function onVisibility() {
      clearTimeout(timer)
      if (!document.hidden) void poll()
    }
    document.addEventListener('visibilitychange', onVisibility)
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [query, view, demoId, mode, siteId, label])

  return result?.query === query ? result.frame : undefined
}
