<script setup lang="ts">
import { computed, onUnmounted, ref, watchPostEffect } from 'vue'
import type { Locale } from './bridge'
import { desktop, type TransferRecord } from '../desktop'
import ShellIcon from './ShellIcon.vue'
import { words } from './labels'
import { activeTransfer, size, transferStatus } from './transfer-ui'

const props = defineProps<{ record: TransferRecord; locale: Locale; peerName: string; canSend: boolean; pending?: boolean; inboxGrants?: boolean }>()
const emit = defineEmits<{ cancel: []; retry: []; open: [reveal: boolean]; copy: [text: string] }>()
const live = computed(() => activeTransfer.has(props.record.status))
const done = computed(() => ['delivered', 'received'].includes(props.record.status))
const retry = computed(() => props.record.direction === 'outgoing' && !props.record.legacy
  && ['failed', 'cancelled'].includes(props.record.status))
const image = computed(() => done.value && Boolean(props.record.path) && !props.record.fileRemoved
  && /\.(png|jpe?g|webp|gif)$/i.test(props.record.name))
const bubble = ref<HTMLElement>()
const thumbnail = ref('')
const grantMenu = ref<HTMLElement>()
const grant = ref<boolean>()
const grantError = ref('')
const grantBusy = ref(false)
const mayGrant = computed(() => props.inboxGrants && props.record.direction === 'incoming' && props.record.status === 'received')
const notice = ref('')
const copyFailed = ref(false)
const copying = ref(false)
let expires: ReturnType<typeof setTimeout>
let disposed = false

watchPostEffect(cleanup => {
  const node = bubble.value
  const path = props.record.path
  const id = props.record.id
  const available = image.value
  thumbnail.value = ''
  if (!node || !path || !available) return
  let current = true
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry?.isIntersecting || !current) return
    observer.disconnect()
    void desktop.previewTransferFile(id).then(url => {
      if (current && url?.startsWith('data:image/png;base64,')) thumbnail.value = url
    }).catch(() => {})
  }, { root: node.closest('.ll-timeline') })
  observer.observe(node)
  cleanup(() => { current = false; observer.disconnect() })
})

async function openGrant(event: MouseEvent) {
  const menu = grantMenu.value
  if (!mayGrant.value || !menu) return
  event.preventDefault()
  if (grantBusy.value) return
  const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect()
  menu.style.left = `clamp(0px, ${event.clientX || bounds.left}px, 100vw - 250px)`
  menu.style.top = `clamp(0px, ${event.clientY || bounds.top}px, 100vh - 104px)`
  grant.value = undefined
  grantError.value = ''
  grantBusy.value = true
  if (!menu.matches(':popover-open')) menu.showPopover()
  try { grant.value = await desktop.inboxGrant('item', props.record.id) }
  catch (error) { grantError.value = String(error) }
  finally { grantBusy.value = false }
}

async function updateGrant() {
  if (grant.value === undefined || grantBusy.value) return
  grantBusy.value = true
  grantError.value = ''
  try {
    grant.value = await desktop.inboxGrant('item', props.record.id, !grant.value)
    grantMenu.value?.hidePopover()
  } catch (error) { grantError.value = String(error) }
  finally { grantBusy.value = false }
}

async function copyImage() {
  copying.value = true
  notice.value = ''
  clearTimeout(expires)
  try {
    if (!await desktop.copyTransferImage(props.record.id) || disposed) return
    copyFailed.value = false
    notice.value = say('已複製', '已复制', 'Copied')
  } catch (error) {
    if (disposed) return
    copyFailed.value = true
    notice.value = String(error)
  } finally {
    if (!disposed) {
      copying.value = false
      expires = setTimeout(() => { notice.value = '' }, copyFailed.value ? 5000 : 3000)
    }
  }
}
onUnmounted(() => { disposed = true; clearTimeout(expires) })

const time = computed(() => props.record.startedAt ? new Date(props.record.startedAt) : undefined)
const say = (tw: string, cn: string, en: string) => words(props.locale, tw, cn, en)
</script>

<template>
  <article class="ll-transfer" :class="record.direction === 'incoming' ? 'll-incoming' : 'll-outgoing'"
    :data-transfer-id="record.id" :data-status="record.status" :tabindex="mayGrant ? 0 : undefined" @contextmenu="openGrant">
    <div ref="bubble" class="ll-bubble" :class="{ 'll-active-transfer': live }">
      <p v-if="record.kind === 'text'" class="ll-text-content selectable" dir="auto">{{ record.text }}</p>
      <img v-if="thumbnail" class="ll-image-preview" :src="thumbnail" :alt="record.name">
      <div v-if="record.kind !== 'text'" class="ll-file-main">
        <span class="ll-file-icon"><ShellIcon name="File" /></span>
        <div class="ll-file-copy"><strong class="selectable" dir="auto">{{ record.name }}</strong><span>{{ size(record.size, locale) }}</span></div>
      </div>
      <button v-if="live" type="button" class="ll-icon-button ll-transfer-cancel"
        :aria-label="say('取消傳輸', '取消传输', 'Cancel transfer')" :title="say('取消傳輸', '取消传输', 'Cancel transfer')"
        :disabled="pending" @click="emit('cancel')"><ShellIcon name="X" /></button>
      <div class="ll-file-state" :class="{ 'll-error': record.status === 'failed' }">
        <ShellIcon :name="record.status === 'failed' ? 'CircleAlert' : done ? 'CheckCheck' : 'Clock3'" />
        <span>{{ transferStatus(record.status, locale) }}</span>
      </div>
      <div v-if="live && record.size" class="ll-progress">
        <progress :max="record.size" :value="Math.min(record.bytes ?? 0, record.size)" :aria-label="transferStatus(record.status, locale)" />
        <small>{{ size(record.bytes, locale) }} / {{ size(record.size, locale) }}<template v-if="record.rate"> · {{ size(record.rate, locale) }}/s</template>

<style scoped>
.ll-inbox-grant { margin:0; position:fixed; min-width:180px; max-width:250px; padding:8px; border:1px solid var(--border-subtle); border-radius:8px; background:var(--bg-surface); color:var(--text-primary); box-shadow:var(--shadow-xl); }
.ll-inbox-grant button { width:100%; padding:7px 10px; text-align:start; }
.ll-inbox-grant button:hover { background:var(--bg-hover); }
</style></small>
      </div>
      <div v-if="retry || (done && (record.path || record.kind === 'text'))" class="ll-file-actions">
        <button v-if="retry" type="button" :disabled="!canSend || pending" @click="emit('retry')">
          <ShellIcon name="RotateCcw" />{{ say('重試', '重试', 'Retry') }}</button>
        <button v-if="done && record.path" type="button" @click="emit('open', false)">
          <ShellIcon name="File" />{{ say('開啟', '打开', 'Open') }}</button>
        <button v-if="done && record.path" type="button" @click="emit('open', true)">
          <ShellIcon name="FolderOpen" />{{ say('顯示於資料夾', '在文件夹中显示', 'Show in folder') }}</button>
        <button v-if="image" type="button" :data-copy-image="record.id" :disabled="copying"
          :aria-label="say('複製圖片', '复制图片', 'Copy image')" :title="say('複製圖片', '复制图片', 'Copy image')"
          @click="copyImage"><ShellIcon name="Copy" /></button>
        <button v-if="done && record.kind === 'text' && record.text" type="button" @click="emit('copy', record.text)">
          <ShellIcon name="Copy" />{{ say('複製', '复制', 'Copy') }}</button>
      </div>
      <span v-if="notice" class="ll-copy-notice ll-copy-inside" :class="{ 'll-error': copyFailed }" role="status">{{ notice }}</span>
      <p v-if="record.error" class="ll-error-detail selectable" dir="auto">{{ record.error }}</p>
    </div>
    <div v-if="mayGrant" ref="grantMenu" popover class="ll-inbox-grant">
      <button v-if="grant !== undefined" type="button" :disabled="grantBusy" @click="updateGrant">
        {{ grant ? say('撤銷此項 MCP 授權', '撤销此项 MCP 授权', 'Revoke this item’s MCP grant') : say('允許 MCP 讀取此收件', '允许 MCP 读取此收件', 'Allow MCP to read this item') }}
      </button>
      <p v-if="grantError" role="alert">{{ grantError }}</p>
      <p v-else-if="grantBusy" role="status">{{ say('載入中', '加载中', 'Loading') }}</p>
    </div>
    <div class="ll-message-meta">
      {{ record.direction === 'incoming' ? peerName : say('本裝置', '本设备', 'This device') }}
      <time v-if="time" :datetime="time.toISOString()"> · {{ time.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) }}</time>
    </div>
  </article>
</template>

<style scoped>
.ll-inbox-grant { margin:0; position:fixed; min-width:180px; max-width:250px; padding:8px; border:1px solid var(--border-subtle); border-radius:8px; background:var(--bg-surface); color:var(--text-primary); box-shadow:var(--shadow-xl); }
.ll-inbox-grant button { width:100%; padding:7px 10px; text-align:start; }
.ll-inbox-grant button:hover { background:var(--bg-hover); }
</style>
