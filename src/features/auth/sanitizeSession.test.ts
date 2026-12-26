import ts from 'typescript'
import { describe, expect, it } from 'vitest'

import type { Platform, StorageKeyDiagnosis } from '@/platform'
import { createFakePlatform } from '@/platform/fake'
import { createWebStorageAdapters } from '@/platform/web/secureStorage'
import { AUTH_STORAGE_KEY } from '@/shared/lib/supabaseClient'

import {
  sanitizeSession,
  type SanitizeSessionResult,
  type SessionRemovalReason,
} from './sanitizeSession'
import source from './sanitizeSession.ts?raw'

/**
 * `sanitizeSession` (SPECIFICA §20 M3, decisioni S3-D1…S3-D10). I caratteri invisibili sono scritti
 * solo come sequenze di escape.
 */

const ACCESS = 'segnaposto-access'
const REFRESH = 'segnaposto-refresh'
const BASE = { access_token: ACCESS, refresh_token: REFRESH, expires_at: 1_900_000_000 }
const VALID = JSON.stringify(BASE)

const withFields = (fields: Record<string, unknown>): string =>
  JSON.stringify({ ...BASE, ...fields })

const without = (field: keyof typeof BASE): string =>
  JSON.stringify(Object.fromEntries(Object.entries(BASE).filter(([key]) => key !== field)))

/** Testo JSON con `expires_at` scritto letteralmente (per valori non producibili da `stringify`). */
const withExpiryText = (text: string): string =>
  `{"access_token":"${ACCESS}","refresh_token":"${REFRESH}","expires_at":${text}}`

async function runOnFake(raw: string) {
  const platform = createFakePlatform()
  await platform.secureStorage.setItem(AUTH_STORAGE_KEY, raw)
  const result = await sanitizeSession(platform)
  return { result, stored: platform.storageContents.get(AUTH_STORAGE_KEY) }
}

async function expectKept(raw: string): Promise<void> {
  const { result, stored } = await runOnFake(raw)
  expect(result).toStrictEqual({ status: 'kept' })
  expect(stored).toBe(raw)
}

async function expectRemoved(raw: string, reason: SessionRemovalReason): Promise<void> {
  const { result, stored } = await runOnFake(raw)
  expect(result).toStrictEqual({ status: 'removed', reason })
  expect(stored).toBeUndefined()
}

/** Comportamento di una singola chiamata a una porta. */
type Step = () => Promise<unknown>

const resolves =
  (value: unknown): Step =>
  () =>
    Promise.resolve(value)
const rejects: Step = () => Promise.reject(new Error('segnaposto-errore'))
const throws: Step = () => {
  throw new Error('segnaposto-errore')
}

interface Script {
  readonly diagnose?: readonly Step[]
  readonly getItem?: readonly Step[]
  readonly removeItem?: Step
}

/**
 * Piattaforma comandata da copione che registra in ordine ogni chiamata. Una chiamata oltre il
 * copione fallisce, e resta comunque registrata in `calls`.
 */
function scripted(script: Script) {
  const calls: string[] = []
  const diagnoses = [...(script.diagnose ?? [])]
  const reads = [...(script.getItem ?? [])]
  const next = (step: Step | undefined): Promise<unknown> => (step ?? throws)()

  const platform: Pick<Platform, 'secureStorage' | 'storageDiagnostics'> = {
    storageDiagnostics: {
      diagnose: (key) => {
        calls.push(`diagnose:${key}`)
        return next(diagnoses.shift()) as Promise<StorageKeyDiagnosis>
      },
    },
    secureStorage: {
      getItem: (key) => {
        calls.push(`getItem:${key}`)
        return next(reads.shift()) as Promise<string | null>
      },
      setItem: (key) => {
        calls.push(`setItem:${key}`)
        return Promise.resolve()
      },
      removeItem: (key) => {
        calls.push(`removeItem:${key}`)
        return next(script.removeItem) as Promise<void>
      },
    },
  }

  return { platform, calls }
}

const DIAGNOSE = `diagnose:${AUTH_STORAGE_KEY}`
const GET = `getItem:${AUTH_STORAGE_KEY}`
const REMOVE = `removeItem:${AUTH_STORAGE_KEY}`
const FULL_REMOVAL = [DIAGNOSE, GET, GET, REMOVE, DIAGNOSE]
const INVALID = '{non json'

/** Copione del percorso completo di rimozione, con sostituzioni mirate. */
function removalScript(overrides: Script = {}): Script {
  return {
    diagnose: [resolves('present'), resolves('absent')],
    getItem: [resolves(INVALID), resolves(INVALID)],
    removeItem: resolves(undefined),
    ...overrides,
  }
}

/**
 * S3-D4 vieta attese fra il confronto della rilettura e `removeItem`, ma il confronto non passa da
 * nessuna porta: dall'esterno un'attesa subito prima e una subito dopo sono indistinguibili. Per
 * agganciare il momento esatto si esegue il sorgente reale con il solo confronto sostituito da
 * `__differs`, che segna il punto e accoda un microtask: se gira prima di `removeItem`, fra i due
 * è stato ceduto il turno.
 */
function instrumentedSanitizeSession(calls: string[]): typeof sanitizeSession {
  const comparison = 'current !== raw'
  const occurrences = source.split(comparison).length - 1
  if (occurrences !== 1) {
    throw new Error(`Atteso un solo "${comparison}" nel sorgente, trovati: ${String(occurrences)}`)
  }

  const { outputText } = ts.transpileModule(source.replace(comparison, '__differs(current, raw)'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const load = (name: string): unknown => {
    if (name === '@/shared/lib/supabaseClient') return { AUTH_STORAGE_KEY }
    throw new Error(`Modulo non previsto: ${name}`)
  }
  const differs = (current: unknown, raw: unknown): boolean => {
    calls.push('confronto')
    queueMicrotask(() => calls.push('turno-ceduto'))
    return current !== raw
  }
  const moduleExports: { sanitizeSession?: typeof sanitizeSession } = {}
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- valuta solo il sorgente del modulo in prova
  const evaluate = new Function('require', 'exports', '__differs', outputText) as (
    require: typeof load,
    exports: typeof moduleExports,
    __differs: typeof differs,
  ) => void
  evaluate(load, moduleExports, differs)
  if (!moduleExports.sanitizeSession) throw new Error('sanitizeSession non esportata')
  return moduleExports.sanitizeSession
}

describe('sanitizeSession: chiave assente o illeggibile', () => {
  it('restituisce absent con storage vuoto', async () => {
    await expect(sanitizeSession(createFakePlatform())).resolves.toStrictEqual({ status: 'absent' })
  })

  it('restituisce unreadable con diagnosi unreadable e non tocca il valore', async () => {
    const platform = createFakePlatform()
    await platform.secureStorage.setItem(AUTH_STORAGE_KEY, INVALID)
    platform.setStorageUnreadable(true)

    await expect(sanitizeSession(platform)).resolves.toStrictEqual({ status: 'unreadable' })
    expect(platform.storageContents.get(AUTH_STORAGE_KEY)).toBe(INVALID)
  })
})

describe('sanitizeSession: sessione valida conservata (S3-D2, S3-D8)', () => {
  it.each<[string, string]>([
    ['sessione minima, senza user', VALID],
    ['expires_at zero', withFields({ expires_at: 0 })],
    ['expires_at negativo', withFields({ expires_at: -1 })],
    ['expires_at passato', withFields({ expires_at: 1 })],
    ['expires_at futuro', withFields({ expires_at: 4_000_000_000 })],
    ['expires_at decimale', withFields({ expires_at: 1.5 })],
    ['user nullo', withFields({ user: null })],
    ['user di tipo inatteso', withFields({ user: 'x' })],
    [
      'proprietà non controllate e aggiuntive',
      withFields({
        token_type: 7,
        expires_in: 'x',
        provider_token: null,
        provider_refresh_token: '',
        extra: { a: [1] },
      }),
    ],
    ['token con spazi attorno', withFields({ access_token: '  a  ', refresh_token: '\tb\n' })],
    [
      'token con whitespace Unicode attorno',
      withFields({ access_token: '\u00a0a\u3000', refresh_token: '\ufeffb\u2028\u2029' }),
    ],
    ['token con caratteri non whitespace U+200B', withFields({ access_token: '\u200b' })],
    [
      'spazi JSON ammessi',
      ` \t\r\n{ \t\r\n"access_token" :\t"a",\n"refresh_token":\r"b" , "expires_at": 1 }\r\n\t `,
    ],
    [
      'formattazione e ordine originali',
      `{"expires_at":1e3,"refresh_token":"b","access_token":"\\u0061"}`,
    ],
  ])('conserva %s byte per byte', async (_name, raw) => {
    await expectKept(raw)
  })
})

describe('sanitizeSession: invalid_json (S3-D1, S3-D2)', () => {
  it.each<[string, string]>([
    ['BOM iniziale', `\ufeff${VALID}`],
    ['valore vuoto', ''],
    ['soli spazi JSON', ' \t\r\n'],
    ['testo malformato', INVALID],
    ['JSON troncato', VALID.slice(0, -1)],
    ['virgola finale', '{"a":1,}'],
    ['form feed fuori dalle stringhe', `\f${VALID}`],
    ['vertical tab fuori dalle stringhe', `${VALID}\v`],
    ['NBSP fuori dalle stringhe', `\u00a0${VALID}`],
    ['separatore di riga Unicode fuori dalle stringhe', `${VALID}\u2028`],
    ['carattere di controllo dentro una stringa', '{"a":"\u0001"}'],
    ['letterale Infinity', withExpiryText('Infinity')],
    ['letterale NaN', withExpiryText('NaN')],
  ])('rimuove: %s', async (_name, raw) => {
    await expectRemoved(raw, 'invalid_json')
  })
})

describe('sanitizeSession: not_an_object', () => {
  it.each<[string, string]>([
    ['null', 'null'],
    ['array vuoto', '[]'],
    ['array con una sessione', `[${VALID}]`],
    ['stringa', '"abc"'],
    ['stringa che contiene una sessione', JSON.stringify(VALID)],
    ['numero', '42'],
    ['true', 'true'],
    ['false', 'false'],
  ])('rimuove: %s', async (_name, raw) => {
    await expectRemoved(raw, 'not_an_object')
  })
})

const BLANK_TOKENS: readonly (readonly [string, string])[] = [
  ['vuoto', ''],
  ['spazio', ' '],
  ['tab e a capo', '\t\n\r'],
  ['vertical tab e form feed', '\v\f'],
  ['U+00A0', '\u00a0'],
  ['U+1680', '\u1680'],
  ['U+2000-U+200A', '\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a'],
  ['U+2028', '\u2028'],
  ['U+2029', '\u2029'],
  ['U+202F', '\u202f'],
  ['U+205F', '\u205f'],
  ['U+3000', '\u3000'],
  ['U+FEFF', '\ufeff'],
]

const WRONG_TOKEN_TYPES: readonly (readonly [string, unknown])[] = [
  ['null', null],
  ['numero', 1],
  ['booleano', true],
  ['array', ['a']],
  ['oggetto', { a: 'a' }],
]

describe('sanitizeSession: invalid_fields', () => {
  it('rimuove un oggetto vuoto', async () => {
    await expectRemoved('{}', 'invalid_fields')
  })

  it.each(['access_token', 'refresh_token', 'expires_at'] as const)(
    'rimuove se manca %s',
    async (field) => {
      await expectRemoved(without(field), 'invalid_fields')
    },
  )

  describe.each(['access_token', 'refresh_token'] as const)('%s', (field) => {
    it.each(WRONG_TOKEN_TYPES)('rimuove il tipo errato: %s', async (_name, value) => {
      await expectRemoved(withFields({ [field]: value }), 'invalid_fields')
    })

    it.each(BLANK_TOKENS)('rimuove il token di solo whitespace: %s', async (_name, value) => {
      await expectRemoved(withFields({ [field]: value }), 'invalid_fields')
    })
  })

  it.each<[string, string]>([
    ['stringa numerica', '"1900000000"'],
    ['null', 'null'],
    ['booleano', 'true'],
    ['array', '[1]'],
    ['oggetto', '{}'],
    ['infinito positivo', '1e400'],
    ['infinito negativo', '-1e400'],
  ])('rimuove expires_at: %s', async (_name, text) => {
    await expectRemoved(withExpiryText(text), 'invalid_fields')
  })

  it('non considera i campi annidati', async () => {
    await expectRemoved(JSON.stringify({ session: BASE }), 'invalid_fields')
  })
})

describe('sanitizeSession: sequenza delle chiamate', () => {
  it.each<[string, Step, 'absent' | 'unreadable']>([
    ['absent', resolves('absent'), 'absent'],
    ['unreadable', resolves('unreadable'), 'unreadable'],
    ['rifiuto (S3-D10)', rejects, 'unreadable'],
    ['eccezione sincrona (S3-D10)', throws, 'unreadable'],
  ])('si ferma alla prima diagnosi: %s', async (_name, step, status) => {
    const { platform, calls } = scripted({ diagnose: [step] })

    await expect(sanitizeSession(platform)).resolves.toStrictEqual({ status })
    expect(calls).toEqual([DIAGNOSE])
  })

  it.each<[string, Step, 'unreadable' | 'inconsistent' | 'kept']>([
    ['rifiuto', rejects, 'unreadable'],
    ['eccezione sincrona', throws, 'unreadable'],
    ['valore undefined', resolves(undefined), 'unreadable'],
    ['valore numerico', resolves(1), 'unreadable'],
    ['valore oggetto', resolves(BASE), 'unreadable'],
    ['null', resolves(null), 'inconsistent'],
    ['sessione valida', resolves(VALID), 'kept'],
  ])('si ferma alla prima lettura: %s', async (_name, step, status) => {
    const { platform, calls } = scripted({ diagnose: [resolves('present')], getItem: [step] })

    await expect(sanitizeSession(platform)).resolves.toStrictEqual({ status })
    expect(calls).toEqual([DIAGNOSE, GET])
  })

  it.each<[string, Step, 'unreadable' | 'changed']>([
    ['rifiuto', rejects, 'unreadable'],
    ['eccezione sincrona', throws, 'unreadable'],
    ['valore undefined', resolves(undefined), 'unreadable'],
    ['valore numerico', resolves(1), 'unreadable'],
    ['null', resolves(null), 'changed'],
    ['sessione valida comparsa nel frattempo', resolves(VALID), 'changed'],
    ['altro valore non valido', resolves('[]'), 'changed'],
    ['differenza di soli spazi', resolves(`${INVALID} `), 'changed'],
    ['stringa vuota', resolves(''), 'changed'],
  ])('non rimuove se la rilettura dà: %s', async (_name, step, status) => {
    const { platform, calls } = scripted({
      diagnose: [resolves('present')],
      getItem: [resolves(INVALID), step],
    })

    await expect(sanitizeSession(platform)).resolves.toStrictEqual({ status })
    expect(calls).toEqual([DIAGNOSE, GET, GET])
  })

  it.each<[SessionRemovalReason, string]>([
    ['invalid_json', INVALID],
    ['not_an_object', '[]'],
    ['invalid_fields', '{}'],
  ])('non cede il turno fra confronto e removeItem: %s (S3-D4)', async (reason, raw) => {
    const { platform, calls } = scripted(removalScript({ getItem: [resolves(raw), resolves(raw)] }))

    await expect(instrumentedSanitizeSession(calls)(platform)).resolves.toStrictEqual({
      status: 'removed',
      reason,
    })
    expect(calls).toEqual([DIAGNOSE, GET, GET, 'confronto', REMOVE, 'turno-ceduto', DIAGNOSE])
  })

  it.each<[string, Step]>([
    ['risolta', resolves(undefined)],
    ['rifiutata', rejects],
    ['che lancia', throws],
  ])('con rimozione %s decide solo la diagnosi finale', async (_name, removeItem) => {
    const confirmed = scripted(removalScript({ removeItem }))
    await expect(sanitizeSession(confirmed.platform)).resolves.toStrictEqual({
      status: 'removed',
      reason: 'invalid_json',
    })
    expect(confirmed.calls).toEqual(FULL_REMOVAL)

    const failed = scripted(
      removalScript({ removeItem, diagnose: [resolves('present'), resolves('present')] }),
    )
    await expect(sanitizeSession(failed.platform)).resolves.toStrictEqual({
      status: 'remove_failed',
    })
    expect(failed.calls).toEqual(FULL_REMOVAL)
  })

  it.each<[string, Step]>([
    ['unreadable', resolves('unreadable')],
    ['rifiuto', rejects],
    ['eccezione sincrona', throws],
  ])('restituisce removal_unconfirmed se la diagnosi finale dà: %s', async (_name, step) => {
    const { platform, calls } = scripted(removalScript({ diagnose: [resolves('present'), step] }))

    await expect(sanitizeSession(platform)).resolves.toStrictEqual({
      status: 'removal_unconfirmed',
    })
    expect(calls).toEqual(FULL_REMOVAL)
  })
})

describe('sanitizeSession: chiavi accessorie (S3-D7)', () => {
  const ACCESSORY: readonly (readonly [string, string])[] = [
    [`${AUTH_STORAGE_KEY}-code-verifier`, 'segnaposto-verifier'],
    [`${AUTH_STORAGE_KEY}-user`, '{non json'],
    ['altra-chiave', ''],
  ]

  it.each<[string, string | null, SanitizeSessionResult]>([
    ['chiave principale assente', null, { status: 'absent' }],
    ['sessione valida', VALID, { status: 'kept' }],
    ['rimozione per invalid_json', INVALID, { status: 'removed', reason: 'invalid_json' }],
    ['rimozione per not_an_object', '[]', { status: 'removed', reason: 'not_an_object' }],
    ['rimozione per invalid_fields', '{}', { status: 'removed', reason: 'invalid_fields' }],
  ])('restano intatte e non vengono passate alle porte: %s', async (_name, raw, expected) => {
    const platform = createFakePlatform()
    for (const [key, value] of ACCESSORY) await platform.secureStorage.setItem(key, value)
    if (raw !== null) await platform.secureStorage.setItem(AUTH_STORAGE_KEY, raw)

    const keys: string[] = []
    const written: string[] = []
    const spy = <T>(key: string, result: T): T => {
      keys.push(key)
      return result
    }
    const { secureStorage, storageDiagnostics } = platform
    const result = await sanitizeSession({
      secureStorage: {
        getItem: (key) => spy(key, secureStorage.getItem(key)),
        setItem: (key, value) => {
          written.push(key)
          return spy(key, secureStorage.setItem(key, value))
        },
        removeItem: (key) => spy(key, secureStorage.removeItem(key)),
      },
      storageDiagnostics: {
        diagnose: (key) => spy(key, storageDiagnostics.diagnose(key)),
      },
    })

    expect(result).toStrictEqual(expected)
    expect(new Set(keys)).toEqual(new Set([AUTH_STORAGE_KEY]))
    expect(written).toEqual([])
    for (const [key, value] of ACCESSORY) expect(platform.storageContents.get(key)).toBe(value)
  })
})

describe('sanitizeSession: adapter Web reale', () => {
  /** `Storage` simulato passato all'adapter reale: la rimozione può riuscire, lanciare o non agire. */
  function webSetup(raw: string, removal: 'ok' | 'throws' | 'ignored') {
    const backing = new Map<string, string>([[AUTH_STORAGE_KEY, raw]])
    const storage = {
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => void backing.set(key, value),
      removeItem: (key: string) => {
        if (removal === 'throws') throw new Error('rimozione simulata fallita')
        if (removal === 'ok') backing.delete(key)
      },
    } as unknown as Storage
    return { backing, adapters: createWebStorageAdapters(() => storage) }
  }

  it.each(['throws', 'ignored'] as const)(
    'restituisce remove_failed se la rimozione è %s',
    async (removal) => {
      const { backing, adapters } = webSetup(INVALID, removal)

      await expect(sanitizeSession(adapters)).resolves.toStrictEqual({ status: 'remove_failed' })
      expect(backing.get(AUTH_STORAGE_KEY)).toBe(INVALID)
    },
  )

  it('restituisce removed quando la rimozione riesce', async () => {
    const { backing, adapters } = webSetup('null', 'ok')

    await expect(sanitizeSession(adapters)).resolves.toStrictEqual({
      status: 'removed',
      reason: 'not_an_object',
    })
    expect(backing.has(AUTH_STORAGE_KEY)).toBe(false)
  })
})
