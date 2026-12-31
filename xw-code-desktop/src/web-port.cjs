const fs = require('node:fs')
const net = require('node:net')

function probePort(port, host) {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen({ port, host, exclusive: true }, () => {
      const selected = probe.address().port
      probe.close(error => error ? reject(error) : resolve(selected))
    })
  })
}

async function checkWebPort(port, host) {
  try {
    await probePort(port, host)
  } catch (error) {
    if (error.code === 'EADDRINUSE') throw new Error(`端口 ${port} 已被占用。请关闭占用程序，或在「设置 → 自建登录地址」选择其他空闲端口后重试。`, { cause: error })
    if (error.code === 'EACCES') throw new Error(`系统拒绝监听端口 ${port}。请在「设置 → 自建登录地址」选择其他空闲端口后重试。`, { cause: error })
    if (error.code === 'EADDRNOTAVAIL') throw new Error(`无法监听地址 ${host}。请在「设置 → 自建登录地址」重新选择本机网卡后重试。`, { cause: error })
    throw error
  }
}

function validNetworkConfig(network) {
  return typeof network?.enabled === 'boolean' && Number.isInteger(network.port) &&
    network.port >= 1024 && network.port <= 65535 &&
    (!network.enabled || (network.privateWorkspace !== true && net.isIPv4(network.address)))
}

function networkConfigReader(file, instanceKind) {
  return () => {
    try {
      const network = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (validNetworkConfig(network)) return network
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    }
    // Keep the settings form and independent remote sharing usable while a
    // damaged file is repaired. Automatic startup validates the file itself.
    return { enabled: false, address: '', port: instanceKind === 'preview' ? 24872 : 6651 }
  }
}

function webOrigin(address, port) {
  return `http://${address === '0.0.0.0' ? '127.0.0.1' : address}:${port}`
}

function networkServiceUrls(state, addresses) {
  if (state.phase !== 'ready' || !state.url) return []
  if (state.bindAddress === '0.0.0.0') return [...addresses.map(address => webOrigin(address, state.webPort)), state.url]
  return state.bindAddress === '127.0.0.1' || addresses.includes(state.bindAddress) ? [state.url] : []
}

function requestOrigin(req, relayOrigin, allowPageNavigation = false) {
  if (!relayOrigin) return ''
  const host = req.headers.host
  const { localAddress, localPort } = req.socket
  if (host !== `${localAddress}:${localPort}` && !(localAddress === '127.0.0.1' && host === `localhost:${localPort}`)) return null
  const origin = 'http://' + host
  if (req.headersDistinct.host?.length !== 1 || (req.headersDistinct.origin && (req.headersDistinct.origin.length !== 1 || req.headers.origin !== origin))) return null
  if (req.headers['sec-fetch-site'] === 'cross-site') {
    const pageNavigation = allowPageNavigation && req.method === 'GET'
      && req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document'
    if (!pageNavigation) return null
  }
  return origin
}

module.exports = { probePort, checkWebPort, validNetworkConfig, networkConfigReader, webOrigin, networkServiceUrls, requestOrigin }
