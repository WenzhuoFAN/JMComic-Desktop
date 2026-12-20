const { build, Arch, Platform } = require('electron-builder')
const { execFileSync } = require('node:child_process')
const { Resvg } = require('@resvg/resvg-js')
const fs = require('node:fs')
const path = require('node:path')

const mac = process.argv[2] === 'mac'
const root = path.resolve(__dirname, '../..')
process.chdir(root)
const output = 'release'
const resources = mac ? output + '/mac-' + process.arch + '/JMComic.app/Contents/Resources' : output + '/win-unpacked/resources'
const python = process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python'
const run = (file, args) => execFileSync(file, args, { stdio: 'inherit' })

async function assets() {
  fs.mkdirSync('build/icons', { recursive: true })
  let svg = fs.readFileSync('desktop/assets/mark.svg', 'utf8')
  if (mac) svg = svg.replace('0 0 128 128', '-11 -11 150 150')
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: 1024 } }).render().asPng()
  fs.writeFileSync('build/icons/mark.png', png)
  if (!mac) {
    const { default: ico } = await import('png-to-ico')
    fs.writeFileSync('build/icons/mark.ico', await ico('build/icons/mark.png'))
  }
  let licenses = fs.readFileSync('LICENSE', 'utf8')
  for (const pkg of ['react', 'react-dom', 'scheduler', 'lucide-react', '@fontsource-variable/inter', 'yazl', 'buffer-crc32']) {
    const dir = 'node_modules/' + pkg
    const license = fs.readdirSync(dir).find(name => /^license(\..*)?$/i.test(name))
    licenses += '\n\n' + pkg + '\n' + fs.readFileSync(path.join(dir, license), 'utf8')
  }
  fs.writeFileSync('build/notices.txt', licenses)
}

async function main() {
  if (mac && process.platform !== 'darwin') throw Error('Build the macOS app on macOS')
  await assets()
  if (mac) run('bash', ['desktop/packaging/mac.sh'])
  else run(python, ['desktop/packaging/windows_runtime.py'])
  const extraResources = [{ from: 'build/notices.txt', to: 'ThirdPartyNotices.txt' }]
  if (mac) extraResources.push({ from: 'build/mac-python/jm-worker', to: 'engine' })
  else extraResources.push(
    { from: 'build/windows-python', to: 'engine' },
    { from: 'desktop/engine/worker.py', to: 'engine/worker.py' }
  )
  const arch = mac && process.arch === 'arm64' ? Arch.arm64 : Arch.x64
  const targets = mac ? Platform.MAC.createTarget(['dmg'], arch) : Platform.WINDOWS.createTarget(['nsis'], arch)
  await build({
    targets, publish: 'never',
    config: {
      productName: 'JMComic', appId: 'com.wenzhuofan.jmcomic.desktop', asar: true, npmRebuild: false,
      files: ['dist/**/*', 'desktop/main/*.cjs', 'LICENSE'],
      directories: { output, buildResources: 'build/icons' },
      extraResources,
      mac: { icon: 'build/icons/mark.png', category: 'public.app-category.books', identity: null,
        artifactName: 'JMComic-${version}-macOS-${arch}.${ext}' },
      dmg: { title: 'JMComic ${version}', sign: false },
      win: { icon: 'build/icons/mark.ico', artifactName: 'JMComic-${version}-Windows-${arch}-Setup.${ext}' },
      nsis: { oneClick: false, allowToChangeInstallationDirectory: true, perMachine: false, createDesktopShortcut: true },
      afterPack: async ctx => {
        if (!mac) return
        const app = path.join(ctx.appOutDir, 'JMComic.app')
        run('codesign', ['--force', '--deep', '--sign', '-', app])
        run('codesign', ['--verify', '--strict', '--deep', app])
      },
    },
  })
  if (mac) {
    const dir = process.arch === 'arm64' ? resources : resources.replace('mac-x64', 'mac')
    run(dir + '/engine/jm-worker', ['--self-test'])
  } else run(python, ['desktop/packaging/windows_runtime.py', '--check', resources + '/engine'])
}
main().catch(error => { console.error(error); process.exitCode = 1 })
