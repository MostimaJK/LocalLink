<script setup lang="ts">
import { computed, ref } from 'vue'
import { desktop, type TransferOffer } from '../desktop'
import type { Locale } from './bridge'
import { words } from './labels'
import ShellIcon from './ShellIcon.vue'
import { size } from './transfer-ui'

const props = defineProps<{ offer: TransferOffer; locale: Locale }>()
const emit = defineEmits<{ resolved: [] }>()
const busy = ref(false)
const error = ref('')
const remember = ref(false)
const count = ref(50)
const insufficient = computed(() => (props.offer.total ?? 0) > (props.offer.freeBytes ?? Infinity))
const say = (tw: string, cn: string, en: string) => words(props.locale, tw, cn, en)
const previews = computed(() => props.offer.files.filter(file => file.preview?.startsWith('data:image/png;base64,')))

async function choose(accept: boolean) {
  if (busy.value || (accept && insufficient.value)) return
  busy.value = true
  error.value = ''
  try {
    await desktop.decide(props.offer.id, accept, accept && remember.value)
    emit('resolved')
  } catch (problem) {
    error.value = String(problem)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <article class="ll-receipt-card" :class="{ 'll-large-receipt': offer.largeThreshold }" :data-offer-id="offer.id">
    <strong dir="auto">
      <ShellIcon v-if="offer.largeThreshold" name="TriangleAlert" />
      {{ offer.kind === 'pair' ? say('配對請求', '配对请求', 'Pairing request')
        : offer.largeThreshold ? say('大檔案接收確認', '大文件接收确认', 'Large transfer request')
          : say('接收請求', '接收请求', 'Incoming request') }} · {{ offer.alias }}
    </strong>
    <small v-if="offer.fingerprint" class="selectable">SHA-256 · {{ offer.fingerprint }}</small>
    <small v-if="offer.largeThreshold">{{ say('本次傳輸超過', '本次传输超过', 'This transfer exceeds') }}
      {{ offer.largeThreshold }} GB{{ say('，確認後才會開始接收。', '，确认后才会开始接收。', '. Confirm to start receiving.') }}</small>
    <small v-if="offer.freeBytes !== undefined">{{ insufficient ? say('空間不足 · ', '空间不足 · ', 'Insufficient space · ') : '' }}
      {{ say('本次傳輸', '本次传输', 'Transfer') }} {{ size(offer.total, locale) }} ·
      {{ say('可用空間', '可用空间', 'Available') }} {{ size(offer.freeBytes, locale) }}</small>
    <details v-if="offer.files.length">
      <summary>{{ offer.files[0].name }}<template v-if="offer.files.length > 1"> (+{{ offer.files.length - 1 }})</template>
        · {{ size(offer.total, locale) }}</summary>
      <small v-if="offer.ip">{{ offer.ip }}</small>
      <div v-for="(file, index) in offer.files.slice(0, count)" :key="index">{{ file.name }} · {{ size(file.size, locale) }}</div>
      <button v-if="count < offer.files.length" type="button" @click="count += 50">{{ say('顯示更多', '显示更多', 'Show more') }}</button>
    </details>
    <div v-if="previews.length" class="ll-receipt-images">
      <figure v-for="(file, index) in previews" :key="index">
        <img class="ll-receipt-preview" :src="file.preview!" :alt="file.name">
        <figcaption v-if="offer.files.length > 1">{{ file.name }}</figcaption>
      </figure>
    </div>
    <label v-if="offer.mayRemember">
      <input v-model="remember" type="checkbox" :disabled="busy || insufficient">
      {{ say('以後自動接收此裝置的內容', '以后自动接收此设备的内容', 'Automatically receive from this device in future') }}
    </label>
    <p v-if="error" role="alert" class="ll-error">{{ error }}</p>
    <div class="ll-receipt-actions">
      <button class="ll-receipt-reject" type="button" :disabled="busy" @click="choose(false)"><ShellIcon name="X" />{{ say('拒絕', '拒绝', 'Reject') }}</button>
      <button class="ll-receipt-accept" type="button" :disabled="busy || insufficient" @click="choose(true)"><ShellIcon name="Check" />{{ say('接受', '接受', 'Accept') }}</button>
    </div>
  </article>
</template>
