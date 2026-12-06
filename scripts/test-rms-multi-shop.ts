// 楽天 RMS の店舗の選び方（lib/rmsShop.ts と RMS の 5 つの口）のテスト。楽天へは接続しない（偽の fetch・偽のキー）。
// npx tsx scripts/test-rms-multi-shop.ts
//
// 既定の店舗（shopId の指定なし）は、改修前のコード（BASE_REF の版）と楽天へ送る要求が同じかを、
// 改修前の route を一時フォルダに取り出して同じ偽の fetch で呼び比べて確かめる。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import * as listNew from '../app/api/boss/inquiry/list/route'
import * as replyNew from '../app/api/boss/inquiry/reply/route'
import * as attachmentNew from '../app/api/boss/inquiry/attachment/route'
import * as uploadNew from '../app/api/boss/inquiry/attachment/upload/route'
import * as expiryNew from '../app/api/boss/license/expiry/route'

let ok = 0
const t = async (name: string, fn: () => unknown) => { await fn(); ok++; console.log('OK', name) }

// ---- 偽のキー（実在しない値）----
const PROXY_KEY = 'fake-proxy-key'
const DEF = { secret: 'FAKE_DEFAULT_SECRET_aaa', license: 'FAKE_DEFAULT_LICENSE_bbb', shop: '372877' }
const BON = { secret: 'FAKE_BONDONE_SECRET_ccc', license: 'FAKE_BONDONE_LICENSE_ddd', shop: '442956' }
const esa = (s: string, l: string) => 'ESA ' + Buffer.from(`${s}:${l}`, 'utf-8').toString('base64')
const SECRET_STRINGS = [DEF.secret, DEF.license, BON.secret, BON.license, esa(DEF.secret, DEF.license), esa(BON.secret, BON.license), PROXY_KEY,
  Buffer.from(`${DEF.secret}:${DEF.license}`).toString('base64'), Buffer.from(`${BON.secret}:${BON.license}`).toString('base64')]

function setEnv() {
  for (const k of Object.keys(process.env)) if (k.startsWith('RAKUTEN_')) delete process.env[k]
  process.env.BOSS_PROXY_API_KEY = PROXY_KEY
  process.env.RAKUTEN_SERVICE_SECRET = DEF.secret
  process.env.RAKUTEN_LICENSE_KEY = DEF.license
  process.env.RAKUTEN_SHOP_ID = DEF.shop
  process.env[`RAKUTEN_SHOP_${BON.shop}_SERVICE_SECRET`] = BON.secret
  process.env[`RAKUTEN_SHOP_${BON.shop}_LICENSE_KEY`] = BON.license
}

// ---- 偽の fetch（送った要求を記録し、決まった応答を返す）----
type Sent = { url: string; method: string; headers: Record<string, string>; body: string | null }
let sent: Sent[] = []
let listData: unknown = { totalCount: 1, list: [{ inquiryNumber: `${DEF.shop}-20261201-0001`, shopId: Number(DEF.shop) }] }
async function bodyToString(body: unknown): Promise<string | null> {
  if (body === undefined || body === null) return null
  if (typeof body === 'string') return body
  if (body instanceof Uint8Array) return Buffer.from(body).toString('latin1')
  return String(body)
}
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const headers: Record<string, string> = {}
  new Headers(init?.headers).forEach((v, k) => { headers[k] = v })
  sent.push({ url, method: init?.method ?? 'GET', headers, body: await bodyToString(init?.body) })
  if (!url.startsWith('https://api.rms.rakuten.co.jp/')) throw new Error('楽天以外へ接続しようとした: ' + url)
  if (url.includes('/inquirymng-api/inquiries?')) return new Response(JSON.stringify(listData), { status: 200, headers: { 'content-type': 'application/json' } })
  if (url.endsWith('/inquirymng-api/inquiry/reply')) return new Response('{"result":{}}', { status: 201 })
  if (url.endsWith('/inquirymng-api/inquiries/complete')) return new Response(JSON.stringify({ result: { ok: ['x'], error: [] } }), { status: 200 })
  if (url.includes('/inquirymng-api/attachment?')) return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/png' } })
  if (url.endsWith('/inquirymng-api/attachment')) return new Response(JSON.stringify({ result: { label: 'a.png', path: 'p/a.png' } }), { status: 201 })
  if (url.includes('/license-management/license-key/expiry-date')) return new Response(JSON.stringify({ expiryDate: '2027-03-01' }), { status: 200 })
  throw new Error('想定外の URL: ' + url)
}) as typeof fetch

// ---- ログを集める（キーが出ていないか確かめる）----
const logs: string[] = []
for (const level of ['log', 'error', 'warn', 'info'] as const) {
  const orig = console[level].bind(console)
  console[level] = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); if (level !== 'log' || !String(args[0]).startsWith('[')) orig(...args) }
}

// ---- 呼び出しの道具 ----
const H = { 'x-api-key': PROXY_KEY }
type Routes = { list: typeof listNew; reply: typeof replyNew; attachment: typeof attachmentNew; upload: typeof uploadNew; expiry: typeof expiryNew }
const NEW: Routes = { list: listNew, reply: replyNew, attachment: attachmentNew, upload: uploadNew, expiry: expiryNew }
const responses: string[] = []
async function capture(pending: Response | Promise<Response>) {
  const res = await pending
  const text = Buffer.from(await res.arrayBuffer()).toString('latin1')
  responses.push(text)
  let json: any = null
  try { json = JSON.parse(text) } catch { /* バイナリ */ }
  return { status: res.status, json, text }
}
const get = (r: Routes, path: 'list' | 'attachment' | 'expiry', qs: string) => {
  const url = `http://localhost/api/boss/${path === 'list' ? 'inquiry/list' : path === 'attachment' ? 'inquiry/attachment' : 'license/expiry'}${qs}`
  return capture((r[path].GET(new NextRequest(url, { headers: H }))))
}
const reply = (r: Routes, body: unknown) =>
  capture((r.reply.POST(new NextRequest('http://localhost/api/boss/inquiry/reply', { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify(body) }))))
const upload = (r: Routes, shopId?: string | string[]) => {
  const form = new FormData()
  form.append('file', new File([new Uint8Array([137, 80, 78, 71])], 'a.png', { type: 'image/png' }))
  for (const v of shopId === undefined ? [] : Array.isArray(shopId) ? shopId : [shopId]) form.append('shopId', v)
  return capture((r.upload.POST(new NextRequest('http://localhost/api/boss/inquiry/attachment/upload', { method: 'POST', headers: H, body: form }))))
}
// アップロードの boundary は毎回変わるので、比べる前にそろえる
function normalize(s: Sent): Sent {
  const ct = s.headers['content-type'] ?? ''
  const m = /boundary=(\S+)/.exec(ct)
  if (!m) return s
  const b = m[1]
  // boundary の長さも毎回変わるので、content-length はそろえた後の本文の長さで比べる
  const body = s.body?.split(b).join('BOUNDARY') ?? null
  const headers: Record<string, string> = { ...s.headers, 'content-type': ct.replace(b, 'BOUNDARY') }
  if ('content-length' in headers && body !== null) headers['content-length'] = String(Buffer.byteLength(body))
  return { ...s, headers, body }
}
async function record(fn: () => Promise<unknown>) {
  sent = []
  const result = await fn()
  return { result, sent: sent.map(normalize) }
}

// ---- 改修前の版（BASE_REF）を一時フォルダに取り出す ----
const BASE_REF = process.env.RMS_BASELINE_REF ?? '271c64e'
const ROUTES = {
  list: 'app/api/boss/inquiry/list/route.ts',
  reply: 'app/api/boss/inquiry/reply/route.ts',
  attachment: 'app/api/boss/inquiry/attachment/route.ts',
  upload: 'app/api/boss/inquiry/attachment/upload/route.ts',
  expiry: 'app/api/boss/license/expiry/route.ts',
} as const
const baseDir = join(process.cwd(), '.tmp-rms-baseline')
rmSync(baseDir, { recursive: true, force: true })
const OLD = {} as Routes
for (const [k, p] of Object.entries(ROUTES)) {
  const src = execFileSync('git', ['show', `${BASE_REF}:${p}`], { encoding: 'utf-8' })
  const dest = join(baseDir, k, 'route.ts')
  mkdirSync(join(baseDir, k), { recursive: true })
  writeFileSync(dest, src)
  ;(OLD as any)[k] = await import(dest)
}

try {
  setEnv()

  // ===== 1. 指定なし＝改修前と同じ要求・同じ応答 =====
  const compat: Array<[string, (r: Routes) => Promise<unknown>]> = [
    ['inquiry/list', (r) => get(r, 'list', '?fromDate=2026-12-01&toDate=2026-12-02&status=all&limit=10&page=1')],
    ['inquiry/reply', (r) => reply(r, { inquiryNumber: `${DEF.shop}-20261201-0001`, message: 'テスト https://evil.example.com/x 返信' })],
    ['inquiry/reply（complete=false・添付）', (r) => reply(r, { inquiryNumber: `${DEF.shop}-20261201-0001`, message: 'm', complete: false, attachments: [{ label: 'a.png', path: 'p/a.png' }] })],
    ['inquiry/reply（dryRun）', (r) => reply(r, { inquiryNumber: `${DEF.shop}-20261201-0001`, message: 'm', dryRun: true })],
    ['inquiry/reply（先頭が店舗番号でない番号）', (r) => reply(r, { inquiryNumber: 'ABC-1', message: 'm' })],
    ['inquiry/attachment', (r) => get(r, 'attachment', '?path=p%2Fa.png&label=a.png')],
    ['inquiry/attachment/upload', (r) => upload(r)],
    ['license/expiry', (r) => get(r, 'expiry', '')],
  ]
  for (const [name, fn] of compat) {
    await t(`指定なしの ${name} は改修前と同じ要求（URL・メソッド・ヘッダー・本文）と同じ応答`, async () => {
      const before = await record(() => fn(OLD))
      const after = await record(() => fn(NEW))
      assert.deepEqual(after.sent, before.sent)
      const strip = (x: any) => ({ status: x.status, json: x.json, text: x.json ? null : x.text })
      assert.deepEqual(strip(after.result), strip(before.result))
    })
  }
  await t('指定なしの要求は既定のキーの ESA ヘッダー・既定の shopId（固定値でも確かめる）', async () => {
    const r = await record(() => reply(NEW, { inquiryNumber: `${DEF.shop}-20261201-0001`, message: 'm' }))
    assert.equal(r.sent.length, 2)
    assert.equal(r.sent[0].url, 'https://api.rms.rakuten.co.jp/es/1.0/inquirymng-api/inquiry/reply')
    assert.equal(r.sent[0].headers.authorization, esa(DEF.secret, DEF.license))
    assert.deepEqual(JSON.parse(r.sent[0].body!), { inquiryNumber: `${DEF.shop}-20261201-0001`, shopId: DEF.shop, message: 'm' })
    const l = await record(() => get(NEW, 'list', '?fromDate=2026-12-01'))
    assert.equal(l.sent[0].url, 'https://api.rms.rakuten.co.jp/es/1.0/inquirymng-api/inquiries?status=all&limit=100&page=1&fromDate=2026-12-01T00%3A00%3A00')
    assert.equal(l.sent[0].headers.authorization, esa(DEF.secret, DEF.license))
  })
  await t('指定なしで一覧に別の店舗の問い合わせが混ざっても今までどおり返す（指定なしの応答は変えない）', async () => {
    listData = { totalCount: 1, list: [{ inquiryNumber: `${BON.shop}-1`, shopId: Number(BON.shop) }] }
    const r = await get(NEW, 'list', '')
    assert.equal(r.status, 200); assert.deepEqual(r.json, { ok: true, data: listData })
  })
  await t('既定のキーが無いときのエラーも改修前と同じ', async () => {
    for (const drop of ['RAKUTEN_SERVICE_SECRET', 'RAKUTEN_LICENSE_KEY', 'RAKUTEN_SHOP_ID']) {
      setEnv(); delete process.env[drop]
      for (const [, fn] of compat) {
        const before = await record(() => fn(OLD))
        const after = await record(() => fn(NEW))
        assert.deepEqual(after.sent, before.sent, drop)
        assert.deepEqual((after.result as any).status, (before.result as any).status, drop)
        assert.deepEqual((after.result as any).json, (before.result as any).json, drop)
      }
    }
    setEnv()
  })
  await t('RAKUTEN_EP_LICENSE_EXPIRY（手入力の URL）は指定なしでは今までどおり使う', async () => {
    process.env.RAKUTEN_EP_LICENSE_EXPIRY = 'https://api.rms.rakuten.co.jp/es/1.0/license-management/license-key/expiry-date?licenseKey=MANUAL'
    const before = await record(() => get(OLD, 'expiry', ''))
    const after = await record(() => get(NEW, 'expiry', ''))
    assert.deepEqual(after.sent, before.sent)
    assert.equal(after.sent[0].url, process.env.RAKUTEN_EP_LICENSE_EXPIRY)
    setEnv()
  })

  // ===== 2. shopId=既定の店舗 → 既定の店舗 =====
  listData = { totalCount: 1, list: [{ inquiryNumber: `${DEF.shop}-20261201-0001`, shopId: Number(DEF.shop) }] }
  await t('shopId=既定の店舗 は既定のキー・既定の shopId', async () => {
    const r = await record(() => reply(NEW, { shopId: DEF.shop, inquiryNumber: `${DEF.shop}-20261201-0001`, message: 'm' }))
    assert.equal((r.result as any).status, 200)
    assert.equal(r.sent[0].headers.authorization, esa(DEF.secret, DEF.license))
    assert.equal(JSON.parse(r.sent[0].body!).shopId, DEF.shop)
    const l = await record(() => get(NEW, 'list', `?shopId=${DEF.shop}`))
    assert.equal((l.result as any).status, 200)
    assert.equal(l.sent[0].headers.authorization, esa(DEF.secret, DEF.license))
    assert.ok(!l.sent[0].url.includes('shopId'), '楽天への URL に shopId を付けない')
  })

  // ===== 3. Bondone（442956）=====
  await t('shopId=442956 の一覧は Bondone のキーの ESA ヘッダー（URL は指定なしと同じ）', async () => {
    listData = { totalCount: 2, list: [{ inquiryNumber: `${BON.shop}-1`, shopId: Number(BON.shop) }, { inquiryNumber: `${BON.shop}-2`, shopId: BON.shop }] }
    const def = await record(() => get(NEW, 'list', '?status=unread'))
    const r = await record(() => get(NEW, 'list', `?status=unread&shopId=${BON.shop}`))
    assert.equal((r.result as any).status, 200)
    assert.deepEqual((r.result as any).json, { ok: true, data: listData })
    assert.equal(r.sent[0].headers.authorization, esa(BON.secret, BON.license))
    assert.equal(r.sent[0].url, def.sent[0].url)
  })
  await t('shopId=442956 の返信は Bondone のキー・本文の shopId は 442956（完了の PATCH も Bondone のキー）', async () => {
    const r = await record(() => reply(NEW, { shopId: BON.shop, inquiryNumber: `${BON.shop}-20261201-0009`, message: 'm' }))
    assert.equal((r.result as any).status, 200)
    assert.deepEqual((r.result as any).json, { ok: true, replied: true, completed: true })
    assert.equal(r.sent.length, 2)
    for (const s of r.sent) assert.equal(s.headers.authorization, esa(BON.secret, BON.license))
    assert.deepEqual(JSON.parse(r.sent[0].body!), { inquiryNumber: `${BON.shop}-20261201-0009`, shopId: BON.shop, message: 'm' })
  })
  await t('shopId=442956 の dryRun は shopId=442956 を返し、楽天へは行かない', async () => {
    const r = await record(() => reply(NEW, { shopId: BON.shop, inquiryNumber: `${BON.shop}-1`, message: 'm', dryRun: true }))
    assert.equal(r.sent.length, 0); assert.equal((r.result as any).json.payload.shopId, BON.shop)
  })
  await t('shopId=442956 の添付の取得・アップロードは Bondone のキー', async () => {
    const a = await record(() => get(NEW, 'attachment', `?path=p&label=a.png&shopId=${BON.shop}`))
    assert.equal((a.result as any).status, 200); assert.equal(a.sent[0].headers.authorization, esa(BON.secret, BON.license))
    assert.ok(!a.sent[0].url.includes('shopId'))
    const u = await record(() => upload(NEW, BON.shop))
    assert.equal((u.result as any).status, 200); assert.equal(u.sent[0].headers.authorization, esa(BON.secret, BON.license))
    const ud = await record(() => upload(NEW))
    assert.deepEqual(u.sent[0].body, ud.sent[0].body, '楽天へ送る本文に shopId を入れない')
  })
  await t('shopId=442956 のライセンス期限は Bondone のキーで問い合わせ、手入力の URL は使わない', async () => {
    process.env.RAKUTEN_EP_LICENSE_EXPIRY = 'https://api.rms.rakuten.co.jp/es/1.0/license-management/license-key/expiry-date?licenseKey=MANUAL'
    const r = await record(() => get(NEW, 'expiry', `?shopId=${BON.shop}`))
    assert.equal((r.result as any).status, 200); assert.equal((r.result as any).json.expiryDate, '2027-03-01')
    assert.equal(r.sent[0].url, `https://api.rms.rakuten.co.jp/es/1.0/license-management/license-key/expiry-date?licenseKey=${BON.license}`)
    assert.equal(r.sent[0].headers.authorization, esa(BON.secret, BON.license))
    setEnv()
  })

  // ===== 4. 一覧の応答に別の店舗が混ざったら返さない（店舗を明示したときだけ）=====
  await t('shopId=442956 の一覧に別の店舗の問い合わせが混ざれば 502 shop_mismatch_in_response（一覧は返さない）', async () => {
    listData = { totalCount: 2, list: [{ inquiryNumber: `${BON.shop}-1`, shopId: Number(BON.shop) }, { inquiryNumber: `${DEF.shop}-2`, shopId: Number(DEF.shop) }] }
    const r = await get(NEW, 'list', `?shopId=${BON.shop}`)
    assert.equal(r.status, 502)
    assert.deepEqual(r.json, { ok: false, reason: 'shop_mismatch_in_response', shopId: BON.shop, total: 2, foreign: 1 })
    assert.ok(!r.text.includes(`${DEF.shop}-2`))
  })
  await t('shopId が無い問い合わせは問い合わせ番号の先頭で判定し、どちらも無ければ不一致', async () => {
    listData = { list: [{ inquiryNumber: `${BON.shop}-1` }] }
    assert.equal((await get(NEW, 'list', `?shopId=${BON.shop}`)).status, 200)
    listData = { list: [{ subject: 'x' }] }
    assert.equal((await get(NEW, 'list', `?shopId=${BON.shop}`)).json.reason, 'shop_mismatch_in_response')
  })
  await t('一覧が無い応答（0 件）は通し、list が配列でなければ 502 unverifiable_response', async () => {
    listData = { totalCount: 0 }
    assert.equal((await get(NEW, 'list', `?shopId=${BON.shop}`)).status, 200)
    listData = { list: 'x' }
    assert.equal((await get(NEW, 'list', `?shopId=${BON.shop}`)).json.reason, 'unverifiable_response')
  })
  await t('list が無いのに totalCount が 0 でない・数値でない応答は 502 unverifiable_response（指定なしは今までどおり返す）', async () => {
    for (const d of [{ totalCount: 3 }, { totalCount: '0' }, { totalCount: null }, {}, { list: null, totalCount: 2 }]) {
      listData = d
      const r = await get(NEW, 'list', `?shopId=${BON.shop}`)
      assert.equal(r.status, 502, JSON.stringify(d))
      assert.equal(r.json.reason, 'unverifiable_response', JSON.stringify(d))
      assert.ok(!r.text.includes('totalCount'), '一覧の中身を返さない')
      const def = await get(NEW, 'list', '')
      assert.deepEqual({ status: def.status, json: def.json }, { status: 200, json: { ok: true, data: d } })
    }
    listData = { list: null, totalCount: 0 }
    assert.equal((await get(NEW, 'list', `?shopId=${BON.shop}`)).status, 200)
  })
  await t('shopId・inquiryNumber が無い件は inquiryNo の先頭 6 桁で判定し、3 つとも無ければ不一致', async () => {
    listData = { totalCount: 2, list: [{ inquiryNo: `${BON.shop}-1` }, { inquiryNumber: `${BON.shop}-2` }] }
    assert.equal((await get(NEW, 'list', `?shopId=${BON.shop}`)).status, 200)
    listData = { totalCount: 1, list: [{ inquiryNo: `${DEF.shop}-1` }] }
    assert.deepEqual((await get(NEW, 'list', `?shopId=${BON.shop}`)).json, { ok: false, reason: 'shop_mismatch_in_response', shopId: BON.shop, total: 1, foreign: 1 })
    listData = { totalCount: 1, list: [{ inquiryNo: 'ABC-1' }] }
    assert.equal((await get(NEW, 'list', `?shopId=${BON.shop}`)).json.reason, 'shop_mismatch_in_response')
    listData = { totalCount: 1, list: [{ inquiryNumber: `${DEF.shop}-1`, inquiryNo: `${BON.shop}-1` }] }
    assert.equal((await get(NEW, 'list', `?shopId=${BON.shop}`)).json.reason, 'shop_mismatch_in_response', 'inquiryNumber があれば inquiryNumber を優先')
  })
  await t('shopId=既定の店舗 と明示したときも、別の店舗が混ざれば 502', async () => {
    listData = { list: [{ inquiryNumber: `${BON.shop}-1`, shopId: Number(BON.shop) }] }
    assert.equal((await get(NEW, 'list', `?shopId=${DEF.shop}`)).json.reason, 'shop_mismatch_in_response')
  })

  // ===== 5. 登録の無い店舗・形の違う shopId → 400・楽天へは行かない =====
  await t('登録の無い店舗は 400 unknown_shop・楽天へ行かない・既定のキーに落とさない（5 つの口すべて）', async () => {
    for (const s of ['123456', '000000']) {
      const calls: Array<() => Promise<any>> = [
        () => get(NEW, 'list', `?shopId=${s}`),
        () => get(NEW, 'attachment', `?path=p&label=l&shopId=${s}`),
        () => get(NEW, 'expiry', `?shopId=${s}`),
        () => reply(NEW, { shopId: s, inquiryNumber: `${s}-1`, message: 'm' }),
        () => upload(NEW, s),
      ]
      for (const c of calls) {
        const r = await record(c)
        assert.equal(r.sent.length, 0)
        assert.equal((r.result as any).status, 400)
        assert.deepEqual((r.result as any).json, { ok: false, reason: 'unknown_shop', shopId: s })
      }
    }
  })
  await t('片方のキーだけ・空白だけのキーも unknown_shop（既定のキーに落とさない）', async () => {
    delete process.env[`RAKUTEN_SHOP_${BON.shop}_LICENSE_KEY`]
    let r = await record(() => reply(NEW, { shopId: BON.shop, inquiryNumber: `${BON.shop}-1`, message: 'm' }))
    assert.equal(r.sent.length, 0); assert.equal((r.result as any).json.reason, 'unknown_shop')
    setEnv(); process.env[`RAKUTEN_SHOP_${BON.shop}_SERVICE_SECRET`] = '   '
    r = await record(() => get(NEW, 'list', `?shopId=${BON.shop}`))
    assert.equal(r.sent.length, 0); assert.equal((r.result as any).json.reason, 'unknown_shop')
    setEnv()
  })
  await t('形の違う shopId は 400 invalid_shop・楽天へ行かない', async () => {
    const bad = ['', '44295', '4429560', 'abcdef', ' 442956', '442956 ', '44295６', '442956&x=1', '../../x']
    for (const s of bad) {
      for (const c of [() => get(NEW, 'list', `?shopId=${encodeURIComponent(s)}`), () => get(NEW, 'expiry', `?shopId=${encodeURIComponent(s)}`),
        () => get(NEW, 'attachment', `?path=p&label=l&shopId=${encodeURIComponent(s)}`), () => upload(NEW, s)]) {
        const r = await record(c)
        assert.equal(r.sent.length, 0, s); assert.deepEqual((r.result as any).json, { ok: false, reason: 'invalid_shop' }, s)
      }
    }
    for (const s of [442956, '', true, ['442956'], { id: '442956' }]) {
      const r = await record(() => reply(NEW, { shopId: s, inquiryNumber: `${BON.shop}-1`, message: 'm' }))
      assert.equal(r.sent.length, 0); assert.equal((r.result as any).status, 400); assert.equal((r.result as any).json.reason, 'invalid_shop')
    }
  })
  await t('shopId が 2 つ（クエリ・フォームの重複）は 400 invalid_shop・楽天へ行かない（同じ値の重複も）', async () => {
    for (const [x, y] of [[BON.shop, BON.shop], [BON.shop, DEF.shop], [DEF.shop, DEF.shop]]) {
      const calls: Array<() => Promise<any>> = [
        () => get(NEW, 'list', `?shopId=${x}&shopId=${y}`),
        () => get(NEW, 'attachment', `?path=p&label=l&shopId=${x}&shopId=${y}`),
        () => get(NEW, 'expiry', `?shopId=${x}&shopId=${y}`),
        () => upload(NEW, [x, y]),
      ]
      for (const c of calls) {
        const r = await record(c)
        assert.equal(r.sent.length, 0); assert.equal((r.result as any).status, 400)
        assert.deepEqual((r.result as any).json, { ok: false, reason: 'invalid_shop' })
      }
    }
  })
  await t('本文の shopId が null は指定なし（既定の店舗）として扱う', async () => {
    const r = await record(() => reply(NEW, { shopId: null, inquiryNumber: `${DEF.shop}-1`, message: 'm' }))
    assert.equal((r.result as any).status, 200); assert.equal(r.sent[0].headers.authorization, esa(DEF.secret, DEF.license))
  })

  // ===== 6. 返信の店舗不一致 → 400・楽天へは行かない =====
  await t('shopId=442956 で 372877 の問い合わせ → 400 shop_mismatch（dryRun でも）', async () => {
    for (const dryRun of [false, true]) {
      const r = await record(() => reply(NEW, { shopId: BON.shop, inquiryNumber: `${DEF.shop}-20261201-0001`, message: 'm', dryRun }))
      assert.equal(r.sent.length, 0)
      assert.deepEqual((r.result as any).json, { ok: false, reason: 'shop_mismatch', shopId: BON.shop, inquiryShopId: DEF.shop })
      assert.equal((r.result as any).status, 400)
    }
  })
  await t('店舗を明示したとき、先頭が店舗番号でない問い合わせ番号も 400 shop_mismatch', async () => {
    for (const n of ['ABC-1', '442956', '4429561-1', `x${BON.shop}-1`]) {
      const r = await record(() => reply(NEW, { shopId: BON.shop, inquiryNumber: n, message: 'm' }))
      assert.equal(r.sent.length, 0); assert.equal((r.result as any).json.reason, 'shop_mismatch', n)
    }
    const r = await record(() => reply(NEW, { shopId: DEF.shop, inquiryNumber: `${BON.shop}-1`, message: 'm' }))
    assert.equal(r.sent.length, 0); assert.equal((r.result as any).json.reason, 'shop_mismatch')
  })
  await t('指定なしで 442956 の問い合わせ → 400 shop_mismatch（Nextオンラインのキーで Bondone に送らない）', async () => {
    for (const dryRun of [false, true]) {
      const r = await record(() => reply(NEW, { inquiryNumber: `${BON.shop}-20261201-0001`, message: 'm', dryRun }))
      assert.equal(r.sent.length, 0)
      assert.deepEqual((r.result as any).json, { ok: false, reason: 'shop_mismatch', shopId: DEF.shop, inquiryShopId: BON.shop })
    }
  })
  await t('必須項目が無いときは今までどおり先に 400（店舗の確かめより前）', async () => {
    const r = await reply(NEW, { shopId: 'bad', message: 'm' })
    assert.deepEqual(r.json, { ok: false, reason: 'inquiryNumber and message are required' })
  })

  // ===== 7. x-api-key の確認は今までどおり（店舗の確かめより前）=====
  await t('x-api-key が無ければ店舗の指定にかかわらず 401・楽天へ行かない', async () => {
    sent = []
    const r = await capture(await listNew.GET(new NextRequest(`http://localhost/api/boss/inquiry/list?shopId=${BON.shop}`)))
    assert.equal(r.status, 401); assert.equal(sent.length, 0)
  })

  // ===== 8. キーがログ・応答に出ない =====
  await t('ログ・応答（楽天への要求ヘッダー以外）に偽のキー・ESA の値が出ない', async () => {
    // 楽天の失敗応答・例外の経路も通しておく
    const origFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response('err', { status: 500 })) as typeof fetch
    await get(NEW, 'list', `?shopId=${BON.shop}`); await reply(NEW, { shopId: BON.shop, inquiryNumber: `${BON.shop}-1`, message: 'm' })
    await get(NEW, 'attachment', `?path=p&label=l&shopId=${BON.shop}`); await upload(NEW, BON.shop); await get(NEW, 'expiry', `?shopId=${BON.shop}`)
    globalThis.fetch = (async () => { throw new Error('network down') }) as typeof fetch
    await get(NEW, 'list', `?shopId=${BON.shop}`); await upload(NEW, BON.shop); await get(NEW, 'expiry', `?shopId=${BON.shop}`)
    globalThis.fetch = origFetch
    const all = [...logs, ...responses].join('\n')
    for (const s of SECRET_STRINGS) assert.ok(!all.includes(s), '漏れ: ' + s.slice(0, 12))
    assert.ok(logs.some((l) => l.includes(`shopId=${BON.shop}`)), '店舗 ID はログに出る')
  })
} finally {
  rmSync(baseDir, { recursive: true, force: true })
}
console.log(`\n${ok} 件 OK`)
