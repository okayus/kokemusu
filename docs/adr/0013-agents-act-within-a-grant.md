---
status: accepted
date: 2026-12-24
---

# AI エージェントは、管理人の許可の範囲で庭を読み、苔片を積む（MCP と OAuth 2.1）

管理人は、AI エージェントと一緒に庭を振り返り、苔片を積みたい。いまはログイン済みのブラウザをエージェントに操作させている。
これでは画面でできることが全部できてしまう（苔片の削除、PAT の発行、パスキーの削除も。再認証は無い）。外から苔片を作る口は
あるが（[ADR-0002](0002-api-posting-via-receiver-side-pat.md)、[ADR-0012](0012-workers-prove-who-they-are.md)）、庭を読む口は無い。
使うエージェントは 1 つに決めない（Claude、ChatGPT、Gemini など）。

**決定**: 苔むすに MCP サーバー（`/mcp`）を置き、OAuth 2.1 の認可サーバーも苔むす自身が担う。管理人はエージェントをつなぐときに
パスキーでログインし、同意画面で**許可**を出す（[CONTEXT.md](../../CONTEXT.md)）。エージェントは、その範囲でだけ庭を読み、
苔片を積む。

- **どのエージェントも同じ口からつながる**。MCP と[その認可仕様](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)に
  従うものなら受け、名前や事業者で扱いを変えない。
- **許可は「読む」（`post:read`）と「積む」（`post:write`）の 2 つ**で、管理人が別々に選ぶ。編集・削除・付け替えと、設定画面で
  できること（PAT、送り側の登録、招待、パスキー）は MCP に出さない。
- **本人確認はいまのパスキー**。OAuth 2.1 は本人確認の方法を定めていないので、Google や GitHub のログインを足さずに済む。
- **外から庭を読めるのは許可だけ**。PAT と Worker の身元には `post:read` を足さない。エージェントのトークンは `/mcp` でだけ通り、
  `/api` では通らない。
- **許可を出せるのは管理人の庭だけ**。PAT と同じく、無料枠をアカウントで共有しているから
  （[ADR-0011](0011-invite-acquaintances-into-gardens.md)）。
- **つなぎ方は 2 つ**。名乗り（Client ID Metadata Document）を https の URL で公開しているエージェントは、苔むすの URL を入れる
  だけでつながる（2026-12 の公式文書では Claude、ChatGPT、Codex、VS Code）。公開していないもの（Gemini CLI など）には、管理人が
  設定画面でクライアント ID を発行する。
- **ログインしていない相手に KV を書き換えさせない**。だれでも登録できる口（Dynamic Client Registration）は開けない。名乗りを取りに
  行くのは、管理人がログインした後か、許可した記録のあるエージェントだけにする（ADR-0012 の「登録の無い身元では鍵を取りに
  行かない」と同じ）。ライブラリに任せると、未ログインの要求でも名乗りを取りに行き、KV の書き込みと削除が走る（v1.5.0 の
  ソースで確認）。無料枠（どちらも 1 日 1,000 回）を使い切られると、許可の更新も取り消しも止まる。
- **30 日使われない許可は切れる**（セッションと同じ）。アクセストークンは 1 時間で、エージェントが自動で更新する。設定画面に
  許可の一覧を置き、いつでも取り消せる。
- **認可の実装は自作しない**。Cloudflare の [`@cloudflare/workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider) を
  使う。MCP は 1 回の要求で完結する形（stateless）にし、Durable Objects は使わない。

## Considered options

- **PAT に `post:read` を足す**: 実装は軽い。だが期限の無い秘密が日記全部を読む鍵になり、エージェントごとの設定ファイルに平文で
  残りやすい。固定のトークンを送れないエージェントもある（[ChatGPT](https://developers.openai.com/plugins/build/auth)）。
- **OIDC フェデレーション（ADR-0012 を広げる）**: 手元で動くエージェントには、身元に署名する発行者がいない。いたとしても、
  示せるのは「どのエージェントか」までで、「管理人が許した」ことは示せない。
- **ブラウザを操作させ続ける**: 作るものは無い。セッションをそのまま使わせるので、範囲を絞れない。
- **[Cloudflare Access の Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/) に任せる**:
  認可サーバーを持たずに済む。だが日記の入口に、パスキーとは別のログインが増える。「読む」と「積む」を分けて許す仕組みは文書に
  見当たらず、セルフホストする人にも Zero Trust の設定が要る。
- **Dynamic Client Registration も開ける**: クライアント ID の発行が要らなくなる。だが未ログインの相手が KV に書ける口になる。
  MCP の仕様も 2026-07-28 の版で非推奨にした。
- **MCP にせず、REST に OAuth だけを足す**: API の使い方をエージェントごとに教えることになる。
- **MCP を別の Worker に分ける**: 本文の復号に `BODY_KEY` が要るので、鍵を 2 つの Worker に置くか、間にもう 1 つ認証を挟む
  ことになる。

## Consequences

- **「読む」を許すと、本文の平文がエージェントの事業者に渡る**。[ADR-0001](0001-body-encrypted-at-app-layer.md) が守るのは
  保存された本文で、許可はその外へ出す判断になる。同意画面にそう書く。
- **紛れた指示でエージェントが動くこと（プロンプトインジェクション）は、苔むすでは防げない**。庭を読めるエージェントが外の
  ページも読めば、本文が持ち出される道ができる。苔むすにできるのは、許可の範囲を絞るところまで。
- **手元で動くエージェントの名乗りは偽れる**。トークンの送り先が `localhost` なら、同じ端末の別のプログラムでも同じ名乗りを
  使える。同意画面に送り先を出し、自分でつなぎ始めたときだけ許すように書く。
- エージェントが積んだ苔片に印は付かない（苔片は作り手を持たない。ADR-0002）。見分けたければ石で名乗らせる。
- 取り消しがすべての拠点に届くまで、60 秒以上かかることがある（KV の反映）。
- KV が 1 つ増える。トークンはハッシュだけを置き、日記は置かない。D1 のバックアップには入らないので、失えばつなぎ直す。
- 公開面が増える（`/mcp`、`/authorize`、トークンの口、`/.well-known/` の 2 つ）。`/mcp` とトークンの口は、IP ごとのレート制限の
  内側に置く。
- 同意のあとエージェントへ戻す転送は、いまの CSP の `form-action 'self'` が Chrome で止める
  （[MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/form-action)）。同意画面だけ
  別の扱いが要る。
- 積む中身の規則は `createPostSchema` から作り、MCP のために書き写さない（[ADR-0008](0008-sender-contract-is-published-by-the-receiver.md)）。
- PAT と Worker の身元はそのまま残る。自分のアプリや CLI が苔片を届ける口で、庭は読めない。
