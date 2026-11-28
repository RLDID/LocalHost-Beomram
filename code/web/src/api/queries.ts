import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { ApiError, fetchAlerts, fetchForecast } from './client'
import type { Point } from './schema'

// queryKey에 좌표를 넣어 지점별로 캐시를 분리한다. 지점 B를 고른 뒤 늦게 도착한
// 지점 A의 응답은 A의 키에만 저장되므로 화면(B)에 섞이지 않는다 (T04).

const retry = (count: number, error: Error) =>
  error instanceof ApiError && error.retryable && count < 2

export function useAlerts(point: Point) {
  return useQuery({
    queryKey: ['alerts', point.lat, point.lon],
    queryFn: ({ signal }) => fetchAlerts(point, signal),
    retry,
  })
}

export function useForecast(point: Point | null) {
  return useQuery({
    queryKey: ['forecast', point?.lat, point?.lon],
    queryFn: ({ signal }) => fetchForecast(point!, signal),
    enabled: point !== null,
    retry,
  })
}

// 재조회가 실패하면 TanStack Query는 이전 data를 남긴 채 error 상태가 된다.
// 지도·3D에는 성공 상태의 응답만 넘겨, 오류 화면 뒤에 이전 예측이 새 결과처럼 남지 않게 한다 (T04).
export function successfulData<T>(
  query: Pick<UseQueryResult<T>, 'status' | 'data'>,
): T | undefined {
  return query.status === 'success' ? query.data : undefined
}
