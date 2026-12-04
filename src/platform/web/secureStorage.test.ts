import { describe, expect, it } from 'vitest'

import { createWebSecureStorage } from './secureStorage'

/**
 * Caratterizzazione del comportamento ATTUALE di `createWebSecureStorage` (N1a, SPECIFICA §23.12 G.14),
 * da fissare prima del riordino interno previsto da P-5.
 *
 * Questi test descrivono com'è oggi l'adapter, comprese le divergenze tra la memoria interna di
 * ripiego e `localStorage`: scrittura fallita finita in memoria, lettura che preferisce
 * `localStorage`, valori vecchi che restano in uno dei due luoghi, rimozione fallita in silenzio.
 * NON sono requisiti definitivi: la correzione delle divergenze è N1c, non approvata. Se un giorno
 * N1c sarà autorizzata, questi test andranno cambiati insieme al codice.
 *
 * Casi già coperti in `web.test.ts` e non ripetuti qui: scrittura e lettura in memoria con
 * `localStorage` non disponibile (A1) e rimozione dalla memoria nello stesso caso (A9a).
 */

/**
 * Storage simulato comandabile: una `Map` come contenuto di `localStorage`, un interruttore di
 * disponibilità (`getStorage` restituisce `undefined` quando è spento) e un interruttore di errore
 * per ciascuna operazione. Non tocca il `localStorage` reale di jsdom.
 */
function createControllableStorage(initial: Readonly<Record<string, string>> = {}) {
  const backing = new Map<string, string>(Object.entries(initial))
  const state = { available: true, failGet: false, failSet: false, failRemove: false }

  const storage = {
    getItem: (key: string): string | null => {
      if (state.failGet) throw new Error('lettura simulata fallita')
      return backing.get(key) ?? null
    },
    setItem: (key: string, value: string): void => {
      if (state.failSet) throw new Error('scrittura simulata fallita')
      backing.set(key, value)
    },
    removeItem: (key: string): void => {
      if (state.failRemove) throw new Error('rimozione simulata fallita')
      backing.delete(key)
    },
  } as unknown as Storage

  return {
    backing,
    state,
    getStorage: (): Storage | undefined => (state.available ? storage : undefined),
  }
}

describe('createWebSecureStorage: comportamento attuale, divergenze comprese (N1a, G.14)', () => {
  it('A2: a failed localStorage write lands in memory, while reads keep preferring localStorage', async () => {
    const simulated = createControllableStorage()
    simulated.state.failSet = true
    const storage = createWebSecureStorage(simulated.getStorage)

    // La scrittura fallita in localStorage finisce in memoria senza errori.
    await expect(storage.setItem('k', 'nuovo')).resolves.toBeUndefined()
    expect(simulated.backing.has('k')).toBe(false)

    // Con localStorage disponibile la lettura guarda solo lì e non vede il valore in memoria.
    expect(await storage.getItem('k')).toBeNull()

    // Divergenza: tolta la disponibilità, il valore nuovo emerge dalla memoria interna.
    simulated.state.available = false
    expect(await storage.getItem('k')).toBe('nuovo')
    expect(simulated.backing.has('k')).toBe(false)
  })

  it('A3: after a failed write the old persisted value is still returned, the new one stays in memory', async () => {
    const simulated = createControllableStorage({ k: 'vecchio' })
    simulated.state.failSet = true
    const storage = createWebSecureStorage(simulated.getStorage)

    await expect(storage.setItem('k', 'nuovo')).resolves.toBeUndefined()
    expect(simulated.backing.get('k')).toBe('vecchio')

    // Divergenza (D-a): la lettura restituisce il valore vecchio di localStorage...
    expect(await storage.getItem('k')).toBe('vecchio')

    // ...mentre la memoria interna contiene il valore nuovo.
    simulated.state.available = false
    expect(await storage.getItem('k')).toBe('nuovo')
    expect(simulated.backing.get('k')).toBe('vecchio')
  })

  it('A4: a value written while localStorage is unavailable is not seen once localStorage is back', async () => {
    const simulated = createControllableStorage()
    simulated.state.available = false
    const storage = createWebSecureStorage(simulated.getStorage)

    await expect(storage.setItem('k', 'nuovo')).resolves.toBeUndefined()
    expect(simulated.backing.has('k')).toBe(false)

    // Divergenza (D-b): tornato disponibile localStorage, la lettura ignora la memoria.
    simulated.state.available = true
    expect(await storage.getItem('k')).toBeNull()
    expect(simulated.backing.has('k')).toBe(false)
  })

  it('A5: memory keeps an old value that reappears when localStorage becomes unavailable again', async () => {
    const simulated = createControllableStorage()
    simulated.state.available = false
    const storage = createWebSecureStorage(simulated.getStorage)

    await expect(storage.setItem('k', 'vecchio')).resolves.toBeUndefined()

    // Con localStorage disponibile la scrittura va solo lì: la memoria non viene aggiornata.
    simulated.state.available = true
    await expect(storage.setItem('k', 'nuovo')).resolves.toBeUndefined()
    expect(simulated.backing.get('k')).toBe('nuovo')
    expect(await storage.getItem('k')).toBe('nuovo')

    // Divergenza (D-c): tolta di nuovo la disponibilità, ricompare il valore vecchio della memoria.
    simulated.state.available = false
    expect(await storage.getItem('k')).toBe('vecchio')
    expect(simulated.backing.get('k')).toBe('nuovo')
  })

  it('A6: a localStorage read that throws returns the (empty) memory as null, without errors', async () => {
    const simulated = createControllableStorage({ k: 'vecchio' })
    simulated.state.failGet = true
    const storage = createWebSecureStorage(simulated.getStorage)

    // Divergenza (D-e): l'errore di lettura diventa un'assenza per chi usa SecureStorage.
    await expect(storage.getItem('k')).resolves.toBeNull()
    expect(simulated.backing.get('k')).toBe('vecchio')
  })

  it('A7: a localStorage removal that throws resolves anyway and leaves the key in localStorage', async () => {
    const simulated = createControllableStorage({ k: 'vecchio' })
    simulated.state.failRemove = true
    const storage = createWebSecureStorage(simulated.getStorage)

    // Divergenza (D-d): la rimozione fallita è silenziosa.
    await expect(storage.removeItem('k')).resolves.toBeUndefined()
    expect(simulated.backing.get('k')).toBe('vecchio')
    expect(await storage.getItem('k')).toBe('vecchio')
  })

  it('A8: a removal while localStorage is unavailable does not touch the persisted key', async () => {
    const simulated = createControllableStorage({ k: 'vecchio' })
    simulated.state.available = false
    const storage = createWebSecureStorage(simulated.getStorage)

    await expect(storage.removeItem('k')).resolves.toBeUndefined()
    expect(simulated.backing.get('k')).toBe('vecchio')

    // Tornato disponibile localStorage, la chiave persistita è ancora lì.
    simulated.state.available = true
    expect(await storage.getItem('k')).toBe('vecchio')
  })
})
