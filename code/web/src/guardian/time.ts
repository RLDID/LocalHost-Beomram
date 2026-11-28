// 어르신이 읽기 쉬운 한국시간 표기: "오후 6시", "오후 6시 30분", "밤 9시"

const parts = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Seoul',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
})

function kst(iso: string | number) {
  const p = Object.fromEntries(parts.formatToParts(new Date(iso)).map((x) => [x.type, x.value]))
  return { h: Number(p.hour) % 24, m: Number(p.minute), s: Number(p.second) }
}

/** "오후 6시 30분" */
export function koTime(iso: string | number): string {
  const { h, m } = kst(iso)
  const period = h < 6 ? '새벽' : h < 12 ? '오전' : h < 18 ? '오후' : h < 21 ? '저녁' : '밤'
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${period} ${h12}시${m ? ` ${m}분` : ''}`
}

/** "18:05" */
export function hhmm(iso: string | number): string {
  const { h, m } = kst(iso)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

/** "18:05:09" */
export function hhmmss(iso: string | number): string {
  const { h, m, s } = kst(iso)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}
