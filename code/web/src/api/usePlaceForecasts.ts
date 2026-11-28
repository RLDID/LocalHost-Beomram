import { useQueries } from '@tanstack/react-query'
import type { Place } from '@/store/usePlacesStore'
import { fetchForecast } from './client'
import { successfulData } from './queries'

/** 내 장소마다 침수 예측을 조회한다. 지도 화면과 같은 queryKey라 캐시를 같이 쓴다. */
export function usePlaceForecasts(places: Place[]) {
  return useQueries({
    queries: places.map((p) => ({
      queryKey: ['forecast', p.point.lat, p.point.lon],
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchForecast(p.point, signal),
      retry: 1,
    })),
    combine: (results) =>
      results.map((r) => ({ data: successfulData(r), isPending: r.isPending, isError: r.isError })),
  })
}
