import type { Site } from './api'

export function DepthReading({ site, cm }: { site: Site; cm: number | null }) {
  if (cm === null) {
    return (
      <p className="care-depth-unavailable" role="status">
        {site.label} · 수심 미산출
      </p>
    )
  }
  // Each drawing unit represents 1 cm. The figure's head and feet are 170 units apart.
  const ground = 184
  const waterLine = ground - Math.min(cm, ground)
  return (
    <figure className="care-depth-reading">
      <svg
        viewBox="0 0 160 192"
        role="img"
        aria-label={site.label + ' 침수 상황 예시 ' + cm + ' cm'}
      >
        <rect width="160" height={ground} fill="#eff5f9" />
        {[0, 50, 100, 150].map((mark) => (
          <g key={mark} transform={'translate(0 ' + (ground - mark) + ')'}>
            <path d="M8 0h13" stroke="#879aa6" />
            <text x="25" y={mark === 0 ? -3 : 4} fontSize="10" fill="#516774">
              {mark}
            </text>
          </g>
        ))}
        <g fill="#47596b" stroke="#47596b" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="99" cy="27" r="13" stroke="none" />
          <path d="M90 55 76 97 M108 55l14 42" fill="none" strokeWidth="9" />
          <path d="M92 51q7-5 14 0l4 54H88z" strokeWidth="8" />
          <path d="m94 106-7 72m17-72 7 72" fill="none" strokeWidth="12" />
        </g>
        {cm > 0 && (
          <g>
            <rect
              y={waterLine}
              width="160"
              height={ground - waterLine}
              fill="#168ccb"
              opacity=".55"
            />
            <path d={'M0 ' + waterLine + 'h160'} stroke="#05669c" strokeWidth="2" />
          </g>
        )}
        <path d={'M0 ' + ground + 'h160'} stroke="#5b717e" />
      </svg>
      <figcaption>
        <span>{site.label}</span>
        <strong>{cm} cm</strong>
        <small>모의 수심 · 키 170cm 기준</small>
      </figcaption>
    </figure>
  )
}
