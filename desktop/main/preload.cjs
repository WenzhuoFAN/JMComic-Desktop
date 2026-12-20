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
  onUpdate(callback) {
    const handler = (_, state) => callback(state)
    ipcRenderer.on('jm:state', handler)
    return () => ipcRenderer.removeListener('jm:state', handler)
  },
})
