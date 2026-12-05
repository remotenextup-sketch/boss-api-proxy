export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { requireProxyApiKey } from "@/lib/proxyAuth";
import { buildRmsEsaAuthHeader, checkInquiryShop, resolveRmsShop } from "@/lib/rmsShop";

const RAKUTEN_BASE = "https://api.rms.rakuten.co.jp";
const RAKUTEN_EP_REPLY = `${RAKUTEN_BASE}/es/1.0/inquirymng-api/inquiry/reply`;
const RAKUTEN_EP_COMPLETE = `${RAKUTEN_BASE}/es/1.0/inquirymng-api/inquiries/complete`;

// 楽天ドメイン許可リスト（GAS rakutenIsAllowedUrl_ 準拠）
const ALLOWED_RAKUTEN_DOMAINS = [
  "rakuten.co.jp",
  "rakuten.ne.jp",
  "rakuten.com",
  "rakuten-bank.co.jp",
  "trafficgate.net",
  "rakuten-card.co.jp",
  "payment.sej.co.jp",
  "faq.rakuten.net",
  "support.rakuten-card.jp",
  "r10s.jp",
  "item.rakuten.co.jp",
];


function isAllowedUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return ALLOWED_RAKUTEN_DOMAINS.some(
      (d) => host === d || host.endsWith(`.${d}`)
    );
  } catch {
    return false;
  }
}

function wrapLine(line: string, maxLen: number): string {
  const chunks: string[] = [];
  for (let i = 0; i < line.length; i += maxLen) {
    chunks.push(line.slice(i, i + maxLen));
  }
  return chunks.join("\n");
}

// GAS rakutenSanitizeMessage_ と同じルール
function sanitizeMessage(s: string): string {
  s = String(s || "").trim();

  // 1行300文字でラップ
  s = s
    .split("\n")
    .map((line) => wrapLine(line, 300))
    .join("\n");

  // 非HTTPS URL / 楽天以外のドメインを除去
  s = s.replace(/(https?:\/\/[^\s]+)/g, (url) => {
    return /^https:\/\//i.test(url) && isAllowedUrl(url) ? url : "";
  });

  // 2000文字で切り捨て
  if (s.length > 2000) s = s.slice(0, 2000);

  // 空文字フォールバック
  if (!s)
    s = "お問い合わせありがとうございます。内容を確認のうえご案内いたします。";

  return s;
}

export async function POST(req: NextRequest) {
  const denied = requireProxyApiKey(req);
  if (denied) return denied;

  try {
    const body = await req.json();
    const { inquiryNumber, message, dryRun = false, complete = true, attachments, shopId: requestedShopId } = body as {
      shopId?: unknown;
      inquiryNumber?: string;
      message?: string;
      dryRun?: boolean;
      complete?: boolean;
      attachments?: Array<{ label?: string; path?: string }>;
    };

    // 楽天は添付1件までしか受け付けない（複数指定すると400）
    const validAttachments = (attachments ?? [])
      .filter((a) => a && typeof a.label === "string" && typeof a.path === "string" && a.label && a.path)
      .slice(0, 1) as Array<{ label: string; path: string }>;

    // バリデーション
    if (!inquiryNumber || !message) {
      return NextResponse.json(
        { ok: false, reason: "inquiryNumber and message are required" },
        { status: 400 }
      );
    }

    // 店舗の指定（任意・本文の shopId）。指定なしは既定の店舗（RAKUTEN_SHOP_ID）で今までと同じ
    const selected = resolveRmsShop(requestedShopId);
    if (!selected.ok) return selected.response;
    const shop = selected.shop;

    // 楽天へ送る shopId は選んだ店舗のもの（既定の店舗は環境変数 RAKUTEN_SHOP_ID）
    const shopId = shop.isDefault ? process.env.RAKUTEN_SHOP_ID?.trim() : shop.shopId;
    if (!shopId) {
      return NextResponse.json(
        { ok: false, reason: "RAKUTEN_SHOP_ID is not set" },
        { status: 500 }
      );
    }

    // 問い合わせ番号の先頭 6 桁が選んだ店舗と違えば送らない（別の店舗のキーで返信しない）
    const mismatch = checkInquiryShop(shop, inquiryNumber);
    if (mismatch) return mismatch;

    const sanitized = sanitizeMessage(message);

    // dryRun: 楽天APIを叩かず送信予定ペイロードを返す
    if (dryRun) {
      return NextResponse.json({
        ok: true,
        dryRun: true,
        payload: {
          replyEndpoint: RAKUTEN_EP_REPLY,
          completeEndpoint: RAKUTEN_EP_COMPLETE,
          inquiryNumber,
          shopId,
          message: sanitized,
          messageLength: sanitized.length,
          attachments: validAttachments,
        },
      });
    }

    const authHeader = buildRmsEsaAuthHeader(shop);

    // Step 1: 楽天へ返信
    console.log(`[rakuten-reply] inquiryNumber=${inquiryNumber} shopId=${shopId} msgLen=${sanitized.length} attachments=${validAttachments.length}`)
    const replyRes = await fetch(RAKUTEN_EP_REPLY, {
      method: "POST",
      headers: {
        Authorization: authHeader,
        "Content-Type": "application/json; charset=utf-8",
        Accept: "application/json",
      },
      body: JSON.stringify({
        inquiryNumber,
        shopId,
        message: sanitized,
        ...(validAttachments.length > 0 ? { attachments: validAttachments } : {}),
      }),
    });

    const replyDetail = await replyRes.text();
    console.log(`[rakuten-reply] reply status=${replyRes.status} body=${replyDetail.slice(0, 300)}`)

    if (replyRes.status !== 201) {
      return NextResponse.json(
        {
          ok: false,
          reason: "rakuten_reply_failed",
          status: replyRes.status,
          detail: replyDetail,
        },
        { status: 502 }
      );
    }

    // Step 2: 返信完了マーク（complete=true のときのみ実行）
    if (!complete) {
      return NextResponse.json({ ok: true, replied: true, completed: false });
    }

    const completeRes = await fetch(RAKUTEN_EP_COMPLETE, {
      method: "PATCH",
      headers: {
        Authorization: authHeader,
        "Content-Type": "application/json; charset=utf-8",
        Accept: "application/json",
      },
      body: JSON.stringify({ inquiryNumbers: [inquiryNumber] }),
    });

    if (completeRes.status !== 200) {
      const detail = await completeRes.text();
      console.log(`[rakuten-reply] complete status=${completeRes.status} body=${detail.slice(0, 300)}`);
      // reply は成功しているので ok:true だが警告を返す
      return NextResponse.json({
        ok: true,
        replied: true,
        completed: false,
        completeWarning: `complete failed (${completeRes.status}): ${detail}`,
      });
    }

    const completeJson = (await completeRes.json()) as {
      result?: { ok?: string[]; error?: { inquiryNumber: string; errorMessage: string }[] };
    };
    const completeErrors = completeJson.result?.error ?? [];

    if (completeErrors.length > 0) {
      return NextResponse.json({
        ok: true,
        replied: true,
        completed: false,
        completeWarning: `complete errors: ${JSON.stringify(completeErrors)}`,
      });
    }

    return NextResponse.json({ ok: true, replied: true, completed: true });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "unknown_error";
    return NextResponse.json(
      { ok: false, reason: "internal_error", message: msg },
      { status: 500 }
    );
  }
}
