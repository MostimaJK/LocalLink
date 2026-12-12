import type { ObjectDirective } from 'vue'

const cleanups = new WeakMap<HTMLElement, () => void>()
export const vSmoothTabs: ObjectDirective<HTMLElement> = {
  mounted(group) {
    group.classList.add('ll-smooth-nav', 'shell-smooth-tabs')
    const sync = () => {
      const selected = group.querySelector<HTMLElement>('button.active, button[aria-pressed="true"]')
      const visible = !!selected?.offsetWidth
      group.classList.toggle('ll-nav-ready', visible)
      if (!selected || !visible) return
      const origin = group.getBoundingClientRect()
      const rect = selected.getBoundingClientRect()
      for (const [key, value] of Object.entries({
        x: rect.left - origin.left, y: rect.top - origin.top, w: rect.width, h: rect.height,
      })) group.style.setProperty(`--nav-${key}`, `${value}px`)
    }
    const changes = new MutationObserver(records => {
      if (records.some(record => record.target !== group || record.type === 'childList')) sync()
    })
    changes.observe(group, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'aria-pressed'] })
    const sizes = new ResizeObserver(sync)
    sizes.observe(group)
    cleanups.set(group, () => { changes.disconnect(); sizes.disconnect() })
    sync()
  },
  unmounted(group) {
    cleanups.get(group)?.()
    cleanups.delete(group)
  },
}
