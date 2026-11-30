// electron-builder 26.18.0 gives its Windows NSIS uninstaller generator only
// RunAsInvoker. NSIS needs the Windows and temporary directories to initialize.
if (process.platform === 'win32') {
  const { WineVmManager } = require('app-builder-lib/out/vm/WineVm')
  const exec = WineVmManager.prototype.exec
  WineVmManager.prototype.exec = function (file, args, options, logOut) {
    if (options?.env?.__COMPAT_LAYER === 'RunAsInvoker') {
      options = { ...options, env: {
        SystemRoot: process.env.SystemRoot,
        WINDIR: process.env.WINDIR,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        ...options.env,
      } }
    }
    return exec.call(this, file, args, options, logOut)
  }
}
