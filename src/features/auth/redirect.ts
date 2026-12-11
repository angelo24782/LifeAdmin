/**
 * Validazione del parametro `redirect` (SPECIFICA §20 M3, decisioni D-1…D-5 del 2026-12-11).
 *
 * `safeRedirect` è una funzione pura: non lancia eccezioni, non legge il router né il browser e
 * restituisce sempre un percorso interno ammesso. Qualsiasi valore non valido produce il ripiego `/`.
 *
 * Scelte di sicurezza (vedi §20 M3):
 * - si confronta la stringa **grezza** con una whitelist esatta e si restituisce l'input invariato;
 * - nessuna trasformazione: niente `trim()`, niente decodifica percentuale, niente normalizzazione
 *   Unicode, niente `new URL()` (che toglie tab e a capo, normalizza `.`/`..` e può trasformare
 *   `/..//evil.com` in `//evil.com`);
 * - le espressioni sono ancorate, senza flag `i` (con `/iu` la `ſ` U+017F corrisponderebbe a `s`)
 *   né `m`, e senza ripetizioni annidate (nessun rischio ReDoS);
 * - le pagine di autenticazione non sono in whitelist, quindi non possono causare cicli.
 */

/** Percorso di ripiego per ogni valore non valido (D-2). */
const FALLBACK_PATH = '/'

/** Percorsi fissi ammessi (D-1): sensibili alle maiuscole, senza slash finale (D-5). */
const FIXED_PATH = /^\/(?:dashboard|items|settings)?$/

/** `/items/<uuid>`: UUID esadecimale 8-4-4-4-12, maiuscole e minuscole, versione non verificata. */
const ITEM_PATH =
  /^\/items\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

/**
 * Restituisce `value` invariato se è un percorso ammesso, altrimenti `/`.
 *
 * Accetta `unknown` perché `route.query.redirect` può essere `string`, `null`, un array (parametro
 * ripetuto) o `undefined`: tutto ciò che non è una stringa produce `/` (D-3, mai il primo elemento).
 */
export function safeRedirect(value: unknown): string {
  if (typeof value !== 'string') return FALLBACK_PATH
  return FIXED_PATH.test(value) || ITEM_PATH.test(value) ? value : FALLBACK_PATH
}
