import { RotateCw, TriangleAlert } from 'lucide-react'
import { ApiError } from '@/api/client'

const messages: Record<string, string> = {
  INVALID_COORDINATES: '좌표를 확인해 주세요',
  SERVICE_UNAVAILABLE: '조회 서비스가 일시적으로 응답하지 않습니다',
  NETWORK_ERROR: '서버에 연결할 수 없습니다',
  INVALID_RESPONSE: '응답 형식이 계약과 다릅니다',
}

export function ErrorNotice({ error, onRetry }: { error: Error; onRetry: () => void }) {
  const apiError = error instanceof ApiError ? error : null
  const text = (apiError && messages[apiError.code]) ?? '조회에 실패했습니다'
  const retryable = !apiError || apiError.retryable
  return (
    <div
      role="alert"
      className="flex items-center gap-3 rounded-[var(--radius-control)] border border-line bg-surface-2 p-3 text-sm text-ink-soft"
    >
      <TriangleAlert aria-hidden className="size-5 shrink-0 text-alert" />
      <span className="flex-1">{text}</span>
      {retryable && (
        <button
          type="button"
          onClick={onRetry}
          className="press inline-flex min-h-11 items-center gap-1.5 rounded-[var(--radius-control)] bg-ink px-3 text-sm font-semibold text-white hover:bg-ink-soft"
        >
          <RotateCw aria-hidden className="size-4" />
          다시 시도
        </button>
      )}
    </div>
  )
}
