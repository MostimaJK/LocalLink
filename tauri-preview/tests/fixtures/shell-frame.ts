import { createApp, h, reactive } from 'vue'
import DesktopFrame from '../../src/shell/DesktopFrame.vue'
import { readShellBootstrap } from '../../src/shell/bridge'

const bootstrap = reactive(await readShellBootstrap())
const app = createApp({
  render() {
    return h(DesktopFrame, { bootstrap }, {
      navigation: () => h('div', { id: 'test-navigation' }),
      devices: () => h('div', { id: 'test-devices' }),
      conversation: () => h('div', { id: 'test-conversation' }),
    })
  },
})
app.mount('#app')
document.addEventListener('test-redesign', () => {
  if (bootstrap.preferences.settings) {
    bootstrap.preferences.settings.newUI = true
    bootstrap.preferences.settings.theme = 'dark'
  }
})
