import type { AuthChangeEvent } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createFakePlatform } from '@/platform/fake'

import { AUTH_STORAGE_KEY, createSupabaseClient, type AppSupabaseClient } from './supabaseClient'

afterEach(() => {
  vi.unstubAllGlobals()
})

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })

const requestUrl = (input: RequestInfo | URL): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url

/** Simula il backend: risposta di sessione per il login, lista vuota per le altre richieste. */
function stubFetch() {
  const fetchMock = vi.fn((input: RequestInfo | URL) =>
    Promise.resolve(
      requestUrl(input).includes('/auth/v1/token')
        ? json({
            access_token: unsignedJwt(),
            token_type: 'bearer',
            expires_in: 3600,
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            refresh_token: 'refresh-token',
            user: {
              id: '00000000-0000-4000-8000-000000000000',
              aud: 'authenticated',
              email: 'user@example.test',
              app_metadata: {},
              user_metadata: {},
              created_at: '2026-10-08T00:00:00Z',
            },
          })
        : json([]),
    ),
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('createSupabaseClient', () => {
  it('sends the app version and platform headers on every request', async () => {
    const fetchMock = stubFetch()
    const client = createSupabaseClient({
      url: 'http://127.0.0.1:54321',
      anonKey: 'anon-key',
      storage: createFakePlatform().secureStorage,
      platform: 'ios',
      appVersion: '1.2.3',
    })

    await client.from('categories').select('id')

    // supabase-js invoca fetch(url, init): `init.headers` è un oggetto `Headers`.
    const [, request] = fetchMock.mock.calls[0] as unknown as [unknown, { headers: Headers }]
    expect(request.headers.get('x-app-version')).toBe('1.2.3')
    expect(request.headers.get('x-app-platform')).toBe('ios')
    expect(request.headers.get('apikey')).toBe('anon-key')
  })

  it('persists the session in the injected storage under the documented key', async () => {
    stubFetch()
    const platform = createFakePlatform()
    const client = createSupabaseClient({
      url: 'http://127.0.0.1:54321',
      anonKey: 'anon-key',
      storage: platform.secureStorage,
      platform: 'web',
      appVersion: '0.0.0',
    })

    const { error } = await client.auth.signInWithPassword({
      email: 'user@example.test',
      password: 'irrelevant',
    })

    expect(error).toBeNull()
    expect(platform.storageContents.has(AUTH_STORAGE_KEY)).toBe(true)
    expect(platform.storageContents.get(AUTH_STORAGE_KEY)).toContain('refresh-token')
    expect(platform.storageContents.get(AUTH_STORAGE_KEY)).not.toContain('irrelevant')
  })
})

describe('createSupabaseClient: avvio differito (deferInitialization, G.13)', () => {
  const baseOptions = {
    url: 'http://127.0.0.1:54321',
    anonKey: 'anon-key',
    platform: 'web',
    appVersion: '0.0.0',
  } as const

  const userId = '00000000-0000-4000-8000-000000000000'

  /** Client creati dal test corrente: a fine test se ne ferma l'auto-refresh (`stopAutoRefresh`). */
  const createdClients: AppSupabaseClient[] = []
  const track = (client: AppSupabaseClient): AppSupabaseClient => {
    createdClients.push(client)
    return client
  }

  /** Sessione salvata nello storage: valida (non scaduta) oppure già scaduta. */
  function storedSession(expired: boolean): string {
    const now = Math.floor(Date.now() / 1000)
    return JSON.stringify({
      access_token: unsignedJwt(),
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: expired ? now - 100 : now + 3600,
      refresh_token: 'stored-refresh-token',
      user: {
        id: userId,
        aud: 'authenticated',
        email: 'user@example.test',
        app_metadata: {},
        user_metadata: {},
        created_at: '2026-10-08T00:00:00Z',
      },
    })
  }

  /**
   * Crea un client con una sessione già nello storage. Nessuna sottoscrizione dell'app.
   * `requestMade(fragment)` si risolve quando il client fa una richiesta il cui URL contiene `fragment`.
   */
  async function build(options: { deferInitialization?: boolean; expired?: boolean } = {}) {
    const fetchMock = stubFetch()
    const respond = fetchMock.getMockImplementation()
    const waiters: { fragment: string; resolve: () => void }[] = []
    fetchMock.mockImplementation((input) => {
      for (const waiter of waiters)
        if (requestUrl(input).includes(waiter.fragment)) waiter.resolve()
      return respond ? respond(input) : Promise.reject(new Error('fetch non simulato'))
    })
    const platform = createFakePlatform()
    await platform.secureStorage.setItem(AUTH_STORAGE_KEY, storedSession(options.expired === true))
    const client = track(
      createSupabaseClient({
        ...baseOptions,
        storage: platform.secureStorage,
        ...(options.deferInitialization === undefined
          ? {}
          : { deferInitialization: options.deferInitialization }),
      }),
    )
    const urls = () => fetchMock.mock.calls.map(([input]) => requestUrl(input))
    const requestMade = (fragment: string) =>
      new Promise<void>((resolve) => {
        if (urls().some((url) => url.includes(fragment))) resolve()
        else waiters.push({ fragment, resolve })
      })
    return { client, urls, requestMade }
  }

  /**
   * Registra gli eventi di auth-js, come farà lo store (G.13: sottoscrizione subito dopo la
   * creazione). `waitFor(evento)` si risolve quando l'evento è stato ricevuto.
   */
  function recordEvents(client: AppSupabaseClient) {
    const events: AuthChangeEvent[] = []
    const waiters: { event: AuthChangeEvent; resolve: () => void }[] = []
    client.auth.onAuthStateChange((event) => {
      events.push(event)
      for (const waiter of waiters) if (waiter.event === event) waiter.resolve()
    })
    const waitFor = (event: AuthChangeEvent) =>
      new Promise<void>((resolve) => {
        if (events.includes(event)) resolve()
        else waiters.push({ event, resolve })
      })
    return { events, waitFor }
  }

  /**
   * Punto di sincronizzazione senza attese a tempo: si aspetta l'evento INITIAL_SESSION della
   * sottoscrizione. Il controllo dell'assenza di SIGNED_IN si basa sull'ordine degli eventi nel
   * percorso di inizializzazione automatica di auth-js 2.117.3 (osservato nei test e letto nel
   * sorgente): `initialize()` emette SIGNED_IN prima che la sottoscrizione riceva INITIAL_SESSION.
   * Se il client si fosse inizializzato da solo, SIGNED_IN sarebbe quindi già arrivato.
   * Non si dimostra che `getSession()` attenda lo svuotamento della coda di notifiche né il
   * completamento di `initialize()`: la chiamata che segue è solo una lettura di sessione in più,
   * mantenuta per prudenza. Se una versione futura di auth-js cambiasse quell'ordine, il test
   * potrebbe non rilevare più l'avvio automatico: in quel caso rivederlo.
   */
  async function settleAuth(client: AppSupabaseClient, recorder: ReturnType<typeof recordEvents>) {
    await recorder.waitFor('INITIAL_SESSION')
    await client.auth.getSession()
  }

  beforeEach(() => {
    // auth-js avvisa quando nello stesso contesto ci sono più client con la stessa chiave di storage:
    // nei test se ne creano di proposito molti. Si silenzia solo questo avviso.
    const originalWarn = console.warn.bind(console)
    vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      if (String(args[0]).includes('Multiple GoTrueClient')) return
      originalWarn(...args)
    })
  })

  afterEach(async () => {
    await Promise.all(createdClients.map((client) => client.auth.stopAutoRefresh()))
    createdClients.length = 0
    vi.restoreAllMocks()
  })

  it('by default the client initializes itself (behaviour unchanged)', async () => {
    const { client } = await build()
    const recorder = recordEvents(client)

    // Senza chiamare initialize(): il recupero della sessione dallo storage emette SIGNED_IN.
    await recorder.waitFor('SIGNED_IN')
    expect(recorder.events).toContain('SIGNED_IN')
  })

  it('does not run initialize() on its own when deferInitialization is true', async () => {
    const { client } = await build({ deferInitialization: true })
    const recorder = recordEvents(client)

    await settleAuth(client, recorder)

    // SIGNED_IN nasce dal recupero di initialize(): non c'è finché initialize() non viene chiamato.
    expect(recorder.events).not.toContain('SIGNED_IN')
  })

  it('runs the initialization only when initialize() is called explicitly', async () => {
    const { client } = await build({ deferInitialization: true })
    const recorder = recordEvents(client)
    await settleAuth(client, recorder)
    expect(recorder.events).not.toContain('SIGNED_IN')

    const result = await client.auth.initialize()

    expect(result.error).toBeNull()
    expect(recorder.events).toContain('SIGNED_IN')
    const { data } = await client.auth.getSession()
    expect(data.session?.refresh_token).toBe('stored-refresh-token')
    expect(data.session?.user.id).toBe(userId)
  })

  it('keeps the other options when deferInitialization is true', async () => {
    const fetchMock = stubFetch()
    const platform = createFakePlatform()
    const client = track(
      createSupabaseClient({
        ...baseOptions,
        platform: 'ios',
        appVersion: '1.2.3',
        storage: platform.secureStorage,
        deferInitialization: true,
      }),
    )

    await client.from('categories').select('id')
    const { error } = await client.auth.signInWithPassword({
      email: 'user@example.test',
      password: 'irrelevant',
    })

    // Header di versione e piattaforma, chiave pubblica, storage iniettato e chiave documentata.
    const [, request] = fetchMock.mock.calls[0] as unknown as [unknown, { headers: Headers }]
    expect(request.headers.get('x-app-version')).toBe('1.2.3')
    expect(request.headers.get('x-app-platform')).toBe('ios')
    expect(request.headers.get('apikey')).toBe('anon-key')
    expect(error).toBeNull()
    expect(platform.storageContents.get(AUTH_STORAGE_KEY)).toContain('refresh-token')
  })

  it.each([false, true])(
    'keeps the documented auth settings (deferInitialization %s)',
    async (deferInitialization) => {
      const { client } = await build({ deferInitialization })

      // Impostazioni effettive di auth-js 2.117.3 (campi protetti, letti solo per verifica).
      const settings = client.auth as unknown as Record<string, unknown>
      expect(settings.flowType).toBe('pkce')
      expect(settings.detectSessionInUrl).toBe(false)
      expect(settings.persistSession).toBe(true)
      expect(settings.autoRefreshToken).toBe(true)
      expect(settings.storageKey).toBe(AUTH_STORAGE_KEY)
    },
  )

  it('still refreshes an expired session at creation, even when deferInitialization is true', async () => {
    // Caratterizzazione di auth-js 2.117.3 (G.13, Test 1), con risposte simulate: l'opzione NON
    // impedisce il tentativo di refresh di una sessione scaduta, che parte alla creazione del
    // client per la sottoscrizione interna di supabase-js, senza initialize() e senza
    // sottoscrizione dell'app. Se questo test fallisce dopo un aggiornamento di auth-js, rileggere
    // G.13 prima di cambiare il test.
    const { urls, requestMade } = await build({ deferInitialization: true, expired: true })

    await requestMade('grant_type=refresh_token')

    expect(urls().filter((url) => url.includes('grant_type=refresh_token'))).toHaveLength(1)
  })
})

/** JWT non firmato con scadenza lontana: sufficiente perché il client lo accetti come sessione. */
function unsignedJwt(): string {
  const encode = (value: object) =>
    btoa(JSON.stringify(value)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({
    sub: '00000000-0000-4000-8000-000000000000',
    role: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.signature`
}
