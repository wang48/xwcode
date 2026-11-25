// Compatibility entry point for existing FRONT_HOST / FRONT_PORT deployments.
process.env.HOST ??= process.env.FRONT_HOST ?? '127.0.0.1'
process.env.PORT ??= process.env.FRONT_PORT ?? '8080'
await import('../app/server/serve.mjs')
