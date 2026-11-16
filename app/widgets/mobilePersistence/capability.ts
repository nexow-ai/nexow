/** Detect the trusted native port without loading its journal/broker runtime. */
export interface NativePort {
  postMessage(message: string): void
  onmessage: ((event: { data: string }) => void) | null
}
declare global { interface Window { nexowPersistence?: NativePort } }

export function nativePersistencePort(): NativePort | undefined {
  return (globalThis as { window?: { nexowPersistence?: NativePort } }).window?.nexowPersistence
}
export function hasNativePersistence(): boolean { return !!nativePersistencePort()?.postMessage }
