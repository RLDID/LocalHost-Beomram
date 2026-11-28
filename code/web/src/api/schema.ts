import type { Geometry } from 'geojson'
import { z } from 'zod'

// 범람 경보·침수 예측 API v1의 응답 형식.
// 계약이 바뀌면 이 파일과 data/examples/*.json을 함께 갱신한다.

// 계약상 JSON 시각은 UTC ISO 8601이다. 형식이 틀린 시각은 화면 변환(Intl) 중 RangeError를
// 일으키므로, 응답 검증 단계에서 INVALID_RESPONSE로 걸러낸다.
export const isoTime = z.iso.datetime()
const depthRange = z.tuple([z.number(), z.number()])

export const dataModeSchema = z.enum(['fixture', 'live'])
export const lookupStatusSchema = z.enum(['ok', 'no_data', 'out_of_coverage'])

export const pointSchema = z.object({ lat: z.number(), lon: z.number() })

export const alertSchema = z.object({
  alert_id: z.string(),
  issuer: z.string(),
  type: z.string(),
  state: z.string(),
  issued_at: isoTime,
  area_id: z.string(),
})

// 모의 강수 프리셋. fixture 응답에만 온다.
export const scenarioOptionSchema = z.object({
  scenario_id: z.string(),
  label: z.string(),
  rain_mm: z.number().min(0),
  interval_min: z.number().positive(),
  mock_alert_level: z.enum(['none', 'advisory', 'warning']),
})

export const alertsResponseSchema = z
  .object({
    schema_version: z.string(),
    data_mode: dataModeSchema,
    status: lookupStatusSchema,
    reason: z.string().nullish(),
    as_of: isoTime.nullish(),
    alerts: z.array(alertSchema),
    scenario_id: z.string().nullish(),
    scenario_options: z.array(scenarioOptionSchema).optional(),
  })
  .refine((res) => res.status === 'ok' || res.alerts.length === 0, {
    message: 'no_data·out_of_coverage 특보 응답은 빈 alerts여야 한다',
    path: ['alerts'],
  })

const extentFeatureSchema = z.object({
  type: z.literal('Feature'),
  properties: z.looseObject({ depth_range_m: depthRange.nullish() }),
  geometry: z.custom<Geometry>(
    (v) => typeof v === 'object' && v !== null && 'type' in v && 'coordinates' in v,
  ),
})

export const extentSchema = z.object({
  type: z.literal('FeatureCollection'),
  features: z.array(extentFeatureSchema),
})

export const frameSchema = z
  .object({
    valid_at: isoTime,
    quality: z.enum(['estimated', 'range_only', 'unavailable']),
    depth_m: z.number().min(0).nullable(),
    depth_range_m: depthRange.nullable(),
    extent: extentSchema.nullable(),
    risk_types: z.array(z.enum(['flood', 'wind'])),
    reason: z.string().nullish(),
  })
  .superRefine((frame, ctx) => {
    // 각 프레임은 quality마다 채워야 할 수심 필드가 정해져 있다.
    // 어긋난 조합은 화면에서 미산출로 잘못 보이고 3D에도 계약 밖 값이 가므로 거부한다.
    const expectDepth = frame.quality === 'estimated'
    const expectRange = frame.quality === 'range_only'
    if (expectDepth !== (frame.depth_m !== null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['depth_m'],
        message: `quality=${frame.quality}의 depth_m은 ${expectDepth ? '0 이상의 값' : 'null'}이어야 한다`,
      })
    }
    if (expectRange !== (frame.depth_range_m !== null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['depth_range_m'],
        message: `quality=${frame.quality}의 depth_range_m은 ${expectRange ? '[하한, 상한]' : 'null'}이어야 한다`,
      })
    }
    if (frame.depth_range_m && frame.depth_range_m[0] > frame.depth_range_m[1]) {
      ctx.addIssue({ code: 'custom', path: ['depth_range_m'], message: '하한이 상한보다 크다' })
    }
  })

export const forecastResponseSchema = z
  .object({
    schema_version: z.string(),
    data_mode: dataModeSchema,
    status: lookupStatusSchema,
    reason: z.string().nullish(),
    run_id: z.string().nullable(),
    issued_at: isoTime.nullable(),
    point: pointSchema,
    frames: z.array(frameSchema),
  })
  .refine(
    // no_data·out_of_coverage는 빈 frames와 null인 run_id·issued_at을 반환한다.
    // 프레임이 섞여 오면 패널은 자료 없음인데 지도·3D에는 그려지므로 계약 위반으로 처리한다.
    (res) =>
      res.status === 'ok' ||
      (res.frames.length === 0 && res.run_id === null && res.issued_at === null),
    { message: 'no_data·out_of_coverage 예측 응답은 빈 frames와 null run_id·issued_at이어야 한다' },
  )

export const apiErrorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
})

export type DataMode = z.infer<typeof dataModeSchema>
export type Point = z.infer<typeof pointSchema>
export type Alert = z.infer<typeof alertSchema>
export type AlertsResponse = z.infer<typeof alertsResponseSchema>
export type ScenarioOption = z.infer<typeof scenarioOptionSchema>
export type Extent = z.infer<typeof extentSchema>
export type Frame = z.infer<typeof frameSchema>
export type ForecastResponse = z.infer<typeof forecastResponseSchema>
