import { operatorCredits } from '../../../simulator/map-credits.js'

export function SiteFooter() {
  return (
    <footer className="site-map-credits" aria-label="지도 자료 출처">
      <ul>
        {operatorCredits.map(([label, href, attribution]) => (
          <li key={href}><a href={href} title={attribution}>{label}</a></li>
        ))}
      </ul>
    </footer>
  )
}
