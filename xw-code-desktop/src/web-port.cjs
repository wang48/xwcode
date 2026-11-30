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
    if (error.code === 'EADDRINUSE') throw new Error(`端口 ${port} 已被占用。请关闭占用程序，或在「Web 与 Server」选择其他空闲端口后重试。`, { cause: error })
    if (error.code === 'EACCES') throw new Error(`系统拒绝监听端口 ${port}。请在「Web 与 Server」选择其他空闲端口后重试。`, { cause: error })
    if (error.code === 'EADDRNOTAVAIL') throw new Error(`无法监听地址 ${host}。请在「Web 与 Server」重新选择本机网卡后重试。`, { cause: error })
    throw error
  }
}

function networkConfigReader(file, instanceKind) {
  return () => {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'))
    return { enabled: false, address: '', port: instanceKind === 'preview' ? 24872 : 8080 }
  }
}

module.exports = { probePort, checkWebPort, networkConfigReader }
