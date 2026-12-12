import source from '../../../desktop/src/index.html?raw'

const stylesheetUrls = import.meta.glob<string>('../../../desktop/src/styles/**/*.css', {
  eager: true,
  import: 'default',
  query: '?url',
})

const parsed = new DOMParser().parseFromString(source, 'text/html')
const stylesheets = [...parsed.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][href^="styles/"]')].map(link => {
  const path = link.getAttribute('href')!.split('?')[0]
  const href = stylesheetUrls[`../../../desktop/src/${path}`]
  if (!href) throw new Error(`Original LocalLink stylesheet is missing: ${path}`)
  return { href, id: link.id }
})

export const originalBody = (() => {
  // Vue owns the new page logic. Keep the original layout, overlays and loading skeleton.
  parsed.body.querySelectorAll('script').forEach(script => script.remove())
  parsed.body.querySelector('#ll-sharing-bar')?.replaceChildren()
  return parsed.body.innerHTML
})()

export function installOriginalStyles(root = document.head) {
  const existing = new Map<string, HTMLLinkElement>()
  for (const { href, id } of stylesheets) {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = href
    if (id) link.id = id
    if (id === 'redesign-css') link.disabled = true
    root.append(link)
    existing.set(id || href, link)
  }
  return {
    showRedesign(enabled: boolean) {
      const redesign = existing.get('redesign-css')
      if (redesign) redesign.disabled = !enabled
    },
    remove() {
      existing.forEach(link => link.remove())
    },
  }
}
