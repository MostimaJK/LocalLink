<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { desktop, type PreviewSnapshot, type TransferOffer } from '../desktop'
import ShareQr from '../ShareQr.vue'
import type { Locale } from './bridge'
import { label, words } from './labels'
import ReceiptCard from './ReceiptCard.vue'
import ShellIcon from './ShellIcon.vue'

const props = defineProps<{ view: PreviewSnapshot; locale: Locale; offers: TransferOffer[] }>()
const emit = defineEmits<{ view: [value: PreviewSnapshot]; changed: []; visibility: [value: boolean]; problem: [value: string] }>()
const dialog = ref<HTMLDialogElement>()
const address = ref('')
const multiple = ref(true)
const busy = ref(false)
const feedback = ref('')
const session = computed(() => props.view.share)
const say = (tw: string, cn: string, en: string) => words(props.locale, tw, cn, en)
const heading = computed(() => label(props.locale, 's22'))
const status = computed(() => session.value?.pairedCount
  ? session.value.multiple ? `${say('已配對', '已配对', 'Paired')} · ${session.value.pairedCount}`
    : say('手機已配對', '手机已配对', 'Phone paired')
  : session.value ? say('等待掃碼', '等待扫码', 'Awaiting scan') : say('尚未共享', '尚未共享', 'Sharing off'))
const hint = computed(() => {
  if (!session.value) {
    return props.view.shareTls
      ? say('透過 HTTPS 加密傳輸。', '通过 HTTPS 加密传输。', 'Transfers use encrypted HTTPS.')
      : say('HTTP 未加密，請僅在可信任的私人網路使用。', 'HTTP 未加密，请仅在可信的私人网络使用。', 'HTTP is unencrypted. Start only on a trusted private network.')
  }
  if (session.value.multiple && !session.value.url) {
    return say('邀請已關閉。已配對的手機仍可互傳。', '邀请已关闭。已配对的手机仍可互传。', 'Invitations closed. Paired phones can still transfer files.')
  }
  if (session.value.multiple && session.value.pairedCount) {
    return say('其他手機可掃同一個碼。所選檔案對所有已配對手機可見。', '其他手机可扫同一个码。所选文件对所有已配对手机可见。', 'Other phones can scan this code. All paired phones can download selected files.')
  }
  if (session.value.pairedCount) {
    return say('可收起此面板，從標題列繼續選擇檔案。', '可收起此面板，从标题栏继续选择文件。', 'Dismiss this panel and choose files from the title bar.')
  }
  return say('用手機掃碼並輸入配對碼。未配對的邀請 15 分鐘後失效。', '用手机扫码并输入配对码。未配对的邀请 15 分钟后失效。', 'Scan and enter the code on your phone. Unused invitations expire after 15 minutes.')
})

watch(() => props.view.shareAddresses, addresses => {
  if (!addresses.includes(address.value)) address.value = addresses[0] ?? ''
}, { immediate: true })

function open() {
  if (!dialog.value || dialog.value.open) return
  feedback.value = ''
  dialog.value.showModal()
  emit('visibility', true)
}

async function act(operation: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  feedback.value = ''
  try {
    await operation()
  } catch (error) {
    if (dialog.value?.open) feedback.value = String(error)
    else emit('problem', String(error))
  } finally {
    busy.value = false
  }
}

function start() {
  if (!address.value) return
  void act(async () => emit('view', await desktop.startShare(address.value, !props.view.shareTls, multiple.value)))
}
function stop() {
  void act(async () => emit('view', await desktop.stopShare()))
}
function addFiles(paths?: string[]) {
  const id = session.value?.roomId
  if (!id) return
  void act(async () => {
    const files = paths ?? await desktop.pickFiles()
    if (files.length) {
      await desktop.shareAdd(id, files)
      emit('changed')
    }
  })
}
async function copyLink() {
  const url = session.value?.url
  if (!url) return
  try {
    await desktop.copyText(url)
    feedback.value = say('已複製', '已复制', 'Copied')
  } catch (error) {
    feedback.value = String(error)
  }
}
defineExpose({ open, addFiles, status, busy })
</script>

<template>
  <dialog id="ll-browser-share" ref="dialog" aria-labelledby="ll-share-title"
    :data-phase="!session ? 'idle' : session.pairedCount ? 'paired' : 'waiting'" @close="emit('visibility', false)">
    <header>
      <span class="share-mark"><ShellIcon name="Smartphone" /></span>
      <div><h2 id="ll-share-title">{{ heading }}</h2><div class="share-badge"><i></i><span>{{ status }}</span></div></div>
      <button type="button" class="share-hide" :aria-label="say('收起面板', '收起面板', 'Dismiss panel')" @click="dialog?.close()"><ShellIcon name="X" /></button>
    </header>
    <div v-if="session?.url" class="share-code">
      <ShareQr :url="session.url" />
      <button type="button" @click="copyLink">{{ say('複製連結', '复制链接', 'Copy link') }}</button>
    </div>
    <div v-if="session?.code" class="share-pin"><span>{{ say('配對碼', '配对码', 'Pairing code') }}</span><b>{{ session.code }}</b></div>
    <div v-if="!session" class="share-interface">
      <label for="ll-share-address"><ShellIcon name="Network" />{{ say('本機位址', '本机地址', 'Computer address') }}</label>
      <select class="shell-select" id="ll-share-address" v-model="address" :disabled="busy">
        <option v-for="ip in view.shareAddresses" :key="ip" :value="ip">{{ ip }}</option>
      </select>
    </div>
    <label v-if="!session" class="share-multiple">
      <input v-model="multiple" type="checkbox">
      {{ say('允許多台手機加入並下載所選檔案', '允许多台手机加入并下载所选文件', 'Allow multiple phones to join and download selected files') }}
    </label>
    <p class="share-hint">{{ hint }}</p>
    <p class="share-error" role="status">{{ feedback || (!session && !view.shareAddresses.length ? say('請先連接區域網路。', '请先连接局域网。', 'Connect to a local network first.') : '') }}</p>
    <ReceiptCard v-for="offer in offers" :key="offer.id" :offer="offer" :locale="locale" @resolved="emit('changed')" />
    <footer>
      <button v-if="session" type="button" class="share-stop" :disabled="busy" @click="stop"><ShellIcon name="Square" />
        {{ say('結束共享', '结束共享', 'End sharing') }}
      </button>
      <button v-else type="button" class="share-start" :disabled="busy || !address" @click="start"><ShellIcon name="QrCode" />
        {{ say('開始共享', '开始共享', 'Start sharing') }}
      </button>
      <button v-if="session" type="button" class="share-add" :disabled="busy" @click="addFiles()"><ShellIcon name="File" />
        {{ say('選擇檔案', '选择文件', 'Choose files') }}
      </button>
    </footer>
  </dialog>
</template>

<style scoped>
.share-code canvas { width: min(178px, 100%); height: auto; max-width: 178px; image-rendering: pixelated; border-radius: 10px; }
</style>
