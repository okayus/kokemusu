---
status: accepted
date: 2026-12-17
---

# Worker の送り側は、PAT を預からずに身元（OIDC トークン）で積む

外から苔片を作る道は PAT だけだった（[ADR-0002](0002-api-posting-via-receiver-side-pat.md)）。PAT は期限の無い秘密で、送り側の
Worker Secret に置く。漏れれば失効させるまで使え、入れ替えは人手になる。

2026-12-16 に Cloudflare が Workers の [OIDC トークン](https://developers.cloudflare.com/workers/configuration/federated-credentials/oidc-tokens/)
（`oidc_tokens` binding、open beta）を出した。Worker が `getToken()` を呼ぶと、Cloudflare がアカウントと Worker の ID を
`iss` と `sub` に書いた 5 分の JWT に署名する。公開鍵は誰でも取れるので、受け側は秘密を配らずに「どの Worker か」を
確かめられ、送り側が別のアカウントにいても成り立つ。

**決定**: 管理人は設定画面で、投稿を許す Worker の `Issuer` と `Subject` を登録する（表 `sender`）。苔むすは登録された Worker の
OIDC トークンを、PAT と同じ `Authorization: Bearer` で受ける。届く route（`POST /api/posts` と `GET /api/auth/me`）も
スコープ（`post:write`）も body も PAT と同じ。

- **ADR-0002 の「送り側の登録は持たない」を、この一点だけ改める**。持つのは身元と、管理人が付けた名前だけ。送り側ごとの
  フィールドや振る舞いは今後も持たない。
- **署名だけでは送り側を見分けられない**。公開鍵は全アカウントで同じものが配られている（2026-12-17 実測: 無関係なアカウント
  ID の JWKS でも、自分の Worker のトークンの署名検証が通った）。だから登録した `iss` と `sub` に全文一致し、`aud` が苔むすの
  `ORIGIN` に一致することまで確かめて、初めて受ける。
- **Preview とローカル開発の Worker は受けない**。`sub` が `worker:<id>:preview:<id>` と `worker:<id>:dev` になり、登録できる形
  （`worker:<32 桁>`）に入らない。`execution` が `deployed` であることも見る。
- **公開鍵の取得先を呼び出し側に選ばせない**。`iss` は `https://oidc.cloudflare.com/accounts/<32 桁>` の形だけを通し、登録の無い
  身元では鍵を取りに行かない。
- **登録できるのは管理人の庭だけで、ログインが要る**。PAT の発行と同じ理由で、無料枠はアカウントで共有していて
  （[ADR-0011](0011-invite-acquaintances-into-gardens.md)）、送り側に別の送り側を招き入れさせない。
- **PAT は残す**。CLI・エージェント・Cloudflare の外のマシンには、身元に署名してくれる発行者がいない。

## Considered options

- **PAT のまま、期限と自動の入れ替えを足す**: 秘密は残り、入れ替えの仕組みが送り側ごとに要る。
- **Service Binding で届いたことを身元の代わりにする**: 同じアカウントの中でしか結べない（ADR-0002 で退けた理由のまま）。
  Service Binding は経路としては今も使えて、トークンはその上を `Authorization` ヘッダで運ばれる。
- **身元を `wrangler.jsonc` の `vars` に書く**: 表も画面も要らないが、public リポにアカウント ID が載り、送り側を足すたびに
  deploy が要る。
- **`jose` を足す**: Cloudflare の例が使う。Hono の `verifyWithJwks` で足りるので、依存は増やさない。Hono 4.13 は時計のずれを
  許さないので、期限の判定だけ `core/oidc.ts` に置き、署名側の時計が 1 分まで進んでいても受ける。
- **`jti` を覚えて使い回しを断る**: 盗まれたトークンが 5 分以内に使い回される場合にだけ効き、投稿のたびに D1 の書き込みが増える。
  期限の無い PAT より悪くはならないので持たない。

## Consequences

- 送り側の Worker から、預ける秘密と、その入れ替えが無くなる。
- **open beta に依存する**。仕様が変わるか止まれば、登録した Worker からは積めなくなる。そのときは PAT に戻す。
- **`oidc.cloudflare.com` に依存する**。公開鍵を取れない間は `500`（トークンのせいではないので `401` にしない）。鍵は cache せず
  毎回取る。送り側は 1 日に数回しか積まず、鍵の入れ替わりにもそのまま追従できる。
- CPU 時間は、発行・鍵の取得・検証を合わせて 1〜8 ms（使い捨ての Worker で 10 回実測、2026-12-17。無料プランの上限は 10 ms）。
- Worker を消して作り直すと `sub` が変わるので登録し直す。改名では変わらない。
- 断った理由は応答に出さない（どれも `401 unauthorized`）。Workers Logs に `worker token refused: <理由>` と出す。Hono の
  エラー文にはトークンの全文が入るので、出すのは名前だけにする。
- e2e は受け入れる経路を通せない（署名できるのは Cloudflare だけ）。単体テスト `worker/middleware/oidc.test.ts` が自作の鍵で通し、
  本番では送り側の `GET /api/auth/me` で確かめる。
