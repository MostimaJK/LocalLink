<script setup lang="ts">
import { ref, watchEffect } from 'vue'
import qrcode from 'qrcode-generator'

const props = defineProps<{ url: string }>()
const canvas = ref<HTMLCanvasElement>()
const failed = ref(false)

watchEffect(() => {
  const node = canvas.value
  if (!node) return
  const context = node.getContext('2d')
  if (!context) return
  try {
    failed.value = false
    const code = qrcode(0, 'M')
    code.addData(props.url)
    code.make()
    const modules = code.getModuleCount()
    const scale = 4
    node.width = node.height = (modules + 8) * scale
    context.fillStyle = '#fff'
    context.fillRect(0, 0, node.width, node.height)
    context.fillStyle = '#000'
    for (let row = 0; row < modules; row++) {
      for (let column = 0; column < modules; column++) {
        if (code.isDark(row, column)) {
          context.fillRect((column + 4) * scale, (row + 4) * scale, scale, scale)
        }
      }
    }
  } catch {
    failed.value = true
  }
}, { flush: 'post' })
</script>

<template>
  <canvas ref="canvas" v-show="!failed" role="img" aria-label="Scan to open the LocalLink browser share" />
</template>
