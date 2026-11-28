import { afterEach, beforeEach } from 'vitest'

// jsdom does not implement showModal/close or their native close event.
export function installDialogMethods() {
  const prototype = HTMLDialogElement.prototype
  const show = Object.getOwnPropertyDescriptor(prototype, 'showModal')
  const close = Object.getOwnPropertyDescriptor(prototype, 'close')
  beforeEach(() => {
    Object.defineProperties(prototype, {
      showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true } },
      close: { configurable: true, value(this: HTMLDialogElement) {
        this.open = false
        this.dispatchEvent(new Event('close'))
      } },
    })
  })
  afterEach(() => {
    if (show) Object.defineProperty(prototype, 'showModal', show)
    else Reflect.deleteProperty(prototype, 'showModal')
    if (close) Object.defineProperty(prototype, 'close', close)
    else Reflect.deleteProperty(prototype, 'close')
  })
}
