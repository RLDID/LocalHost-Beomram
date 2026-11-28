import logo from '@/assets/beomram-logo.png'

/** 범람 로고(침수된 집 + 느낌표 + 범람 글자)와 한 줄 소개 */
export function Brand() {
  return (
    <div className="flex items-center gap-2">
      <img src={logo} alt="범람" width={97} height={33} className="h-[33px] w-auto" />
      <p className="text-[11px] leading-tight font-medium text-muted">
        우리 동네
        <br />
        침수 예측
      </p>
    </div>
  )
}
