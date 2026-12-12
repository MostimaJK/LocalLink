<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { desktop, type DeviceEntry, type TransferFilters, type TransferPage, type TransferRecord } from '../desktop'
import type { Locale } from './bridge'
import { words } from './labels'
import { activeTransfer, size, transferStatus } from './transfer-ui'

type Mode = 'tasks' | 'received' | 'history'
type Filter = 'active' | 'failed' | 'completed' | '' | 'image' | 'text' | 'archive'
type Options = { query: string; filter: Filter; offset: number; scroll: number }
const props = defineProps<{
  mode: Mode; locale: Locale; devices: DeviceEntry[]; recent: TransferRecord[]; historyPeer?: string;
}>()
const emit = defineEmits<{ device: [id: string]; history: [peerId: string]; changed: [] }>()
const PAGE_SIZE = 100
const states = reactive<Record<Mode, Options>>({
  tasks: { query: '', filter: 'active', offset: 0, scroll: 0 },
  received: { query: '', filter: '', offset: 0, scroll: 0 },
  history: { query: '', filter: '', offset: 0, scroll: 0 },
})
const options = computed(() => states[props.mode])
const page = ref<TransferPage>({ records: [], more: false })
const scrollHost = ref<HTMLElement>()
const feedback = ref('')
const feedbackError = ref(false)
const busy = ref(false)
const loading = ref(false)
const multi = ref(false)
const checked = ref<string[]>([])
const preview = reactive(new Map<string, string>())
const pendingPreview = reactive(new Set<string>())
const previewShown = reactive(new Set<string>())
const historyDirection = ref<'' | 'incoming' | 'outgoing'>('')
const historyStatus = ref('')
const historyDevice = ref('')
const from = ref('')
const to = ref('')

const say = (tw: string, cn: string, en: string) => words(props.locale, tw, cn, en)
const heading = computed(() => props.mode === 'tasks' ? say('傳輸任務', '传输任务', 'Transfers')
  : props.mode === 'received' ? say('已接收檔案', '已接收文件', 'Received files') : say('傳輸記錄', '传输记录', 'Transfer history'))
const browserLabel = computed(() => say('手機瀏覽器', '手机浏览器', 'Phone browser'))
const statuses = ['received', 'delivered', 'failed', 'cancelled']
const choices = computed(() => props.mode === 'tasks' ? [
  ['active', say('進行中', '进行中', 'In progress')],
  ['failed', say('失敗與取消', '失败与取消', 'Failed and cancelled')],
  ['completed', say('已完成', '已完成', 'Completed')],
] : [
  ['', say('全部類型', '全部类型', 'All types')], ['image', say('圖片', '图片', 'Images')],
  ['text', say('文字檔', '文本文件', 'Text files')], ['archive', say('壓縮檔', '压缩文件', 'Archives')],
])

function makeFilters(): TransferFilters {
  const { query, filter, offset } = options.value
  const result: TransferFilters = { query: query.trim(), offset }
  if (props.mode === 'tasks') {
    result.statuses = filter === 'active' ? [...activeTransfer] : filter === 'failed' ? ['failed', 'cancelled'] : ['received', 'delivered']
  } else {
    if (filter === 'image' || filter === 'text' || filter === 'archive') result.kind = filter
    if (props.mode === 'received') {
      result.direction = 'incoming'
      result.statuses = ['received']
      result.filesOnly = true
    } else {
      if (historyDirection.value) result.direction = historyDirection.value
      if (historyStatus.value) result.statuses = [historyStatus.value]
      if (historyDevice.value) result.peerId = historyDevice.value
      if (from.value) result.from = new Date(`${from.value}T00:00:00`).getTime()
      if (to.value) result.to = new Date(`${to.value}T23:59:59.999`).getTime() + 1
    }
  }
  return result
}

const sourceRevision = computed(() => props.recent.map(record => `${record.id}:${record.status}:${record.fileRemoved === true}`).join(','))
const progressById = computed(() => new Map(props.recent.filter(row => activeTransfer.has(row.status)).map(row => [row.id, row])))
const visible = computed(() => page.value.records.map(row => {
  const active = progressById.value.get(row.id)
  return active && activeTransfer.has(row.status) ? active : row
}))
const peers = computed(() => new Map(props.devices.map(device => [device.userId, device.metadata?.alias || device.username])))
function nameOf(peerId?: string) {
  if (peerId === 'web:browser') return browserLabel.value
  return peerId ? peers.value.get(peerId) || peerId : ''
}
function displayTime(timestamp?: number) {
  return timestamp ? new Date(timestamp).toLocaleString(props.locale) : ''
}

let serial = 0
async function load() {
  const request = ++serial
  const state = options.value
  loading.value = true
  try {
    const updated = await desktop.transferRows(makeFilters())
    if (serial !== request) return
    if (!updated.records.length && state.offset > 0) {
      state.offset = Math.max(0, state.offset - PAGE_SIZE)
      return
    }
    page.value = updated
    const remaining = new Set(updated.records.filter(row => row.path && !row.fileRemoved).map(row => row.id))
    checked.value = checked.value.filter(id => remaining.has(id))
    await nextTick()
    if (serial === request && scrollHost.value) scrollHost.value.scrollTop = state.scroll
  } catch (error) {
    if (serial === request) showError(error)
  } finally {
    if (serial === request) loading.value = false
  }
}

watch(() => props.mode, () => {
  serial++
  page.value = { records: [], more: false }
  multi.value = false
  checked.value = []
  feedback.value = ''
}, { flush: 'sync' })
watch(() => props.historyPeer, peer => {
  historyDevice.value = peer ?? ''
  states.history.offset = 0
}, { immediate: true })
watch(
  [() => props.mode, () => options.value.query, () => options.value.filter, () => options.value.offset,
    historyDirection, historyStatus, historyDevice, from, to, sourceRevision],
  (value, previous, cleanup) => {
    const delay = previous?.[0] === value[0] && previous?.[1] !== value[1] ? 150 : 0
    const timer = setTimeout(load, delay)
    cleanup(() => {
      clearTimeout(timer)
      serial++
    })
  },
  { immediate: true },
)

function changePage(offset: number) {
  options.value.offset = offset
  options.value.scroll = 0
  checked.value = []
}
function reset() { changePage(0) }
function toggleSelection() {
  multi.value = !multi.value
  checked.value = []
}
function showError(error: unknown) {
  feedback.value = String(error)
  feedbackError.value = true
}

async function run(action: () => Promise<unknown>, refresh = true) {
  if (busy.value) return
  busy.value = true
  feedback.value = ''
  feedbackError.value = false
  try {
    await action()
    if (refresh) {
      emit('changed')
      await load()
    }
  } catch (error) {
    showError(error)
  } finally {
    busy.value = false
  }
}

async function recycle(ids: string[]) {
  if (ids.length === 0) return
  await run(async () => {
    const result = await desktop.recycleReceivedFiles(ids)
    if (result.errors.length) showError(result.errors.join('\n'))
    else if (!result.cancelled && result.count > 0) {
      feedback.value = say('已移到資源回收筒', '已移到回收站', 'Moved to the Recycle Bin')
    }
    for (const id of ids) {
      preview.delete(id)
      previewShown.delete(id)
    }
  })
}

function remove(id: string) {
  return run(async () => {
    await desktop.removeTransferRecord(id)
    preview.delete(id)
    previewShown.delete(id)
  })
}

async function togglePreview(id: string) {
  if (previewShown.delete(id) || pendingPreview.has(id)) return
  if (preview.has(id)) {
    previewShown.add(id)
    return
  }
  pendingPreview.add(id)
  try {
    const url = await desktop.previewTransferFile(id)
    if (!url.startsWith('data:image/png;base64,')) throw new Error(say('無法預覽此圖片', '无法预览此图片', 'Preview unavailable'))
    if (preview.size >= 12) {
      const oldest = preview.keys().next().value
      if (oldest) { preview.delete(oldest); previewShown.delete(oldest) }
    }
    if (visible.value.some(row => row.id === id && row.path && !row.fileRemoved)) {
      preview.set(id, url)
      previewShown.add(id)
    }
  } catch (error) {
    showError(error)
  } finally {
    pendingPreview.delete(id)
  }
}
function goToDevice(id: string) {
  if (id === 'web:browser') emit('history', id)
  else emit('device', id)
}
</script>

<template>
  <section class="ll-center" :data-mode="mode">
    <header>
      <h2>{{ heading }}</h2>
      <div class="ll-file-actions"><button id="ll-center-folder" type="button" @click="run(desktop.openReceivedFolder, false)">
        {{ say('開啟接收資料夾', '打开接收文件夹', 'Open receive folder') }}
      </button></div>
    </header>
    <div class="ll-center-toolbar">
      <input v-model="options.query" id="ll-center-search" type="search" maxlength="256"
        :aria-label="say('搜尋檔名', '搜索文件名', 'Search file names')"
        :placeholder="say('搜尋檔名', '搜索文件名', 'Search file names')" @input="reset">
      <select class="shell-select" v-model="options.filter" id="ll-center-filter" :aria-label="say('篩選', '筛选', 'Filter')" @change="reset">
        <option v-for="[value, text] in choices" :key="value" :value="value">{{ text }}</option>
      </select>
      <template v-if="mode === 'received'">
        <button id="ll-multi" type="button" :aria-pressed="multi" @click="toggleSelection">
          {{ multi ? say('取消多選', '取消多选', 'Cancel selection') : say('多選', '多选', 'Select multiple') }}
        </button>
        <button v-if="multi" id="ll-center-clean" class="ll-primary-button" type="button"
          :disabled="busy || !checked.length" @click="recycle(checked)">
          {{ say('清理選中檔案', '清理选中文件', 'Clean selected files') }}
        </button>
      </template>
    </div>
    <div v-if="mode === 'history'" class="ll-history-filters">
      <select class="shell-select" v-model="historyDirection" :aria-label="say('方向', '方向', 'Direction')" @change="reset">
        <option value="">{{ say('全部方向', '全部方向', 'All directions') }}</option>
        <option value="incoming">{{ say('接收', '接收', 'Received') }}</option>
        <option value="outgoing">{{ say('傳送', '发送', 'Sent') }}</option>
      </select>
      <select class="shell-select" v-model="historyStatus" :aria-label="say('狀態', '状态', 'Status')" @change="reset">
        <option value="">{{ say('所有狀態', '所有状态', 'All statuses') }}</option>
        <option v-for="status in statuses" :key="status" :value="status">{{ transferStatus(status, locale) }}</option>
      </select>
      <select class="shell-select" v-model="historyDevice" :aria-label="say('裝置', '设备', 'Device')" @change="reset">
        <option value="">{{ say('所有裝置', '所有设备', 'All devices') }}</option>
        <option v-for="device in devices" :key="device.userId" :value="device.userId">{{ nameOf(device.userId) }}</option>
        <option value="web:browser">{{ browserLabel }}</option>
      </select>
      <label class="ll-history-date">{{ say('開始日期', '开始日期', 'From date') }} <input v-model="from" type="date" @change="reset"></label>
      <label class="ll-history-date">{{ say('結束日期', '结束日期', 'To date') }} <input v-model="to" type="date" @change="reset"></label>
    </div>
    <p id="ll-center-feedback" role="status" :class="{ 'll-center-error': feedbackError }">{{ feedback }}</p>
    <div class="ll-center-rows" ref="scrollHost" :aria-busy="loading"
      @scroll="options.scroll = ($event.target as HTMLElement).scrollTop">
      <article v-for="row in visible" :key="row.id" class="ll-center-card" :data-record-id="row.id">
        <input v-if="mode === 'received' && multi && row.path && !row.fileRemoved" type="checkbox"
          v-model="checked" :value="row.id" :aria-label="say('選取 ', '选择 ', 'Select ') + row.name">
        <div class="ll-center-content">
          <div class="ll-center-description">
            <strong :title="row.name" dir="auto">{{ row.name }}</strong>
            <p>{{ nameOf(row.peerId) }} · {{ transferStatus(row.status, locale) }} · {{ displayTime(row.startedAt) }}</p>
            <p v-if="row.text" class="selectable" dir="auto">{{ row.text }}</p>
            <template v-if="activeTransfer.has(row.status)">
              <progress :max="Math.max(1, row.size ?? 0)" :value="Math.min(row.bytes ?? 0, row.size ?? 0)"
                :aria-label="transferStatus(row.status, locale)" />
              <p>{{ size(row.bytes, locale) }} / {{ size(row.size, locale) }}</p>
            </template>
            <p v-if="row.error" class="ll-center-error" dir="auto">{{ row.error }}</p>
            <p v-if="row.fileRemoved">{{ say('檔案已清理', '文件已清理', 'File cleaned up') }}</p>
          </div>
          <div class="ll-file-actions">
            <button v-if="row.peerId && !(mode === 'history' && row.peerId === 'web:browser')" type="button" @click="goToDevice(row.peerId)">
              {{ row.peerId === 'web:browser' ? say('查看記錄', '查看记录', 'View history') : say('查看裝置', '查看设备', 'View device') }}
            </button>
            <button v-if="activeTransfer.has(row.status)" type="button" :disabled="busy" @click="run(() => desktop.cancel(row.id))">
              {{ say('取消', '取消', 'Cancel') }}
            </button>
            <button v-if="row.direction === 'outgoing' && !row.legacy && ['failed','cancelled'].includes(row.status)"
              type="button" :disabled="busy" @click="run(() => desktop.retry(row.id))">{{ say('重試', '重试', 'Retry') }}</button>
            <template v-if="row.path && !row.fileRemoved && ['received', 'delivered'].includes(row.status)">
              <button type="button" :disabled="busy" @click="run(() => desktop.openTransferFile(row.id, false), false)">
                {{ say('開啟', '打开', 'Open') }}
              </button>
              <button type="button" :disabled="busy" @click="run(() => desktop.openTransferFile(row.id, true), false)">
                {{ say('所在資料夾', '所在文件夹', 'Show in folder') }}
              </button>
              <button v-if="/\.(png|jpe?g|webp|gif)$/i.test(row.name)"
                type="button" :aria-expanded="previewShown.has(row.id)" :disabled="pendingPreview.has(row.id)" @click="togglePreview(row.id)">
                {{ say('預覽', '预览', 'Preview') }}
              </button>
            </template>
            <template v-if="mode === 'history' && statuses.includes(row.status)">
              <button type="button" :disabled="busy" @click="remove(row.id)">{{ say('移除記錄', '移除记录', 'Remove record') }}</button>
              <button v-if="row.path && !row.fileRemoved && row.direction === 'incoming' && row.status === 'received'"
                type="button" :disabled="busy" @click="recycle([row.id])">{{ say('清理檔案', '清理文件', 'Clean up file') }}</button>
            </template>
          </div>
          <img v-if="previewShown.has(row.id)" class="ll-center-preview" :src="preview.get(row.id)" :alt="row.name">
        </div>
      </article>
      <div v-if="!loading && visible.length === 0" class="ll-center-empty">{{ say('沒有符合的項目', '没有匹配的项目', 'No matching items') }}</div>
    </div>
    <footer class="ll-file-actions">
      <button id="ll-center-prev" type="button" :disabled="loading || options.offset === 0" @click="changePage(options.offset - PAGE_SIZE)">
        {{ say('上一頁', '上一页', 'Previous') }}
      </button>
      <button id="ll-center-next" type="button" :disabled="loading || !page.more" @click="changePage(options.offset + PAGE_SIZE)">
        {{ say('下一頁', '下一页', 'Next') }}
      </button>
    </footer>
  </section>
</template>

<style scoped>
#ll-center-feedback { white-space: pre-wrap; }
</style>
