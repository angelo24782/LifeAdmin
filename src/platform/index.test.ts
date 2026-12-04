import { afterEach, describe, expect, it } from 'vitest'

import { isNativeRuntime, loadPlatform } from '.'

describe('isNativeRuntime', () => {
  it('is false without the Capacitor global', () => {
    expect(isNativeRuntime({})).toBe(false)
  })

  it('is false when Capacitor reports a non-native platform', () => {
    expect(isNativeRuntime({ Capacitor: { isNativePlatform: () => false } })).toBe(false)
  })

  it('is true when Capacitor reports a native platform', () => {
    expect(isNativeRuntime({ Capacitor: { isNativePlatform: () => true } })).toBe(true)
  })
})

describe('loadPlatform', () => {
  it('returns the web platform outside the native shell', async () => {
    const platform = await loadPlatform({})

    expect(platform.info).toEqual({ name: 'web', isNative: false })
    expect(platform.push.isSupported).toBe(false)
    expect(platform.camera.isAvailable).toBe(false)
  })
})

/**
 * C4 (N1a, SPECIFICA §23.12 G.14): sulla piattaforma Web `secureStorage` e `storageDiagnostics`
 * condividono la stessa memoria di ripiego. Usa il `localStorage` reale di jsdom con una chiave
 * dedicata; `afterEach` controlla, anche se un test fallisce, che la chiave non resti e che il
 * getter originale di `localStorage` sia stato ripristinato.
 */
describe('loadPlatform: storage diagnostics on the web platform (C4)', () => {
  const key = 'lifeadmin.test.p6-c4'
  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')

  afterEach(() => {
    expect(Object.getOwnPropertyDescriptor(globalThis, 'localStorage')).toEqual(originalDescriptor)
    expect(globalThis.localStorage.getItem(key)).toBeNull()
  })

  it('C4-a: with localStorage available, diagnoses the written key as present and then absent', async () => {
    try {
      const platform = await loadPlatform({})
      expect(globalThis.localStorage.getItem(key)).toBeNull()

      await platform.secureStorage.setItem(key, 'v')
      expect(globalThis.localStorage.getItem(key)).toBe('v')
      await expect(platform.storageDiagnostics.diagnose(key)).resolves.toBe('present')

      await platform.secureStorage.removeItem(key)
      await expect(platform.storageDiagnostics.diagnose(key)).resolves.toBe('absent')
    } finally {
      globalThis.localStorage.removeItem(key)
    }
  })

  it('C4-b: with localStorage blocked, the diagnosis sees the memory written by secure storage', async () => {
    // Il getter deve essere una proprietà propria e modificabile: altrimenti il test si ferma qui.
    expect(originalDescriptor?.configurable).toBe(true)
    expect(typeof originalDescriptor?.get).toBe('function')
    if (originalDescriptor === undefined) return

    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('localStorage bloccato dal test C4-b')
      },
    })
    try {
      expect(() => globalThis.localStorage).toThrow()
      const platform = await loadPlatform({})

      // Con localStorage inaccessibile la scrittura finisce nella memoria interna.
      await platform.secureStorage.setItem(key, 'v')
      await expect(platform.secureStorage.getItem(key)).resolves.toBe('v')

      // `present` è possibile solo se la porta diagnostica legge la stessa memoria.
      await expect(platform.storageDiagnostics.diagnose(key)).resolves.toBe('present')

      // Memoria vuota e localStorage inaccessibile: regola 4 di G.14.
      await platform.secureStorage.removeItem(key)
      await expect(platform.storageDiagnostics.diagnose(key)).resolves.toBe('unreadable')
    } finally {
      Object.defineProperty(globalThis, 'localStorage', originalDescriptor)
    }
  })
})
