export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { requireProxyApiKey } from "@/lib/proxyAuth";
import { buildRmsEsaAuthHeader, resolveRmsShop } from "@/lib/rmsShop";

// 問い合わせ返信に添付するファイルを楽天へ登録する。
// 楽天側の制限（inquirymngapi.attachment.post）:
//   ・1リクエストにつき1ファイル
//   ・5MB以下
//   ・ファイル名は拡張子込み100文字以内
//   ・png / jpeg / jpg / gif / pdf のみ
//   ・ファイル名に [ ] を含めると後から取得できなくなる
//   ・保存期限はアップロードから90日

const RAKUTEN_BASE = "https://api.rms.rakuten.co.jp";
const RAKUTEN_EP_ATTACHMENT = `${RAKUTEN_BASE}/es/1.0/inquirymng-api/attachment`;

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_LABEL_LENGTH = 100;
const ALLOWED_EXTENSIONS = ["png", "jpeg", "jpg", "gif", "pdf"];
const MIME_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  gif: "image/gif",
  pdf: "application/pdf",
};



export async function POST(req: NextRequest) {
  const denied = requireProxyApiKey(req);
  if (denied) return denied;

  let file: File | null = null;
  // 店舗の指定（任意・フォームの shopId=442956）。指定なしは既定の店舗で今までと同じ
  let shopIdRaw: unknown = undefined;
  try {
    const form = await req.formData();
    const value = form.get("file");
    if (value instanceof File) file = value;
    const shopValue = form.get("shopId");
    if (shopValue !== null) shopIdRaw = shopValue; // File が来た場合は invalid_shop になる
  } catch {
    return NextResponse.json(
      { ok: false, reason: "multipart/form-data で file を送ってください" },
      { status: 400 }
    );
  }

  if (!file) {
    return NextResponse.json({ ok: false, reason: "file is required" }, { status: 400 });
  }

  const selected = resolveRmsShop(shopIdRaw);
  if (!selected.ok) return selected.response;
  const shop = selected.shop;

  // 楽天へ送る前に、こちらで弾ける不備は先に返す（楽天のエラーは分かりにくいため）
  const name = file.name ?? "";
  const ext = name.split(".").pop()?.toLowerCase() ?? "";

  if (file.size > MAX_BYTES) {
    return NextResponse.json(
      { ok: false, reason: "file_too_large", detail: "添付できるのは5MBまでです" },
      { status: 413 }
    );
  }
  if (name.length > MAX_LABEL_LENGTH) {
    return NextResponse.json(
      { ok: false, reason: "filename_too_long", detail: "ファイル名は拡張子込み100文字以内にしてください" },
      { status: 400 }
    );
  }
  if (!ALLOWED_EXTENSIONS.includes(ext)) {
    return NextResponse.json(
      {
        ok: false,
        reason: "unsupported_extension",
        detail: `対応形式は ${ALLOWED_EXTENSIONS.join(" / ")} です`,
      },
      { status: 400 }
    );
  }
  if (name.includes("[") || name.includes("]")) {
    return NextResponse.json(
      { ok: false, reason: "invalid_filename", detail: "ファイル名に [ ] は使用できません" },
      { status: 400 }
    );
  }

  // multipart body を自前で組み立てる。
  // FormData を fetch に渡すと Transfer-Encoding: chunked になり、
  // 楽天のゲートウェイが Content-Length 無しのリクエストを弾く
  // （GA0001 Un-Authorised が返る）ため、Content-Length を明示する。
  const boundary = `----csplatform${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  const fileBuffer = Buffer.from(await file.arrayBuffer());
  const contentType = file.type || MIME_BY_EXTENSION[ext] || "application/octet-stream";
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${name}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
    "utf-8"
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf-8");
  const payload = Buffer.concat([head, fileBuffer, tail]);

  let res: Response;
  try {
    res = await fetch(RAKUTEN_EP_ATTACHMENT, {
      method: "POST",
      headers: {
        Authorization: buildRmsEsaAuthHeader(shop),
        Accept: "*/*",
        // 楽天のサンプルに合わせて User-Agent を明示する。
        // アップロードは別のWAFルールに当たることがあるため。
        "User-Agent": "cs-platform/1.0",
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        "Content-Length": String(payload.length),
      },
      body: payload,
    });
  } catch (e) {
    return NextResponse.json(
      { ok: false, reason: "rakuten_unreachable", detail: e instanceof Error ? e.message : String(e) },
      { status: 502 }
    );
  }

  const text = await res.text();
  console.log(`[rakuten-attachment] status=${res.status}${shop.isDefault ? "" : ` shopId=${shop.shopId}`} name=${name} size=${file.size} body=${text.slice(0, 200)}`);

  if (res.status !== 201) {
    return NextResponse.json(
      { ok: false, reason: "rakuten_upload_failed", status: res.status, detail: text },
      { status: 502 }
    );
  }

  let parsed: { result?: { label?: string; path?: string; errorMessage?: string } };
  try {
    parsed = JSON.parse(text);
  } catch {
    return NextResponse.json(
      { ok: false, reason: "invalid_response", detail: text.slice(0, 300) },
      { status: 502 }
    );
  }

  // 登録処理中のエラーは 201 でも errorMessage に入る
  if (parsed.result?.errorMessage) {
    return NextResponse.json(
      { ok: false, reason: "rakuten_upload_error", detail: parsed.result.errorMessage },
      { status: 502 }
    );
  }
  if (!parsed.result?.path || !parsed.result?.label) {
    return NextResponse.json(
      { ok: false, reason: "invalid_response", detail: text.slice(0, 300) },
      { status: 502 }
    );
  }

  return NextResponse.json({
    ok: true,
    label: parsed.result.label,
    path: parsed.result.path,
  });
}
