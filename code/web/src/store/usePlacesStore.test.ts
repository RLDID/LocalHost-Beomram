import { beforeEach, describe, expect, it } from 'vitest'
import { MAX_PLACES, usePlacesStore, validatePlaceName } from './usePlacesStore'

const p = { lat: 35.5, lon: 129.3 }

describe('내 장소 저장소', () => {
  beforeEach(() => usePlacesStore.setState({ places: [] }))

  it('추가·삭제', () => {
    usePlacesStore.getState().add({ name: ' 집 ', kind: 'home', point: p })
    const [place] = usePlacesStore.getState().places
    expect(place.name).toBe('집')
    usePlacesStore.getState().remove(place.id)
    expect(usePlacesStore.getState().places).toHaveLength(0)
  })

  it(`최대 ${MAX_PLACES}곳까지만 저장`, () => {
    for (let i = 0; i < MAX_PLACES + 2; i++)
      usePlacesStore.getState().add({ name: `곳${i}`, kind: 'other', point: p })
    expect(usePlacesStore.getState().places).toHaveLength(MAX_PLACES)
  })

  it('이름 검사', () => {
    expect(validatePlaceName('  ')).toBe('장소 이름을 입력하세요')
    expect(validatePlaceName('가'.repeat(21))).toMatch(/20자/)
    expect(validatePlaceName('회사')).toBeNull()
  })
})
