/**
 * Type-only stand-in for the Node `Buffer` global referenced by the vendored
 * MIT sources (`crypto/index.ts`, `webrtc/util.ts`).
 *
 * Those references live in fallback branches guarded by
 * `typeof btoa !== 'function'` / `typeof atob !== 'function'`; a browser always
 * takes the `btoa`/`atob` path, so the code never touches `Buffer` at runtime.
 * This declaration only exists so `tsc --noEmit` can check the verbatim
 * vendored sources. No runtime Buffer polyfill is configured.
 */
interface VendoredBufferShim extends Uint8Array {
  toString(encoding?: string): string
}

declare const Buffer: {
  from(input: Uint8Array | ArrayLike<number>): VendoredBufferShim
  from(input: string, encoding: string): VendoredBufferShim
}
