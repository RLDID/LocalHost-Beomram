/** Reading permission is silent. An unknown state must use the explicit location button. */
export async function locationPermission() {
  try {
    return await navigator.permissions?.query({ name: 'geolocation' })
  } catch {
    return undefined
  }
}

let pending: Promise<GeolocationPosition> | undefined

export function readPosition(options: PositionOptions) {
  if (!pending) {
    pending = new Promise<GeolocationPosition>((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, options)
    }).finally(() => { pending = undefined })
  }
  return pending
}
