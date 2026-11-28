const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('clips',{
  appearance:()=>ipcRenderer.invoke('ll-clipboard',{action:'appearance'}),
  onAppearance:fn=>ipcRenderer.on('ll-clipboard-appearance',()=>fn()),
  thumbnail:id=>ipcRenderer.invoke('ll-clipboard',{action:'thumbnail',value:id}),
  list:()=>ipcRenderer.invoke('ll-clipboard',{action:'list'}),
  copy:id=>ipcRenderer.invoke('ll-clipboard',{action:'copy',value:id})
});
