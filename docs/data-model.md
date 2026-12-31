# データモデル

SQLite / D1 前提。`user` の 1 行が 1 つの庭で、どの表も `user_id` で庭ごとに分かれる。管理人の庭は 1 つで、ほかは招待で
作られた庭（[ADR-0011](adr/0011-invite-acquaintances-into-gardens.md)）。
本文とメタデータを分離できる設計にしておく（暗号化と可視化の両立 → [security.md](security.md)）。

2026-12-25 更新: **エージェントの許可**（[ADR-0013](adr/0013-agents-act-within-a-grant.md)）。D1 の表は増えず、migration も無い。
許可とトークンの記録は [KV](#kv許可の記録) に置く。`post.updated_at` は、書き換えのたびに必ず進むようにした。

2026-12-17 更新: **送り側の登録**（[ADR-0012](adr/0012-workers-prove-who-they-are.md)。`drizzle/0008_senders.sql` は追加だけ ——
葉テーブル `sender` と UNIQUE index 1 本）。

2026-11-29 更新: **招待**（[ADR-0011](adr/0011-invite-acquaintances-into-gardens.md)。`drizzle/0007_invites.sql` は追加だけ ——
葉テーブル `invite` と、`user` に NULLABLE の `invited_at` と index 2 つ。再構築なしを生成 SQL・`migrations.test.ts`・e2e の D1 の
写しへの適用（前後で行数一致）で確認）。`invited_at` が NULL の行が管理人の庭で、部分 unique index `user_operator_unq` が 1 行に限る。

2026-09-06 更新（同日、後）: **`post.title` を削除**（[ADR-0006](adr/0006-no-post-title.md)。`drizzle/0005_drop_post_title.sql` は
`ALTER TABLE post DROP COLUMN title` の 1 文 —— 0003 と同じ引き算で再構築ではない。index は無かったので DROP INDEX も無い）。
暗号文の列は `body` だけになり、create / PATCH の body は `title` を含む知らないキーを 400 で拒む。

2026-09-06 更新: **苔片の軸を「日」の範囲に**（[ADR-0005](adr/0005-post-axis-is-day-range.md)。✅ 同日 merge #43 の
`drizzle/0004_post_day_axis.sql` が `post` を 1 回だけ再構築し、本番 D1 にも適用済み）: `first_day` / `last_day`（日本時間の
`YYYY-MM-DD`、NOT NULL）が可視化・絞り込み・並びの軸で、`created_at` は「投稿した瞬間」。**`kind`**（向き、NULLABLE）は
同じ再構築で列だけ同乗し、書く側（create / PATCH、UI と PAT）が受けるのは ✅ 同日 #46。
過去の日に積む・続く苔片を作る側も ✅ 同日 #47: create / PATCH の body に `firstDay` / `lastDay`（`YYYY-MM-DD`）。create は省略 ＝ 今日・
`lastDay` 省略 ＝ `firstDay`、PATCH は省略した側を据え置き（日を言わない編集は日を動かさない）。どちらも結果を
`最初の日 ≤ 最後の日 ≤ 今日` かつ **今日から 1200 か月以内**（`enumerateMonths` の上限 ＝ 年表の月展開が throw しない床。
コアの `parseStacking` / `earliestStackDay`。2026-09-09 からは厚みも同じ関数が読む — ADR-0007）で解釈し、型にならなければ 400。応答の `postedDay` ＝ `dayKey(created_at)` は編集でも動かない。

2026-09-03 更新: **`api_token` を実装**（`drizzle/0002_api_token.sql`。葉テーブルの追加のみ = 既存テーブル再構築なしを
生成 SQL とテスト `migrations.test.ts` の両方で確認）。`PAT_PEPPER` は fail closed —— 未設定なら発行が 503・Bearer 検証は
全部不一致になるので、「pepper 未設定のまま発行 → 後から設定して全滅」は起こり得ない。

2026-08-24 更新: 実スキーマを `drizzle/0001_kokemusu_schema.sql` として生成（[schema.ts](../apps/web/worker/db/schema.ts) が実物）。
`post_tags(post_id)` は PK の暗黙 index と重複するので張らないことにした。

2026-08-23 更新: `tag.norm`（表記ゆれの正規化キー）を追加、集計の「日」を `Asia/Tokyo` 固定に確定、
最初の実スキーマ（`0001`）に入れる範囲を明記。

2026-08-22 更新: 認証をパスキー single-user に確定（`password_hash` 廃止、`credential` / `session` を
`cloudflare-workers-passkey-auth` の形に合わせた）、API 自動投稿用の **`api_token`** と **`post.title`** を追加。

## 規約

- **id**: `text`、`crypto.randomUUID()`。例外は `credential.id`（WebAuthn の credential ID そのもの）。
- **日時**: `integer` の epoch ms で統一（passkey skill の ISO `TEXT` は苔むすでは epoch ms に読み替える。PAT skill は epoch ms）。
  **「日」は `text` の `YYYY-MM-DD`（日本時間）** —— 苔片が積み上がる軸 `post.first_day` / `last_day` は瞬間ではなく日なので、
  文字列比較がそのまま時系列比較になる（[ADR-0005](adr/0005-post-axis-is-day-range.md)）。
- **子テーブルは `user` に `ON DELETE CASCADE`**。⚠️ D1 は `PRAGMA foreign_keys=OFF` を無視するので、親テーブル（`user` / `post`）を**再構築する**マイグレ（NULL→NOT NULL、型変更、rename）は子行を cascade delete する罠（`cloudflare-d1-drizzle-migration`）。`user` に列を足すなら NULLABLE で、その場で足す（`invited_at`、0007）。NOT NULL 化・型変更・rename はしない。`post` は ADR-0005 で **1 回だけ**再構築した（`0004`、2026-09-06。`post_tags` を退避して復元。データが少ないうちに済ませた）。
- **本文は暗号文、それ以外は平文**（[ADR-0001](adr/0001-body-encrypted-at-app-layer.md)）。暗号文は `k<鍵ID>.<iv>.<暗号文>` の封筒で、鍵 `BODY_KEY` は Worker Secret。集計・可視化は平文のメタデータだけで成立する。
- 純粋関数で扱える形を優先（ストリーク計算・日付バケット化などは SQL でなくコアで。置き場所は当面 `apps/web/worker/core/`、共有する相手ができたら `packages/core` に切る）。

## エンティティ概観

```
user 1───* credential        (WebAuthn パスキー)
user 1───* session           (失効可能なサーバ側セッション)
user 1───* api_token         (API 自動投稿用 PAT。管理人の庭だけ)
user 1───* sender            (PAT の代わりに身元で積む Worker。管理人の庭だけ)
user 1───* post
post *───* tag   (post_tags 中間テーブル)
tag  1───* tag_alias
post 1───* attachment        (将来)
invite                       (招待。どの表も参照せず、参照されない)
```

D1 の外に、エージェントの許可の記録がある（[KV](#kv許可の記録)）。

## テーブル定義（案）

### user
庭の持ち主。パスキーのみなのでパスワード列は持たない。1 行が管理人の庭で、ほかは招待で作られた庭（ADR-0011）。

| カラム | 型 | 備考 |
| --- | --- | --- |
| id | text (uuid) | PK。`register/begin` 時に採番し WebAuthn の user handle にも使う |
| display_name | text | 表示名。招かれた庭のものは管理人の一覧に出る |
| created_at | integer | epoch ms |
| invited_at | integer? | 招待を使った時刻。**NULL ＝ 管理人の庭**（登録トークンの扉で作った庭）。0007 より前の行はすべて NULL |

- **`user_operator_unq`**: `CREATE UNIQUE INDEX … ON user ((invited_at IS NULL)) WHERE invited_at IS NULL`。SQLite の UNIQUE は NULL の重複を許すので、
  NULL の行で 1 になる式に張る —— 管理人の庭は 2 つできない。
- 登録トークンの扉は管理人の庭（`invited_at IS NULL`）にパスキーを足し、無ければ作る。招待の扉は毎回新しい行を作る。
- 庭を消すと（招かれた庭だけ。`DELETE … WHERE id = ? AND invited_at IS NOT NULL`）、子の表が cascade で全部消える。

### credential（WebAuthn パスキー）
| カラム | 型 | 備考 |
| --- | --- | --- |
| id | text | PK。WebAuthn credential ID（base64url）。ログインは `response.id` でこれを引く |
| user_id | text | FK → user（cascade） |
| public_key | text | COSE 公開鍵を base64url で。BLOB にしない（ダンプ / `wrangler d1 execute` で読める） |
| counter | integer | 署名カウンタ。同期パスキー（iCloud / Google）は常に 0 → **`stored !== 0` のときだけ**退行チェック |
| transports | text? | JSON 配列（`internal` / `hybrid` …） |
| device_name | text? | 「MacBook」「iPhone」等のラベル |
| backed_up | integer (bool) | `credentialBackedUp`。端末紛失に耐えるか |
| created_at | integer | |
| last_used_at | integer? | |

### session
HS256 の JWT（`sid` クレーム）に**行で裏打ち**する。行を消せば即失効。期限は 30 日 sliding。
どのパスキーで入ったかの列は無いので、パスキーを消すと、操作中の行のほかは庭の行をすべて消す（[security.md](security.md)）。
WebAuthn の challenge は **テーブルを持たない**（署名付き 5 分 cookie）。

| カラム | 型 | 備考 |
| --- | --- | --- |
| id | text | PK。JWT の `sid` |
| user_id | text | FK → user（cascade） |
| expires_at | integer | 提示のたびに延長（sliding）。期限切れは提示時に lazy 削除 ＋ Cron で掃除 |
| created_at | integer | |

### api_token（API 自動投稿用 PAT）
別アプリ / CLI が **自分として** `POST /api/posts` するための personal access token（[features.md](features.md) §7、`cloudflare-workers-pat-bearer-auth`）。

| カラム | 型 | 備考 |
| --- | --- | --- |
| id | text (uuid) | PK。UI 表示と `DELETE /api/tokens/:id` に使う**公開 id**（token ではない） |
| user_id | text | FK → user（cascade） |
| name | text | 利用者が付けるラベル（例: `mazuoboeru`） |
| token_hash | text | `sha256(token + PAT_PEPPER)` の hex。**UNIQUE**。生の token は保存しない |
| scopes | text | JSON 配列。`["post:write"]` のみ（読む・編集するは PAT に足さない — [ADR-0013](adr/0013-agents-act-within-a-grant.md)） |
| created_at | integer | |
| last_used_at | integer? | 1 時間に 1 回までしか書かない（D1 書き込み抑制） |
| expires_at | integer? | null = 無期限（送り側が常駐 Worker なら無期限、人間の CLI なら 90 日など） |
| revoked_at | integer? | null = 有効。失効しても行は残す（いつ死んだか分かる） |

- token 形式: **`kokemusu_pat_` ＋ base64url(32 バイト乱数)**。発行時に **一度だけ** 返す。接頭辞は grep 用であって保護ではない（public リポの push protection は検知しない）。
- `PAT_PEPPER` は Worker Secret（`.dev.vars` にはローカル用の別値）。**最初の token 発行より前に設定**し、以後変えない（変えると全 token 無効）。
- 発行・一覧・失効は **セッション必須**（PAT で PAT は作れない）かつ **管理人の庭だけ**（招かれた庭は 403 `operator_only`、ADR-0011）。他人の id への失効は 404（存在を漏らさない）。

### sender（送り側の登録）
PAT を預からずに自分の身元で積む Cloudflare の Worker（[ADR-0012](adr/0012-workers-prove-who-they-are.md)）。PAT の送り側はここに載らない。

| カラム | 型 | 備考 |
| --- | --- | --- |
| id | text (uuid) | PK。一覧と `DELETE /api/senders/:id` に使う公開 id |
| user_id | text | FK → user（cascade） |
| name | text | 管理人が付けるラベル（例: `mazuoboeru`） |
| issuer | text | トークンの `iss`。`https://oidc.cloudflare.com/accounts/<アカウント ID>` |
| subject | text | トークンの `sub`。`worker:<Worker ID>`。Preview とローカル開発の形は登録できない |
| scopes | text | JSON 配列。`["post:write"]` のみ |
| created_at | integer | |
| last_used_at | integer? | 1 時間に 1 回までしか書かない（`api_token` と同じ） |

- **行がある ＝ 積める**。登録を外すと行を消す。秘密を持たないので、`api_token` のように失効の記録を残さない。
- `(issuer, subject)` は庭をまたいで UNIQUE（1 つの Worker が積む先は 1 つの庭）。

### invite（招待）
管理人が知り合いに渡す、庭を 1 つ作れる使い捨てのリンク（[ADR-0011](adr/0011-invite-acquaintances-into-gardens.md)）。

| カラム | 型 | 備考 |
| --- | --- | --- |
| id | text (uuid) | PK。一覧と `DELETE /api/invites/:id` に使う公開 id |
| token_hash | text | `sha256(token)` の hex。**UNIQUE**。生の token は保存しない（30 日で切れる 256 bit なので pepper は持たない） |
| created_at | integer | |
| expires_at | integer | `created_at` ＋ 30 日 |

- token 形式: base64url(32 バイト乱数) の 43 文字。リンクは `/招待#token=<token>`（fragment なのでサーバーにもログにも届かない）。
- **行がある ＝ まだ使える**。使う（`register/verify` が庭を作る batch の最後に `DELETE … WHERE id = ? AND expires_at > now`）か、
  取り消すと行が消える。期限切れは一覧に出さず、毎時の Cron が掃除する。名前の列は持たない（知り合いの名前を平文で置かない）。

### post（苔片）
| カラム | 型 | 備考 |
| --- | --- | --- |
| id | text (uuid) | PK |
| user_id | text | FK → user |
| body | text | 本文（Markdown）の**暗号文** `k<鍵ID>.<iv>.<暗号文>`。平文は D1 に入らない（ADR-0001）。鍵の世代は封筒の `k<鍵ID>` で見分ける |
| body_format | text | `markdown`（将来 `plain` 等）。平文メタデータ |
| first_day | text | **積み上がる最初の「日」**（`YYYY-MM-DD`、日本時間）。**平文メタデータ ＝ 可視化・絞り込み・並びの軸**（[ADR-0005](adr/0005-post-axis-is-day-range.md)）。いま積んだ苔片は `dayKey(created_at)`、過去に積む苔片はリクエストの日 |
| last_day | text | **最後の「日」**。単日は `first_day` と同じ値（NULL にしない ＝ COALESCE 不要）。`first_day ≤ last_day ≤ 今日`。続く苔片（[CONTEXT.md](../CONTEXT.md)）は `first_day < last_day` |
| kind | text? | **向き**（[CONTEXT.md](../CONTEXT.md)）: `input` / `output` / `both`。null ＝ 未分類（既存行・付けなかった苔片）。平文メタデータ（総草の色相） |
| thickness | integer? | **厚み**（[CONTEXT.md](../CONTEXT.md)、[ADR-0007](adr/0007-spanning-post-amount-is-days-times-thickness.md)、✅ 2026-09-09 `0006` の再構築で追加）: 続く苔片の 1〜100（%）。**NULL ⇔ 単日**で、CHECK `(first_day = last_day) = (thickness IS NULL)`・`thickness IS NULL OR thickness BETWEEN 1 AND 100`（`first_day <= last_day` も同時に刻む）が DB でも守る。平文メタデータ。量 ＝ 日数 × 厚み は読むときに出し、保存しない |
| created_at | integer | epoch ms。**投稿した瞬間**（他テーブルと同じ意味）。時刻を持つ唯一の列で、§5 の時間帯分布の出どころ。画面が時刻を出すのは `first_day = last_day = dayKey(created_at)` の苔片だけ |
| updated_at | integer | epoch ms。最後に書き換えた瞬間。書き換えのたびに必ず進む（同じミリ秒なら ＋1）。エージェントの編集は、見たときの値と一致するときだけ通る（[ADR-0013](adr/0013-agents-act-within-a-grant.md)） |

> `deleted_at` は無い。[ADR-0003](adr/0003-post-delete-is-physical.md)（削除は物理削除）で書き手が消え、
> `0003_drop_post_deleted_at` が `DROP INDEX` → `ALTER TABLE ... DROP COLUMN` の 2 文で列ごと落とした
> （`CREATE TABLE` 無し ＝ `post` の再構築は起きていない）。

> ✅ **集計の「日」= `Asia/Tokyo` で切る**（2026-08-23）。2026-09-06 からは**書く側で切って `first_day` / `last_day` に保存する**
> （いま積む = コアの定数 `APP_TZ` を使う純粋関数 `dayKey(Date.now())`、過去に積む = リクエストの日を検証して保存）。
> 読む側は文字列比較だけで、読み時の TZ 変換は無い（[ADR-0005](adr/0005-post-axis-is-day-range.md)）。**`user` に TZ 列は持たない** ——
> 見る場所で過去のマスが動かないことを優先し、設定化が要るようになったら NULLABLE 列か API パラメータで足す
> （どちらもテーブル再構築を伴わない）。週の開始曜日も当面は日曜固定。

### tag
| カラム | 型 | 備考 |
| --- | --- | --- |
| id | text (uuid) | PK |
| user_id | text | FK → user |
| name | text | 表示名。最初に作られた表記をそのまま保つ（`TypeScript` と書いたなら以後もそう表示する） |
| norm | text | 正規化キー = `trim` ＋ NFKC ＋ 小文字化。**`(user_id, norm)` で一意**。`TypeScript` / `typescript` / ` typescript ` は同じ石に落ちる。`ＴＳ` → `ts` は別の石（別名は Phase 2 の `tag_alias`）。`COLLATE NOCASE` では ASCII の大小しか吸収できないのでアプリ層で正規化する。NOT NULL |
| color | text? | 苔の色（可視化） |
| emoji | text? | 任意 |
| description | text? | このタグの説明 |
| archived_at | integer? | アーカイブ |
| created_at | integer | |

### post_tags（多対多）
| カラム | 型 | 備考 |
| --- | --- | --- |
| post_id | text | FK → post |
| tag_id | text | FK → tag |
|  |  | PK = (post_id, tag_id) |

> **付け替え**（[features.md](features.md) §2、2026-09-27）は `post_tags` だけを動かす（`post` は `updated_at` のみ）。苔片を id で列挙せず、
> 一覧と同じ絞り込みの副問合せ（`post.id IN (SELECT post_id FROM post_tags …)` ＋ 期間の重なり）を通して書く:
> 足す ＝ `INSERT OR IGNORE INTO post_tags SELECT id, :tag FROM post WHERE <絞り込み>`、外す ＝ `DELETE FROM post_tags WHERE tag_id = :tag AND post_id IN (SELECT id FROM post WHERE <絞り込み>)`。
> bound parameter は絞り込みの分だけで苔片の数に依らない。SQLite は各文の副問合せをその文が動く前の表で評価する（local D1 で実測）ので、
> 絞り込みの石そのものを外す DELETE も集合の全部に効く。順は 件数 → `updated_at`（変わる苔片だけ: 足す石を持たない or 外す石を持つ）→ 新しい石 → 足す → 外す。

### tag_alias（表記ゆれ統合用・任意）
| カラム | 型 | 備考 |
| --- | --- | --- |
| alias | text | 別名（例: `TS`）。`(user_id, alias)` で一意、`tag.name` とも衝突させない |
| tag_id | text | 正規タグへの FK（例: `typescript`） |

### attachment（将来）
| カラム | 型 | 備考 |
| --- | --- | --- |
| id | text | PK |
| post_id | text | FK → post |
| kind | text | `image` 等 |
| url / blob_key | text | 保存先参照 |
| created_at | integer | |

## KV（許可の記録）

KV `OAUTH_KV` に置くのは、AI エージェントへの許可（[features.md](features.md) §9、[ADR-0013](adr/0013-agents-act-within-a-grant.md)）の記録だけで、日記は置かない。
キーと値の形は `@cloudflare/workers-oauth-provider`（1.5）が決め、書くのもライブラリだけ。苔むすが直に読むのは、許可が残っているかを見る
`grant:`（`lib/oauth.ts`）と、トークンの口の門が引く `token:`（`middleware/token-gate.ts`）だけなので、ライブラリの版を上げるときはこの 2 つを確かめる。

| キー | 値 | 消えるとき |
| --- | --- | --- |
| `grant:<user_id>:<許可の id>` | 許可 1 つ: クライアント ID、許した範囲、同意画面に出した名前・ドメイン・送り先、日時、いま使えるコードか更新トークンのハッシュ | 取り消したとき。エージェントが受け取らないまま 10 分。使われないまま 30 日 |
| `token:<user_id>:<許可の id>:<sha256>` | アクセストークン 1 本: 範囲と期限 | 許可を取り消したとき。1 時間 |
| `client:<クライアント ID>` | 管理人が発行したクライアント ID の名前とリダイレクト URI | 設定画面で削除したとき |
| `cimd:v2:<sha256>` | 公開されているクライアント ID の控え（相手が落ちているときに使う） | 最後に取れてから 1 日 |

- コードとトークンは `<user_id>:<許可の id>:<乱数>` の形で、KV にはハッシュだけを置く。
- D1 のバックアップにも Time Travel にも入らない。失えば、エージェントをつなぎ直す。

## 集計（可視化用クエリの素）

これらは **メタデータ（first_day / last_day / kind, tag）だけ** で計算でき、本文暗号化と両立する。
軸は「日」の範囲（[ADR-0005](adr/0005-post-axis-is-day-range.md)、2026-09-06 merge #43 で実装済み。`created_at` を
読み時に日へ切るコードは無い —— `dayKey()` は書く側の create と「今日」・`postedDay` の算出だけ）。期間はどこでも**重なり**で引く:
`first_day <= to AND last_day >= from`。

- **総草 日次ヒートマップ**（ヒートマップはタグで分けない、[visualization.md](visualization.md) §1）:
  `post` を窓との重なりで絞って `first_day` / `last_day` / `kind` を取り（JOIN 不要＝タグ無しの苔片も入る）、
  コアの純粋関数で窓との交差の各日に +1（続く苔片は在った各日に数える。厚みは読まない — ADR-0007）。日ごとに 入（`input` + `both`）と
  出（`output` + `both`）も数えて色相にする。「計 N 片」は窓に重なる苔片の数（マスの合計ではない）。
  読み時の TZ 変換は無い（SQLite の `date()` / `strftime()` は UTC 基準 —— そもそも日は書く側でしか切らない）。
- **タグのタイムライン（打ち込み期間）**: `post_tags` JOIN `post` を `tag_id` で GROUP BY し
  `MIN(first_day)` / `MAX(last_day)` / `COUNT(*)`（[visualization.md](visualization.md) §8）。
  厚み（ADR-0007、✅ 2026-09-12）: 行は量の和 `amount` も持つ（軸の行から `first_day` / `last_day` / `thickness` を同じ batch で取り、
  core の `decodeStacking` → `amountOf` で 日数 × 厚み を足す — `rowAmounts`。枚数 `count` は残す。CHECK が守るはずの形が崩れた行は throw ＝ 500）。
  - **組み合わせ行（タグ集合 AND、n ≧ 2）**: `pt.tag_id IN (:t1 … :tn)` で引き、post ごとに
    `HAVING COUNT(DISTINCT pt.tag_id) = n` で「全部付いた苔片」に絞り、外側で MIN/MAX/COUNT。
  - **フォーカス（選んだ石の集合 S で絞った共起タグ別の内訳、n ≧ 1。2026-09-07 に 1 タグから集合へ —
    [plans/tabs-and-stones.md](plans/tabs-and-stones.md)）**: 組み合わせ行と同じ `HAVING COUNT(DISTINCT pt.tag_id) = n` で
    「S が全部付いた苔片」を引き、S 自身の行はその苔片の MIN/MAX/COUNT、共起の行はその苔片の `pt.tag_id NOT IN S` を
    `tag_id` で GROUP BY した各タグの MIN/MAX/COUNT（5 文を 1 batch）。n = 1 は #30 以来の 1 タグのフォーカスと同じ結果。
  - **活動月（月セグメント棒）**: 同じ JOIN から `first_day` / `last_day` を取り、コアで最初の月〜最後の月を列挙して
    各月の量にする（✅ 2026-09-12、ADR-0007。単日は 1、続く苔片は その月に重なる日数 × 厚み — core の `amountByMonth`。
    月は日を分割するので **`months` の和は行の `amount` に等しい**。2026-09-06〜11 は各月 +1 の枚数で、和は `count` 以上だった）。
    span の集計と同じ batch（＝同じスナップショット）で読む。
- **累積（積み上げ）**: 上記を日付昇順で累積和。
- **ストリーク**: タグ別に投稿のある日付集合を取り、連続日数を計算（純粋関数でやる）。
- **内訳**: 期間内のタグ別件数。向きの比率（吸う／出す）も同じ材料。
- **時間帯/曜日分布**: `created_at`（投稿した瞬間 —— 時刻を持つ唯一の列）から hour / weekday を取り集計。
- **タグ共起（タグ関係グラフ）**: ノードも橋も量の和（ADR-0007、✅ 2026-09-12）。GROUP BY はせず、ノードは `post_tags ⋈ post ⋈ tag` から
  苔片 × 石 の行 `(tag_id, first_day, last_day, thickness)`、橋は `post_tags a JOIN post_tags b ON a.post_id = b.post_id AND a.tag_id < b.tag_id` から
  苔片 × 組 の行 `(a, b, first_day, last_day, thickness)` を取り、core（`buildGraph`）で `decodeStacking` → `amountOf` を足す。期間は
  初日〜今日 の窓でクリップ（全期間は窓なし）。wire は `count` → `amount`。（2026-09-03〜11 は `COUNT(*)` の GROUP BY で、続く苔片も 1。）
  期間は重なりで絞る（`last_day >= 期間の初日`。去年始まって今年まで続く苔片は「今年」に入る — [visualization.md](visualization.md) §6）。

> パフォーマンス: 1ユーザーの個人日記規模なら素朴な集計で十分。必要になったら日次集計テーブル（マテビュー的な `daily_tag_count`）を足す。

## 最初のマイグレーション（`0001`）に入れる範囲

✅ **`drizzle/0001_kokemusu_schema.sql` として生成済み**（`user` / `credential` / `session` / `post` / `tag` / `post_tags` の 6 つ。
ローカル D1 に適用して検証済み。本番へは merge 時に Workers Builds の deploy command が当てる）。`api_token` は
✅ `0002_api_token.sql` でこの経路どおり追加済み（CREATE TABLE + index 2 本のみ）。`tag_alias`（Phase 2）・
`attachment`（Phase 4）は**葉テーブルなので後から追加しても既存テーブルを再構築しない** ＝ 必要になってから足す。
逆に **`user` / `post` / `tag` は CASCADE の親**なので、NOT NULL にしたい列は `0001` で決めきる（後から NOT NULL 列を
足す・型を変える・rename するとテーブル再構築 → 子行が消える。`cloudflare-d1-drizzle-migration`）。
NULLABLE 列の追加は安全。**列の drop も安全** ── SQLite は再構築せずその場で落とす（索引付きの列は落とせないので
`DROP INDEX` が先）。`0003` が `post.deleted_at` をそう消し、`post_tags` の行は 1 行も減っていない。

✅ **`0004_post_day_axis.sql`（A1、2026-09-06 merge #43 で本番 D1 に適用）＝ `post` の最初の再構築**（[ADR-0005](adr/0005-post-axis-is-day-range.md)）:
`first_day` / `last_day`（NOT NULL）と `kind`（NULLABLE、同乗）を足した。drizzle-kit 0.31 は NOT NULL 列の追加を
`ALTER TABLE post ADD first_day text NOT NULL` で吐く（SQLite は default 無しの NOT NULL 追加を拒む）ので、再構築 SQL は drizzle-kit の型どおりに
**手書き**した: `post_tags_keep` に退避 → `__new_post` へ backfill → `DROP TABLE post` / RENAME / index → `INSERT OR IGNORE` で `post_tags` を復元 →
`post_tags_keep` を落とす。退避が要るのは D1 が `PRAGMA foreign_keys=OFF` を無視して **`post_tags` を cascade で消す**から（ローカル SQLite は
PRAGMA を尊重するので挙動が割れる → PRAGMA は書かない）。`migrations.test.ts` の再構築マーカー検査はこの 1 本だけ免除し（2026-09-09 の `0006` が 2 本目）、文の並びを固定。
backfill は `date((created_at + 32400000) / 1000, 'unixepoch')` の 1 回限り（Tokyo に DST が無いので正しい。恒常コードでは使わない）。
リハーサルは `.wrangler/e2e` の写し（親子行のある fixture）に `--persist-to` で当てて行数不変を確認、本番は `cloudflare-d1-drizzle-migration` の
runbook（merge 前に export → Workers Builds が適用 → 事後に `post` / `post_tags` の COUNT 一致）で。

✅ **`0006_post_thickness.sql`（[ADR-0007](adr/0007-spanning-post-amount-is-days-times-thickness.md)、2026-09-09 実装）＝ 2 度目の再構築**: `thickness` と CHECK 3 つ
（`first_day <= last_day`・`(first_day = last_day) = (thickness IS NULL)`・値域）を刻むために 0004 と同じ recipe（退避 → `__new_post` →
backfill ＝ 続く苔片は 100・単日は NULL → DROP / RENAME / index → 復元）を**手書き**した（drizzle-kit 0.31 は CHECK の追加を
`PRAGMA foreign_keys=OFF` 付き・退避なしの再構築で吐く。snapshot はそのまま、SQL だけ書き換え）。guard の免除リストの 2 本目で、文の並びと
PRAGMA 無しを固定。リハーサルは `.wrangler/e2e` の写しで 0004 と同じ（`post` / `post_tags` の行数不変、`sqlite_master` に CHECK 3 つ、
続く苔片が 100・単日が NULL、単日への `UPDATE thickness` と 0 / 101 / 逆転 が CHECK で落ちる）。本番の続く苔片は merge 直前の時点で 0 件
（backfill の対象なし）。CHECK の式を変えるときはまた再構築。

## インデックス（目安）

- `post(user_id, first_day, created_at)` ── 一覧の並び `(first_day DESC, created_at DESC, id DESC)`・期間絞り込み（重なりの片側）。
  ADR-0005。`0004` の再構築で旧 `post(user_id, created_at)` から張り替えた。
- `post_tags(tag_id)` ── 多対多の逆方向（共起クエリもこれで足りる）。
  **`post_tags(post_id)` は張らない** ── PK `(post_id, tag_id)` が作る暗黙の index
  `sqlite_autoindex_post_tags_1` が `WHERE post_id = ?` を covering index で捌く（`0001` 適用後の
  `EXPLAIN QUERY PLAN` で確認済み）。明示的に張ると純粋な書き込みコスト増。
- `tag(user_id, norm)` UNIQUE ── 表記ゆれの吸収・重複防止・補完。
- `credential(user_id)` ── 端末一覧。
- `session(user_id)` / `session(expires_at)` ── 失効・期限切れ掃除。
- `api_token(token_hash)` UNIQUE ── 認証のホットパス（1 点読み）。
- `api_token(user_id, revoked_at)` ── 設定画面の一覧。
- `sender(issuer, subject)` UNIQUE ── 認証のホットパス（1 点読み）。`user_id` には張らない（数行の表）。
