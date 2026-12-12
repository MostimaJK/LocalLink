<script setup lang="ts">
import {
  ArrowDown, Check, CheckCheck, ChevronsLeft, CircleAlert, Clock3, Copy, File, Files,
  FolderOpen, FolderPlus, Globe, Info, Laptop, Monitor, MonitorSmartphone, QrCode, RefreshCw,
  RotateCcw, Search, Send, Server, ShieldCheck, Smartphone, Star, Tablet, TriangleAlert, Users, X,
  ArrowLeftRight, FolderDown, Network, Palette, Settings, SlidersHorizontal, Square,
} from '../../../desktop/node_modules/lucide'

const icons = {
  ArrowDown, Check, CheckCheck, ChevronsLeft, CircleAlert, Clock3, Copy, File, Files,
  FolderOpen, FolderPlus, Globe, Info, Laptop, Monitor, MonitorSmartphone, QrCode, RefreshCw,
  RotateCcw, Search, Send, Server, ShieldCheck, Smartphone, Star, Tablet, TriangleAlert, Users, X,
  ArrowLeftRight, FolderDown, Network, Palette, Settings, SlidersHorizontal, Square,
}
defineProps<{ name: keyof typeof icons }>()
</script>

<template>
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="lucide">
    <component :is="tag" v-for="([tag, attributes], index) in icons[name]" :key="index" v-bind="attributes" />
  </svg>
</template>
