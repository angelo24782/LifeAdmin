import { createClient, type SupabaseClient } from '@supabase/supabase-js'

import type { PlatformName, SecureStorage } from '@/platform'
import type { Database } from '@/shared/types/database'

export type AppSupabaseClient = SupabaseClient<Database>

/** Chiave sotto cui supabase-js salva la sessione (SPECIFICA §23.3). */
export const AUTH_STORAGE_KEY = 'lifeadmin.auth.session'

export interface SupabaseClientOptions {
  readonly url: string
  /** Chiave pubblica (anon). La `service_role` NON deve mai arrivare qui. */
  readonly anonKey: string
  /** Storage della sessione: localStorage sul Web, Keychain/Keystore sulle app (porta `platform`). */
  readonly storage: SecureStorage
  readonly platform: PlatformName
  readonly appVersion: string
  /**
   * Avvio differito (SPECIFICA §23.12 G.13, variante (e)). Con `true` si passa
   * `skipAutoInitialize: true` ad auth-js: il client NON chiama da solo `initialize()` alla
   * creazione, così l'app può sottoscriversi a `onAuthStateChange` e chiamare `initialize()`
   * quando vuole. Con `false` o assente il comportamento è invariato.
   *
   * Non è un blocco di auth-js:
   *  - i metodi pubblici di auth-js restano utilizzabili anche se `initialize()` non è stato
   *    eseguito: leggono la sessione dallo storage e, se è scaduta, tentano il refresh, ma senza il
   *    recupero e gli eventi propri di `initialize()` (per esempio il `SIGNED_IN` iniziale);
   *  - la sottoscrizione interna di supabase-js può provocare già alla creazione del client la
   *    lettura della sessione e, con una sessione scaduta, un tentativo di refresh (G.13, Test 1);
   *  - quindi l'opzione non impedisce tutte le comunicazioni di rete: decide soltanto se
   *    `initialize()` parte da solo.
   */
  readonly deferInitialization?: boolean
}

/**
 * Crea il client Supabase tipizzato (SPECIFICA §23.3, §23.10).
 *  - sessione su storage iniettato, flusso PKCE, nessuna lettura dei token dall'URL;
 *  - header `x-app-version` / `x-app-platform` su ogni richiesta, per misurare l'adozione per
 *    versione e decidere quando rimuovere API obsolete.
 */
export function createSupabaseClient(options: SupabaseClientOptions): AppSupabaseClient {
  return createClient<Database>(options.url, options.anonKey, {
    auth: {
      flowType: 'pkce',
      detectSessionInUrl: false,
      persistSession: true,
      autoRefreshToken: true,
      storage: options.storage,
      storageKey: AUTH_STORAGE_KEY,
      // Passata solo se attiva: con il default l'oggetto `auth` resta identico a prima.
      ...(options.deferInitialization === true ? { skipAutoInitialize: true } : {}),
    },
    global: {
      headers: {
        'x-app-version': options.appVersion,
        'x-app-platform': options.platform,
      },
    },
  })
}
