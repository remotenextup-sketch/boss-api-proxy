import { NextResponse } from "next/server";

// 楽天 RMS の店舗の選び方（inquiry/list・reply・attachment・attachment/upload・license/expiry で共通）。
//
//   shopId の指定なし           → 既定の店舗（RAKUTEN_SERVICE_SECRET・RAKUTEN_LICENSE_KEY・RAKUTEN_SHOP_ID）。今までと同じ
//   shopId = RAKUTEN_SHOP_ID    → 既定の店舗
//   それ以外の 6 桁             → RAKUTEN_SHOP_<shopId>_SERVICE_SECRET・RAKUTEN_SHOP_<shopId>_LICENSE_KEY
//                                 どちらかが無い・空なら 400 unknown_shop（既定の店舗のキーには落とさない）
//   6 桁の数字の文字列でない    → 400 invalid_shop
//
// キーの値はログにも応答にも出さない（店舗 ID は出してよい）。

const SHOP_ID_PATTERN = /^[0-9]{6}$/;
const INQUIRY_SHOP_PREFIX = /^([0-9]{6})-/;

export type RmsShop = {
  /** 既定の店舗か（指定なし、または RAKUTEN_SHOP_ID と同じ値） */
  isDefault: boolean;
  /** shopId が明示されたか（指定なしの既定の店舗は false） */
  explicit: boolean;
  /** 店舗 ID。既定の店舗で RAKUTEN_SHOP_ID が未設定なら null */
  shopId: string | null;
  /** 既定の店舗以外のキー（既定の店舗は buildRmsEsaAuthHeader が今までどおり環境変数から読む） */
  keys: { serviceSecret: string; licenseKey: string } | null;
};

export type RmsShopResult =
  | { ok: true; shop: RmsShop }
  | { ok: false; response: NextResponse };

function defaultShopId(): string | null {
  return process.env.RAKUTEN_SHOP_ID?.trim() || null;
}

function badRequest(reason: string, extra: Record<string, unknown> = {}): NextResponse {
  return NextResponse.json({ ok: false, reason, ...extra }, { status: 400 });
}

/**
 * 店舗を選ぶ。raw は GET のクエリ・POST の本文・フォームの値のどれか。
 * undefined・null は「指定なし」。それ以外は 6 桁の数字の文字列だけ受け付ける。
 */
export function resolveRmsShop(raw: unknown): RmsShopResult {
  if (raw === undefined || raw === null) {
    return { ok: true, shop: { isDefault: true, explicit: false, shopId: defaultShopId(), keys: null } };
  }
  if (typeof raw !== "string" || !SHOP_ID_PATTERN.test(raw)) {
    return { ok: false, response: badRequest("invalid_shop") };
  }
  const shopId = raw;
  if (shopId === defaultShopId()) {
    return { ok: true, shop: { isDefault: true, explicit: true, shopId, keys: null } };
  }
  const serviceSecret = process.env[`RAKUTEN_SHOP_${shopId}_SERVICE_SECRET`]?.trim();
  const licenseKey = process.env[`RAKUTEN_SHOP_${shopId}_LICENSE_KEY`]?.trim();
  if (!serviceSecret || !licenseKey) {
    console.log(`[rms-shop] unknown_shop shopId=${shopId}`);
    return { ok: false, response: badRequest("unknown_shop", { shopId }) };
  }
  return { ok: true, shop: { isDefault: false, explicit: true, shopId, keys: { serviceSecret, licenseKey } } };
}

/**
 * クエリ・フォームの値の一覧（getAll の結果）から店舗を選ぶ。
 * 0 個は指定なし、1 個はその値、2 個以上（重複の指定）は 400 invalid_shop。
 */
export function resolveRmsShopFromValues(values: unknown[]): RmsShopResult {
  if (values.length > 1) return { ok: false, response: badRequest("invalid_shop") };
  return resolveRmsShop(values.length === 1 ? values[0] : undefined);
}

/** 選んだ店舗のライセンスキー（license/expiry のクエリ用）。既定の店舗は今までどおり RAKUTEN_LICENSE_KEY */
export function rmsLicenseKey(shop: RmsShop): string {
  if (shop.keys) return shop.keys.licenseKey;
  return process.env.RAKUTEN_LICENSE_KEY?.trim() ?? "";
}

/**
 * ESA 認証ヘッダー。既定の店舗は今までと同じ読み方・同じエラー文。
 * 既定の店舗以外は resolveRmsShop でキーを確かめ済み。
 */
export function buildRmsEsaAuthHeader(shop: RmsShop): string {
  let serviceSecret: string | undefined;
  let licenseKey: string | undefined;
  if (shop.keys) {
    serviceSecret = shop.keys.serviceSecret;
    licenseKey = shop.keys.licenseKey;
  } else {
    serviceSecret = process.env.RAKUTEN_SERVICE_SECRET?.trim();
    licenseKey = process.env.RAKUTEN_LICENSE_KEY?.trim();
    if (!serviceSecret) throw new Error("RAKUTEN_SERVICE_SECRET is not set");
    if (!licenseKey) throw new Error("RAKUTEN_LICENSE_KEY is not set");
  }
  return (
    "ESA " +
    Buffer.from(`${serviceSecret}:${licenseKey}`, "utf-8").toString("base64")
  );
}

/** 問い合わせ番号の先頭 6 桁（例 442956-… → 442956）。形が違えば null */
export function inquiryShopPrefix(inquiryNumber: unknown): string | null {
  if (typeof inquiryNumber !== "string") return null;
  return INQUIRY_SHOP_PREFIX.exec(inquiryNumber)?.[1] ?? null;
}

/**
 * 問い合わせ番号と店舗が合っているか。合わなければ 400 shop_mismatch を返す（楽天へは行かない）。
 *   shopId を明示 → 問い合わせ番号は `<選んだ店舗ID>-` で始まること
 *   指定なし      → RAKUTEN_SHOP_ID があり、問い合わせ番号の先頭が別の 6 桁の店舗なら不一致
 *                   （先頭が 6 桁の店舗番号でない番号は今までどおり通す）
 */
export function checkInquiryShop(shop: RmsShop, inquiryNumber: unknown): NextResponse | null {
  const prefix = inquiryShopPrefix(inquiryNumber);
  if (shop.explicit) {
    if (prefix !== shop.shopId) {
      console.log(`[rms-shop] shop_mismatch shopId=${shop.shopId} inquiryShop=${prefix ?? "none"}`);
      return badRequest("shop_mismatch", { shopId: shop.shopId, inquiryShopId: prefix });
    }
    return null;
  }
  if (shop.shopId && prefix && prefix !== shop.shopId) {
    console.log(`[rms-shop] shop_mismatch shopId=${shop.shopId}(default) inquiryShop=${prefix}`);
    return badRequest("shop_mismatch", { shopId: shop.shopId, inquiryShopId: prefix });
  }
  return null;
}

/**
 * 問い合わせ一覧の応答（data.list[]）が、選んだ店舗のものだけか数える。
 * 各問い合わせの shopId → inquiryNumber の先頭 6 桁 → inquiryNo の先頭 6 桁 の順で判定し、
 * どれも無いものは不一致に数える。
 * list が無い応答は totalCount が数値の 0 のときだけ 0 件として扱う（それ以外は確かめられないので null）。
 * list が配列でなければ null（確かめられない）。
 */
export function countForeignInquiries(data: unknown, shopId: string): { total: number; foreign: number } | null {
  if (!data || typeof data !== "object") return null;
  const { list, totalCount } = data as { list?: unknown; totalCount?: unknown };
  if (list === undefined || list === null) {
    return totalCount === 0 ? { total: 0, foreign: 0 } : null;
  }
  if (!Array.isArray(list)) return null;
  let foreign = 0;
  for (const item of list) {
    const rec = (item && typeof item === "object" ? item : {}) as { shopId?: unknown; inquiryNumber?: unknown; inquiryNo?: unknown };
    const itemShop =
      rec.shopId !== undefined && rec.shopId !== null && rec.shopId !== ""
        ? String(rec.shopId)
        : inquiryShopPrefix(rec.inquiryNumber) ?? inquiryShopPrefix(rec.inquiryNo);
    if (itemShop !== shopId) foreign++;
  }
  return { total: list.length, foreign };
}
