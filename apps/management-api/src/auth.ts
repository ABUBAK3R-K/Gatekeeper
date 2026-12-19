import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { HTTPException } from 'hono/http-exception'
import type { Database } from '../../gateway/src/keys.ts'

export type Env = {
  Bindings: {
    DB: Database
    GATEWAY: { fetch(request: Request): Promise<Response> }
    MANAGEMENT_ORIGIN: string
    ALLOWED_GITHUB_IDS: string
    GITHUB_CLIENT_ID: string
    GITHUB_CLIENT_SECRET: string
  }
  Variables: { userId: string; csrf: string; sessionHash: string }
}

const sessionCookie = '__Host-gk_session'
const loginCookie = '__Host-gk_login'
const cookie = { path: '/', secure: true, httpOnly: true, sameSite: 'Lax' } as const

function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
}

function random() { return encode(crypto.getRandomValues(new Uint8Array(32))) }

async function hash(text: string) {
  return encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))))
}

function invited(c: Context<Env>, githubId: string) {
  return c.env.ALLOWED_GITHUB_IDS?.split(',').some(id => id.trim() === githubId)
}

function callbackUrl(c: Context<Env>) {
  const origin = c.env.MANAGEMENT_ORIGIN
  if (!origin || !origin.startsWith('https://') || new URL(c.req.url).origin !== origin ||
      !c.env.GITHUB_CLIENT_ID || !c.env.GITHUB_CLIENT_SECRET) throw new HTTPException(503)
  return origin + '/auth/callback'
}

export const requireSession: MiddlewareHandler<Env> = async (c, next) => {
  const token = getCookie(c, sessionCookie)
  if (!token || !/^[\w-]{43}$/.test(token)) throw new HTTPException(401)
  const sessionHash = await hash(token)
  const session = await c.env.DB.prepare(`
    SELECT u.id,u.github_id FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token_hash=? AND s.expires_at>?
  `).bind(sessionHash, Date.now()).first<{ id: string; github_id: string }>()
  if (!session || !invited(c, session.github_id)) throw new HTTPException(401)
  const csrf = await hash('gatekeeper-csrf:' + token)
  if (!['GET','HEAD'].includes(c.req.method) &&
      (c.req.header('Origin') !== c.env.MANAGEMENT_ORIGIN || !c.env.MANAGEMENT_ORIGIN ||
       c.req.header('X-CSRF-Token') !== csrf)) throw new HTTPException(403)
  c.set('userId',session.id)
  c.set('sessionHash',sessionHash)
  c.set('csrf',csrf)
  await next()
}

export const auth = new Hono<Env>()
auth.get('/github', async c => {
  const callback = callbackUrl(c)
  const verifier = random()
  const state = random()
  setCookie(c, loginCookie, [Date.now(),state,verifier].join('.'), { ...cookie, maxAge: 600 })
  const url = new URL('https://github.com/login/oauth/authorize')
  url.search = new URLSearchParams({
    client_id: c.env.GITHUB_CLIENT_ID, redirect_uri: callback, state,
    code_challenge: await hash(verifier), code_challenge_method: 'S256', scope: '', allow_signup: 'false',
  }).toString()
  return c.redirect(url.href)
})

auth.get('/callback', async c => {
  const callback = callbackUrl(c)
  const [issued, state, verifier] = (getCookie(c, loginCookie) ?? '').split('.')
  deleteCookie(c, loginCookie, cookie)
  const code = c.req.query('code')
  const age = Date.now() - Number(issued)
  if (!Number.isFinite(age) || age < 0 || age >= 600000 || !verifier || !state ||
      state !== c.req.query('state') || !code || code.length > 512) throw new HTTPException(401)
  const exchange = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { Accept: 'application/json' },
    body: new URLSearchParams({ client_id: c.env.GITHUB_CLIENT_ID, client_secret: c.env.GITHUB_CLIENT_SECRET,
      code, redirect_uri: callback, code_verifier: verifier }),
  })
  if (!exchange.ok) throw new HTTPException(502)
  const { access_token } = await exchange.json() as { access_token?: string }
  if (!access_token) throw new HTTPException(401)
  const identity = await fetch('https://api.github.com/user', {
    redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { Authorization: 'Bearer ' + access_token, Accept: 'application/json', 'User-Agent': 'Gatekeeper' },
  })
  if (!identity.ok) throw new HTTPException(502)
  const user = await identity.json() as { id: number; login: string }
  const githubId = String(user.id)
  if (!Number.isSafeInteger(user.id) || !invited(c,githubId)) throw new HTTPException(403)
  const token = random()
  const db = c.env.DB
  const now = Date.now()
  await db.batch([
    db.prepare('DELETE FROM sessions WHERE token_hash IN (SELECT token_hash FROM sessions WHERE expires_at<=? LIMIT 50)').bind(now),
    db.prepare(`INSERT INTO users (id,github_id,display_name,created_at) VALUES (?,?,?,?)
      ON CONFLICT(github_id) DO UPDATE SET display_name=excluded.display_name`)
      .bind(crypto.randomUUID(),githubId,user.login,now),
    db.prepare('INSERT INTO sessions SELECT ?,id,? FROM users WHERE github_id=?')
      .bind(await hash(token),now + 8 * 3600000,githubId),
  ])
  setCookie(c,sessionCookie,token,{ ...cookie, maxAge: 8 * 3600 })
  return c.redirect('/app')
})

auth.post('/logout', requireSession, async c => {
  await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(c.get('sessionHash')).run()
  deleteCookie(c,sessionCookie,cookie)
  return c.body(null,204)
})
