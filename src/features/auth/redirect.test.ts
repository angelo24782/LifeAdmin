import { describe, expect, it } from 'vitest'

import { safeRedirect } from './redirect'

const FALLBACK = '/'
const UUID_LOWER = '3f2b8c1e-9a4d-4e21-8c7a-1b2c3d4e5f60'
const UUID_UPPER = '3F2B8C1E-9A4D-4E21-8C7A-1B2C3D4E5F60'
const UUID_MIXED = '3f2B8c1E-9a4D-4e21-8C7a-1B2c3D4e5F60'

/** Verifica locale (indipendente dall'implementazione) che un valore sia nella whitelist. */
const UUID_PATH_PATTERN =
  /^\/items\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
function isWhitelisted(path: string): boolean {
  return ['/', '/dashboard', '/items', '/settings'].includes(path) || UUID_PATH_PATTERN.test(path)
}

describe('safeRedirect: percorsi validi', () => {
  it.each(['/', '/dashboard', '/items', '/settings'])('keeps %s unchanged', (path) => {
    expect(safeRedirect(path)).toBe(path)
  })

  it.each([
    ['lowercase', UUID_LOWER],
    ['uppercase', UUID_UPPER],
    ['mixed case', UUID_MIXED],
    ['nil UUID (version 0)', '00000000-0000-0000-0000-000000000000'],
    ['non standard version and variant', 'ffffffff-ffff-ffff-ffff-ffffffffffff'],
    ['version 7', '0190a5c3-8f2e-7c4b-9d1a-123456789abc'],
  ])('keeps /items/<uuid> unchanged (%s)', (_label, uuid) => {
    expect(safeRedirect(`/items/${uuid}`)).toBe(`/items/${uuid}`)
  })
})

describe('safeRedirect: input che non sono stringhe', () => {
  it.each([
    ['undefined', undefined],
    ['null', null],
    ['number', 0],
    ['NaN', Number.NaN],
    ['true', true],
    ['false', false],
    ['bigint', 1n],
    ['symbol', Symbol('/items')],
    ['function', () => '/items'],
    ['object', {}],
    ['object with toString', { toString: () => '/items' }],
    ['String object', new String('/items')],
    ['empty array', []],
    ['array with a valid path', ['/items']],
    ['array with two valid paths', ['/items', '/dashboard']],
    ['array with null', [null]],
    ['array with null and a valid path', [null, '/items']],
  ])('returns the fallback for %s', (_label, value) => {
    expect(safeRedirect(value)).toBe(FALLBACK)
  })

  it('returns the fallback for the empty string', () => {
    expect(safeRedirect('')).toBe(FALLBACK)
  })
})

describe('safeRedirect: URL esterni e prefissi pericolosi', () => {
  it.each([
    'https://evil.com',
    'HTTPS://evil.com',
    'http://evil.com/items',
    '//evil.com',
    '///evil.com',
    '////evil.com',
    '\\\\evil.com',
    '/\\evil.com',
    '\\/evil.com',
    '\\evil.com',
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'mailto:utente@example.com',
    'ftp://evil.com',
    'file:///etc/passwd',
    'lifeadmin://items',
    'evil.com',
    'items',
    'dashboard',
  ])('rejects %j', (value) => {
    expect(safeRedirect(value)).toBe(FALLBACK)
  })
})

describe('safeRedirect: spazi, caratteri di controllo e Unicode', () => {
  it.each([
    ['leading space', ' /items'],
    ['trailing space', '/items '],
    ['only a space', ' '],
    ['inner space', '/it ems'],
    ['leading tab', '\t/items'],
    ['inner tab', '/it\tems'],
    ['tab between slashes', '/\t/evil.com'],
    ['trailing newline', '/items\n'],
    ['newline between slashes', '/\n/evil.com'],
    ['leading newline', '\n/items'],
    ['trailing CR', '/items\r'],
    ['CRLF', '/items\r\n'],
    ['NUL', '/items\u0000'],
    ['leading NUL', '\u0000/items'],
    ['inner NUL', '/it\u0000ems'],
    ['DEL', '/items\u007f'],
    ['C0 control U+0001', '/items\u0001'],
    ['C1 control U+0085', '/items\u0085'],
    ['vertical tab', '/items\u000b'],
    ['form feed', '/items\u000c'],
    ['line separator U+2028', '/items\u2028'],
    ['paragraph separator U+2029', '/items\u2029'],
    ['BOM', '\ufeff/items'],
    ['no-break space', '\u00a0/items'],
    ['trailing no-break space', '/items\u00a0'],
    ['zero width space', '/ite\u200bms'],
    ['zero width joiner', '/ite\u200dms'],
    ['word joiner', '/items\u2060'],
    ['right-to-left override U+202E', '/\u202eitems'],
    ['left-to-right mark', '/items\u200e'],
    ['soft hyphen', '/ite\u00adms'],
    ['full-width solidus', '\uff0fevil.com'],
    ['full-width solidus after slash', '/\uff0fevil.com'],
    ['division slash', '/\u2215evil.com'],
    ['full-width reverse solidus', '/\uff3cevil.com'],
    ['Cyrillic a in dashboard', '/d\u0430shboard'],
    ['dotless i in items', '/\u0131tems'],
    ['long s in settings', '/\u017fettings'],
    ['Kelvin sign in a path', '/\u212aitems'],
    ['full-width i in items', '/\uff49tems'],
    ['Arabic-Indic digit in UUID', '/items/\u06633f2b8c1-9a4d-4e21-8c7a-1b2c3d4e5f60'],
    ['emoji', '/items/\u{1f600}'],
  ])('rejects %s', (_label, value) => {
    expect(safeRedirect(value)).toBe(FALLBACK)
  })
})

describe('safeRedirect: terminatori di riga finali (fine assoluta della stringa)', () => {
  // In JavaScript, senza il flag `m`, `$` coincide solo con la fine della stringa: non deve
  // quindi accettare un terminatore di riga finale (a differenza di altri motori di espressioni).
  const VALID_PATHS = [
    '/',
    '/dashboard',
    '/items',
    '/settings',
    `/items/${UUID_LOWER}`,
    `/items/${UUID_UPPER}`,
    `/items/${UUID_MIXED}`,
  ]
  const TERMINATORS: Array<[string, string]> = [
    ['LF', '\n'],
    ['CR', '\r'],
    ['CRLF', '\r\n'],
    ['LINE SEPARATOR U+2028', '\u2028'],
    ['PARAGRAPH SEPARATOR U+2029', '\u2029'],
    ['NEXT LINE U+0085', '\u0085'],
    ['vertical tab', '\u000b'],
    ['form feed', '\u000c'],
    ['two LF', '\n\n'],
    ['LF and text', '\nx'],
  ]
  const CASES = VALID_PATHS.flatMap((path) =>
    TERMINATORS.flatMap(([label, terminator]): Array<[string, string]> => [
      [`${path} + ${label}`, `${path}${terminator}`],
      [`${label} + ${path}`, `${terminator}${path}`],
    ]),
  )

  it.each(CASES)('rejects %s', (_label, value) => {
    expect(safeRedirect(value)).toBe(FALLBACK)
  })

  it.each(VALID_PATHS)('still accepts %s without any terminator', (path) => {
    expect(safeRedirect(path)).toBe(path)
  })

  it.each([
    '/dashboard\n',
    '/items\n',
    '/settings\r',
    `/items/${UUID_LOWER}\n`,
    `/items/${UUID_UPPER}\r`,
    `/items/${UUID_LOWER}\r\n`,
    `/items/${UUID_LOWER}\u2028`,
    `/items/${UUID_LOWER}\u2029`,
  ])('rejects the explicit case %j', (value) => {
    expect(safeRedirect(value)).toBe(FALLBACK)
  })
})

describe('safeRedirect: codifiche percentuali', () => {
  it.each([
    '/%2F%2Fevil.com',
    '/%2f%2fevil.com',
    '/%5Cevil.com',
    '/%5cevil.com',
    '%2F%2Fevil.com',
    '/%252F%252Fevil.com',
    '/%255Cevil.com',
    '/ite%6Ds',
    '/%69tems',
    '/items%2F',
    '/items%2f',
    '/items%00',
    '/items/%41',
    '/%2e%2e/items',
    '/%2E%2E/items',
    '/items/%2e%2e/dashboard',
    '/items%0d%0aX:1',
    '/items%20',
    '%2Fitems',
    '/%',
    '/items%',
  ])('rejects %j', (value) => {
    expect(safeRedirect(value)).toBe(FALLBACK)
  })

  it('rejects an otherwise valid UUID path with a percent sign inside the UUID', () => {
    expect(safeRedirect(`/items/3f2b8c1e-9a4d-4e21-8c7a-1b2c3d4e5f%30`)).toBe(FALLBACK)
    expect(safeRedirect(`/items/%33f2b8c1e-9a4d-4e21-8c7a-1b2c3d4e5f60`)).toBe(FALLBACK)
  })
})

describe('safeRedirect: slash ripetuti e segmenti . e ..', () => {
  it.each([
    '//',
    '//items',
    '//dashboard',
    '/items//x',
    '/items//',
    '///',
    '/..//evil.com',
    '/../items',
    '/..',
    '/.',
    '/./items',
    '/items/.',
    '/items/..',
    '/items/../../x',
    '/items/../dashboard',
    '/dashboard/../items',
    '/items/./' + UUID_LOWER,
    '/items/../items/' + UUID_LOWER,
    '/.../items',
    '/items/' + UUID_LOWER + '/..',
    '/items/' + UUID_LOWER + '/.',
  ])('rejects %j', (value) => {
    expect(safeRedirect(value)).toBe(FALLBACK)
  })
})

describe('safeRedirect: query string e hash', () => {
  it.each([
    '/?',
    '/#',
    '/?x=1',
    '/#a',
    '/items?x=1',
    '/items#a',
    '/items?',
    '/items#',
    '/items?redirect=https://evil.com',
    '/dashboard?',
    '/dashboard#',
    '/dashboard?x=1#a',
    '/settings?tab=profile',
    '/settings#top',
    `/items/${UUID_LOWER}?x=1`,
    `/items/${UUID_LOWER}#a`,
    `/items/${UUID_LOWER}?`,
    '/items?%2F%2Fevil.com',
  ])('rejects %j', (value) => {
    expect(safeRedirect(value)).toBe(FALLBACK)
  })
})

describe('safeRedirect: percorsi non ammessi e varianti di forma', () => {
  it.each([
    '/ITEMS',
    '/Items',
    '/DASHBOARD',
    '/Dashboard',
    '/Settings',
    '/items/',
    '/dashboard/',
    '/settings/',
    '/items/new',
    '/items/new/',
    `/items/${UUID_LOWER}/edit`,
    `/items/${UUID_LOWER}/`,
    `/items/${UUID_LOWER}/x`,
    `/ITEMS/${UUID_LOWER}`,
    `/Items/${UUID_LOWER}`,
    `/items//${UUID_LOWER}`,
    `/items/${UUID_LOWER} `,
    `/items/${UUID_LOWER}\n`,
    ` /items/${UUID_LOWER}`,
    '/dashboards',
    '/item',
    '/setting',
    '/items/abc',
    '/onboarding',
    '/privacy',
    '/terms',
    '/inesistente',
    '/api/items',
    '/index.html',
    '/items.json',
  ])('rejects %j', (value) => {
    expect(safeRedirect(value)).toBe(FALLBACK)
  })
})

describe('safeRedirect: pagine di autenticazione', () => {
  it.each([
    '/login',
    '/register',
    '/verify-email',
    '/forgot-password',
    '/reset-password',
    '/set-password',
    '/auth/confirm',
    '/auth/confirm?token_hash=abc&type=signup',
    '/auth/confirm?type=recovery',
    '/login?redirect=/items',
    '/login/',
    '/Login',
    '/auth',
    '/auth/callback',
  ])('does not allow %j', (value) => {
    expect(safeRedirect(value)).toBe(FALLBACK)
  })
})

describe('safeRedirect: UUID malformati', () => {
  it.each([
    ['too short (first group)', '3f2b8c1-9a4d-4e21-8c7a-1b2c3d4e5f60'],
    ['too short (last group)', '3f2b8c1e-9a4d-4e21-8c7a-1b2c3d4e5f6'],
    ['too long (first group)', '3f2b8c1ee-9a4d-4e21-8c7a-1b2c3d4e5f60'],
    ['too long (last group)', '3f2b8c1e-9a4d-4e21-8c7a-1b2c3d4e5f600'],
    ['missing hyphens', '3f2b8c1e9a4d4e218c7a1b2c3d4e5f60'],
    ['missing one group', '3f2b8c1e-9a4d-4e21-8c7a'],
    ['extra group', '3f2b8c1e-9a4d-4e21-8c7a-1b2c3d4e5f60-1234'],
    ['non hexadecimal letter g', '3f2b8c1g-9a4d-4e21-8c7a-1b2c3d4e5f60'],
    ['non hexadecimal letter z at the end', '3f2b8c1e-9a4d-4e21-8c7a-1b2c3d4e5f6z'],
    ['hyphens replaced by underscores', '3f2b8c1e_9a4d_4e21_8c7a_1b2c3d4e5f60'],
    ['braces', '{3f2b8c1e-9a4d-4e21-8c7a-1b2c3d4e5f60}'],
    ['URN prefix', 'urn:uuid:3f2b8c1e-9a4d-4e21-8c7a-1b2c3d4e5f60'],
    ['empty', ''],
    ['space inside', '3f2b8c1e-9a4d-4e21-8c7a-1b2c3d4e5 60'],
    ['numeric id', '12345'],
  ])('rejects /items/<uuid> with %s', (_label, uuid) => {
    expect(safeRedirect(`/items/${uuid}`)).toBe(FALLBACK)
  })
})

describe('safeRedirect: UUID gruppo per gruppo e separatore per separatore', () => {
  // Il formato è 8-4-4-4-12: ogni gruppo e ogni separatore va provato da solo, perché una regola
  // più permissiva su un solo punto (ad esempio i gruppi centrali) non verrebbe vista dai test
  // che alterano tutto l'UUID insieme o solo il primo e l'ultimo gruppo.
  const GROUPS = UUID_LOWER.split('-')
  const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth']
  const SEPARATOR_NAMES = ['first-second', 'second-third', 'third-fourth', 'fourth-fifth']

  /** Percorso `/items/<uuid>` costruito dai gruppi dati. */
  const pathOf = (groups: string[]): string => `/items/${groups.join('-')}`

  /** Copia dei gruppi con il gruppo `index` sostituito da `value`. */
  function withGroup(index: number, value: string): string[] {
    return GROUPS.map((group, i) => (i === index ? value : group))
  }

  /** Percorso con il separatore `index` (tra il gruppo `index` e il successivo) sostituito. */
  function withSeparator(index: number, separator: string): string {
    return GROUPS.reduce(
      (acc, group, i) => (i === 0 ? group : acc + (i === index + 1 ? separator : '-') + group),
      '',
    )
  }

  const GROUP_INDEXES = [0, 1, 2, 3, 4]
  const SEPARATOR_INDEXES = [0, 1, 2, 3]

  it('builds the reference path from the approved lowercase UUID', () => {
    expect(pathOf(GROUPS)).toBe(`/items/${UUID_LOWER}`)
    expect(withSeparator(0, '-')).toBe(UUID_LOWER)
  })

  it.each(GROUP_INDEXES.map((i) => [ORDINALS[i], i] as const))(
    'accepts the approved UUID when only the %s group is uppercase',
    (_name, index) => {
      const path = pathOf(withGroup(index, (GROUPS[index] ?? '').toUpperCase()))
      expect(safeRedirect(path)).toBe(path)
    },
  )

  it.each(GROUP_INDEXES.map((i) => [ORDINALS[i], i] as const))(
    'rejects a non hexadecimal first character in the %s group',
    (_name, index) => {
      expect(safeRedirect(pathOf(withGroup(index, 'g' + (GROUPS[index] ?? '').slice(1))))).toBe(
        FALLBACK,
      )
    },
  )

  it.each(GROUP_INDEXES.map((i) => [ORDINALS[i], i] as const))(
    'rejects a non hexadecimal last character in the %s group',
    (_name, index) => {
      expect(safeRedirect(pathOf(withGroup(index, (GROUPS[index] ?? '').slice(0, -1) + 'Z')))).toBe(
        FALLBACK,
      )
    },
  )

  it.each(GROUP_INDEXES.map((i) => [ORDINALS[i], i] as const))(
    'rejects a %s group with one digit less',
    (_name, index) => {
      expect(safeRedirect(pathOf(withGroup(index, (GROUPS[index] ?? '').slice(1))))).toBe(FALLBACK)
    },
  )

  it.each(GROUP_INDEXES.map((i) => [ORDINALS[i], i] as const))(
    'rejects a %s group with one digit more',
    (_name, index) => {
      expect(safeRedirect(pathOf(withGroup(index, (GROUPS[index] ?? '') + '0')))).toBe(FALLBACK)
    },
  )

  it.each(
    SEPARATOR_INDEXES.flatMap((i): Array<[string, string, number]> => [
      [SEPARATOR_NAMES[i] ?? '', 'an underscore', i],
      [SEPARATOR_NAMES[i] ?? '', 'a space', i],
      [SEPARATOR_NAMES[i] ?? '', 'nothing (missing)', i],
    ]),
  )('rejects the %s separator replaced by %s', (_name, replacement, index) => {
    const separator = replacement === 'an underscore' ? '_' : replacement === 'a space' ? ' ' : ''
    expect(safeRedirect(`/items/${withSeparator(index, separator)}`)).toBe(FALLBACK)
  })
})

describe('safeRedirect: proprietà', () => {
  /** Input ostili e validi: il risultato deve sempre rispettare le proprietà seguenti. */
  const HOSTILE_INPUTS: unknown[] = [
    '/',
    '/items',
    `/items/${UUID_LOWER}`,
    '//evil.com',
    '/\\evil.com',
    '/\t/evil.com',
    '/..//evil.com',
    '/%2F%2Fevil.com',
    'https://evil.com',
    'javascript:alert(1)',
    '/items?x=1',
    '/login',
    ' /items',
    '/items\n',
    '/\u017fettings',
    '',
    undefined,
    null,
    ['/items'],
    {},
    42,
  ]

  /** Generatore pseudo-casuale deterministico (nessuna dipendenza, risultato riproducibile). */
  function makeGenerator(seed: number): () => number {
    let state = seed >>> 0
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return state / 0x100000000
    }
  }

  const ALPHABET = [
    '/',
    '/',
    '\\',
    '.',
    '%',
    '?',
    '#',
    ' ',
    '\t',
    '\n',
    '\u0000',
    '\u200b',
    '\uff0f',
    'a',
    'i',
    'e',
    'f',
    'F',
    '0',
    '9',
    '-',
    ':',
    'items',
    'dashboard',
    'settings',
    'login',
    UUID_LOWER,
    UUID_UPPER,
  ]

  function randomInputs(count: number): string[] {
    const random = makeGenerator(20261211)
    const inputs: string[] = []
    for (let i = 0; i < count; i += 1) {
      const length = 1 + Math.floor(random() * 6)
      let value = random() < 0.7 ? '/' : ''
      for (let j = 0; j < length; j += 1) {
        value += ALPHABET[Math.floor(random() * ALPHABET.length)] ?? ''
      }
      inputs.push(value)
    }
    return inputs
  }

  const ALL_INPUTS: unknown[] = [...HOSTILE_INPUTS, ...randomInputs(5000)]

  it('always returns a whitelisted path', () => {
    for (const input of ALL_INPUTS) {
      const result = safeRedirect(input)
      expect(isWhitelisted(result), `input: ${JSON.stringify(input)}`).toBe(true)
    }
  })

  it('never returns a path starting with // or /\\, nor null or undefined', () => {
    for (const input of ALL_INPUTS) {
      const result = safeRedirect(input)
      expect(typeof result).toBe('string')
      expect(result.startsWith('/')).toBe(true)
      expect(result.startsWith('//')).toBe(false)
      expect(result.startsWith('/\\')).toBe(false)
    }
  })

  it('is idempotent', () => {
    for (const input of ALL_INPUTS) {
      const once = safeRedirect(input)
      expect(safeRedirect(once)).toBe(once)
    }
  })

  it('returns the input unchanged when it is accepted, and the fallback otherwise', () => {
    for (const input of ALL_INPUTS) {
      const result = safeRedirect(input)
      expect(result === input || result === FALLBACK).toBe(true)
    }
  })

  it('does not throw for any input', () => {
    for (const input of ALL_INPUTS) {
      expect(() => safeRedirect(input)).not.toThrow()
    }
  })

  it('handles very long inputs quickly', () => {
    const long = 100_000
    const inputs = [
      '/'.repeat(long),
      'a'.repeat(long),
      '/' + 'a'.repeat(long),
      '/items/' + 'a'.repeat(long),
      '/items/' + '0'.repeat(long),
      '/items' + '/'.repeat(long),
      '/' + '%2F'.repeat(long / 3),
      '/' + '\u200b'.repeat(long),
      `/items/${UUID_LOWER}` + 'a'.repeat(long),
      '/'.repeat(long) + 'x',
    ]
    const start = performance.now()
    for (const input of inputs) {
      expect(safeRedirect(input)).toBe(FALLBACK)
    }
    // Soglia ampia: serve a intercettare un tempo esplosivo (ReDoS), non a misurare le prestazioni.
    expect(performance.now() - start).toBeLessThan(1000)
  })
})
