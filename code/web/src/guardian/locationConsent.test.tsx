import { StrictMode, type Ref } from 'react'
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FloodMap } from '@/components/FloodMap'
import { useGuardianLocation } from './useGuardianLocation'

const { jumpTo, initialView } = vi.hoisted(() => ({ jumpTo: vi.fn(), initialView: vi.fn() }))
vi.mock('maplibre-gl', () => ({ setWorkerUrl: vi.fn() }))
vi.mock('react-map-gl/maplibre', async () => {
  const { useImperativeHandle } = await import('react')
  return {
    Map: ({ ref, initialViewState }: { ref: Ref<{ jumpTo: typeof jumpTo }>; initialViewState: { zoom: number } }) => {
      useImperativeHandle(ref, () => ({ jumpTo }))
      initialView(initialViewState)
      return null
    },
    AttributionControl: () => null,
    Source: () => null,
    Layer: () => null,
    Marker: () => null,
  }
})

const coords = { latitude: 37.5, longitude: 127, accuracy: 15 }
const position = { coords } as GeolocationPosition
function setupBrowser(state?: PermissionState) {
  const status = Object.assign(new EventTarget(), { state })
  const query = vi.fn(async () => status)
  const getCurrentPosition = vi.fn<Geolocation['getCurrentPosition']>()
  vi.stubGlobal('navigator', {
    geolocation: { getCurrentPosition },
    permissions: state ? { query } : undefined,
  })
  return { query, status, getCurrentPosition }
}
const setUpHome = () => renderHook(({ home }) => useGuardianLocation(home), {
  initialProps: { home: true }, wrapper: StrictMode,
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  sessionStorage.clear()
  jumpTo.mockClear()
  initialView.mockClear()
})

it.each(['prompt', 'denied', undefined] as const)(
  '보호자 홈과 일반 지도는 권한 %s에서 새로 열어도 자동 요청하지 않는다',
  async (permission) => {
    const { getCurrentPosition } = setupBrowser(permission)
    for (let visit = 0; visit < 2; visit++) {
      const home = setUpHome()
      const map = render(<FloodMap point={null} extent={null} onSelectPoint={vi.fn()} />)
      await act(async () => {})
      expect(home.result.current.location.status).toBe(permission === 'denied' ? 'denied' : 'demo')
      expect(getCurrentPosition).not.toHaveBeenCalled()
      map.unmount()
      home.unmount()
    }
  },
)

it('내 위치를 누른 뒤 탭을 오가고 다시 눌러도 진행 중인 조회를 한 번만 사용한다', async () => {
  const { getCurrentPosition } = setupBrowser('prompt')
  const home = setUpHome()
  await act(async () => {})
  act(() => { void home.result.current.locate() })
  home.rerender({ home: false })
  home.rerender({ home: true })
  act(() => { void home.result.current.locate() })
  expect(getCurrentPosition).toHaveBeenCalledTimes(1)
  await act(async () => getCurrentPosition.mock.calls[0][0](position))
  expect(home.result.current.location).toMatchObject({ status: 'found', point: { lat: 37.5, lon: 127 } })
})

it('허용된 홈과 일반 지도는 같은 위치 조회를 공유하고 명시적 시연 선택은 새로고침에도 유지한다', async () => {
  const { getCurrentPosition } = setupBrowser('granted')
  const nearby = vi.fn()
  const home = setUpHome()
  const map = render(<FloodMap point={null} extent={null} onSelectPoint={vi.fn()} onLocateNearby={nearby} />)
  await waitFor(() => expect(getCurrentPosition).toHaveBeenCalledTimes(1))
  await act(async () => getCurrentPosition.mock.calls[0][0](position))
  expect(nearby).toHaveBeenCalledWith({ lat: 37.5, lon: 127 })
  expect(home.result.current.location.status).toBe('found')
  map.unmount()
  home.rerender({ home: false })
  home.rerender({ home: true })
  await act(async () => {})
  expect(getCurrentPosition).toHaveBeenCalledTimes(1)
  act(() => home.result.current.showDemo())
  home.unmount()
  const restored = setUpHome()
  await act(async () => {})
  expect(restored.result.current.location.status).toBe('demo')
  expect(getCurrentPosition).toHaveBeenCalledTimes(1)
})

it('시연 배율 4.0을 전달하면 지도는 줌 18로 시작하고 늦게 도착한 GPS로 중심만 이동한다', async () => {
  const { getCurrentPosition } = setupBrowser('granted')
  render(<FloodMap point={null} extent={null} onSelectPoint={vi.fn()} initialScale={4} />)
  expect(initialView).toHaveBeenCalledWith(expect.objectContaining({ zoom: 18 }))
  await waitFor(() => expect(getCurrentPosition).toHaveBeenCalledTimes(1))
  await act(async () => getCurrentPosition.mock.calls[0][0](position))
  expect(jumpTo).toHaveBeenCalledWith({ center: [coords.longitude, coords.latitude] })
})

it.each([1, 3])('거절 또는 시간 초과(%i) 후 탭에서 재요청하지 않고 직접 재시도할 수 있다', async (code) => {
  const { getCurrentPosition, status } = setupBrowser('prompt')
  const home = setUpHome()
  await act(async () => {})
  act(() => { void home.result.current.locate() })
  await act(async () => getCurrentPosition.mock.calls[0][1]?.({ code } as GeolocationPositionError))
  expect(home.result.current.location.status).toBe(code === 1 ? 'denied' : 'unavailable')
  status.state = 'granted'
  home.rerender({ home: false })
  home.rerender({ home: true })
  await act(async () => {})
  expect(getCurrentPosition).toHaveBeenCalledTimes(1)
  act(() => { void home.result.current.locate() })
  await act(async () => getCurrentPosition.mock.calls[1][0](position))
  expect(home.result.current.location.status).toBe('found')
  status.state = 'denied'
  act(() => { status.dispatchEvent(new Event('change')) })
  expect(home.result.current.location).toEqual({ status: 'denied' })
})
