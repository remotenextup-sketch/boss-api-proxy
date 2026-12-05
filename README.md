## Overview
This repository provides a proxy server for BOSS External API integration.

## Purpose
- OAuth authentication handling
- Secure access to BOSS APIs

## 楽天 RMS の店舗の指定（複数店舗）

対象は RMS の口だけ：`inquiry/list`・`inquiry/reply`・`inquiry/attachment`（GET）・`inquiry/attachment/upload`・`license/expiry`。
BOSS の口（find-order・order-shipments・order-consignees・oauth）と `items/prices` は店舗の指定を受け付けず、今までどおり。

### 引数
| 口 | 指定のしかた |
|---|---|
| `GET /api/boss/inquiry/list` | クエリ `?shopId=442956` |
| `POST /api/boss/inquiry/reply` | JSON 本文 `"shopId": "442956"`（文字列） |
| `GET /api/boss/inquiry/attachment` | クエリ `?shopId=442956` |
| `POST /api/boss/inquiry/attachment/upload` | multipart のフォーム項目 `shopId=442956` |
| `GET /api/boss/license/expiry` | クエリ `?shopId=442956` |

- 指定なし（本文では `null` も同じ）→ 既定の店舗。楽天へ送る要求は今までと同じ
- `RAKUTEN_SHOP_ID` と同じ値 → 既定の店舗
- 6 桁の数字の文字列でない・`shopId` が 2 つ以上（クエリ・フォーム項目の重複）→ `400 invalid_shop`
- 既定以外でキーが無い・空 → `400 unknown_shop`（既定の店舗のキーには落とさない）
- `inquiry/reply`：
  - `shopId` を指定したとき、`inquiryNumber` が `<shopId>-` で始まらなければ `400 shop_mismatch`（楽天へは送らない。dryRun でも同じ）
  - 指定なしでも、`inquiryNumber` の先頭 6 桁が `RAKUTEN_SHOP_ID` と違う店舗番号なら `400 shop_mismatch`
  - 楽天へ送る本文の `shopId` は選んだ店舗のもの（既定の店舗は `RAKUTEN_SHOP_ID`）
- `inquiry/list`：`shopId` を指定したときだけ、応答の各問い合わせの `shopId`（無ければ `inquiryNumber`、それも無ければ `inquiryNo` の先頭 6 桁）を確かめ、別の店舗が 1 件でも混ざれば（3 つとも無い件も）一覧を返さず `502 shop_mismatch_in_response`。`list` が配列でない、または `list` が無いのに `totalCount` が数値の 0 でなければ `502 unverifiable_response`。指定なしの応答は今までどおり
- 添付（`inquiry/attachment/upload`・`inquiry/attachment`）は、その添付を付ける返信と同じ `shopId` で登録・取得すること（添付は店舗ごとのキーで登録されるため、別の店舗のキーでは取得・返信に使えない前提）
- `license/expiry`：`RAKUTEN_EP_LICENSE_EXPIRY`（手入力の URL）は既定の店舗だけに使う

### 環境変数
| 店舗 | 変数 |
|---|---|
| 既定の店舗（今まで） | `RAKUTEN_SERVICE_SECRET`・`RAKUTEN_LICENSE_KEY`・`RAKUTEN_SHOP_ID`（`RAKUTEN_EP_LICENSE_EXPIRY` は任意） |
| 追加の店舗 `<shopId>` | `RAKUTEN_SHOP_<shopId>_SERVICE_SECRET`・`RAKUTEN_SHOP_<shopId>_LICENSE_KEY`（例 `RAKUTEN_SHOP_442956_SERVICE_SECRET`） |

キーの値はログ・応答に出さない（店舗 ID は出す）。試験：`npx tsx scripts/test-rms-multi-shop.ts`（偽の fetch・偽のキー。楽天へは接続しない）。
