<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { desktop, type BrowserShare, type SharedBrowserFile, type TransferOffer } from '../desktop'
import type { Locale } from './bridge'
import { words } from './labels'
import ReceiptCard from './ReceiptCard.vue'
import ShellIcon from './ShellIcon.vue'
import { size } from './transfer-ui'

const props = defineProps<{ room?: BrowserShare; locale: Locale; offers: TransferOffer[] }>()
const emit = defineEmits<{ configure: []; add: []; changed: [] }>()
const draft = ref('')
const error = ref('')
const busy = ref(false)
const feed = ref<HTMLElement>()
const say = (tw: string, cn: string, en: string) => words(props.locale, tw, cn, en)
const title = computed(() => say('掃碼共享群', '扫码共享群', 'Browser sharing group'))
const member = (number?: number) => {
  if (!number) return say('本機', '本机', 'This computer')
  const platform = props.room?.members?.find(entry => entry.number === number)?.platform
  return `${platform === 'Browser' ? say('瀏覽器', '浏览器', 'Browser') : platform ?? say('手機', '手机', 'Phone')} #${number}`
}
const roster = computed(() => [member(), ...(props.room?.members ?? []).map(entry => member(entry.number))].join(' · '))
type Message = NonNullable<BrowserShare['messages']>[number]
type Item = { kind: 'message'; data: Message } | { kind: 'file'; data: SharedBrowserFile }
const entries = computed(() => {
  const room = props.room
  if (!room) return []
  const all: Item[] = [
    ...room.messages.map(data => ({ kind: 'message' as const, data })),
    ...(room.sharedFiles ?? []).map(data => ({ kind: 'file' as const, data })),
    ...(room.files ?? []).map(data => ({ kind: 'file' as const, data })),
  ]
  return all.sort((a, b) => (a.data.time ?? 0) - (b.data.time ?? 0))
})
const attachmentStatus = (file: SharedBrowserFile) => file.saveFailed
  ? say('已上傳 · 電腦儲存失敗', '已上传 · 电脑保存失败', 'Uploaded · Could not save on computer')
  : file.saved ? say('已儲存至電腦', '已保存到电脑', 'Saved on computer')
    : file.sender && file.host === false ? say('本機已拒絕', '本机已拒绝', 'Declined on this computer')
      : file.sender ? file.ready ? say('已上傳', '已上传', 'Uploaded') : say('等待上傳', '等待上传', 'Waiting for upload') : ''

watch(() => props.room?.roomId, () => { draft.value = ''; error.value = '' })
watch(() => entries.value.at(-1)?.data.id, async () => {
  const host = feed.value
  const follow = !host || host.scrollHeight - host.clientHeight - host.scrollTop < 32
  await nextTick()
  if (follow && feed.value) feed.value.scrollTop = feed.value.scrollHeight
})

async function send() {
  const room = props.room
  const text = draft.value
  if (busy.value || !room || !text.trim()) return
  busy.value = true
  error.value = ''
  try {
    if (!await desktop.shareMessage(room.roomId, text)) throw new Error(say('傳送失敗', '发送失败', 'Send failed'))
    if (draft.value === text && props.room?.roomId === room.roomId) draft.value = ''
    emit('changed')
  } catch (problem) { error.value = String(problem) }
  finally { busy.value = false }
}
async function retry(id: string) {
  const room = props.room
  if (!room || busy.value) return
  busy.value = true
  error.value = ''
  try {
    if (!await desktop.shareRetrySave(room.roomId, id)) {
      throw new Error(say('請檢查接收目錄與剩餘空間', '请检查接收目录与剩余空间', 'Check the receive folder and available space'))
    }
    emit('changed')
  } catch (problem) { error.value = String(problem) }
  finally { busy.value = false }
}

async function copy(text: string) {
  try { await navigator.clipboard.writeText(text) }
  catch (problem) { error.value = String(problem) }
}
</script>

<template>
  <section v-if="room" class="ll-group-chat">
    <h2>{{ title }}</h2>
    <small class="ll-group-roster">{{ roster }}</small>
    <div ref="feed" class="ll-group-feed" :data-peer-id="`web-room:${room.roomId}`">
      <article v-for="entry in entries" :key="entry.data.id">
        <small>{{ member(entry.data.sender) }}</small>
        <template v-if="entry.kind === 'message'">
          <p dir="auto" class="selectable">{{ entry.data.text }}</p>
          <button type="button" @click="copy(entry.data.text)">{{ say('複製', '复制', 'Copy') }}</button>
        </template>
        <template v-else>
          <p dir="auto">{{ entry.data.name }}</p><small>{{ [size(entry.data.size, locale), attachmentStatus(entry.data)].filter(Boolean).join(' · ') }}</small>
          <button v-if="entry.data.saveFailed" type="button" :disabled="busy" @click="retry(entry.data.id)">
            {{ say('重新儲存', '重新保存', 'Retry save') }}
          </button>
        </template>
      </article>
      <ReceiptCard v-for="offer in offers" :key="offer.id" :offer="offer" :locale="locale" @resolved="emit('changed')" />
    </div>
    <footer class="ll-composer">
      <p class="ll-group-feedback" role="status">{{ error }}</p>
      <form class="ll-compose-wrapper" @submit.prevent="send">
        <button class="ll-icon-button" type="button" :aria-label="say('選擇檔案', '选择文件', 'Choose files')" @click="emit('add')"><ShellIcon name="File" /></button>
        <textarea v-model="draft" class="ll-group-input" rows="1" maxlength="8192"
          :aria-label="say('輸入群組訊息，或拖入檔案', '输入群消息，或拖入文件', 'Message the group or drop files')"
          :placeholder="say('輸入群組訊息，或拖入檔案', '输入群消息，或拖入文件', 'Message the group or drop files')"
          @keydown.enter="(event: KeyboardEvent) => { if (!event.shiftKey && !event.isComposing) { event.preventDefault(); send() } }"></textarea>
        <button class="ll-send" type="submit" :disabled="busy || !draft.trim()"><ShellIcon name="Send" />{{ say('傳送', '发送', 'Send') }}</button>
      </form>
    </footer>
  </section>
  <section v-else class="ll-room-ended">
    <span class="ll-empty-icon"><ShellIcon name="QrCode" /></span>
    <h2>{{ say('共享已結束', '共享已结束', 'Sharing ended') }}</h2>
    <p>{{ say('已接收的檔案仍保存在電腦上。', '已接收的文件仍保存在电脑上。', 'Received files are saved on this computer.') }}</p>
    <button class="ll-primary-button" type="button" @click="emit('configure')">{{ say('重新共享', '重新共享', 'Share again') }}</button>
  </section>
</template>
