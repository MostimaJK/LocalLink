<script setup lang="ts">
import {
  ChevronsLeft, Globe, Laptop, Monitor, MonitorSmartphone, QrCode, RefreshCw,
  Search, Server, Smartphone, Star, Tablet, Users,
} from '../../../desktop/node_modules/lucide'

const icons = {
  ChevronsLeft, Globe, Laptop, Monitor, MonitorSmartphone, QrCode, RefreshCw,
  Search, Server, Smartphone, Star, Tablet, Users,
}
defineProps<{ name: keyof typeof icons }>()
</script>

<template>
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="lucide">
    <component :is="tag" v-for="([tag, attributes], index) in icons[name]" :key="index" v-bind="attributes" />
  </svg>
</template>
