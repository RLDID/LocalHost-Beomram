import { expect, test, type Page } from '@playwright/test'

// 특보 배너처럼 모바일·데스크톱용을 함께 그리고 한쪽을 숨기는 요소가 있어, 보이는 것만 고른다.
const visibleText = (page: Page, text: string) =>
  page.getByText(text).filter({ visible: true }).first()

// 특보 → 시연 지점 → 18:00/19:00 전환
test('demo-01 시간대 전환', async ({ page }) => {
  await page.goto('/map')
  await expect(visibleText(page, '홍수주의보 발효 중')).toBeVisible()
  await page.getByRole('button', { name: '시연 지점' }).filter({ visible: true }).first().click()
  await expect(visibleText(page, '10 cm')).toBeVisible()
  await page.getByRole('tab', { name: /19:00/ }).click()
  await expect(visibleText(page, '40 cm')).toBeVisible()
  await expect(visibleText(page, '시연 데이터')).toBeVisible()
})

// T02: 위치 권한 거부 시 지도 선택 안내
test('위치 권한 거부', async ({ page, context }) => {
  await context.clearPermissions()
  await page.goto('/map')
  await page
    .getByRole('button', { name: /내 위치/ })
    .filter({ visible: true })
    .first()
    .click()
  await expect(visibleText(page, '지도에서 지점을 눌러 선택하세요')).toBeVisible()
})

// T01 노트북 연동 시연 화면: 단축키로 시연 지점 → 19:00 전환, 수위 변화 표시
test('연동 시연 화면 시간 전환', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', '시연 화면은 노트북용')
  await page.goto('/demo')
  await expect(visibleText(page, '홍수주의보 발효 중')).toBeVisible()
  await page.keyboard.press('d')
  await expect(visibleText(page, '0.1m')).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('tab', { name: /19:00/ })).toHaveAttribute('aria-selected', 'true')
  await expect(visibleText(page, '직전 시각보다 +0.3m')).toBeVisible()
  await expect(visibleText(page, '시연용 자료')).toBeVisible()
})

// 특보 상세: 배너를 누르면 발표 정보와 행동 요령이 열리고 Esc로 닫힌다
test('특보 상세 열고 닫기', async ({ page }) => {
  await page.goto('/map')
  await page
    .getByRole('button', { name: /자세히 보기/ })
    .filter({ visible: true })
    .first()
    .click()
  const dialog = page.getByRole('dialog', { name: /홍수주의보/ })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('발표 정보')).toBeVisible()
  await expect(dialog.getByText('지금 할 일')).toBeVisible()
  await expect(dialog.getByRole('link', { name: /기상청 자연재난행동요령/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})

// 내 장소: 지도에서 고른 위치를 저장하면 내 장소와 알림에 예상 수심이 나온다
test('내 장소 저장', async ({ page }) => {
  await page.goto('/map')
  await page.getByRole('button', { name: '시연 지점' }).filter({ visible: true }).first().click()
  await page.getByRole('button', { name: '저장', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '장소 추가' })
  await dialog.getByRole('button', { name: '장소 저장' }).click()
  await expect(dialog.getByText('장소 이름을 입력하세요')).toBeVisible()
  await dialog.getByLabel('장소 이름').fill('우리 집')
  await dialog.getByRole('button', { name: '장소 저장' }).click()
  await expect(page.getByRole('heading', { name: '우리 집' })).toBeVisible()
  await expect(visibleText(page, '40 cm')).toBeVisible()
  await page.getByRole('button', { name: '알림' }).filter({ visible: true }).first().click()
  await expect(visibleText(page, '19:00 40 cm')).toBeVisible()
})

// 내 장소 → 지도에서 보기: 탭을 바꿔 지도가 새로 만들어져도 저장한 위치로 이동해야 한다
test('저장 장소를 지도에서 보기', async ({ page }) => {
  await page.goto('/map')
  await page.evaluate(() =>
    localStorage.setItem(
      'beomram.places.v1',
      JSON.stringify({
        state: {
          places: [
            {
              id: 't1',
              name: '해운대 테스트',
              kind: 'home',
              point: { lat: 35.1608, lon: 129.1678 },
            },
          ],
        },
        version: 0,
      }),
    ),
  )
  await page.reload()
  await page.getByRole('button', { name: '내 장소' }).filter({ visible: true }).first().click()
  await page.getByRole('button', { name: '지도에서 보기' }).click()
  const marker = page.getByLabel('선택한 지점')
  await expect(marker).toBeInViewport()
})
