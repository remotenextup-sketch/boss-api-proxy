export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { requireProxyApiKey } from "@/lib/proxyAuth";
import { buildRmsEsaAuthHeader, countForeignInquiries, resolveRmsShopFromValues } from "@/lib/rmsShop";

const RAKUTEN_BASE = "https://api.rms.rakuten.co.jp";
const RAKUTEN_EP_INQUIRIES = `${RAKUTEN_BASE}/es/1.0/inquirymng-api/inquiries`;

export async function GET(req: NextRequest) {
  const denied = requireProxyApiKey(req);
  if (denied) return denied;

  // 店舗の指定（任意・?shopId=442956）。指定なしは既定の店舗で今までと同じ
  const selected = resolveRmsShopFromValues(new URL(req.url).searchParams.getAll("shopId"));
  if (!selected.ok) return selected.response;
  const shop = selected.shop;

  let authHeader: string;
  try {
    authHeader = buildRmsEsaAuthHeader(shop);
  } catch (e) {
    return NextResponse.json({ ok: false, reason: (e as Error).message }, { status: 500 });
  }

  const { searchParams } = new URL(req.url);
  const fromDate = searchParams.get("fromDate");   // YYYY-MM-DD
  const toDate = searchParams.get("toDate");       // YYYY-MM-DD
  const status = searchParams.get("status") ?? "all"; // all | unread | read
  const limit = searchParams.get("limit") ?? "100";
  const page = searchParams.get("page") ?? "1";

  const params = new URLSearchParams({ status, limit, page });
  if (fromDate) params.set("fromDate", fromDate.length === 10 ? `${fromDate}T00:00:00` : fromDate);
  if (toDate) params.set("toDate", toDate.length === 10 ? `${toDate}T23:59:59` : toDate);

  const url = `${RAKUTEN_EP_INQUIRIES}?${params.toString()}`;

  let rakutenRes: Response;
  try {
    rakutenRes = await fetch(url, {
      headers: {
        Authorization: authHeader,
        Accept: "application/json",
      },
    });
  } catch (e) {
    return NextResponse.json(
      { ok: false, reason: "fetch_failed", detail: String(e) },
      { status: 502 }
    );
  }

  const text = await rakutenRes.text();
  if (!rakutenRes.ok) {
    return NextResponse.json(
      { ok: false, reason: `Rakuten API returned ${rakutenRes.status}`, detail: text },
      { status: 502 }
    );
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return NextResponse.json(
      { ok: false, reason: "invalid_json", detail: text.slice(0, 500) },
      { status: 502 }
    );
  }

  // 店舗を明示したときは、応答の問い合わせがすべてその店舗のものか確かめる。
  // 別の店舗の問い合わせが 1 件でも混ざれば、取り違えを防ぐため一覧は返さない（除外して返すと取りこぼしに気づけないため）
  if (shop.explicit && shop.shopId) {
    const counted = countForeignInquiries(json, shop.shopId);
    if (!counted || counted.foreign > 0) {
      console.log(`[rakuten-list] shop_mismatch_in_response shopId=${shop.shopId} total=${counted?.total ?? "?"} foreign=${counted?.foreign ?? "?"}`);
      return NextResponse.json(
        {
          ok: false,
          reason: counted ? "shop_mismatch_in_response" : "unverifiable_response",
          shopId: shop.shopId,
          total: counted?.total ?? null,
          foreign: counted?.foreign ?? null,
        },
        { status: 502 }
      );
    }
  }

  return NextResponse.json({ ok: true, data: json });
}
