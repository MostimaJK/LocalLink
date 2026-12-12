<script setup lang="ts">
import './controls.css'
import { vSmoothTabs } from './smoothTabs'
import { computed, onMounted, onUnmounted, reactive, ref, shallowRef } from 'vue'
import { desktop, type DeviceEntry, type PreviewSnapshot } from '../desktop'
import BrowserConversation from './BrowserConversation.vue'
import BrowserSharePanel from './BrowserSharePanel.vue'
import DesktopFrame from './DesktopFrame.vue'
import DesktopSettings from './DesktopSettings.vue'
import DeviceConversation from './DeviceConversation.vue'
import DeviceSidebar from './DeviceSidebar.vue'
import LocalSearchDialog from './LocalSearchDialog.vue'
import ReceiptCard from './ReceiptCard.vue'
import ShellIcon from './ShellIcon.vue'
import TransferCenter from './TransferCenter.vue'
import { listenToDesktop, readShellBootstrap, type ShellBootstrap, type ShellPreferences } from './bridge'
import { label, words } from './labels'
import { activeTransfer, transferStatus } from './transfer-ui'

type Page = 'devices' | 'tasks' | 'received' | 'history' | 'room'
const page = ref<Page>('devices')
const view = shallowRef<PreviewSnapshot>()
const bootstrap = reactive<ShellBootstrap>({ platform: 'win32', version: '', preferences: {} })
const loading = ref(true)
const problem = ref('')
const sidebar = ref<InstanceType<typeof DeviceSidebar>>()
const sharePanel = ref<InstanceType<typeof BrowserSharePanel>>()
const settings = ref<InstanceType<typeof DesktopSettings>>()
const search = ref<InstanceType<typeof LocalSearchDialog>>()
const deviceId = ref('')
const showDevice = ref(false)
const roomId = ref('')
const historyPeer = ref('')
const collapsed = ref(false)
const shareDialogOpen = ref(false)
const locale = computed(() => bootstrap.preferences['locallink.language'] ?? 'en')
const say = (tw: string, cn: string, en: string) => words(locale.value, tw, cn, en)
const t = (key: string) => label(locale.value, key)
const devices = computed(() => view.value?.devices ?? view.value?.peers ?? [])
const room = computed(() => view.value?.share?.roomId === roomId.value ? view.value?.share ?? undefined : undefined)
const device = computed<DeviceEntry | undefined>(() => deviceId.value
  ? devices.value.find(entry => entry.userId === deviceId.value) ?? { userId: deviceId.value, username: deviceId.value, ip: '', localLinkClient: false, trust: {} }
  : undefined)
const current = computed(() => page.value === 'room' ? `web-room:${roomId.value}` : page.value === 'devices' && showDevice.value ? deviceId.value : '')
const incoming = computed(() => view.value?.offers ?? [])
const inboxGrants = desktop.hasInboxMcp
const shareOffers = computed(() => shareDialogOpen.value ? incoming.value.filter(offer => offer.peerId?.startsWith('web-room:')) : [])
const inbox = computed(() => incoming.value.filter(offer =>
  (!current.value || offer.peerId !== current.value) && !shareOffers.value.includes(offer)))
const count = computed(() => view.value?.transfers.filter(row => activeTransfer.has(row.status)).length ?? 0)
const navChoices = computed(() => {
  const preferences = bootstrap.preferences.settings?.sidebarButtons as { gallery?: boolean; storage?: boolean } | undefined
  return [
    { id: 'btn-nav-dms', page: 'devices' as const, icon: 'MonitorSmartphone' as const,
      label: say('裝置與傳輸', '设备与传输', 'Devices and transfers'), show: true },
    { id: 'btn-nav-gallery', page: 'tasks' as const, icon: 'ArrowLeftRight' as const,
      label: say('傳輸任務', '传输任务', 'Transfers'), show: preferences?.gallery !== false },
    { id: 'btn-nav-storage', page: 'received' as const, icon: 'FolderDown' as const,
      label: say('已接收檔案', '已接收文件', 'Received files'), show: preferences?.storage !== false },
  ].filter(item => item.show)
})

let revision = 0
let timer: ReturnType<typeof setTimeout>
let disposed = false
const detach: Array<() => void> = []
const toasts = ref<Array<{ id: number; message: string; failed: boolean }>>([])
const expirations = new Map<number, ReturnType<typeof setTimeout>>()
let toastId = 0

function replaceView(updated: PreviewSnapshot) {
  revision++
  view.value = updated
}
async function refresh() {
  if (disposed) return
  const request = ++revision
  try {
    const updated = await desktop.snapshot()
    if (!disposed && request === revision) view.value = updated
  } catch (error) {
    if (!disposed && request === revision) report(error)
  }
}
function report(error: unknown) { problem.value = String(error) }
function dismissToast(id: number) {
  clearTimeout(expirations.get(id))
  expirations.delete(id)
  toasts.value = toasts.value.filter(toast => toast.id !== id)
}
function showTransferNotice(notice: { name: string; status: string } | { success: number; total: number; failed: boolean }) {
  if (bootstrap.preferences.settings?.notifyDnd || bootstrap.preferences['locallink.transferNotifications'] === false) return
  const id = ++toastId
  const message = 'name' in notice
    ? `${notice.name} — ${transferStatus(notice.status, locale.value)}`
    : `${say('批次傳輸', '批量传输', 'Batch transfer')} · ${notice.success} / ${notice.total}`
  if (toasts.value.length >= 4) dismissToast(toasts.value[0].id)
  toasts.value.push({ id, message, failed: 'failed' in notice ? notice.failed : notice.status === 'failed' })
  expirations.set(id, setTimeout(() => dismissToast(id), 5000))
}
async function retainSubscription(subscription: Promise<() => void>) {
  try {
    const release = await subscription
    if (disposed) release()
    else detach.push(release)
  } catch (error) { if (!disposed) report(error) }
}
async function poll() {
  await refresh()
  if (!disposed) timer = setTimeout(poll, document.hidden ? 2400 : 800)
}
function select(id: string) {
  if (id.startsWith('web-room:')) {
    roomId.value = id.slice('web-room:'.length)
    page.value = 'room'
  } else {
    deviceId.value = id
    showDevice.value = true
    page.value = 'devices'
  }
}
function navigate(next: Page) {
  if (next === 'devices') {
    if (collapsed.value) collapsed.value = false
    else showDevice.value = false
  }
  page.value = next
}
function history(peerId = '') {
  historyPeer.value = peerId
  page.value = 'history'
}
function updatePreference(key: keyof ShellPreferences, value: NonNullable<ShellPreferences[keyof ShellPreferences]>) {
  Object.assign(bootstrap.preferences, { [key]: value })
}

async function start() {
  clearTimeout(timer)
  loading.value = true
  problem.value = ''
  try {
    Object.assign(bootstrap, await readShellBootstrap())
    await refresh()
    if (!disposed) timer = setTimeout(poll, 800)
  } catch (error) {
    if (!disposed) report(error)
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void start()
  void retainSubscription(desktop.onFilesDropped(paths => {
    if (shareDialogOpen.value || page.value === 'room') sharePanel.value?.addFiles(paths)
  }))
  void retainSubscription(listenToDesktop('locallink-desktop-error', report))
  void retainSubscription(listenToDesktop('locallink-transfer-notice', showTransferNotice))
})
onUnmounted(() => {
  disposed = true
  clearTimeout(timer)
  detach.forEach(release => release())
  expirations.forEach(expiration => clearTimeout(expiration))
})
</script>

<template>
  <DesktopFrame :bootstrap="bootstrap" :loading="loading" :show-receipts="inbox.length > 0"
    :sidebar-collapsed="collapsed" :sharing="Boolean(view?.share)" @window-error="report">
    <template #navigation>
      <div class="workspace-rail">
        <div class="sidebar-top" v-smooth-tabs>
          <button v-for="item in navChoices" :key="item.id" :id="item.id" type="button" class="icon-btn"
            :class="{ active: page === item.page || (item.page === 'devices' && page === 'room') }"
            :title="item.label" :aria-label="item.label" @click="navigate(item.page)">
            <ShellIcon :name="item.icon" />
            <span v-if="item.page === 'tasks' && count" class="ll-task-badge">{{ count > 999 ? '999+' : count }}</span>
          </button>
        </div>
        <div class="sidebar-spacer"></div>
        <div class="sidebar-bottom">
          <button id="btn-nav-settings" class="icon-btn" type="button" :disabled="!view" :title="t('s0')" :aria-label="t('s0')" @click="settings?.open()">
            <ShellIcon name="Settings" />
          </button>
        </div>
      </div>
    </template>
    <template #devices>
      <DeviceSidebar v-if="view" ref="sidebar" :view="view" :locale="locale" :active-id="current" :inbox-grants="inboxGrants"
        @view="replaceView" @select="select" @share="sharePanel?.open()" @history="history()" @collapse="collapsed = true" />
    </template>
    <template #shareBar>
      <button class="share-indicator" type="button" :title="say('管理手機共享', '管理手机共享', 'Manage phone sharing')" @click="sharePanel?.open()">
        <span class="share-dot"></span><span class="share-label">{{ sharePanel?.status }}</span>
      </button>
      <button class="share-quick-add" type="button" :disabled="sharePanel?.busy" @click="sharePanel?.addFiles()">
        <ShellIcon name="File" /><span>{{ say('選擇檔案', '选择文件', 'Choose files') }}</span>
      </button>
    </template>
    <template #receipts>
      <ReceiptCard v-for="offer in inbox" :key="offer.id" :offer="offer" :locale="locale" @resolved="refresh" />
    </template>
    <template #conversation>
      <div v-if="problem" class="workspace-notice" role="status">{{ problem }}
        <button type="button" @click="problem = ''; view ? refresh() : start()">{{ say('重試', '重试', 'Retry') }}</button>
      </div>
      <div v-if="view?.restartRequired" class="workspace-notice" role="status">
        {{ say('已複製設定，重新啟動後將載入。', '已复制设置，重启后将加载。', 'Profile copied. Restart LocalLink to use it.') }}
      </div>
      <DeviceConversation v-if="view && device" v-show="page === 'devices' && showDevice" :peer="device"
        :transfers="view.transfers" :offers="incoming" :locale="locale" :inbox-grants="inboxGrants"
        :enabled="page === 'devices' && showDevice && !shareDialogOpen" :enter-to-send="bootstrap.preferences.settings?.enterToSend !== false"
        @changed="refresh" @details="entry => sidebar?.edit(entry)" @search="id => search?.open(id)" @window-error="report" />
      <BrowserConversation v-if="page === 'room'" :room="room" :locale="locale"
        :offers="shareDialogOpen ? [] : incoming.filter(offer => offer.peerId === current)"
        @configure="sharePanel?.open()" @add="sharePanel?.addFiles()" @changed="refresh" />
      <TransferCenter v-if="view && (page === 'tasks' || page === 'received' || page === 'history')"
        :mode="page" :locale="locale" :devices="devices" :recent="view.transfers" :history-peer="historyPeer"
        @device="select" @history="history" @changed="refresh" />
      <div v-if="page === 'devices' && !showDevice && !loading" id="chat-welcome-host">
        <div class="workspace-welcome">
          <ShellIcon name="Send" />
          <h1>{{ t('s21') }}</h1>
          <p>{{ t('s48') }}<br>{{ t('s49') }}</p>
          <div class="ll-home-actions">
            <button id="home-connect-device" type="button" :disabled="!view" @click="sidebar?.openConnect()"><ShellIcon name="MonitorSmartphone" />{{ t('s15') }}</button>
            <button id="home-phone-share" type="button" :disabled="!view" @click="sharePanel?.open()"><ShellIcon name="QrCode" />{{ t('s22') }}</button>
          </div>
          <p class="workspace-welcome-note">{{ t('s47') }}</p>
        </div>
      </div>
    </template>
    <template #toasts>
      <div class="ll-transfer-toasts" role="status">
        <div v-for="toast in toasts" :key="toast.id" class="ll-transfer-toast">
          <span class="ll-toast-icon"><ShellIcon :name="toast.failed ? 'CircleAlert' : 'Check'" /></span>
          <div><strong>LocalLink</strong><div class="ll-toast-message">{{ toast.message }}</div></div>
          <button type="button" :aria-label="say('關閉通知', '关闭通知', 'Dismiss notification')" @click="dismissToast(toast.id)">
            <ShellIcon name="X" />
          </button>
        </div>
      </div>
    </template>
    <template #settings>
      <template v-if="view">
        <DesktopSettings ref="settings" :preferences="bootstrap.preferences" :view="view" :version="bootstrap.version" :locale="locale"
          @changed="refresh" @view="replaceView" @preference="updatePreference" />
        <BrowserSharePanel ref="sharePanel" :view="view" :locale="locale" :offers="shareOffers"
          @view="replaceView" @changed="refresh" @visibility="shareDialogOpen = $event" @problem="report" />
        <LocalSearchDialog ref="search" :locale="locale" :folder="view.searchFolder" @changed="refresh" />
      </template>
    </template>
  </DesktopFrame>
</template>

<style scoped>
.workspace-rail { display:flex; flex-direction:column; align-items:center; flex:1; width:100%; height:100%; overflow:hidden; }
.sidebar-spacer { flex:1; }
#chat-welcome-host { flex:1; display:flex; align-items:center; justify-content:center; padding:20px; box-sizing:border-box; }
.workspace-welcome { max-width:480px; text-align:center; }
.workspace-welcome > svg { width:48px; height:48px; color:var(--accent-primary); }
.workspace-welcome h1 { font-size:28px; margin:20px 0 12px; }
.workspace-welcome p { color:var(--text-muted); line-height:1.8; }
.workspace-welcome-note { font-size:12px; }
.workspace-notice { padding:8px 16px; color:var(--text-secondary); background:var(--bg-surface); }
.workspace-notice button { margin-inline-start:12px; color:var(--accent-primary); }
.ll-transfer-toasts { position:fixed; bottom:96px; right:24px; z-index:9999; display:grid; gap:12px; pointer-events:none; }
.ll-transfer-toast { width:min(400px, calc(100vw - 48px)); box-sizing:border-box; pointer-events:auto; display:grid; align-items:center; grid-template-columns:40px minmax(0, 1fr) auto; gap:16px; padding:16px; color:var(--text-primary); background:var(--bg-surface); border:1px solid var(--border-subtle); border-radius:12px; box-shadow:var(--shadow-xl); }
.ll-toast-icon { width:40px; height:40px; display:grid; place-items:center; border-radius:50%; color:var(--text-secondary); background:var(--bg-hover); }
.ll-toast-icon svg { width:20px; }
.ll-toast-message { color:var(--text-secondary); font-size:13px; overflow-wrap:anywhere; }
.ll-transfer-toast button { color:var(--text-muted); padding:4px; }
.ll-transfer-toast button svg { width:16px; }
</style>
