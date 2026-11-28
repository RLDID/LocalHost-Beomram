import type { Alert } from '@/api/schema'

export type AlertLevel = 'advisory' | 'warning'

/** 특보 단계. 종류 코드에 warning이 들어가면 경보(빨강), 그 밖에는 주의보(노랑)로 본다. */
export const alertLevelOf = (alert: Pick<Alert, 'type'>): AlertLevel =>
  alert.type.includes('warning') ? 'warning' : 'advisory'
