<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { desktop, type PreviewSnapshot } from './desktop'

const view = ref<PreviewSnapshot>()
const peerId = ref('')
const address = ref('')
const selected = ref<string[]>([])
const busy = ref(false)
const error = ref('')
const refreshError = ref('')
const peer = computed(() => view.value?.peers.find(item => item.userId === peerId.value))
const format = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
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

onMounted(() => {
  void refresh()
  desktop.onFilesDropped(paths => { selected.value = paths }).then(stop => {
    if (disposed) stop()
    else detach = stop
  }).catch(problem => { error.value = String(problem) })
})
onUnmounted(() => {
  disposed = true
  clearTimeout(timer)
  detach?.()
})
</script>

<template>
  <header class="title">
    <div><strong>LocalLink</strong><small>Windows preview</small></div>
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
      <p v-if="error || refreshError || view?.warning" role="alert" class="warning">{{ error || refreshError || view?.warning }}</p>
      <div class="section-title">
        <h2>{{ peer?.username ?? 'Select a device' }}</h2>
        <button :disabled="busy" @click="act(pick)">Choose files</button>
        <button :disabled="busy" @click="act(() => pick(true))">Choose folder</button>
      </div>
      <div class="selection">
        <p v-if="!selected.length" class="dim">Choose or drop files and folders.</p>
        <ul v-else><li v-for="file in selected" :key="file">{{ visibleName(file) }}</li></ul>
        <button class="primary" :disabled="!peer || !selected.length || busy" @click="act(send)">Send</button>
      </div>
      <section v-for="offer in view?.offers" :key="offer.id" class="offer">
        <h3>{{ offer.alias }} wants to send {{ offer.files.length }} file(s)</h3>
        <ul><li v-for="(file, index) in offer.files" :key="index">{{ file.name }} · {{ bytes(file.size) }}</li></ul>
        <button :disabled="busy" @click="act(() => desktop.decide(offer.id, false))">Decline</button>
        <button class="primary" :disabled="busy" @click="act(() => desktop.decide(offer.id, true))">Accept</button>
      </section>
      <h2>Transfers</h2>
      <p v-if="view && !view.transfers.length" class="dim">No transfers yet</p>
      <p v-for="job in view?.jobs.filter(job => job.error)" :key="job.id" class="warning">{{ job.error }}</p>
      <ul class="records">
        <li v-for="transfer in view?.transfers" :key="transfer.id">
          <div><strong>{{ transfer.name }}</strong><small>{{ transfer.direction }} · {{ transfer.status }}</small></div>
          <progress v-if="ongoing.has(transfer.status)" :value="percent(transfer.size, transfer.bytes)" max="100" :aria-label="transfer.name"></progress>
          <button v-if="transfer.direction === 'outgoing' && ongoing.has(transfer.status)" :disabled="busy" @click="act(() => desktop.cancel(transfer.id))">Cancel</button>
          <button v-if="transfer.direction === 'outgoing' && ['failed', 'cancelled'].includes(transfer.status)" :disabled="busy" @click="act(() => desktop.retry(transfer.id))">Retry</button>
          <small v-if="transfer.error" class="warning">{{ transfer.error }}</small>
        </li>
      </ul>
      <footer v-if="view"><span>Received files</span> {{ view.receiveDir }}</footer>
    </section>
  </main>
</template>
