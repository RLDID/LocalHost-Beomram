import { describe, expect, it } from 'vitest'
import { successfulData } from './queries'

describe('successfulData', () => {
  it('성공 상태에서만 응답을 돌려준다', () => {
    expect(successfulData({ status: 'success', data: 1 })).toBe(1)
  })

  it('재조회 실패로 이전 data가 남아 있어도 넘기지 않는다', () => {
    expect(successfulData({ status: 'error', data: 1 })).toBeUndefined()
  })

  it('조회 중에는 응답이 없다', () => {
    expect(successfulData({ status: 'pending', data: undefined })).toBeUndefined()
  })
})
