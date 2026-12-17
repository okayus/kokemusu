# セキュリティ・プライバシー設計

プライベートな内容（思考・学習・お金の話など）を書く前提。**セキュリティは厳重に。**
セルフホストが基本で、管理人は知り合いを招待で招ける（[ADR-0011](adr/0011-invite-acquaintances-into-gardens.md)）。
庭どうしは互いに見えない —— 招かれた人が攻撃者でも、管理人の庭にもほかの庭にも届かないことを前提にする。
脅威は主に「ネットに晒したインスタンスへの不正アクセス」と「ホスト/通信経路でのデータ漏洩」。

## 脅威モデル

| 脅威 | 対策の方向性 |
| --- | --- |
| 第三者がアプリにログインしようとする | パスキーのみ（閉じた登録）、レート制限、ブルートフォース対策 |
| 招かれた人がほかの庭を読む・書く | どのクエリもログイン中の庭の `user_id` で絞る。ほかの庭の id は 404 か空（存在も漏らさない）。e2e の 2 つの庭で route ごとに検査（[ADR-0011](adr/0011-invite-acquaintances-into-gardens.md)） |
| 招待リンクが漏れる・転送される | 1 人 1 本の使い捨て・30 日で切れる・`#` の後ろなのでサーバーとログに届かない・管理人が取り消せる。使われると管理人の一覧に庭の表示名が出る |
| 招かれた庭の送り側が無料枠を食い潰し、すべての庭が止まる | 招かれた庭では PAT の発行も送り側の登録もできない（403 `operator_only`）。無料枠はアカウントで共有 |
| 送り側に預けた PAT が漏れる | スコープは `post:write` だけで、日記は読めない。設定画面から失効できる。送り側が Cloudflare の Worker なら、PAT を預けずに身元で受ける（[ADR-0012](adr/0012-workers-prove-who-they-are.md)） |
| ほかの Worker が、登録した送り側を名乗る | Cloudflare の署名に加えて、`iss`・`sub`・`aud` の全文一致を確かめる。公開鍵は全アカウント共通なので、署名だけでは見分けられない（ADR-0012） |
| 通信の盗聴 | HTTPS 必須、HSTS |
| セッション乗っ取り | HttpOnly / Secure / SameSite Cookie、短めの有効期限、再認証 |
| サーバ/DB ファイルの流出（バックアップ含む）、D1 権限付き API トークンの漏洩 | 本文のアプリ層暗号化 (B)（[ADR-0001](adr/0001-body-encrypted-at-app-layer.md)）、暗号化バックアップ |
| ホスティング事業者がデータを覗く（CF/VPS） | **守備範囲外**（VPS の業者と同程度に信頼する。端末側 E2E (C) は不採用 — [ADR-0001](adr/0001-body-encrypted-at-app-layer.md)） |
| 管理人が招かれた庭を覗く | **守備範囲外**（管理人は `BODY_KEY` を持つ）。招待の登録画面でそう知らせ、大事な記録はセルフホストを勧める（ADR-0011） |
| XSS（Markdown 描画経由） | HTML 文字列を作らない描画（[ADR-0004](adr/0004-markdown-renders-to-react-elements.md)）、CSP |
| CSRF | SameSite Cookie ＋ Origin チェック（Bearer は免除） |
| 外のページが積むダイアログに中身を入れる（リンクで渡す） | 入れるだけで投稿しない（積むは持ち主の押下＝いつもの Origin 検査を通る POST）。中身は URL の fragment で、サーバーにもログにも届かない（[ADR-0009](adr/0009-hand-over-by-link-fragment.md)） |
| 依存ライブラリの脆弱性 | 依存最小化、定期更新、監査 |

## 認証

✅ **決定（2026-08-22）: パスキー / WebAuthn のみ**（`@simplewebauthn` v13、`cloudflare-workers-passkey-auth` の single-user 変種）。
パスワード ＋ TOTP の併用は **作らない**（単一ユーザの自分用途では、失うものより守るものが少ない）。

- フィッシング耐性が高く、パスワード管理の負担もない。単一ユーザーの自分用途に最適。
- **登録は閉じておく**: 一度きりの `INITIAL_REGISTRATION_TOKEN`（Worker Secret）で初回登録を開け、登録後に削除して閉じる。未設定なら `403 registration_closed`。
- **扉は 2 つ**（[ADR-0011](adr/0011-invite-acquaintances-into-gardens.md)）: 登録トークンは管理人の扉で、管理人の庭（`user.invited_at IS NULL`）にパスキーを足すか、無ければ作る。招待の扉（body に `inviteToken`）は毎回新しい庭を作り、既存の庭にはつながらない。招待を出せるのも PAT を発行できるのも管理人の庭だけ（`operator_only`）。使えない招待は形が違っても期限切れでも使用済みでも同じ `403 invite_invalid`。
- 複数デバイス登録できるようにする（PC・スマホ。**最低 2 台**登録するのを onboarding の一部にする）。
- リカバリ: 全パスキー消失時は、自分（操作者）が `INITIAL_REGISTRATION_TOKEN` を再発行して新しいパスキーを登録する runbook（バックアップコードは作らない。D1 のデータはそのまま）。**再登録は既存の `user` 行に `credential` を足す**（新しい user を作らない —— `post` が古い `user_id` に紐づいて孤児になる）。RP_ID を変えざるを得なくなったときも同じ経路。招かれた庭には復旧の扉が無い（パスキーを全部失くすと戻れない。2 台目の登録を勧める — ADR-0011）。
- 同期パスキー（iCloud / Google）は署名カウンタが常に 0 → カウンタ退行チェックは `stored !== 0` のときだけ。
- ⚠️ **RP_ID ロック: `RP_ID = kokemusu.shiraoka.workers.dev` / `ORIGIN = https://kokemusu.shiraoka.workers.dev`** を初回登録より前に固定。後から変えると登録済みパスキーが全部無効。`RP_ID` / `ORIGIN` を変える diff は PR で自動 reject 扱い。セルフホストする人は各自のホスト名で同じルール。
- ログイン試行のレート制限・一時ロック（`cloudflare-workers-bot-scan-defense`）。ログイン履歴の記録。
- **API 自動投稿は PAT（Bearer）**: 苔むすが発行し、送り側が保持。`sha256(token + PAT_PEPPER)` だけ保存、スコープ `post:write`、セッションのみが発行・失効できる。詳細は [features.md](features.md) §7 / [data-model.md](data-model.md) `api_token`。
- **送り側が Cloudflare の Worker なら OIDC トークンでも受ける**（[ADR-0012](adr/0012-workers-prove-who-they-are.md)）: 管理人が登録した身元（`iss` と `sub`）に、Cloudflare が署名した 5 分の JWT だけを受ける。届く先は PAT と同じ。5 分以内の使い回しは防いでいない。トークンも、トークンを含むライブラリのエラー文もログに出さない。

## セッション

- サーバ側セッション（`session` 行に裏打ちされた HS256 JWT。行を消せば即失効）。Cookie は **host-only（`Domain` なし）の `__Host-session`**、`HttpOnly` `Secure` `SameSite=Lax` `Path=/`。`Domain=` を付けると同じ `*.workers.dev` 配下の他 Worker から読める。
- 妥当な有効期限 ＋ アイドルタイムアウト。明示ログアウトで即無効化。
- 重要操作（パスキー削除、エクスポート、全削除）は再認証を要求。

## データ保護（保存時）

✅ **決定（2026-08-23、[ADR-0001](adr/0001-body-encrypted-at-app-layer.md)）: (B) アプリ層の本文暗号化を Phase 1 から。(C) は採用しない。**

- **(A) インフラ層の暗号化**: ディスク/DB の暗号化（VPS の暗号化ボリューム、D1 の標準暗号化）。最低ライン。
- **(B) アプリ層の本文暗号化（← 採用）**: Worker が保存時に本文を AES-GCM で暗号化し、読み出し時に復号。鍵 `BODY_KEY` は Worker Secret。
  DB ファイル・バックアップ・D1 権限付きトークンが漏れても本文は読めない。
- **(C) クライアント側暗号化（E2E 寄り）（← 不採用）**: 本文をブラウザで暗号化してから送信。
  ホスティング事業者にも平文が渡らないが、API 自動投稿が平文で届く・サーバ検索不可・端末ごとのパスフレーズ・紛失で全損。

### 暗号化と可視化のトレードオフ（重要な設計判断）

可視化はサーバ側集計に依存する（[visualization.md](visualization.md)）。本文を完全に暗号化すると全文検索や本文集計が難しくなる。
**折衷案**: **本文（センシティブ）は暗号化、日時・タグ・投稿数などのメタデータは平文** にする。

- → ヒートマップ・累積グラフ・ストリークはメタデータだけで描けるので暗号化しても成立する。
- → 全文検索は FTS5 ではなく、期間で絞って復号して走査（個人規模なら十分。重くなったら端末内索引）。
- → **タグ名・タグ説明も平文側**（2026-09-02。案件をタグで表す帰結）: 案件タグは顧客の固有名詞を避けた一般化名にする（「病院予約」等）。実名・固有情報は暗号化される本文に書く。
- → **向き（インプット／アウトプット）と積み上がる「日」の範囲も平文側**（2026-09-06、[ADR-0005](adr/0005-post-axis-is-day-range.md)）:
  偏りの可視化と総草の軸に要る。漏れて分かるのは「いつ・どの石に・吸ったか出したか・いくつ」までで、何をしたかは暗号化された本文にしか無い。
- → **送り側の登録（`sender` の名前・`issuer`・`subject`・スコープ・日時）も平文側**（2026-12-17、[ADR-0012](adr/0012-workers-prove-who-they-are.md)）: 届いた
  トークンの `iss` と `sub` で引くのに要る。秘密ではない —— 知っていても Cloudflare の署名は作れない。漏れて分かるのは、どのアカウントのどの Worker が積んでいるか。
- 最初の実データより前に入れる（平文が D1・Time Travel・バックアップに残る期間を作らない）。
- → **リンクで渡す中身は fragment で運ぶ**（2026-11-24、[ADR-0009](adr/0009-hand-over-by-link-fragment.md)）: `/積む#post=<JSON>` の `#` より後ろは
  ブラウザがサーバーへ送らないので、Worker と Workers Logs（URL を記録し、query は既定で伏せない）に本文の平文が残らない。
  平文が残るのは持ち主の端末の閲覧履歴と書きかけ（localStorage）だけで、入力欄の書きかけと同じ信頼境界（ログアウトで脇の書きかけも消す）。

### 鍵の運用（`BODY_KEY`）

- **先に 1Password に保存し、そこから読んで入れる**（ホスト）: `openssl rand -base64 32` の値を 1Password の item に保存 → `op read "op://<vault>/<item>/password" | ./node_modules/.bin/wrangler secret put BODY_KEY` → `wrangler secret list`。`openssl … | wrangler secret put` と直接つなぐと値が一度も画面に出ず、保存できない（Cloudflare からは読み戻せない。失うと本文は永久に復号不能）。ローカルは `.dev.vars` に別の値。
- **復元訓練**: 1Password の値で本番の 1 行を実際に復号できることを一度確かめる（D1 の dump は `~/backups/d1/kokemusu/` にある。鍵が違えば dump があっても本文は戻らない）。
- 暗号文は `k<鍵ID>.<iv>.<暗号文>` の封筒。ローテーションは `k2` を足して順次再暗号化（鍵 ID で世代を見分ける）。
- 鍵を持つのは Worker だけ。送り側（API 自動投稿）には渡さない。

### 招かれた庭（[ADR-0011](adr/0011-invite-acquaintances-into-gardens.md)）

- 管理人は `BODY_KEY` を持つので、招かれた庭の本文も復号できる立場にある。招待の登録画面でそう知らせる。
- 平文側に増えたもの: `user.invited_at`（その庭が招かれたものか —— PAT・招待・庭の一覧を管理人の庭だけに許す判定に要る）と、`invite.token_hash`（sha256。生の token は D1 に無い）。招待に名前の列は持たない（知り合いの名前を平文で置かない）。招かれた庭の表示名は管理人の一覧に出る。
- 招かれた庭のデータも、管理人の週次バックアップと D1 の Time Travel に入る。庭を消しても、そこから消えるのは保持期間が過ぎてから。
- Time Travel の復元はデータベース全体を戻す。管理人の都合で戻すと、その時点より後に招かれた庭で積まれた苔片も消え、その時点より後に消された庭は戻ってくる。

## 通信・Web セキュリティ

- HTTPS 必須・HSTS。HTTP は HTTPS へリダイレクト。
- **CSP**（インラインスクリプト禁止、ソース限定）。
- Markdown レンダリングは **生 HTML を許さない**。実装は「サニタイズして `innerHTML`」ではなく、
  **HTML 文字列を一度も作らない描画**（marked で字句解析 → トークンを React 要素の allowlist に写す。
  [ADR-0004](adr/0004-markdown-renders-to-react-elements.md)）。`dangerouslySetInnerHTML` / `innerHTML` が
  `apps/web/src/` に無いことを単体テストで固定している。生 HTML は解釈せず字として出し、リンクは
  `http` / `https` / `mailto` と相対のみ、画像は `<img>` にせずリンクにする（外部画像は閲覧を漏らす）。
- セキュリティヘッダ一式（`X-Content-Type-Options` `Referrer-Policy` `X-Frame-Options`/frame-ancestors 等）。
- CSRF 対策（SameSite ＋ 非 GET は `Origin` ヘッダが `ORIGIN` と一致することを要求。`Authorization: Bearer` 付きは免除＝Cookie を持たないので偽造できない）。
  リンクで渡す入口 `/積む` は SPA の GET で、何も書かない —— ほかのページが飛ばしてもダイアログに中身が入るだけで、書きかけは脇に置かれ、積むのは持ち主の押下だけ（ADR-0009）。
- API は最小限の公開面。ヘルスチェック等から情報を漏らさない。

## バックアップと可搬性

- 暗号化エクスポート（パスフレーズで復号できる形式）。
- 復元手順をドキュメント化。バックアップ自体が漏れても安全なように暗号化する。
- データ可搬性（特定ホスティングにロックインされない）＝ セルフホストの価値を守る。

## 運用（セルフホストする人向け）

- セットアップ手順に「ここを間違えると危険」を明記（公開範囲、認証必須化、HTTPS）。
- 依存を最小に保ち、定期的に更新・監査（`pnpm audit` / Dependabot 等）。kokemusu は毎週月曜に `.github/workflows/audit.yml` が `pnpm audit --prod` を回し、失敗は GitHub の通知で届く（PR の CI には入れない。2026-11-15）。
- 秘密情報（鍵・トークン）は環境変数/シークレットで管理し、リポジトリに入れない。
- 既定を安全側に（認証なしで起動できない、HTTP のまま公開できない、等のガード）。

## MVP でやること / 後回し

| 区分 | 内容 |
| --- | --- |
| MVP 必須 | パスキー認証（閉じた登録 ＋ リカバリ runbook）、安全な Cookie/セッション、HTTPS/HSTS、CSP、Markdown の安全な描画（ADR-0004）、レート制限、**本文のアプリ層暗号化 (B)**（メタデータは平文） |
| 後続 | 鍵ローテーション手順、暗号化バックアップ、ログイン履歴 UI（API 用 PAT は 2026-09-03 実装済み） |
