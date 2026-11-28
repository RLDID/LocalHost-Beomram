import { describe, expect, it } from 'vitest'
import { forecastResponseSchema } from '@/api/schema'
import { forecastFor, scenarioNames } from './scenarios'

describe('재현 시나리오', () => {
  it.each(scenarioNames.filter((s) => s !== 'service-unavailable'))(
    '%s 응답이 계약 검증을 통과한다',
    (scenario) => {
      const result = forecastResponseSchema.safeParse(forecastFor(scenario))
      expect(result.error?.issues ?? []).toEqual([])
    },
  )
})
