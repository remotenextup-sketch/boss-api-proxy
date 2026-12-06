export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { requireProxyApiKey } from "@/lib/proxyAuth";
import { buildRmsEsaAuthHeader, resolveRmsShopFromValues } from "@/lib/rmsShop";

const RAKUTEN_BASE = "https://api.rms.rakuten.co.jp";



export async function GET(req: NextRequest) {
  const denied = requireProxyApiKey(req);
  if (denied) return denied;

  const { searchParams } = new URL(req.url);
  const path = searchParams.get("path");
  const label = searchParams.get("label");

  if (!path) {
    return NextResponse.json({ ok: false, reason: "path is required" }, { status: 400 });
  }
  if (!label) {
    return NextResponse.json({ ok: false, reason: "label is required" }, { status: 400 });
  }

  // 店舗の指定（任意・?shopId=442956）。指定なしは既定の店舗で今までと同じ
  const selected = resolveRmsShopFromValues(searchParams.getAll("shopId"));
  if (!selected.ok) return selected.response;

  let authHeader: string;
  try {
    authHeader = buildRmsEsaAuthHeader(selected.shop);
  } catch (e) {
    return NextResponse.json({ ok: false, reason: (e as Error).message }, { status: 500 });
  }

  const url = `${RAKUTEN_BASE}/es/1.0/inquirymng-api/attachment?path=${encodeURIComponent(path)}&label=${encodeURIComponent(label)}`;

  const rakutenRes = await fetch(url, {
    headers: { Authorization: authHeader },
  });

  if (!rakutenRes.ok) {
    const errText = await rakutenRes.text().catch(() => '');
    return NextResponse.json(
      { ok: false, reason: `Rakuten API returned ${rakutenRes.status}`, detail: errText, url },
      { status: 502 }
    );
  }

  const contentType = rakutenRes.headers.get("content-type") ?? "application/octet-stream";
  const buffer = await rakutenRes.arrayBuffer();

  return new NextResponse(buffer, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "private, max-age=3600",
    },
  });
}
