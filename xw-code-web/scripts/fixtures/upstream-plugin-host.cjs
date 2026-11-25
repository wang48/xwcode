// Test adapter for the unmodified Host bundle shipped in the pinned npm plugin.
const { createServer } = require('node:http')
const { registerHooks } = require('node:module')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

exports.startHost = async function startHost(localGateway) {
  const entry = pathToFileURL(path.resolve(__dirname, '../../../xw-code-host/vendor/ds-harness-remote/dist/index.js')).href
  // The package entry also exports a Harness desktop UI plugin. Its optional
  // UI connection peer is unused when only the exported Host runtime is started.
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === entry && specifier === '@deepseek-ai/dsh-client-connection') {
        return { url: 'data:text/javascript,export{}', shortCircuit: true }
      }
      return next(specifier, context)
    },
  })
  let plugin
  try {
    plugin = await import(entry)
  } finally {
    hook.deregister()
  }
  const env = process.env
  const config = plugin.resolveConfig({
    role: 'host', serverUrl: env.DSH_SERVER_URL, deviceName: env.DSH_HOST_NAME,
    forceRelay: true, terminal: { enabled: false }, codex: { enabled: false }, acp: { enabled: false },
    reconnect: { initialDelayMs: 500, maxDelayMs: 2000, jitter: 0 },
  })
  const identities = new plugin.IdentityStore({ directory: path.join(env.DSH_HOST_DATA_DIR, 'identity'), role: 'host' })
  const identity = await identities.loadOrCreate(config.deviceName)
  const credentials = new plugin.ServerCredentialStore(identities.directory)
  const serverApi = new plugin.HostServerApi(config.serverUrl, credentials, fetch, 'host')
  serverApi.bindIdentity(identity)
  await serverApi.authorizeWithAccount(identity, env.DSH_SERVER_ACCOUNT, env.DSH_SERVER_PASSWORD)

  const logger = { info() {}, debug() {}, warn: console.warn, error: console.error }
  const host = new plugin.HostPluginRuntime(config, identities, logger, localGateway)
  await host.start()
  const health = createServer((req, res) => {
    if (req.url !== '/health') { res.writeHead(404).end(); return }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ status: 'ready', hostDeviceId: identity.deviceId, online: host.hostStatus().online }))
  })
  health.listen(Number(env.DSH_HOST_HEALTH_PORT), '127.0.0.1')
  process.once('SIGTERM', async () => { health.close(); await host.close() })
}
