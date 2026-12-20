const { contextBridge, ipcRenderer } = require('electron')
const call = name => async (...args) => {
  const { value, error } = await ipcRenderer.invoke('jm:' + name, ...args)
  if (error) throw new Error(error)
  return value
}
contextBridge.exposeInMainWorld('jm', {
  platform: process.platform,
  state: call('state'), disk: call('disk'), settings: call('settings'),
  pick: call('pick'), open: call('open'), add: call('add'), action: call('action'),
  pages: call('pages'), export: call('export'), check: call('check'),
  paste: call('paste'),
  checkUpdate: call('checkUpdate'), downloadUpdate: call('downloadUpdate'),
  installUpdate: call('installUpdate'), releases: call('releases'),
  onDownload(callback) {
    const handler = (_, value) => callback(value)
    ipcRenderer.on('jm:download-progress', handler)
    return () => ipcRenderer.removeListener('jm:download-progress', handler)
  },
  prepareMove: call('prepareMove'), move: call('move'),
  onProgress(callback) {
    const handler = (_, value) => callback(value)
    ipcRenderer.on('jm:move-progress', handler)
    return () => ipcRenderer.removeListener('jm:move-progress', handler)
  },
  onUpdate(callback) {
    const handler = (_, state) => callback(state)
    ipcRenderer.on('jm:state', handler)
    return () => ipcRenderer.removeListener('jm:state', handler)
  },
})
