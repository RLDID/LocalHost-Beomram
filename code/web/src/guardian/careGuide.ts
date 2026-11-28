import { useEffect, useState } from 'react'
import { api, type CareGuide, type FamilyState, type Risk } from './api'

/** 가족 상태가 바뀔 때마다 대피 카드용 보조 자료(GET /care-guide)를 다시 읽는다. */
export function useCareGuide(state: FamilyState) {
  const [guide, setGuide] = useState<CareGuide | null>(null)
  const siteId = state.ward_location?.site_id
  useEffect(() => {
    if (state.environment_mode !== 'scenario') return
    let canceled = false
    api<CareGuide>('/care-guide')
      .then((g) => {
        if (!canceled) setGuide(g)
      })
      .catch(() => {
        /* 보조 자료가 없어도 수심·안부 화면은 계속 쓴다 */
      })
    return () => {
      canceled = true
    }
  }, [state.environment_mode, state.revision, state.demo_id, siteId, state.environment.simulated_at])
  return guide && guide.site_id === siteId ? guide : null
}

/** 가족 상태의 depth_cm과 보조 자료를 대피 카드가 쓰는 묶음으로 합친다. */
export function riskOf(state: FamilyState, guide: CareGuide | null): Risk {
  const cm = state.depth_cm
  return {
    frame_key: {
      valid_at: guide?.frames[0]?.valid_at ?? state.environment.simulated_at,
      run_id: null,
    },
    quality: cm === null ? 'unavailable' : 'estimated',
    depth_cm: cm,
    depth_range_cm: null,
    reason: cm === null ? '이 지점과 시각의 수심 자료가 없어요' : null,
    frames: guide?.frames ?? [],
    rain: guide
      ? {
          now_mm: guide.rain_mm,
          interval_min: guide.interval_min,
          cumulative_mm: guide.cumulative_mm,
          series: guide.series,
        }
      : undefined,
  }
}
