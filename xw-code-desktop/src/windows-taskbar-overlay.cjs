'use strict'

// ITaskbarList3 inherits IUnknown, ITaskbarList and ITaskbarList2, in that order.
// These indices are the slots in the Windows SDK's ITaskbarList3Vtbl.
const RELEASE = 2
const HR_INIT = 3
const SET_OVERLAY_ICON = 18
let api

function loadApi() {
  const koffi = require('koffi')
  const ole = koffi.load('ole32.dll')
  const user = koffi.load('user32.dll')
  const parseGuid = ole.func('int32_t __stdcall CLSIDFromString(str16 text, void *result)')
  function guid(text) {
    const data = Buffer.alloc(16)
    if (parseGuid(text, data) < 0) throw new Error('Invalid taskbar GUID')
    return data
  }
  return {
    koffi,
    clsid: guid('{56FDF344-FD6D-11D0-958A-006097C9A090}'),
    iid: guid('{EA1AFB91-9E28-4B86-90E9-9E9F8A5EEFAF}'),
    init: ole.func('int32_t __stdcall CoInitializeEx(void *reserved, uint32_t flags)'),
    uninit: ole.func('void __stdcall CoUninitialize()'),
    createList: ole.func('int32_t __stdcall CoCreateInstance(const void *clsid, void *outer, uint32_t context, const void *iid, _Out_ void **object)'),
    createIcon: user.func('void * __stdcall CreateIconFromResourceEx(const void *data, uint32_t length, int isIcon, uint32_t version, int width, int height, uint32_t flags)'),
    destroyIcon: user.func('int __stdcall DestroyIcon(void *icon)'),
    release: koffi.proto('__stdcall', null, 'uint32_t', ['void *']),
    hrInit: koffi.proto('__stdcall', null, 'int32_t', ['void *']),
    setOverlay: koffi.proto('__stdcall', null, 'int32_t', ['void *', 'void *', 'void *', 'str16']),
    pointerSize: koffi.sizeof('void *'),
  }
}

function applyOverlay(win, pngOrNull, physicalSize, accessibleDescription) {
  const native = api ??= loadApi()
  const { koffi } = native
  const hwnd = koffi.decode(win.getNativeWindowHandle(), 'void *')
  if (!hwnd) return false
  // Electron's UI thread usually already has a COM apartment. S_OK and S_FALSE
  // each acquire a reference. RPC_E_CHANGED_MODE leaves its existing apartment usable.
  const initialized = native.init(null, 2 /* COINIT_APARTMENTTHREADED */)
  if (initialized < 0 && (initialized >>> 0) !== 0x80010106) return false
  const taskbar = [null]
  let icon = null
  function invoke(slot, signature, ...args) {
    const table = koffi.decode(taskbar[0], 'void *')
    const method = koffi.decode(table, slot * native.pointerSize, 'void *')
    return koffi.call(method, signature, taskbar[0], ...args)
  }
  try {
    if (native.createList(native.clsid, null, 1 /* CLSCTX_INPROC_SERVER */, native.iid, taskbar) < 0) return false
    if (invoke(HR_INIT, native.hrInit) < 0) return false
    if (pngOrNull !== null) {
      // RT_ICON accepts a PNG payload directly on supported Windows versions.
      icon = native.createIcon(pngOrNull, pngOrNull.length, 1, 0x00030000, physicalSize, physicalSize, 0)
      if (!icon) return false
    }
    return invoke(SET_OVERLAY_ICON, native.setOverlay, hwnd, icon, accessibleDescription) >= 0
  } finally {
    // Explorer takes its own copy before SetOverlayIcon returns.
    if (icon) native.destroyIcon(icon)
    if (taskbar[0]) invoke(RELEASE, native.release)
    if (initialized >= 0) native.uninit()
  }
}

function setWindowsTaskbarOverlay(win, pngOrNull, physicalSize, accessibleDescription) {
  if (process.platform !== 'win32') return false
  try {
    return !win.isDestroyed() && applyOverlay(win, pngOrNull, physicalSize, accessibleDescription)
  } catch {
    // The caller retains Electron's overlay when the native binding is unavailable.
    return false
  }
}

module.exports = { setWindowsTaskbarOverlay }
