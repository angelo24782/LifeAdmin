import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  createWebStorageAdapters,
  type StorageDiagnosticsEvent,
  type StorageDiagnosticsObserver,
} from './secureStorage'

/**
 * Porta diagnostica dello storage Web (N1a, SPECIFICA §23.12 G.14): regole 1–6, sola lettura,
 * osservatore interno protetto. Il comportamento attuale di `SecureStorage` (divergenze comprese)
 * è fissato in `secureStorage.test.ts` (A2–A8) e `web.test.ts`, che qui non si ripetono.
 */

/** Valori riconoscibili che non devono mai comparire negli eventi dell'osservatore. */
const SENSITIVE = ['segnaposto-valore', 'segnaposto-messaggio', 'segnaposto-stack'] as const

/**
 * Storage simulato comandabile: `Map` come contenuto di `localStorage`, interruttori di
 * disponibilità e di errore, un valore anomalo facoltativo per `getItem` e il conteggio delle
 * scritture e rimozioni ricevute. Non tocca il `localStorage` reale di jsdom.
 */
function createControllableStorage(initial: Readonly<Record<string, string>> = {}) {
  const backing = new Map<string, string>(Object.entries(initial))
  const state: {
    available: boolean
    accessError: Error | null
    getError: Error | null
    failRemove: boolean
    anomalousValue: unknown
  } = {
    available: true,
    accessError: null,
    getError: null,
    failRemove: false,
    anomalousValue: null,
  }
  const calls = { setItem: 0, removeItem: 0 }

  const storage = {
    getItem: (key: string): unknown => {
      if (state.getError) throw state.getError
      if (state.anomalousValue !== null) return state.anomalousValue
      return backing.get(key) ?? null
    },
    setItem: (key: string, value: string): void => {
      calls.setItem += 1
      backing.set(key, value)
    },
    removeItem: (key: string): void => {
      calls.removeItem += 1
      if (state.failRemove) throw new Error('rimozione simulata fallita')
      backing.delete(key)
    },
  } as unknown as Storage

  return {
    backing,
    state,
    calls,
    getStorage: (): Storage | undefined => {
      if (state.accessError) throw state.accessError
      return state.available ? storage : undefined
    },
  }
}

function setup(
  initial: Readonly<Record<string, string>> = {},
  observer?: StorageDiagnosticsObserver,
) {
  const simulated = createControllableStorage(initial)
  const adapters = createWebStorageAdapters(
    simulated.getStorage,
    observer ? { observer } : undefined,
  )
  return { simulated, ...adapters }
}

/** Errore con messaggio e stack riconoscibili, per verificare che non finiscano negli eventi. */
function sensitiveError(): Error {
  const error = new Error('segnaposto-messaggio')
  error.stack = 'segnaposto-stack'
  return error
}

/** Verifica completa dell'oggetto evento: solo le chiavi ammesse, nessun dato sensibile. */
function expectSafeEvent(
  event: unknown,
  category: StorageDiagnosticsEvent['category'],
  errorName?: string,
): void {
  expect(typeof event).toBe('object')
  expect(event).not.toBeNull()
  const object = event as object
  expect(Object.getPrototypeOf(object)).toBe(Object.prototype)
  expect(Object.isFrozen(object)).toBe(true)
  expect(object).not.toBeInstanceOf(Error)

  const expectedKeys =
    errorName === undefined ? ['category', 'operation'] : ['category', 'errorName', 'operation']
  expect(Reflect.ownKeys(object).map(String).sort()).toEqual(expectedKeys)
  expect(object).toStrictEqual(
    errorName === undefined
      ? { operation: 'diagnose', category }
      : { operation: 'diagnose', category, errorName },
  )

  for (const value of Object.values(object)) {
    expect(typeof value).toBe('string')
    for (const sensitive of SENSITIVE) expect(String(value)).not.toContain(sensitive)
  }
}

/** Lascia completare microtask e un giro del ciclo degli eventi. */
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))
}

interface ProcessWithEvents {
  on(event: 'unhandledRejection', listener: (reason: unknown) => void): unknown
  off(event: 'unhandledRejection', listener: (reason: unknown) => void): unknown
}

/** Registra i rifiuti non gestiti durante `run`. Fallisce se `process` non è disponibile. */
async function collectUnhandledRejections(run: () => Promise<void>): Promise<unknown[]> {
  const nodeProcess = (globalThis as { process?: ProcessWithEvents }).process
  expect(nodeProcess).toBeDefined()
  if (!nodeProcess) return []
  const reasons: unknown[] = []
  const listener = (reason: unknown) => {
    reasons.push(reason)
  }
  nodeProcess.on('unhandledRejection', listener)
  try {
    await run()
    await flush()
  } finally {
    nodeProcess.off('unhandledRejection', listener)
  }
  return reasons
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('storageDiagnostics.diagnose: regole di G.14', () => {
  it('A9b: removeItem clears the memory also while localStorage is accessible', async () => {
    const { simulated, secureStorage, storageDiagnostics } = setup()
    simulated.state.available = false
    await secureStorage.setItem('k', 'nuovo')
    simulated.state.available = true

    expect(await storageDiagnostics.diagnose('k')).toBe('present')
    await secureStorage.removeItem('k')
    expect(await storageDiagnostics.diagnose('k')).toBe('absent')
  })

  it('B1: key in memory with localStorage unavailable → present', async () => {
    const { simulated, secureStorage, storageDiagnostics } = setup()
    simulated.state.available = false
    await secureStorage.setItem('k', 'nuovo')

    expect(await storageDiagnostics.diagnose('k')).toBe('present')
  })

  it('B2: key only in memory with localStorage accessible → present, while getItem returns null', async () => {
    const { simulated, secureStorage, storageDiagnostics } = setup()
    simulated.state.available = false
    await secureStorage.setItem('k', 'nuovo')
    simulated.state.available = true

    expect(await secureStorage.getItem('k')).toBeNull()
    expect(await storageDiagnostics.diagnose('k')).toBe('present')
  })

  it('B3: empty memory and localStorage unavailable → unreadable', async () => {
    const { simulated, storageDiagnostics } = setup()
    simulated.state.available = false

    expect(await storageDiagnostics.diagnose('k')).toBe('unreadable')
  })

  it('B4: empty memory and localStorage access that throws → unreadable', async () => {
    const { simulated, storageDiagnostics } = setup()
    simulated.state.accessError = new Error('accesso bloccato')

    expect(await storageDiagnostics.diagnose('k')).toBe('unreadable')
  })

  it('B5: empty memory and localStorage read with null → absent', async () => {
    const { storageDiagnostics } = setup()

    expect(await storageDiagnostics.diagnose('k')).toBe('absent')
  })

  it.each([
    ['a valid value', 'vecchio'],
    ['an empty value', ''],
    ['a non-JSON value', '{non json'],
  ])('B6: localStorage with %s → present', async (_label, value) => {
    const { storageDiagnostics } = setup({ k: value })

    expect(await storageDiagnostics.diagnose('k')).toBe('present')
  })

  it('B7: empty memory and a localStorage read that throws → unreadable', async () => {
    const { simulated, storageDiagnostics } = setup({ k: 'vecchio' })
    simulated.state.getError = new Error('lettura simulata fallita')

    expect(await storageDiagnostics.diagnose('k')).toBe('unreadable')
  })

  it('B8: after a failed removal the key left in localStorage is reported as present', async () => {
    const { simulated, secureStorage, storageDiagnostics } = setup({ k: 'vecchio' })
    simulated.state.failRemove = true

    await secureStorage.removeItem('k')
    expect(await storageDiagnostics.diagnose('k')).toBe('present')
  })

  it('B9: diagnose only reads — no writes, no removals, memory and localStorage unchanged', async () => {
    const { simulated, secureStorage, storageDiagnostics } = setup({ k: 'vecchio' })
    // Memoria con un valore diverso da localStorage: scritto mentre localStorage non era disponibile.
    simulated.state.available = false
    await secureStorage.setItem('k', 'nuovo')
    simulated.state.available = true

    const backingBefore = [...simulated.backing.entries()]
    const callsBefore = { ...simulated.calls }

    const outcomes = [
      await storageDiagnostics.diagnose('k'),
      await storageDiagnostics.diagnose('z'),
    ]
    simulated.state.available = false
    outcomes.push(await storageDiagnostics.diagnose('k'), await storageDiagnostics.diagnose('z'))
    simulated.state.available = true
    simulated.state.getError = new Error('lettura simulata fallita')
    outcomes.push(await storageDiagnostics.diagnose('z'))
    simulated.state.getError = null

    expect(outcomes).toEqual(['present', 'absent', 'present', 'unreadable', 'unreadable'])
    expect(simulated.calls).toEqual(callsBefore)
    expect([...simulated.backing.entries()]).toEqual(backingBefore)

    // La memoria contiene ancora 'nuovo' e nessuna voce per 'z'; localStorage ancora 'vecchio'.
    expect(await secureStorage.getItem('k')).toBe('vecchio')
    expect(await secureStorage.getItem('z')).toBeNull()
    simulated.state.available = false
    expect(await secureStorage.getItem('k')).toBe('nuovo')
    expect(await secureStorage.getItem('z')).toBeNull()

    // Stesse condizioni, stesso esito.
    expect(await storageDiagnostics.diagnose('k')).toBe('present')
  })

  it('B11: two separate constructions do not share their memory', async () => {
    const first = setup()
    const second = createWebStorageAdapters(first.simulated.getStorage)
    first.simulated.state.available = false
    await first.secureStorage.setItem('k', 'nuovo')

    expect(await first.storageDiagnostics.diagnose('k')).toBe('present')
    expect(await second.storageDiagnostics.diagnose('k')).toBe('unreadable')
  })
})

describe('storageDiagnostics: osservatore interno', () => {
  it('B10a: localStorage unavailable → one storage_unavailable event without errorName', async () => {
    const events: unknown[] = []
    const { simulated, storageDiagnostics } = setup({}, (event) => events.push(event))
    simulated.state.available = false

    expect(await storageDiagnostics.diagnose('k')).toBe('unreadable')
    expect(events).toHaveLength(1)
    expectSafeEvent(events[0], 'storage_unavailable')
  })

  it('B10b: localStorage access that throws → one storage_unavailable event without errorName', async () => {
    const events: unknown[] = []
    const { simulated, storageDiagnostics } = setup({}, (event) => events.push(event))
    simulated.state.accessError = sensitiveError()

    expect(await storageDiagnostics.diagnose('k')).toBe('unreadable')
    expect(events).toHaveLength(1)
    expectSafeEvent(events[0], 'storage_unavailable')
  })

  it('B10c: a localStorage read that throws → one storage_read_failed event without errorName', async () => {
    const events: unknown[] = []
    const { simulated, storageDiagnostics } = setup({ k: 'segnaposto-valore' }, (event) =>
      events.push(event),
    )
    simulated.state.getError = sensitiveError()

    expect(await storageDiagnostics.diagnose('k')).toBe('unreadable')
    expect(events).toHaveLength(1)
    expectSafeEvent(events[0], 'storage_read_failed')
  })

  it('B10d: a value that is neither text nor null → one unexpected event with errorName "number"', async () => {
    const events: unknown[] = []
    const { simulated, storageDiagnostics } = setup({}, (event) => events.push(event))
    simulated.state.anomalousValue = 42

    expect(await storageDiagnostics.diagnose('k')).toBe('unreadable')
    expect(events).toHaveLength(1)
    expectSafeEvent(events[0], 'unexpected', 'number')
  })

  it('B10e: an observer that throws does not change the outcome nor the state', async () => {
    const observer = vi.fn(() => {
      throw sensitiveError()
    })
    const { simulated, storageDiagnostics } = setup({}, observer)
    simulated.state.available = false

    await expect(storageDiagnostics.diagnose('k')).resolves.toBe('unreadable')
    expect(observer).toHaveBeenCalledTimes(1)
    expect(simulated.calls).toEqual({ setItem: 0, removeItem: 0 })
    expect(simulated.backing.size).toBe(0)
  })

  it('B10f: without an observer the outcomes are the same and nothing is written to the console', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    )
    const { simulated, storageDiagnostics } = setup()

    simulated.state.available = false
    expect(await storageDiagnostics.diagnose('k')).toBe('unreadable')
    simulated.state.available = true
    simulated.state.getError = sensitiveError()
    expect(await storageDiagnostics.diagnose('k')).toBe('unreadable')
    simulated.state.getError = null
    simulated.state.anomalousValue = 42
    expect(await storageDiagnostics.diagnose('k')).toBe('unreadable')

    for (const spy of spies) expect(spy).not.toHaveBeenCalled()
  })

  it('B10g: every event contains only operation, category and errorName, never sensitive data', async () => {
    const events: unknown[] = []
    const { simulated, storageDiagnostics } = setup({ k: 'segnaposto-valore' }, (event) =>
      events.push(event),
    )

    simulated.state.accessError = sensitiveError()
    await storageDiagnostics.diagnose('k')
    simulated.state.accessError = null
    simulated.state.getError = sensitiveError()
    await storageDiagnostics.diagnose('k')
    simulated.state.getError = null
    simulated.state.anomalousValue = { token: 'segnaposto-valore', error: sensitiveError() }
    await storageDiagnostics.diagnose('k')

    expect(events).toHaveLength(3)
    expectSafeEvent(events[0], 'storage_unavailable')
    expectSafeEvent(events[1], 'storage_read_failed')
    expectSafeEvent(events[2], 'unexpected', 'object')
  })

  it('B10h: key in memory with a localStorage access that throws → present and no event', async () => {
    const observer = vi.fn()
    const { simulated, secureStorage, storageDiagnostics } = setup({}, observer)
    simulated.state.available = false
    await secureStorage.setItem('k', 'nuovo')
    simulated.state.available = true
    simulated.state.accessError = new Error('accesso bloccato')

    expect(await storageDiagnostics.diagnose('k')).toBe('present')
    expect(observer).not.toHaveBeenCalled()
  })

  it('B10i: present and absent outcomes never notify the observer', async () => {
    const observer = vi.fn()
    const { storageDiagnostics } = setup({ k: 'vecchio' }, observer)

    expect(await storageDiagnostics.diagnose('k')).toBe('present')
    expect(await storageDiagnostics.diagnose('z')).toBe('absent')
    expect(observer).not.toHaveBeenCalled()
  })

  it('B10m-a: a rejected promise returned by the observer is contained', async () => {
    const observer = vi.fn(() => Promise.reject(sensitiveError()))
    const { simulated, storageDiagnostics } = setup({}, observer)
    simulated.state.anomalousValue = 42

    const reasons = await collectUnhandledRejections(async () => {
      await expect(storageDiagnostics.diagnose('k')).resolves.toBe('unreadable')
    })

    expect(observer).toHaveBeenCalledTimes(1)
    expect(reasons).toEqual([])
    expect(simulated.calls).toEqual({ setItem: 0, removeItem: 0 })
  })

  it.each([
    [
      'a then that rejects',
      () => ({
        then: (_onFulfilled: (value: unknown) => void, onRejected: (reason: unknown) => void) => {
          onRejected(sensitiveError())
        },
      }),
    ],
    [
      'a then that throws',
      () => ({
        then: () => {
          throw sensitiveError()
        },
      }),
    ],
    [
      'a then getter that throws',
      () =>
        Object.defineProperty({}, 'then', {
          get: () => {
            throw sensitiveError()
          },
        }),
    ],
    ['a then that never settles', () => ({ then: () => undefined })],
  ])('B10m-b: an anomalous thenable (%s) is contained', async (_label, makeThenable) => {
    const observer = vi.fn(makeThenable)
    const { simulated, storageDiagnostics } = setup({}, observer)
    simulated.state.available = false

    const reasons = await collectUnhandledRejections(async () => {
      await expect(storageDiagnostics.diagnose('k')).resolves.toBe('unreadable')
    })

    expect(observer).toHaveBeenCalledTimes(1)
    expect(reasons).toEqual([])
  })

  it('B10n: an observer that calls diagnose once more gets a deterministic number of notifications', async () => {
    // Il contatore cresce PRIMA del richiamo: la diagnosi interna notifica in modo sincrono, quindi
    // una guardia basata sulla promessa interna (assegnata solo dopo) non fermerebbe la ricorsione.
    let notifications = 0
    let nested: Promise<unknown> | undefined
    const observer = vi.fn<StorageDiagnosticsObserver>(() => {
      notifications += 1
      if (notifications === 1) nested = adapters.storageDiagnostics.diagnose('k')
    })
    const simulated = createControllableStorage()
    const adapters = createWebStorageAdapters(simulated.getStorage, { observer })
    simulated.state.available = false

    const outer = await adapters.storageDiagnostics.diagnose('k')

    expect(outer).toBe('unreadable')
    expect(nested).toBeDefined()
    expect(await nested).toBe('unreadable')
    expect(observer).toHaveBeenCalledTimes(2)
    expect(simulated.calls).toEqual({ setItem: 0, removeItem: 0 })
  })

  it('B10o: an options.observer getter that throws cannot make diagnose fail nor change its outcome', async () => {
    const simulated = createControllableStorage({ k: 'vecchio' })
    let reads = 0
    const options = Object.defineProperty({}, 'observer', {
      get: () => {
        reads += 1
        throw sensitiveError()
      },
    })
    const { storageDiagnostics } = createWebStorageAdapters(simulated.getStorage, options)

    // Esito present: nessuna notifica, il getter non viene nemmeno letto.
    expect(await storageDiagnostics.diagnose('k')).toBe('present')
    expect(reads).toBe(0)

    // Esito unreadable: il getter viene letto, lancia, e diagnose non lancia né cambia esito.
    simulated.state.available = false
    let pending: Promise<unknown> | undefined
    expect(() => {
      pending = storageDiagnostics.diagnose('k')
    }).not.toThrow()
    await expect(pending).resolves.toBe('unreadable')
    expect(reads).toBe(1)
    expect(simulated.calls).toEqual({ setItem: 0, removeItem: 0 })
  })

  it('B10p: a native rejected Promise with an overridden then leaves no unhandled rejection', async () => {
    // Promise nativa rifiutata con `then` sovrascritto sull'istanza: non registra nessun gestore.
    const observer = vi.fn(() =>
      Object.defineProperty(Promise.reject(sensitiveError()), 'then', { value: () => undefined }),
    )
    const { simulated, storageDiagnostics } = setup({}, observer)
    simulated.state.available = false

    const reasons = await collectUnhandledRejections(async () => {
      await expect(storageDiagnostics.diagnose('k')).resolves.toBe('unreadable')
    })

    expect(observer).toHaveBeenCalledTimes(1)
    expect(reasons).toEqual([])
  })
})
