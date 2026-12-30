import { config } from 'zod'

// Configure before the protocol schemas are created. The CSP-protected Web
// and offline picker must not probe runtime code generation, even in a try/catch.
config({ jitless: true })
