<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { desktop, type DeviceEntry, type TransferOffer, type TransferRecord } from '../desktop'
import type { Locale } from './bridge'
import { words } from './labels'
import ReceiptCard from './ReceiptCard.vue'
import ShellIcon from './ShellIcon.vue'
import TransferBubble from './TransferBubble.vue'
import { activeTransfer } from './transfer-ui'

type Draft = { text: string; paths: string[]; query: string; offset: number; scroll: number; follow: boolean }
const props = withDefaults(defineProps<{
  peer: DeviceEntry; transfers: TransferRecord[]; offers: TransferOffer[]; locale: Locale; enterToSend?: boolean; enabled?: boolean; inboxGrants?: boolean
}>(), { enterToSend: true, enabled: true })
const emit = defineEmits<{ changed: []; details: [device: DeviceEntry]; search: [peerId: string]; windowError: [error: unknown] }>()
const drafts = reactive(new Map<string, Draft>())
const errors = reactive(new Map<string, string>())
const operations = reactive(new Set<string>())
const timeline = ref<HTMLElement>()
const feed = ref<TransferRecord[]>([])
const earlier = ref(false)
const loading = ref(false)
const loadError = ref('')
const hasHistory = ref(false)
const jumpVisible = ref(false)
const resolvedOffers = reactive(new Set<string>())
const peerId = computed(() => props.peer.userId)
const say = (tw: string, cn: string, en: string) => words(props.locale, tw, cn, en)
const online = computed(() => props.peer.nearby ?? Boolean(props.peer.ip))
const canSend = computed(() => online.value || props.peer.manualEndpoint === true)
const canText = computed(() => canSend.value && props.peer.localLinkClient)
const peerName = computed(() => props.peer.metadata?.alias || props.peer.username)
const draft = computed(() => draftFor(peerId.value))
const sending = computed(() => operations.has(peerId.value))

function draftFor(id: string): Draft {
  let state = drafts.get(id)
  if (!state) {
    state = reactive({ text: '', paths: [], query: '', offset: 0, scroll: 0, follow: true })
    drafts.set(id, state)
  }
  return state
}

const peerTransfers = computed(() => props.transfers.filter(row => row.peerId === peerId.value))
const terminal = computed(() => peerTransfers.value.filter(row => !activeTransfer.has(row.status))
  .map(row => `${row.id}:${row.status}`).join(','))
const lastIncoming = computed(() => peerTransfers.value.find(row => row.direction === 'incoming'
  && row.status === 'received')?.id)
const visibleOffers = computed(() => props.offers.filter(offer => offer.peerId === peerId.value && !resolvedOffers.has(offer.id)))
const visibleOfferIds = computed(() => visibleOffers.value.map(offer => offer.id).join(','))
watch(() => props.offers, offers => {
  const live = new Set(offers.map(offer => offer.id))
  for (const id of resolvedOffers) if (!live.has(id)) resolvedOffers.delete(id)
})

const records = computed(() => {
  const list = new Map(feed.value.map(row => [row.id, row]))
  if (!draft.value.offset) {
    const query = draft.value.query.trim().toLocaleLowerCase()
    for (const active of peerTransfers.value) {
      if (activeTransfer.has(active.status) && active.name.toLocaleLowerCase().includes(query)) list.set(active.id, active)
    }
  }
  return [...list.values()].sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0) || a.id.localeCompare(b.id))
})
const feedback = computed(() => errors.get(peerId.value) ??
  records.value.map(row => errors.get(row.id)).find(Boolean))
const newestLive = computed(() => records.value.at(-1)?.id)
const entries = computed(() => {
  const items: { date?: string; id: string; rows: TransferRecord[]; count?: number }[] = []
  const batches = new Map<string, typeof items[number]>()
  const weekdays = new Intl.DateTimeFormat(props.locale, { dateStyle: 'long' })
  let previousDay = ''
  for (const row of records.value) {
    const date = row.startedAt ? weekdays.format(new Date(row.startedAt)) : ''
    if (date && date !== previousDay) {
      items.push({ date, id: `date-${date}`, rows: [] })
      previousDay = date
    }
    if (row.batchId && (row.batchCount ?? 0) > 1) {
      const entry = batches.get(row.batchId)
      if (entry) entry.rows.push(row)
      else {
        const batch = { id: row.batchId, rows: [row], count: row.batchCount }
        batches.set(row.batchId, batch)
        items.push(batch)
      }
    } else {
      items.push({ id: row.id, rows: [row] })
    }
  }
  return items
})

function rememberScroll() {
  const node = timeline.value
  if (!node || !hasHistory.value) return
  const gap = node.scrollHeight - node.clientHeight - node.scrollTop
  draft.value.scroll = node.scrollTop
  draft.value.follow = draft.value.offset === 0 && gap <= 3
  jumpVisible.value = !draft.value.follow
}

function restoreScroll(follow = draft.value.follow) {
  const node = timeline.value
  if (!node || !hasHistory.value) return
  node.scrollTop = follow ? node.scrollHeight : draft.value.scroll
  rememberScroll()
}

let sequence = 0
async function loadPage() {
  const id = peerId.value
  const targetDraft = draft.value
  const request = ++sequence
  loading.value = true
  loadError.value = ''
  try {
    const page = await desktop.conversationRecords(id, targetDraft.query.trim(), targetDraft.offset)
    if (request !== sequence) return
    feed.value = page.records
    earlier.value = page.more
    hasHistory.value = true
    await nextTick()
    if (request === sequence) restoreScroll()
  } catch (error) {
    if (request === sequence) loadError.value = String(error)
  } finally {
    if (request === sequence) loading.value = false
  }
}

watch(peerId, () => {
  sequence++
  feed.value = []
  hasHistory.value = false
  earlier.value = false
}, { flush: 'sync' })
watch([peerId, () => draft.value.query, () => draft.value.offset, terminal], (_, previous, cleanup) => {
  const delay = previous?.[0] === peerId.value && previous?.[1] !== draft.value.query ? 155 : 0
  const timer = setTimeout(loadPage, delay)
  cleanup(() => {
    clearTimeout(timer)
    sequence++
  })
}, { immediate: true })
watch([peerId, lastIncoming, visibleOfferIds], ([id, incoming, offers], [priorId, priorIncoming, priorOffers]) => {
  if (id !== priorId) return
  if ((incoming && incoming !== priorIncoming) || (offers && offers !== priorOffers)) {
    draft.value.follow = true
    draft.value.offset = 0
    void nextTick(() => restoreScroll(true))
  }
})
watch(newestLive, (value, previous) => {
  if (value && value !== previous && draft.value.follow && hasHistory.value) void nextTick(() => restoreScroll(true))
})

function changePage(offset: number) {
  draft.value.offset = offset
  draft.value.scroll = 0
  draft.value.follow = offset === 0
}
function jump() {
  if (draft.value.offset) changePage(0)
  else restoreScroll(true)
  timeline.value?.focus({ preventScroll: true })
}

async function operate(id: string, task: () => Promise<unknown>) {
  if (operations.has(id)) return
  operations.add(id)
  errors.delete(id)
  try {
    await task()
    emit('changed')
  } catch (error) {
    errors.set(id, String(error))
  } finally {
    operations.delete(id)
  }
}

function sendText() {
  const id = peerId.value
  const current = draft.value
  const text = current.text
  if (!canText.value || !text.trim()) return
  void operate(id, async () => {
    await desktop.sendText(id, text)
    if (current.text === text) current.text = ''
  })
}

function sendOnEnter(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && props.enterToSend !== false && canText.value) {
    event.preventDefault()
    sendText()
  }
}

function pasteFiles(event: ClipboardEvent) {
  if (!event.isTrusted || !props.enabled || !canSend.value || sending.value || !event.clipboardData) return
  const file = event.clipboardData.files[0]
  if (!file && event.clipboardData.types.includes('text/plain')) return
  if (file) event.preventDefault()
  const id = peerId.value
  void operate(id, async () => {
    const paths = await desktop.clipboardFileSelection()
    if (paths.length) {
      await desktop.sendFiles(id, paths)
    } else if (file) {
      if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type) || file.size > 32 * 1024 * 1024) {
        throw new Error(say('請選擇 32 MiB 以內的圖片', '请选择 32 MiB 以内的图片', 'Choose an image up to 32 MiB'))
      }
      await desktop.sendPastedImage(id, file)
    }
  })
}

function chooseFiles(folder = false) {
  if (!canSend.value) return
  const id = peerId.value
  void operate(id, async () => {
    const paths = await (folder ? desktop.pickFolder() : desktop.pickFiles())
    if (paths.length) await desktop.sendFiles(id, paths)
  })
}

function sendDraftFiles() {
  const id = peerId.value
  const current = draft.value
  const paths = [...current.paths]
  if (!canSend.value || !paths.length) return
  void operate(id, async () => {
    await desktop.sendFiles(id, paths)
    current.paths = current.paths.filter(path => !paths.includes(path))
  })
}

let detach: (() => void) | undefined
let disposed = false
onMounted(async () => {
  try {
    const release = await desktop.onFilesDropped(paths => {
      if (!props.enabled || !canSend.value) return
      draft.value.paths = [...new Set([...draft.value.paths, ...paths])]
    })
    if (disposed) release()
    else detach = release
  } catch (error) {
    emit('windowError', error)
  }
})
onUnmounted(() => {
  disposed = true
  sequence++
  detach?.()
})
</script>

<template>
  <section class="ll-conversation" @paste="pasteFiles">
    <header class="chat-header ll-chat-header">
      <span class="ll-device-icon"><ShellIcon name="MonitorSmartphone" /></span>
      <div class="ll-peer-heading">
        <h2>{{ peerName }}</h2>
        <p><span class="ll-presence" :class="{ online }"></span>
          {{ online ? say('附近的裝置', '附近的设备', 'Nearby device') : say('裝置離線', '设备离线', 'Device offline') }}
          <span class="ll-protocol"> · {{ peer.localLinkClient ? 'LocalLink' : say('相容 LocalSend', '兼容 LocalSend', 'LocalSend compatible') }}</span>
        </p>
      </div>
      <button type="button" id="ll-open-receive-folder" class="ll-header-folder" @click="operate(peerId, desktop.openReceivedFolder)">
        <ShellIcon name="FolderOpen" /><span>{{ say('開啟資料夾', '打开文件夹', 'Open folder') }}</span>
      </button>
      <button type="button" id="btn-device-details" class="ll-icon-button" :title="say('裝置詳情', '设备详情', 'Device details')"
        :aria-label="say('裝置詳情', '设备详情', 'Device details')" @click="emit('details', peer)"><ShellIcon name="Info" /></button>
    </header>
    <div class="ll-conversation-tools">
      <input id="ll-search-files" type="search" maxlength="256" v-model="draft.query"
        :placeholder="say('搜尋此裝置的檔案', '搜索此设备的文件', 'Search files on this device')"
        :aria-label="say('搜尋檔案', '搜索文件', 'Search files')" @input="changePage(0)">
    </div>
    <div class="ll-timeline" role="region" :aria-label="say('檔案會話', '文件会话', 'File conversation')" tabindex="0"
      :data-peer-id="peerId" ref="timeline" @scroll="rememberScroll">
      <p v-if="loadError" role="alert" class="ll-error">{{ loadError }}</p>
      <button v-if="draft.offset" type="button" class="ll-load-more" @click="changePage(Math.max(0, draft.offset - 100))">
        {{ say('較新記錄', '较新记录', 'Newer records') }}</button>
      <button v-if="earlier" type="button" class="ll-load-more" @click="changePage(draft.offset + 100)">
        {{ say('載入更早記錄', '加载更早记录', 'Load earlier records') }}</button>
      <template v-for="entry in entries" :key="entry.id">
        <div v-if="entry.date" class="ll-date"><span>{{ entry.date }}</span></div>
        <details v-else-if="entry.count" class="ll-transfer ll-batch-details">
          <summary>{{ say('檔案明細', '文件明细', 'File details') }} · {{ entry.count }}</summary>
          <TransferBubble v-for="record in entry.rows" :key="record.id" :record="record" :locale="locale" :peer-name="peerName"
            :can-send="canSend" :pending="operations.has(record.id)" :inbox-grants="inboxGrants"
            @open="reveal => operate(record.id, () => desktop.openTransferFile(record.id, reveal))"
            @copy="text => operate(record.id, () => desktop.copyText(text))"
            @retry="operate(record.id, () => desktop.retry(record.id))" @cancel="operate(record.id, () => desktop.cancel(record.id))" />
        </details>
        <TransferBubble v-else :record="entry.rows[0]" :locale="locale" :peer-name="peerName" :can-send="canSend"
          :pending="operations.has(entry.id)" :inbox-grants="inboxGrants"
          @open="reveal => operate(entry.id, () => desktop.openTransferFile(entry.id, reveal))"
          @copy="text => operate(entry.id, () => desktop.copyText(text))"
          @retry="operate(entry.id, () => desktop.retry(entry.id))" @cancel="operate(entry.id, () => desktop.cancel(entry.id))" />
      </template>
      <ReceiptCard v-for="offer in visibleOffers" :key="offer.id" :offer="offer" :locale="locale"
        @resolved="resolvedOffers.add(offer.id); emit('changed')" />
      <div v-if="!loading && !records.length && !visibleOffers.length && !loadError" class="ll-conversation-empty">
        <p v-if="draft.query">{{ say('沒有符合的檔案', '没有匹配的文件', 'No matching files') }}</p>
        <template v-else>
          <span class="ll-empty-icon"><ShellIcon name="Files" /></span>
          <h3>{{ say('與此裝置分享檔案', '与此设备分享文件', 'Share files with this device') }}</h3>
          <p>{{ say('傳送和接收的檔案會依時間顯示在這裡', '发送和接收的文件会按时间显示在这里', 'Sent and received files appear here in order') }}</p>
        </template>
      </div>
    </div>
    <footer class="ll-composer">
      <button v-if="jumpVisible || draft.offset" type="button" class="ll-jump-latest"
        :title="say('回到最新位置', '回到最新位置', 'Jump to latest')"
        :aria-label="say('回到最新位置', '回到最新位置', 'Jump to latest')" @click="jump"><ShellIcon name="ArrowDown" /></button>
      <p id="localsend-feedback" role="status">{{ feedback }}</p>
      <div v-if="draft.paths.length" class="ll-file-main">
        <span class="ll-file-icon"><ShellIcon name="Files" /></span>
        <div class="ll-file-copy"><strong>{{ draft.paths.length }} · {{ say('準備傳送', '准备发送', 'Ready to send') }}</strong>
          <span v-for="path in draft.paths.slice(0, 5)" :key="path">{{ path.split(/[\\/]/).pop() }}</span></div>
        <button type="button" class="ll-icon-button" :aria-label="say('清除選取', '清除选择', 'Clear selection')" @click="draft.paths = []"><ShellIcon name="X" /></button>
        <button type="button" class="ll-send" :disabled="sending || !canSend" @click="sendDraftFiles">{{ say('傳送', '发送', 'Send') }}</button>
      </div>
      <div class="ll-compose-wrapper">
        <button type="button" class="ll-icon-button" id="ll-trust-shield" :aria-label="say('裝置信任', '设备信任', 'Device trust')"
          @click="emit('details', peer)"><ShellIcon name="ShieldCheck" /></button>
        <button type="button" class="ll-icon-button" id="localsend-send" :aria-label="say('選擇檔案', '选择文件', 'Choose files')"
          :disabled="sending || !canSend" @click="chooseFiles()"><ShellIcon name="File" /></button>
        <button type="button" class="ll-icon-button" id="ll-send-folder" :aria-label="say('傳送資料夾', '发送文件夹', 'Send folder')"
          :disabled="sending || !canSend" @click="chooseFiles(true)"><ShellIcon name="FolderPlus" /></button>
        <button type="button" class="ll-icon-button" id="ll-search-local" :aria-label="say('搜尋本機檔案', '搜索本机文件', 'Search local files')"
          :disabled="sending || !canSend" @click="emit('search', peerId)"><ShellIcon name="Search" /></button>
        <textarea id="ll-message-input" rows="1" maxlength="65000" v-model="draft.text"
          :placeholder="canSend ? say('輸入文字、連結，或拖入檔案', '输入文字、链接，或拖入文件', 'Write text, a link, or drop files')
            : say('裝置離線，仍可查看記錄', '设备离线，仍可查看记录', 'Offline — saved history is available')"
          :aria-label="say('文字或連結', '文字或链接', 'Text or link')" @keydown="sendOnEnter"></textarea>
        <button type="button" class="ll-send" id="ll-send-text" :disabled="sending || !canText || !draft.text.trim()" @click="sendText">
          <ShellIcon name="Send" />{{ say('傳送', '发送', 'Send') }}</button>
      </div>
    </footer>
  </section>
</template>

<style scoped>
.ll-conversation { height:100%; }
.ll-batch-details { padding:10px 14px; border:1px solid var(--border-subtle); border-radius:12px; }
.ll-batch-details summary { cursor:pointer; color:var(--text-secondary); }
</style>
