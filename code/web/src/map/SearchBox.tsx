import { Search } from 'lucide-react'
import { useState, type FormEvent } from 'react'

/**
 * 주소·장소 검색. 주소 검색은 조회 API 계약 밖이라 외부 검색 API 키가 필요하다.
 * 키를 받기 전에는 입력을 받되, 제출하면 지도에서 고르도록 안내한다.
 */
export function SearchBox() {
  const [hint, setHint] = useState(false)
  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    setHint(true)
  }
  return (
    <form role="search" onSubmit={onSubmit} className="w-full">
      <label className="flex h-12 items-center gap-2 rounded-[14px] bg-surface px-4 shadow-[var(--shadow-float)]">
        <Search aria-hidden className="size-5 shrink-0 text-muted" />
        <input
          type="search"
          name="q"
          placeholder="주소 또는 장소 검색"
          aria-label="주소 또는 장소 검색"
          onChange={() => setHint(false)}
          className="min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted"
        />
      </label>
      {hint && (
        <p
          role="status"
          className="mt-1.5 rounded-[10px] bg-surface/95 px-3 py-2 text-[13px] text-ink-soft shadow-sm"
        >
          주소 검색은 준비 중이에요. 지금은 지도를 눌러 위치를 고르세요.
        </p>
      )}
    </form>
  )
}
