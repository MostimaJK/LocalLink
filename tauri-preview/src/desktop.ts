import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

export interface PreviewSnapshot {
  alias: string
  port: number
  receiveDir: string
  warning: string
  peers: { userId: string; username: string; ip: string; localLinkClient: boolean }[]
  offers: { id: string; alias: string; files: { name: string; size: number }[] }[]
  transfers: { id: string; name: string; bytes?: number; size?: number; direction: string; status: string; error?: string }[]
  jobs: { id: string; state: string; error?: string }[]
}

export interface PreviewDesktop {
  snapshot(): Promise<PreviewSnapshot>
  rediscover(): Promise<PreviewSnapshot>
  discover(address: string): Promise<PreviewSnapshot>
  pickFolder(): Promise<string[]>
  pickFiles(): Promise<string[]>
  sendFiles(peerId: string, paths: string[]): Promise<string>
  decide(id: string, accept: boolean): Promise<void>
  retry(id: string): Promise<string>
  cancel(id: string): Promise<boolean>
  onFilesDropped(callback: (paths: string[]) => void): Promise<() => void>
}

export const desktop: PreviewDesktop = {
  snapshot: () => invoke('snapshot'),
  rediscover: () => invoke('rediscover'),
  discover: address => invoke('discover', { address }),
  pickFolder: () => invoke('pick_folder'),
  pickFiles: () => invoke('pick_files'),
  sendFiles: (peerId, paths) => invoke('send_files', { peerId, paths }),
  decide: (id, accept) => invoke('decide', { id, accept }),
  retry: id => invoke('retry', { id }),
  cancel: id => invoke('cancel', { id }),
  onFilesDropped: callback => listen<string[]>('preview-files-dropped', event => callback(event.payload)),
}
