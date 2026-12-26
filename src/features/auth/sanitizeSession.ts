import type { Platform, StorageKeyDiagnosis } from '@/platform'
import { AUTH_STORAGE_KEY } from '@/shared/lib/supabaseClient'

/**
 * Bonifica preventiva della sessione salvata (SPECIFICA §20 M3, decisioni S3-D1…S3-D10), da
 * eseguire prima della creazione del client. Opera solo sulla chiave principale `AUTH_STORAGE_KEY`:
 * le chiavi accessorie restano ad auth-js (S3-D7).
 *
 * L'esito è una fotografia tecnica: non contiene mai valori dello storage né dettagli di errore e
 * non è evidenza per lo stato di autenticazione (S3-D5).
 */

/** Motivo tecnico della rimozione (S3-D9). */
export type SessionRemovalReason = 'invalid_json' | 'not_an_object' | 'invalid_fields'

/** Esito chiuso della bonifica (S3-D5). */
export type SanitizeSessionResult =
  | { readonly status: 'removed'; readonly reason: SessionRemovalReason }
  | {
      readonly status:
        | 'absent'
        | 'kept'
        | 'remove_failed'
        | 'removal_unconfirmed'
        | 'changed'
        | 'inconsistent'
        | 'unreadable'
    }

/** Almeno un carattere che ECMAScript non considera whitespace né terminatore di riga (S3-D8). */
const NON_WHITESPACE = /\S/

function isUsableToken(value: unknown): boolean {
  return typeof value === 'string' && NON_WHITESPACE.test(value)
}

/**
 * Classifica il valore grezzo senza modificarlo: `null` se la sessione è utilizzabile (S3-D8),
 * altrimenti il motivo di rimozione, nell'ordine di S3-D9.
 */
function classifySession(raw: string): SessionRemovalReason | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return 'invalid_json'
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return 'not_an_object'

  const session = parsed as Readonly<Record<string, unknown>>
  const usable =
    isUsableToken(session.access_token) &&
    isUsableToken(session.refresh_token) &&
    Number.isFinite(session.expires_at)
  return usable ? null : 'invalid_fields'
}

/**
 * Conserva la sessione utilizzabile senza riscriverla; rimuove quella inutilizzabile solo se alla
 * rilettura è ancora identica (S3-D4) e conferma la rimozione con una sola diagnosi (S3-D6).
 * La Promise non viene mai rifiutata: anche le eccezioni sincrone delle porte diventano un esito.
 */
export async function sanitizeSession(
  platform: Pick<Platform, 'secureStorage' | 'storageDiagnostics'>,
): Promise<SanitizeSessionResult> {
  // S3-D3 e S3-D10: se la prima diagnosi fallisce non si fa nessun'altra chiamata.
  let initial: StorageKeyDiagnosis
  try {
    initial = await platform.storageDiagnostics.diagnose(AUTH_STORAGE_KEY)
  } catch {
    return { status: 'unreadable' }
  }
  if (initial === 'absent') return { status: 'absent' }
  if (initial !== 'present') return { status: 'unreadable' }

  let raw: unknown
  try {
    raw = await platform.secureStorage.getItem(AUTH_STORAGE_KEY)
  } catch {
    return { status: 'unreadable' }
  }
  if (raw === null) return { status: 'inconsistent' }
  if (typeof raw !== 'string') return { status: 'unreadable' }

  const reason = classifySession(raw)
  if (reason === null) return { status: 'kept' }

  let current: unknown
  try {
    current = await platform.secureStorage.getItem(AUTH_STORAGE_KEY)
  } catch {
    return { status: 'unreadable' }
  }
  if (current !== null && typeof current !== 'string') return { status: 'unreadable' }
  if (current !== raw) return { status: 'changed' }

  // Nessun `await` tra il confronto qui sopra e la chiamata a `removeItem` (S3-D4).
  try {
    await platform.secureStorage.removeItem(AUTH_STORAGE_KEY)
  } catch {
    // L'esito della rimozione è ignorato: decide solo la diagnosi finale (S3-D6).
  }

  try {
    const final = await platform.storageDiagnostics.diagnose(AUTH_STORAGE_KEY)
    if (final === 'absent') return { status: 'removed', reason }
    if (final === 'present') return { status: 'remove_failed' }
  } catch {
    // Esistenza della chiave non determinabile.
  }
  return { status: 'removal_unconfirmed' }
}
