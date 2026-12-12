<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { desktop, type PreviewSnapshot, type HistoryCounts, type SearchResult } from './desktop'

import ShareQr from './ShareQr.vue'

const themeOptions = [
  ['system', 'System'], ['light', 'Light'], ['dark', 'Dark'], ['dark-purple', 'Dark purple'],
  ['midnight', 'Midnight'], ['nord', 'Nord'], ['sunset', 'Sunset'],
  ['seasonal-spring', 'Spring'], ['seasonal-summer', 'Summer'],
  ['seasonal-fall', 'Fall'], ['seasonal-winter', 'Winter'],
]
const darkMode = matchMedia('(prefers-color-scheme: dark)')
const savedTheme = localStorage.getItem('locallink.preview.theme')
const theme = ref(themeOptions.some(([value]) => value === savedTheme) ? savedTheme! : 'system')
function updateTheme() {
  document.documentElement.dataset.theme = theme.value === 'system' ? (darkMode.matches ? 'dark' : 'light') : theme.value
  localStorage.setItem('locallink.preview.theme', theme.value)
}
watch(theme, updateTheme, { immediate: true })

const view = ref<PreviewSnapshot>()
const peerId = ref('')
const address = ref('')
const message = ref('')
const shareOpen = ref(false)
const shareAddress = ref('')
const allowHttp = ref(false)
const multiple = ref(true)
const browserMessage = ref('')
const historyScope = ref('all')
const historyFrom = ref('')
const historyTo = ref('')
const historyOpen = ref(false)
const searchOpen = ref(false)
const updateOpen = ref(false)
const searchTerm = ref('')
const searchResult = ref<{ results: SearchResult[]; engine: string; partial: boolean }>()
const historyReview = ref<{ filters: { peerId: string; from?: number; to?: number }; counts: HistoryCounts }>()
watch([peerId, historyScope, historyFrom, historyTo], () => { historyReview.value = undefined })
const selected = ref<string[]>([])
const busy = ref(false)
const error = ref('')
const refreshError = ref('')
const peer = computed(() => view.value?.peers.find(item => item.userId === peerId.value))
const format = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
const navigatorClipboard = (text: string) => navigator.clipboard.writeText(text)
const visibleName = (file: string) => file.split(/[\\/]/).pop()
const bytes = (size: number) => size < 1024 ? size + ' B' : format.format(size / 1024) + ' KiB'
const percent = (size = 0, sent = 0) => size > 0 ? Math.min(100, Math.round(sent / size * 100)) : 0
const ongoing = new Set(['queued', 'preparing', 'awaiting', 'transferring', 'confirming'])
let timer: ReturnType<typeof setTimeout>
let disposed = false
let detach: (() => void) | undefined

async function refresh() {
  if (disposed) return
  try {
    if (!busy.value) {
      view.value = await desktop.snapshot()
      refreshError.value = ''
    }
  } catch (problem) {
    refreshError.value = String(problem)
  } finally {
    if (!disposed) timer = setTimeout(refresh, 1000)
  }
}

async function act(action: () => Promise<unknown>) {
  if (busy.value) return
  error.value = ''
  busy.value = true
  try {
    await action()
    view.value = await desktop.snapshot()
  } catch (problem) {
    error.value = String(problem)
  } finally {
    busy.value = false
  }
}

async function pick(folder = false) {
  const files = await (folder ? desktop.pickFolder() : desktop.pickFiles())
  if (files.length) selected.value = files
}

async function send() {
  if (!peer.value || selected.value.length === 0) return
  await desktop.sendFiles(peer.value.userId, selected.value)
  selected.value = []
}

async function sendText() {
  if (!peer.value || !message.value.trim()) return
  await desktop.sendText(peer.value.userId, message.value)
  message.value = ''
}

async function addSharedFiles() {
  const room = view.value?.share
  if (!room) return
  const files = await desktop.pickFiles()
  if (files.length) await desktop.shareAdd(room.roomId, files)
}

async function sendBrowserMessage() {
  const room = view.value?.share
  if (!room || !browserMessage.value.trim()) return
  if (!await desktop.shareMessage(room.roomId, browserMessage.value)) throw new Error('Message could not be sent')
  browserMessage.value = ''
}

async function reviewHistory() {
  if (!peer.value) return
  const filters: { peerId: string; from?: number; to?: number } = { peerId: peer.value.userId }
  if (historyScope.value !== 'all') {
    const now = new Date()
    const start = historyScope.value === 'custom' ? new Date(historyFrom.value + 'T00:00:00') : new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const end = historyScope.value === 'custom' ? new Date(historyTo.value + 'T00:00:00') : new Date(start)
    if (historyScope.value === 'week') start.setDate(start.getDate() - 6)
    end.setDate(end.getDate() + 1)
    if (!Number.isFinite(start.valueOf()) || !Number.isFinite(end.valueOf()) || start >= end) throw new Error('Choose a valid date range')
    filters.from = start.valueOf()
    filters.to = end.valueOf()
  }
  historyReview.value = { filters, counts: await desktop.deviceHistory(filters) }
}

async function deleteHistory() {
  const review = historyReview.value
  if (!review || review.counts.total === 0) return
  const result = await desktop.deviceHistory({ ...review.filters, expected: review.counts })
  historyReview.value = undefined
  if (result.changed) throw new Error('Transfer history changed. Review the count again before deleting.')
  historyOpen.value = false
}

onMounted(() => {
  darkMode.addEventListener('change', updateTheme)
  void refresh()
  desktop.onFilesDropped(paths => { selected.value = paths }).then(stop => {
    if (disposed) stop()
    else detach = stop
  }).catch(problem => { error.value = String(problem) })
})
onUnmounted(() => {
  darkMode.removeEventListener('change', updateTheme)
  disposed = true
  clearTimeout(timer)
  detach?.()
})
</script>

<template>
  <header class="title">
    <div><strong>LocalLink</strong><small>Windows preview</small></div>
    <button v-if="view && !view.profileImported && !view.restartRequired" :disabled="busy" @click="act(desktop.importProfile)">Import Electron profile</button>
    <label>Theme
      <select v-model="theme" aria-label="Theme">
        <option v-for="[value, label] in themeOptions" :key="value" :value="value">{{ label }}</option>
      </select>
    </label>
    <span>{{ view?.alias ?? 'Starting transfer service…' }}</span>
  </header>
  <main>
    <aside aria-label="Devices">
      <div class="section-title"><h1>Devices</h1><button :disabled="busy" @click="act(() => desktop.rediscover())">Refresh</button></div>
      <form class="address" @submit.prevent="act(() => desktop.discover(address))">
        <input v-model.trim="address" aria-label="Device IPv4 address" placeholder="Device IPv4 address" required>
        <button :disabled="busy">Add</button>
      </form>
      <p v-if="view && !view.peers.length" class="dim">No devices found</p>
      <button v-for="device in view?.peers" :key="device.userId" class="device" :aria-pressed="device.userId === peerId" @click="peerId = device.userId">
        <strong>{{ device.username }}</strong>
        <small>{{ device.localLinkClient ? 'LocalLink' : 'LocalSend compatible' }} · {{ device.ip }}</small>
      </button>
    </aside>
    <section class="content">
      <p v-if="view?.restartRequired" role="status">Profile copied. Quit and restart LocalLink to use the imported identity and history.</p>
      <p v-if="error || refreshError || view?.warning" role="alert" class="warning">{{ error || refreshError || view?.warning }}</p>
      <div class="section-title">
        <h2>{{ peer?.username ?? 'Select a device' }}</h2>
        <button :disabled="busy" @click="act(pick)">Choose files</button>
        <button :disabled="busy" @click="act(() => pick(true))">Choose folder</button>
      </div>
      <div v-if="peer?.localLinkClient" class="trust-actions">
        <button v-if="!peer.trust.paired" :disabled="busy" @click="act(() => desktop.pair(peer!.userId))">Pair device</button>
        <template v-else>
          <button :disabled="busy" @click="act(() => desktop.setTrust(peer!.userId, !peer!.trust.autoReceive))">{{ peer.trust.autoReceive ? 'Require confirmation' : 'Accept automatically' }}</button>
          <button :disabled="busy" @click="act(() => desktop.setTrust(peer!.userId, undefined, true))">Remove trust</button>
        </template>
      </div>
      <form v-if="peer?.localLinkClient" class="address" @submit.prevent="act(sendText)">
        <input v-model="message" aria-label="Text message" placeholder="Write a message">
        <button :disabled="busy || !message.trim()">Send text</button>
      </form>
      <div class="selection">
        <p v-if="!selected.length" class="dim">Choose or drop files and folders.</p>
        <ul v-else><li v-for="file in selected" :key="file">{{ visibleName(file) }}</li></ul>
        <button class="primary" :disabled="!peer || !selected.length || busy" @click="act(send)">Send</button>
      </div>
      <section v-for="offer in view?.offers" :key="offer.id" class="offer">
        <template v-if="offer.kind === 'pair'">
          <h3>{{ offer.alias }} wants to pair</h3>
          <p>SHA-256 fingerprint <code>{{ offer.fingerprint }}</code></p>
        </template>
        <h3 v-else>{{ offer.alias }} wants to send {{ offer.files.length }} item(s)</h3>
        <ul><li v-for="(file, index) in offer.files" :key="index">{{ file.name }} · {{ bytes(file.size) }}</li></ul>
        <button :disabled="busy" @click="act(() => desktop.decide(offer.id, false))">Decline</button>
        <button class="primary" :disabled="busy" @click="act(() => desktop.decide(offer.id, true))">Accept</button>
      </section>
      <button @click="searchOpen = !searchOpen">{{ searchOpen ? 'Hide file search' : 'Find local files' }}</button>
      <section v-if="searchOpen && view" class="offer">
        <h3>Find local files</h3>
        <button :disabled="busy" @click="act(async () => { if (await desktop.chooseSearchFolder()) searchResult = undefined })">Choose search folder</button>
        <p>{{ view.searchFolder || 'Choose a folder to search.' }}</p>
        <label><input type="checkbox" :checked="view.searchIndex" :disabled="busy" @change="act(() => desktop.setSearchIndex(($event.target as HTMLInputElement).checked))"> Use Everything index</label>
        <form class="address" @submit.prevent="act(async () => { searchResult = await desktop.searchLocal(searchTerm) })">
          <input v-model="searchTerm" aria-label="Filename" placeholder="Filename">
          <button :disabled="busy || !searchTerm.trim() || !view.searchFolder">Search</button>
        </form>
        <template v-if="searchResult">
          <p>{{ searchResult.engine }} · {{ searchResult.results.length }} results{{ searchResult.partial ? ' · partial' : '' }}</p>
          <ul><li v-for="file in searchResult.results" :key="file.path"><button :disabled="busy" @click="act(async () => { selected = await desktop.selectSearchResult(file.path) })">{{ file.name }} · {{ file.kind }}</button></li></ul>
        </template>
      </section>
      <button @click="shareOpen = !shareOpen">{{ shareOpen ? 'Hide browser share' : 'Browser share' }}</button>
      <section v-if="shareOpen && view" class="offer">
        <h3>Browser share</h3>
        <form v-if="!view.share" @submit.prevent="act(() => desktop.startShare(shareAddress, allowHttp, multiple))">
          <label>Network address
            <select v-model="shareAddress" required>
              <option value="" disabled>Select an address</option>
              <option v-for="item in view.shareAddresses" :key="item">{{ item }}</option>
            </select>
          </label>
          <label v-if="!view.shareTls"><input v-model="allowHttp" type="checkbox"> Allow unencrypted HTTP on this local network</label>
          <label><input v-model="multiple" type="checkbox"> Allow multiple browsers</label>
          <button :disabled="busy || !shareAddress || (!view.shareTls && !allowHttp)">Start</button>
        </form>
        <template v-else>
          <template v-if="view.share.url">
            <ShareQr :url="view.share.url" />
            <p>Open <code>{{ view.share.url }}</code> in a browser</p>
            <button @click="act(() => navigatorClipboard(view!.share!.url!))">Copy link</button>
          </template>
          <p v-if="view.share.code">Pairing code <strong>{{ view.share.code }}</strong></p>
          <p>Paired browsers {{ view.share.pairedCount }}</p>
          <ul v-if="view.share.messages.length">
            <li v-for="entry in view.share.messages" :key="entry.id">{{ entry.sender === 0 ? 'LocalLink' : 'Browser #' + entry.sender }} · {{ entry.text }}</li>
          </ul>
          <button :disabled="busy" @click="act(addSharedFiles)">Share files</button>
          <button :disabled="busy" @click="act(desktop.stopShare)">End share</button>
          <form class="address" @submit.prevent="act(sendBrowserMessage)">
            <input v-model="browserMessage" aria-label="Browser message" placeholder="Write to the browser room">
            <button :disabled="busy || !browserMessage.trim()">Send to browsers</button>
          </form>
        </template>
      </section>
      <button v-if="peer" @click="historyOpen = !historyOpen">{{ historyOpen ? 'Hide history options' : 'Device history' }}</button>
      <section v-if="historyOpen && peer" class="offer">
        <h3>Delete transfer records for {{ peer.username }}</h3>
        <p>Saved files and active transfers are kept.</p>
        <label>Time range
          <select v-model="historyScope">
            <option value="today">Today</option>
            <option value="week">Last 7 days</option>
            <option value="custom">Custom date range</option>
            <option value="all">All time</option>
          </select>
        </label>
        <template v-if="historyScope === 'custom'">
          <label>From <input v-model="historyFrom" type="date"></label>
          <label>Through <input v-model="historyTo" type="date"></label>
        </template>
        <button :disabled="busy" @click="act(reviewHistory)">Review count</button>
        <template v-if="historyReview">
          <p>{{ historyReview.counts.outgoing }} sent, {{ historyReview.counts.incoming }} received.</p>
          <button :disabled="busy || !historyReview.counts.total" @click="act(deleteHistory)">Delete these records</button>
        </template>
      </section>
      <button v-if="desktop.canUpdate" @click="updateOpen = !updateOpen">{{ updateOpen ? 'Hide update options' : 'Preview updates' }}</button>
      <section v-if="updateOpen && view" class="offer">
        <h3>Preview updates</h3>
        <button :disabled="busy || view.update.downloading" @click="act(desktop.checkUpdate)">Check for preview update</button>
        <p v-if="view.update.version">Version {{ view.update.version }} · {{ bytes(view.update.size ?? 0) }}</p>
        <p v-else-if="view.update.checked">No newer Tauri preview is available.</p>
        <button v-if="view.update.version && !view.update.downloading && !view.update.ready" :disabled="busy" @click="act(desktop.downloadUpdate)">Download and verify</button>
        <progress v-if="view.update.downloading" aria-label="Update download" :value="view.update.downloaded ?? 0" :max="view.update.size ?? 1"></progress>
        <button v-if="view.update.ready" :disabled="busy" @click="act(desktop.applyUpdate)">Apply update and restart</button>
        <p v-if="view.update.error" class="warning">{{ view.update.error }}</p>
      </section>
      <h2>Transfers</h2>
      <p v-if="view && !view.transfers.length" class="dim">No transfers yet</p>
      <p v-for="job in view?.jobs.filter(job => job.error)" :key="job.id" class="warning">{{ job.error }}</p>
      <ul class="records">
        <li v-for="transfer in view?.transfers" :key="transfer.id">
          <div><strong>{{ transfer.name }}</strong><small>{{ transfer.direction }} · {{ transfer.status }}</small></div>
          <progress v-if="ongoing.has(transfer.status)" :value="percent(transfer.size, transfer.bytes)" max="100" :aria-label="transfer.name"></progress>
          <button v-if="transfer.direction === 'outgoing' && ongoing.has(transfer.status)" :disabled="busy" @click="act(() => desktop.cancel(transfer.id))">Cancel</button>
          <button v-if="!transfer.legacy && transfer.direction === 'outgoing' && ['failed', 'cancelled'].includes(transfer.status)" :disabled="busy" @click="act(() => desktop.retry(transfer.id))">Retry</button>
          <small v-if="transfer.error" class="warning">{{ transfer.error }}</small>
          <p v-if="transfer.text" class="transfer-message">{{ transfer.text }}</p>
        </li>
      </ul>
      <footer v-if="view"><span>Received files</span> {{ view.receiveDir }} <button :disabled="busy" @click="act(desktop.openReceivedFolder)">Open folder</button></footer>
    </section>
  </main>
</template>
