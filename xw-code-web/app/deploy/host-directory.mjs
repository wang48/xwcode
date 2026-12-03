// Installed alongside store.js in the pinned Relay. Run inside its existing
// account-authenticated route so presence, credentials and persistence all
// belong to the same Relay process.
import { ApiError } from './store.js'

export function removeOfflineHost(store, gateway, encodedId) {
  let id
  try {
    id = decodeURIComponent(encodedId)
  } catch {
    throw new ApiError('INVALID_MESSAGE', 400)
  }
  const previous = store.state
  if (!Object.hasOwn(previous.devices, id)) return
  if (previous.devices[id].descriptor.role !== 'host') throw new ApiError('MEMBERSHIP_REQUIRED', 403)
  if (gateway.peers.has(id)) throw new ApiError('HOST_ONLINE', 409)

  // Upstream revoke permanently blocks the identity and consumes a device
  // slot. Forgetting must allow deliberate enrollment with the same identity.
  // Use its atomic store writer, together with all current/rotated tokens.
  const devices = { ...previous.devices }
  delete devices[id]
  const tokens = Object.fromEntries(Object.entries(previous.tokens).filter(([, token]) => token.deviceId !== id))
  store.state = { ...previous, devices, tokens }
  try {
    store.save()
  } catch (error) {
    store.state = previous
    throw error
  }
  store.onInvalidate(id)
}
