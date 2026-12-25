# セルフホスト手順

苔むすを自分の Cloudflare アカウントに立てる手順。立てた人がその苔むすの管理人で、自分の庭が 1 つできる。
コマンドはリポのルートで `pnpm install` を済ませたあと、`apps/web` で打つ（`wrangler` はリポが固定した版を `pnpm exec` で使う）。

## 要るもの

- Cloudflare アカウント（Workers Free で足りる）
- GitHub アカウント（このリポを fork する）
- Node 24 と pnpm 9（`package.json` の `packageManager` の版）
- パスワードマネージャ（`BODY_KEY` を控える）

## 取り返しがつかないところ

| 項目 | 間違えると |
| --- | --- |
| `RP_ID` / `ORIGIN` | 最初のパスキー登録の後に変えると、登録したパスキーが全部使えなくなる |
| `BODY_KEY` | Cloudflare からは読み戻せない。失うと本文は二度と復号できない |
| `PAT_PEPPER` | 変えると、発行した PAT が全部効かなくなる |
| `INITIAL_REGISTRATION_TOKEN` | 登録が済んだら消す。残っていると、値を知る人が自分の庭にパスキーを足せる |
| 非本番ブランチのビルド（Workers Builds） | preview も本番の D1 を使う。OFF にする |

## 1. fork と D1

1. GitHub で [okayus/kokemusu](https://github.com/okayus/kokemusu) を fork し、clone して `pnpm install`。
2. `cd apps/web && pnpm exec wrangler login`
3. `pnpm exec wrangler d1 create kokemusu-db` を打ち、表示された `database_id` を控える。

## 2. `wrangler.jsonc` を自分の値にする

`apps/web/wrangler.jsonc` の 4 か所を変えて commit する。

| キー | 値 |
| --- | --- |
| `name` | Worker 名。URL の先頭になる（`kokemusu` のままでよい） |
| `vars.RP_ID` | `<name>.<アカウントの subdomain>.workers.dev` |
| `vars.ORIGIN` | `https://` ＋ `RP_ID` |
| `d1_databases[0].database_id` | 1 で控えた UUID |

- アカウントの subdomain は dash の Workers & Pages に出ている。変えると URL が変わり、`RP_ID` も変わるので、登録より前に決める。
- `RP_ID` の横のコメント（Never edit）は、本家の本番の値を守るためのもの。fork では最初の登録より前に自分の値にし、その後は変えない。
- 独自ドメインで出すなら、最初からそのホスト名を `RP_ID` / `ORIGIN` にする（Cloudflare は workers.dev を個人・趣味のプロジェクト向けとしている）。

## 3. デプロイ

**Workers Builds（推奨）**: dash の Workers & Pages → Create → Continue with GitHub で fork を選ぶ。`main` への push のたびに Cloudflare 側でビルドとデプロイが走り、GitHub に Cloudflare の鍵を置かずに済む。

| 設定 | 値 |
| --- | --- |
| Worker 名 | `wrangler.jsonc` の `name` と同じ（違うと 2 つ目の Worker ができる） |
| Root directory（詳細設定の「パス」） | `apps/web` |
| Build command | `pnpm install --frozen-lockfile && pnpm run build` |
| Deploy command | `pnpm exec wrangler d1 migrations apply kokemusu-db --remote && pnpm exec wrangler deploy` |
| API トークン（詳細設定） | 「新しいトークンを作成する」。migrate が `Authentication error [code: 10000]` で落ちたら、そのトークンに D1 Edit を足す。deploy が KV を作るところで落ちたら、Workers KV Storage Edit を足す |
| 非本番ブランチのビルド | OFF |

**手元から**: `pnpm run db:migrate:prod && pnpm run deploy`。初回は `wrangler.jsonc` に、作った KV の `id` が書き足される（commit しても戻してもよい）。

どちらでも、`curl https://<RP_ID>/health` が `{"status":"ok"}` を返せばデプロイできている。

## 4. Secret を入れる

`pnpm exec wrangler secret put <名前>` のプロンプトに値を貼る。確かめるのは `pnpm exec wrangler secret list`。

| Secret | 作り方 | 無いとき |
| --- | --- | --- |
| `SESSION_SECRET` | `openssl rand -hex 32` | ログインも登録も 503 |
| `BODY_KEY` | `openssl rand -base64 32`。**先にパスワードマネージャへ保存**してから貼る | 苔片の投稿・一覧・編集が 503 |
| `INITIAL_REGISTRATION_TOKEN` | `openssl rand -hex 32`。登録のあいだだけ置く | 登録が 403 |
| `PAT_PEPPER` | `openssl rand -hex 32`。API から投稿するなら、最初の PAT より前に | PAT の発行が 503 |

`openssl … | wrangler secret put BODY_KEY` と直接つながない。値が一度も画面に出ず、どこにも控えられない。

## 5. 庭を作る

1. `https://<RP_ID>/` を開き、「初回登録（登録トークンが必要）」に表示名・登録トークン・端末名を入れて「パスキーを作って登録」を押す。そのままログインした状態になる。
2. 2 台目の端末でも同じ登録をする（同じ庭にパスキーが足される）。パスキーを全部失くすと入れなくなるので、2 台以上を勧める。
3. `pnpm exec wrangler secret delete INITIAL_REGISTRATION_TOKEN` で登録を閉じる。

## 6. 使い続ける

- **更新**: 本家の `main` を fork に取り込んで push する。Workers Builds が migration とデプロイを済ませる（手元からなら 3 を打ち直す）。
- **戻す**: D1 の Time Travel で、Free なら 7 日、Paid なら 30 日前まで戻せる。もっと長く持つなら `pnpm exec wrangler d1 export kokemusu-db --remote --output <file>` で dump を取る。本文は暗号文のまま入るので、読むには同じ `BODY_KEY` が要る。エージェントの許可（KV）はどちらにも入らないので、失えばつなぎ直す。
- **パスキーを全部失くした**: `INITIAL_REGISTRATION_TOKEN` をもう一度入れて 5 の登録をやり直す。既存の庭にパスキーが足され、苔片はそのまま残る。終わったら消す。
- **無料枠**: Workers は 1 日 10 万リクエスト、D1 は 1 日に読み 500 万行・書き 10 万行、KV は 1 日に読み 10 万回・書き込み 1,000 回（UTC 0 時に戻る）。1 人の日記なら十分に収まる。
- **API で投稿する**: [senders.md](senders.md)。
- **AI エージェントをつなぐ**: 設定の「エージェント（MCP）」に出る URL を、エージェントの MCP の設定に入れる（[features.md](features.md) §9）。
  許可の記録を置く KV（`<name>-oauth-kv`）は最初のデプロイが作るので、用意するものは無い。「読む」を許すと、本文の平文がエージェントの事業者に渡る。
- **知り合いを招く**: 設定の「招待（知り合いの庭）」で使い捨てのリンクを作って渡すと、相手は自分の庭を 1 つ作れる（[ADR-0011](adr/0011-invite-acquaintances-into-gardens.md)）。
  庭どうしは互いに見えないが、管理人は仕組み上ほかの庭の本文も読める立場にあり、無料枠も全部の庭で分け合う。

## 手元で動かす（任意）

`apps/web/.dev.vars.example` を `.dev.vars` にコピーして値を入れ、ルートで `pnpm dev`。`ORIGIN` はブラウザで開く URL に合わせる（コンテナを使わないなら `http://localhost:5173`）。
本家はコンテナで開発しているが（[dev-environment.md](dev-environment.md)）、セルフホストには要らない。
