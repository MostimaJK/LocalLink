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
  const glyphs = {
    'btn-minimize': '<path d="M2 6.5h8"/>',
    'btn-maximize': '<path class="ll-maximize-glyph" d="M2.5 2.5h7v7h-7z"/><g class="ll-restore-glyph"><path d="M4.5 3.5v-2h6v6h-2"/><path d="M1.5 4.5h6v6h-6z"/></g>',
    'btn-close': '<path d="m2 2 8 8m0-8-8 8"/>',
  }
  for (const [id, glyph] of Object.entries(glyphs)) {
    const button = parsed.getElementById(id)
    if (button) button.innerHTML = `<svg viewBox="0 0 12 12" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1">${glyph}</svg>`
  }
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
