<script setup lang="ts">
import { computed } from 'vue'
import type { Locale } from './bridge'
import type { TransferRecord } from '../desktop'
import ShellIcon from './ShellIcon.vue'
import { words } from './labels'
import { activeTransfer, size, transferStatus } from './transfer-ui'

const props = defineProps<{ record: TransferRecord; locale: Locale; peerName: string; canSend: boolean; pending?: boolean }>()
const emit = defineEmits<{ cancel: []; retry: []; open: [reveal: boolean]; copy: [text: string] }>()
const live = computed(() => activeTransfer.has(props.record.status))
const done = computed(() => ['delivered', 'received'].includes(props.record.status))
const retry = computed(() => props.record.direction === 'outgoing' && !props.record.legacy
  && ['failed', 'cancelled'].includes(props.record.status))
const time = computed(() => props.record.startedAt ? new Date(props.record.startedAt) : undefined)
const say = (tw: string, cn: string, en: string) => words(props.locale, tw, cn, en)
</script>

<template>
  <article class="ll-transfer" :class="record.direction === 'incoming' ? 'll-incoming' : 'll-outgoing'"
    :data-transfer-id="record.id" :data-status="record.status">
    <div class="ll-bubble" :class="{ 'll-active-transfer': live }">
      <p v-if="record.kind === 'text'" class="ll-text-content selectable" dir="auto">{{ record.text }}</p>
      <div v-else class="ll-file-main">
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
        <small>{{ size(record.bytes, locale) }} / {{ size(record.size, locale) }}<template v-if="record.rate"> · {{ size(record.rate, locale) }}/s</template></small>
      </div>
      <div v-if="retry || (done && (record.path || record.kind === 'text'))" class="ll-file-actions">
        <button v-if="retry" type="button" :disabled="!canSend || pending" @click="emit('retry')">
          <ShellIcon name="RotateCcw" />{{ say('重試', '重试', 'Retry') }}</button>
        <button v-if="done && record.path" type="button" @click="emit('open', false)">
          <ShellIcon name="File" />{{ say('開啟', '打开', 'Open') }}</button>
        <button v-if="done && record.path" type="button" @click="emit('open', true)">
          <ShellIcon name="FolderOpen" />{{ say('顯示於資料夾', '在文件夹中显示', 'Show in folder') }}</button>
        <button v-if="done && record.kind === 'text' && record.text" type="button" @click="emit('copy', record.text)">
          <ShellIcon name="Copy" />{{ say('複製', '复制', 'Copy') }}</button>
      </div>
      <p v-if="record.error" class="ll-error-detail selectable" dir="auto">{{ record.error }}</p>
    </div>
    <div class="ll-message-meta">
      {{ record.direction === 'incoming' ? peerName : say('本裝置', '本设备', 'This device') }}
      <time v-if="time" :datetime="time.toISOString()"> · {{ time.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) }}</time>
    </div>
  </article>
</template>
