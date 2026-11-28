import { Briefcase, Home, MapPin } from 'lucide-react'
import type { PlaceKind } from '@/store/usePlacesStore'

export function PlaceIcon({ kind, className }: { kind: PlaceKind; className?: string }) {
  const Icon = kind === 'home' ? Home : kind === 'work' ? Briefcase : MapPin
  return <Icon aria-hidden className={className} />
}
