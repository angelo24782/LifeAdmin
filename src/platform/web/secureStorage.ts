import type { SecureStorage, StorageDiagnosticsPort, StorageKeyDiagnosis } from '../ports'

/**
 * Evento dell'osservatore diagnostico (solo implementazione Web, SPECIFICA §23.12 G.14). Contiene
 * soltanto l'operazione, la categoria e, per `unexpected`, un nome generico: mai il valore della
 * chiave, messaggi, stack, oggetti errore, token o dati personali.
 */
export interface StorageDiagnosticsEvent {
  readonly operation: 'diagnose'
  readonly category: 'storage_unavailable' | 'storage_read_failed' | 'unexpected'
  /** Solo per `unexpected`: `typeof` del valore anomalo, oppure `'unknown'` per un'eccezione. */
  readonly errorName?: string
}

/**
 * Osservatore facoltativo delle diagnosi `unreadable`. Il valore restituito è ignorato; eccezioni e
 * promesse rifiutate sono contenute e non cambiano mai l'esito né lo stato dello storage.
 */
export type StorageDiagnosticsObserver = (event: StorageDiagnosticsEvent) => unknown

export interface WebStorageAdaptersOptions {
  readonly observer?: StorageDiagnosticsObserver
}

/** Storage della sessione e porta diagnostica, con la stessa memoria interna di ripiego. */
export interface WebStorageAdapters {
  readonly secureStorage: SecureStorage
  readonly storageDiagnostics: StorageDiagnosticsPort
}

type DiagnosticsCategory = StorageDiagnosticsEvent['category']

interface Diagnosis {
  readonly outcome: StorageKeyDiagnosis
  readonly category?: DiagnosticsCategory
  readonly errorName?: string
}

/**
 * Crea lo storage Web della sessione e la porta diagnostica (N1a, SPECIFICA §23.12 G.14), che
 * condividono la stessa memoria interna di ripiego.
 *
 * `secureStorage` mantiene il comportamento di sempre: `localStorage` (default di supabase-js,
 * mitigato da CSP) e, se lo storage non è disponibile (modalità privata, accesso bloccato),
 * ripiego su memoria di processo. Le divergenze tra memoria e `localStorage` restano come sono
 * (la loro correzione è N1c, non approvata).
 *
 * `storageDiagnostics.diagnose(key)` legge soltanto: `present` se la chiave è nella memoria o in
 * `localStorage`; `absent` solo se la memoria non ha la chiave e `localStorage` è stato letto con
 * successo con `null`; `unreadable` in ogni altro caso. Non scrive, non espone valori, non rifiuta.
 */
export function createWebStorageAdapters(
  getStorage: () => Storage | undefined = () => safeLocalStorage(),
  options: WebStorageAdaptersOptions = {},
): WebStorageAdapters {
  const memory = new Map<string, string>()

  const secureStorage: SecureStorage = {
    getItem(key) {
      try {
        const storage = getStorage()
        return Promise.resolve(storage ? storage.getItem(key) : (memory.get(key) ?? null))
      } catch {
        return Promise.resolve(memory.get(key) ?? null)
      }
    },
    setItem(key, value) {
      try {
        const storage = getStorage()
        if (storage) {
          storage.setItem(key, value)
          return Promise.resolve()
        }
      } catch {
        // ripiego su memoria
      }
      memory.set(key, value)
      return Promise.resolve()
    },
    removeItem(key) {
      memory.delete(key)
      try {
        getStorage()?.removeItem(key)
      } catch {
        // niente da rimuovere
      }
      return Promise.resolve()
    },
  }

  /** Regole 1–5 di G.14, nell'ordine. La regola 6 (anomalie) è gestita qui e in `diagnose`. */
  function readDiagnosis(key: string): Diagnosis {
    if (memory.has(key)) return { outcome: 'present' }

    let storage: Storage | undefined
    try {
      storage = getStorage()
    } catch {
      return { outcome: 'unreadable', category: 'storage_unavailable' }
    }
    if (!storage) return { outcome: 'unreadable', category: 'storage_unavailable' }

    let value: unknown
    try {
      value = storage.getItem(key)
    } catch {
      return { outcome: 'unreadable', category: 'storage_read_failed' }
    }
    if (value === null) return { outcome: 'absent' }
    if (typeof value === 'string') return { outcome: 'present' }
    return { outcome: 'unreadable', category: 'unexpected', errorName: typeof value }
  }

  const storageDiagnostics: StorageDiagnosticsPort = {
    diagnose(key) {
      let diagnosis: Diagnosis
      try {
        diagnosis = readDiagnosis(key)
      } catch {
        // Difesa contro difetti di programmazione: nessuna proprietà dell'errore viene letta.
        diagnosis = { outcome: 'unreadable', category: 'unexpected', errorName: 'unknown' }
      }
      // L'esito è fissato: la notifica non può più cambiarlo. Anche la lettura di
      // `options.observer` avviene dentro la notifica protetta.
      if (diagnosis.category !== undefined) {
        notifyObserver(options, diagnosis.category, diagnosis.errorName)
      }
      return Promise.resolve(diagnosis.outcome)
    },
  }

  return { secureStorage, storageDiagnostics }
}

/**
 * Web: `localStorage` (default di supabase-js, mitigato da CSP). Se lo storage non è disponibile
 * (modalità privata, accesso bloccato) si ripiega su memoria di processo: la sessione dura
 * finché la pagina resta aperta, ma l'app non si rompe.
 */
export function createWebSecureStorage(
  getStorage: () => Storage | undefined = () => safeLocalStorage(),
): SecureStorage {
  return createWebStorageAdapters(getStorage).secureStorage
}

/**
 * Notifica l'osservatore, se presente. Lettura di `options.observer`, costruzione dell'evento,
 * chiamata, eccezioni sincrone e rifiuti asincroni (anche di oggetti «thenable» anomali) sono
 * interamente contenuti: nessun errore esce di qui e nessun fallimento viene segnalato di nuovo.
 */
function notifyObserver(
  options: WebStorageAdaptersOptions,
  category: DiagnosticsCategory,
  errorName: string | undefined,
): void {
  try {
    const observer = options.observer
    if (observer === undefined) return
    const event: StorageDiagnosticsEvent = Object.freeze(
      errorName === undefined
        ? { operation: 'diagnose' as const, category }
        : { operation: 'diagnose' as const, category, errorName },
    )
    const result: unknown = observer(event)
    void absorbRejection(result)
  } catch {
    // La notifica non deve mai cambiare l'esito della diagnosi.
  }
}

/**
 * Attende il valore restituito dall'osservatore e ne contiene l'eventuale rifiuto (SPECIFICA
 * §23.12 G.14). `await` su una Promise nativa registra la reazione direttamente, senza usare la
 * sua proprietà `then`: anche una Promise con `then` sovrascritto non lascia rifiuti non gestiti.
 * Per un «thenable» qualsiasi, `then` che lancia o che rifiuta finisce nel `catch`. Questa
 * funzione non rifiuta mai.
 */
async function absorbRejection(value: unknown): Promise<void> {
  try {
    await value
  } catch {
    // Rifiuto dell'osservatore contenuto di proposito.
  }
}

function safeLocalStorage(): Storage | undefined {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}
