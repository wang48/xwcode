let shareKey = ''
let pairingInfo
el('share-url').onchange = () => run(() => renderShare(pairingInfo))
let scanGeneration = 0
let cameraStream
let frameTimer
const canvas = document.createElement('canvas')
const context = canvas.getContext('2d', { willReadFrequently: true })

async function renderShare(info) {
  pairingInfo = info
  el('check-server').textContent = info.phase === 'ready' ? '已启动' : '未就绪'
  el('check-server').dataset.state = info.phase === 'ready' ? 'online' : 'idle'
  el('check-lan').textContent = !info.network.enabled ? '未允许' : info.phase === 'ready' ? '已允许' : '已配置，服务未启动'
  el('check-lan').dataset.state = info.network.enabled && info.phase === 'ready' ? 'online' : 'idle'
  const status = info.localHostStatus || info.hostStatus
  el('check-host').textContent = hostServiceNames[status] || '状态待确认'
  el('check-host').dataset.state = status === 'ready' ? 'online' : status === 'error' ? 'error' : 'idle'
  const urls = info.phase === 'ready' && info.network.enabled ? info.urls.filter(url => info.setupAddresses?.includes(new URL(url).hostname)) : []
  updateUrlOptions(el('share-url'), urls, '')
  el('share-url-row').hidden = urls.length < 2
  const address = el('share-url').value
  el('share-help').textContent = address ? '手机连入同一可信网络，扫码核对地址后输入密码。二维码不含密码。'
    : info.phase !== 'ready' ? '已有登录地址可直接在手机上使用。要生成二维码，请先开启本机登录服务。'
    : info.network.enabled ? '没有可用的内网地址，请检查网络和监听地址。'
    : '当前仅本机可用。开启局域网连接后可用手机扫码。'
  el('pair-network').textContent = address ? '查看登录信息' : '设置登录地址'
  el('share-address').textContent = address && info.instanceKind === 'preview' ? '预览版  ' + address : address
  el('share-account').textContent = address ? info.account : ''
  const key = JSON.stringify([address, info.account])
  if (key === shareKey && !el('qr').hidden) return
  shareKey = key
  el('qr').hidden = true
  if (!address) return
  const qr = await bridge.pairingQr(address)
  if (qr?.address === address && key === shareKey) {
    el('qr').src = qr.image
    el('qr').hidden = false
  }
}

function stopScanner() {
  scanGeneration++
  clearTimeout(frameTimer)
  cameraStream?.getTracks().forEach(track => track.stop())
  cameraStream = undefined
  el('preview').srcObject = null
  el('preview').hidden = true
  if (el('camera').disabled) el('scan-status').textContent = '已停止扫描。'
  el('camera').disabled = false
  if (!document.hidden && document.activeElement === el('stop-camera')) el('camera').focus()
  el('stop-camera').hidden = true
}

function decodeFrame(source, width, height) {
  const scale = Math.min(1, 1200 / Math.max(width, height))
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  context.drawImage(source, 0, 0, canvas.width, canvas.height)
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
  return jsQR(pixels.data, pixels.width, pixels.height)?.data
}

function acceptScan(value) {
  let url
  try { url = new URL(value) } catch {}
  const fragment = new URLSearchParams(url?.hash.slice(1))
  const account = fragment.get('account')
  const accountHint = [...fragment.keys()].length === 1 && account?.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(account)
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || (url.hash && !accountHint)) {
    throw new Error('二维码中没有有效的登录地址。')
  }
  el('scan-address').textContent = url.origin
  el('scan-result').hidden = false
  el('scan-status').textContent = '请核对登录地址'
}

function beginScan() {
  stopScanner()
  el('scan-result').hidden = true
  el('scan-address').textContent = ''
  el('scan-status').textContent = ''
  return scanGeneration
}

el('camera').onclick = async () => {
  const generation = beginScan()
  const video = el('preview')
  el('stop-camera').hidden = false
  el('stop-camera').focus()
  el('camera').disabled = true
  el('scan-status').textContent = '正在请求摄像头访问权限…'
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
    if (generation !== scanGeneration) { stream.getTracks().forEach(track => track.stop()); return }
    cameraStream = stream
    video.srcObject = stream
    video.hidden = false
    await video.play()
    if (generation !== scanGeneration) return
    el('scan-status').textContent = '正在扫描，请将二维码对准摄像头。'
    function scan() {
      if (generation !== scanGeneration) return
      try {
        const value = video.readyState >= 2 && decodeFrame(video, video.videoWidth, video.videoHeight)
        if (value) { stopScanner(); acceptScan(value); return }
        frameTimer = setTimeout(scan, 250)
      } catch (error) {
        stopScanner()
        el('scan-status').textContent = error.message
      }
    }
    scan()
  } catch (error) {
    if (generation !== scanGeneration) return
    const requestError = !cameraStream && error?.name
    stopScanner()
    el('scan-status').textContent = requestError === 'NotAllowedError'
      ? '未获得摄像头权限。请允许访问后重试，或选择二维码图片。'
      : requestError === 'NotFoundError' ? '未找到摄像头。请连接摄像头后重试，或选择二维码图片。'
      : '摄像头不可用。请检查摄像头是否被占用后重试，或选择二维码图片。'
  }
}
el('stop-camera').onclick = stopScanner
el('image-file').onclick = () => { beginScan(); el('qr-file').click() }
el('qr-file').onchange = async event => {
  const file = event.target.files[0]
  event.target.value = ''
  if (!file) return
  const generation = beginScan()
  let bitmap
  try {
    bitmap = await createImageBitmap(file)
    if (generation !== scanGeneration) return
    const value = decodeFrame(bitmap, bitmap.width, bitmap.height)
    if (!value) throw new Error('未识别到二维码，请选择清晰、完整的二维码图片。')
    acceptScan(value)
  } catch (error) {
    if (generation === scanGeneration) el('scan-status').textContent = error.message
  } finally { bitmap?.close() }
}
action('connect-scan', () => connectEndpoint(el('scan-address').textContent))
window.addEventListener('pagehide', stopScanner)
document.addEventListener('visibilitychange', () => { if (document.hidden) stopScanner() })
