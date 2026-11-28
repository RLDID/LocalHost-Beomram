export type Role = 'guardian' | 'ward' | 'operator'
export type Phase = 'outlook' | 'warning' | 'danger' | 'cleared'
export type Answer = 'okay' | 'help'
export interface Account {
  id: string
  label: string
  role: Role
}
export interface Session {
  account_id: string
  label: string
  role: Role
  demo_id: string
}
export interface Site {
  site_id: string
  label: string
}
export interface CheckIn {
  check_in_id: string
  requested_by_guardian?: boolean
  site_id: string
  reminder_count: number
  status: 'pending' | 'answered' | 'overdue'
  answer: Answer | null
  simulated_at: string
  due_at: string
  answered_at: string | null
}
// confirmed: 피보호자의 '확인했어요' 체크 (대피 카드)
export type Receipt = 'sent' | 'delivered' | 'opened' | 'confirmed'
export interface FamilyNotification {
  notification_id: string
  check_in_id: string
  site_id: string
  status: Receipt
  sent_at: string
  delivered_at?: string | null
  opened_at?: string | null
  confirmed_at?: string | null
  /** 보호자가 고른 대피 안내. 수심은 화면이 최신 depth_cm으로 그린다. */
  card?: CardGuide | null
}
export type AppNotification = FamilyNotification

// ── 대피 카드·강수 현황·출발 마감 (GET /care-guide) ──────────────────
export interface DepthFrameCm {
  valid_at: string
  quality: 'estimated' | 'range_only' | 'unavailable'
  depth_cm: number | null
  depth_range_cm: [number, number] | null
  reason: string | null
}
export interface RainPoint {
  at: string
  mm: number
  observed: boolean
}
export interface Shelter {
  id: string
  name: string
  walk_min: number
  step_free: boolean
}
export type Guidance = 'leave_early' | 'go_upstairs' | 'stay_upstairs'
export interface CardGuide {
  guidance: Guidance
  departure_at: string | null
  destination: string | null
  destination_detail: string | null
  companion: string | null
  belongings: string[]
  sent_by: string
  recipient: string
}
export interface CareGuide {
  revision: number
  site_id: string
  simulated_at: string
  rain_mm: number
  interval_min: number
  mock_alert_level: 'none' | 'advisory' | 'warning'
  frames: DepthFrameCm[]
  cumulative_mm: number
  series: RainPoint[]
  shelters: Shelter[]
}
/** 대피 카드 화면이 쓰는 등록 지점 수심 묶음 (가족 상태 depth_cm + 보조 자료) */
export interface Risk {
  frame_key: { valid_at: string | null; run_id: string | null }
  quality: DepthFrameCm['quality']
  depth_cm: number | null
  depth_range_cm: [number, number] | null
  reason: string | null
  frames: DepthFrameCm[]
  rain?: { now_mm: number; interval_min: number; cumulative_mm: number; series: RainPoint[] }
}
interface ScenarioClock {
  phase: Phase
  simulated_at: string
}
export interface FamilyEnvironment extends ScenarioClock {
  risk_alarm_id: string | null
  mock_alert_level: CareGuide['mock_alert_level']
}
export interface Environment extends ScenarioClock {
  site_id: string
  rain_mm: number
  interval_min: number
  speed: number
  playing: boolean
  weather_pattern: string
  pattern_started_at: string | null
}
export interface WeatherPattern {
  id: string
  label: string
  description: string
  duration_minutes: number
  source?: { label: string; url: string }
}
export interface WeatherControls {
  patterns: WeatherPattern[]
  speeds: number[]
  rain_max_mm: number
  max_advance_minutes: number
  clock_start: string
  clock_end: string
}
export type EnvironmentMode = 'current' | 'scenario'
export interface CurrentWeather {
  rain_1h_mm: number | null
  observed_at: string | null
  status: 'fresh' | 'stale' | 'unavailable'
}
export interface EnvironmentContext {
  environment_mode: EnvironmentMode
  current_weather: CurrentWeather
}
interface StateBase extends EnvironmentContext {
  demo_id: string
  revision: number
  sites: Site[]
}
export interface OperatorState extends StateBase {
  role: 'operator'
  environment: Environment
  weather_controls: WeatherControls
}
export interface FamilyState extends StateBase {
  role: 'guardian' | 'ward'
  environment: FamilyEnvironment
  ward_location: Site | null
  depth_cm: number | null
  check_ins: CheckIn[]
  notifications: FamilyNotification[]
  contacts: {
    contact_id: string
    check_in_id: string
    kind: 'call' | 'report'
    simulated_at: string
  }[]
}
export type DemoState = FamilyState | OperatorState
export const roles: Record<Role, string> = {
  guardian: '보호자',
  ward: '피보호자',
  operator: '발표자',
}
export const phases: Record<Phase, string> = {
  outlook: '호우 예고',
  warning: '특보 발효',
  danger: '침수 위험',
  cleared: '특보 해제',
}
export const delivery: Record<Receipt, string> = {
  sent: '보냄',
  delivered: '기기 전달됨',
  opened: '열어봄',
  confirmed: '확인함',
}
export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
export async function api<T>(
  path: string,
  method = 'GET',
  body?: unknown,
  { key, signal, demoId, mode }: { key?: string; signal?: AbortSignal; demoId?: string; mode?: EnvironmentMode } = {},
): Promise<T> {
  const headers: Record<string, string> = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (key) headers['Idempotency-Key'] = key
  if (demoId) headers['X-Demo-Id'] = demoId
  if (mode) headers['X-Environment-Mode'] = mode
  const response = await fetch('/demo-api/v1' + path, {
    method,
    headers,
    signal,
    credentials: 'same-origin',
    cache: 'no-store',
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw new ApiError(
      response.status,
      data?.error?.message || '요청을 처리하지 못했습니다 (' + response.status + ').',
    )
  }
  return response.status === 204 ? (undefined as T) : response.json()
}

export function actionKey(): string {
  const data = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(data, (b) => b.toString(16).padStart(2, '0')).join('')
}
export function checkText(check?: CheckIn) {
  if (!check) return '아직 안부 요청이 없어요'
  if (check.answer === 'okay') return '괜찮아요'
  if (check.answer === 'help') return '도와주세요'
  return check.status === 'overdue' ? '안부 미응답' : '답변 기다리는 중'
}
export const timeText = (iso?: string | null) =>
  iso
    ? new Intl.DateTimeFormat('ko-KR', {
        timeZone: 'Asia/Seoul',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(new Date(iso))
    : '시각 미제공'
