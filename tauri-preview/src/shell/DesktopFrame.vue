<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch, watchPostEffect } from 'vue'
import iconScript from '../../../desktop/node_modules/lucide/dist/umd/lucide.min.js?url&no-inline'
import { controlWindow, listenToDesktop, readWindowState, type ShellBootstrap, type WindowAction } from './bridge'
import { words } from './labels'
import { installOriginalStyles, originalBody } from './original'

const props = defineProps<{ bootstrap: ShellBootstrap; loading?: boolean; showReceipts?: boolean; sidebarCollapsed?: boolean; sharing?: boolean }>()
const emit = defineEmits<{ windowError: [error: unknown] }>()
const ready = ref(false)
const frame = ref<HTMLElement>()
type Icons = { createIcons(options: { root: HTMLElement }): void }
let iconLoader: HTMLScriptElement | undefined
let releaseWindowState: (() => void) | undefined
let disposed = false
const maximized = ref(false)
const scheme = window.matchMedia('(prefers-color-scheme: dark)')
const styles = installOriginalStyles()
const root = document.documentElement

function applyAppearance() {
  const { platform, preferences } = props.bootstrap
  const theme = preferences.settings?.theme
  root.dataset.platform = platform
  root.lang = preferences['locallink.language'] ?? 'en'
  root.classList.toggle('reduce-motion', preferences.settings?.reduceMotion === true)
  const month = new Date().getMonth()
  const seasonal = month < 2 || month === 11 ? 'winter' : month < 5 ? 'spring' : month < 8 ? 'summer' : 'fall'
  if (theme === 'system') root.dataset.theme = scheme.matches ? 'dark' : 'light'
  else if (theme === 'seasonal') root.dataset.theme = `seasonal-${seasonal}`
  else root.dataset.theme = typeof theme === 'string' ? theme : 'dark'
  styles.showRedesign(preferences.settings?.newUI === true)
  const colors = preferences.settings?.customThemeColors
  const keys = ['bg-base','bg-surface','bg-sidebar','bg-hover','bg-active','text-primary','text-secondary',
    'text-muted','accent-primary','accent-hover','accent-soft','border-subtle','border-strong']
  for (const key of keys) {
    const value = colors && typeof colors === 'object' ? (colors as Record<string, unknown>)[key] : undefined
    if (theme === 'custom' && typeof value === 'string' && CSS.supports('color', value)) root.style.setProperty(`--${key}`, value)
    else root.style.removeProperty(`--${key}`)
  }
}

watch(() => props.bootstrap, applyAppearance, { immediate: true, deep: true })

async function act(action: WindowAction) {
  try {
    await controlWindow(action)
  } catch (error) {
    emit('windowError', error)
  }
}

function windowClick(event: MouseEvent) {
  if (!(event.target instanceof Element)) return
  switch (event.target.closest('button')?.id) {
    case 'btn-minimize': void act('minimize'); break
    case 'btn-maximize': void act('toggleMaximize'); break
    case 'btn-close': void act('close'); break
  }
}

function windowDrag(event: PointerEvent) {
  if (event.button === 0 && event.target instanceof Element && event.target.closest('.titlebar-drag-area')) {
    void act('startDragging')
  }
}

watchPostEffect(() => {
  const locale = props.bootstrap.preferences['locallink.language'] ?? 'en'
  const labels = {
    'btn-minimize': words(locale, '最小化', '最小化', 'Minimize'),
    'btn-maximize': maximized.value ? words(locale, '還原', '还原', 'Restore') : words(locale, '最大化', '最大化', 'Maximize'),
    'btn-close': words(locale, '關閉視窗', '关闭窗口', 'Close window'),
  }
  for (const [id, label] of Object.entries(labels)) {
    const button = frame.value?.querySelector<HTMLButtonElement>(`#${id}`)
    if (!button) continue
    button.title = label
    button.setAttribute('aria-label', label)
    if (id === 'btn-maximize') button.dataset.maximized = String(maximized.value)
  }
  const skeleton = frame.value?.querySelector<HTMLElement>('#app-skeleton')
  if (skeleton) skeleton.hidden = !props.loading
  const receipts = frame.value?.querySelector<HTMLElement>('#ll-receipts')
  if (receipts) receipts.hidden = !props.showReceipts
  frame.value?.querySelector('#app-layout')?.classList.toggle('sidebar-collapsed', Boolean(props.sidebarCollapsed))
  const bar = frame.value?.querySelector<HTMLElement>('#ll-sharing-bar')
  if (bar) bar.hidden = !props.sharing
  root.classList.toggle('sk-loading', Boolean(props.loading))
})

async function trackWindowState() {
  try {
    let eventReceived = false
    const release = await listenToDesktop('locallink-window-state', state => {
      eventReceived = true
      maximized.value = state.maximized
    })
    if (disposed) { release(); return }
    releaseWindowState = release
    const state = await readWindowState()
    if (!disposed && !eventReceived) maximized.value = state.maximized
  } catch (error) {
    if (!disposed) emit('windowError', error)
  }
}

onMounted(() => {
  void trackWindowState()
  scheme.addEventListener('change', applyAppearance)
  const iconWindow = window as Window & { lucide?: Icons }
  const renderIcons = () => {
    if (frame.value) iconWindow.lucide?.createIcons({ root: frame.value })
  }
  if (iconWindow.lucide) renderIcons()
  else {
    iconLoader = document.createElement('script')
    iconLoader.src = iconScript
    iconLoader.addEventListener('load', renderIcons, { once: true })
    document.head.append(iconLoader)
  }
  ready.value = true
})
onUnmounted(() => {
  disposed = true
  releaseWindowState?.()
  scheme.removeEventListener('change', applyAppearance)
  iconLoader?.remove()
  styles.remove()
  root.classList.remove('sk-loading')
})
</script>

<template>
  <div ref="frame" class="locallink-original-frame" @click="windowClick" @pointerdown="windowDrag" v-html="originalBody"></div>
  <template v-if="ready">
    <Teleport v-if="$slots.shareBar" to="#ll-sharing-bar"><slot name="shareBar" /></Teleport>
    <Teleport v-if="$slots.navigation" to="#left-sidebar-container"><slot name="navigation" /></Teleport>
    <Teleport v-if="$slots.devices" to="#middle-sidebar-container"><slot name="devices" /></Teleport>
    <Teleport v-if="$slots.conversation" to="#chat-container"><slot name="conversation" /></Teleport>
    <Teleport v-if="$slots.receipts" to="#ll-receipts"><slot name="receipts" /></Teleport>
    <Teleport v-if="$slots.toasts" to="#toast-container"><slot name="toasts" /></Teleport>
    <Teleport v-if="$slots.settings" to="#modal-container"><slot name="settings" /></Teleport>
  </template>
</template>

<style scoped>
.locallink-original-frame {
  display: contents;
}
.locallink-original-frame :deep(#middle-sidebar-container) {
  flex: 1;
  min-height: 0;
}
.locallink-original-frame :deep(#chat-container) {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.locallink-original-frame :deep(#app-skeleton[hidden]) {
  display: none;
}
</style>
