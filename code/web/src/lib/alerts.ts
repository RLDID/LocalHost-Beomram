import type { Alert } from '@/api/schema'

/** '내 위치 침수 보기'를 여는 홍수 특보 종류. */
export const FLOOD_ALERT_TYPES: ReadonlySet<string> = new Set(['flood_advisory'])

/** 발효 중인 홍수 특보인지. 다른 종류의 특보로는 침수 조회 흐름을 열지 않는다. */
export const isActiveFloodAlert = (alert: Pick<Alert, 'type' | 'state'>) =>
  alert.state === 'active' && FLOOD_ALERT_TYPES.has(alert.type)

const typeLabels: Record<string, string> = {
  flood_advisory: '홍수주의보',
  flood_warning: '홍수경보',
  heavy_rain_advisory: '호우주의보',
  heavy_rain_warning: '호우경보',
}
const stateLabels: Record<string, string> = { active: '발효 중', cleared: '해제' }

/** 특보 종류 코드의 화면 이름. 모르는 코드는 그대로 보여준다. */
export const alertTypeLabel = (type: string) => typeLabels[type] ?? type
/** 특보 상태 코드의 화면 이름. */
export const alertStateLabel = (state: string) => stateLabels[state] ?? state
