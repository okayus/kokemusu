# 苔むす (kokemusu)

個人用の日記 Web アプリ。ツイート感覚で 1 日に何度も投稿し、タグごとに積み上がった記録を可視化で振り返る。ソーシャル機能なし。庭は 1 人に 1 つで互いに見えず、使い続ける人は各自セルフホストする（管理人は知り合いを招待でお試しの庭に招ける — ADR-0011）。用語は `CONTEXT.md`、決定は `docs/adr/`、設計は `docs/`（`security.md` が最重要。可視化が核心で `visualization.md`）。

## 進捗の持ち方

- 進捗と次の一手は `docs/status.md`（SessionStart hook が毎回注入する）、履歴は `docs/log.md` と git。このファイルには規約だけを書く。
- `status.md` は 40 行 / 3 KB 以内、見出しは「フェーズ / 次の 3 手 / 詰まり・人手待ち / 進行中 PR」の 4 つで固定。終わった項目は消して `log.md` の先頭へ 1 行で移す（取り消し線は使わない）。8 行を超える節は `docs/plans/<topic>.md` に切り出す。書き戻しはユーザが打つ `/handoff`、上限の検査は `.claude/hooks/check-status.sh`（CI も走らせる）。`docs/roadmap.md` のチェックも `/handoff` で付け、機能 PR では付けない。

## 確定済みの決定（根拠は ADR）

- デプロイは Workers Builds（キーレス）で、GitHub に Cloudflare の資格情報を置かない。`main` は ruleset（PR 必須・required check `ci`・force push 禁止・bypass なし）。
- リポは public。私的データ、`.dev.vars`、`.docker/sandbox.env`、D1 のダンプはコミットしない。
- 本番 URL と WebAuthn の RP_ID は `kokemusu.shiraoka.workers.dev`。RP_ID を変えると登録済みのパスキーがすべて無効になるので、`wrangler.jsonc` の `name` / `vars.RP_ID` / `vars.ORIGIN` は変えない。
- 認証はパスキー。登録の扉は管理人の登録トークンと招待の 2 つで、招待は毎回新しい庭を作る（ADR-0011）。クエリは必ずログイン中の庭の `user_id` で絞り、ほかの庭の id には 404 か空を返す（`e2e/invite.spec.ts` が route ごとに検査する。route を足したらそこにも足す）。API からの投稿は PAT か、登録した Worker の OIDC トークン（どちらも Bearer、管理人の庭だけ。ADR-0012）。AI エージェントは、管理人の庭が出した許可（OAuth 2.1。読む・積む・編集するを別々に）の範囲で `/mcp` だけを開ける。PAT と Worker の身元に「読む」「編集する」を足さず、エージェントのトークンを `/api` で通さない（ADR-0013）。kokemusu は登録した身元のほかに送り側を知らない（ADR-0002）。送り側の契約は `docs/senders.md` と生成物 `docs/senders/posts.schema.json`（`createPostSchema` から `pnpm test` が生成し、一致を検査する）。`createPostSchema`（wire）を変える PR は `vitest -u` で再生成し、`docs/senders.md` の変更履歴に 1 行足し、公開している送り側を確かめる。上限や鍵を他所に転記しない（ADR-0008）。
- PAT を持てない外のページは、積む前の苔片を `/積む#post=<JSON>` の fragment で渡す（中身はサーバーに届かず、積むのは持ち主。ADR-0009）。リンクの読み手 `src/handover.ts` は `createPostSchema` の規則を写したもので、`worker/senders-contract.test.ts` の表が一致を検査する。wire を変えるときは両方を直す。
- 本文はアプリ層で暗号化する（鍵 `BODY_KEY` は Worker Secret）。暗号文の列は本文だけで、新しく足す列も平文のメタデータにする。可視化と集計はメタデータだけで成り立たせる。自由記述を足すなら本文に含め、平文の列を足したら `docs/security.md` の平文側に理由を書く（ADR-0001）。

## コマンドと罠

- pnpm はコンテナで走らせる。ルートから `pnpm dev`（コンテナ 5173 → ホスト 5273）、`pnpm check`、`pnpm test`、`pnpm build`。CI と同じ検査はルートで `pnpm run ci`（`pnpm ci` は pnpm 本体の別コマンドになる）。e2e はコンテナ内で `pnpm e2e`（`apps/web/e2e/README.md`）。
- ホストで開いたセッションでは、編集と git はホストで行い、pnpm はコンテナに投げる（起動は `./up.sh`、実行は `docker exec kokemusu-dev pnpm run ci`）。ホストで pnpm・npx を走らせない（`pnpm exec` も）。依存のコードが隔離の外で動き、コンテナの `node_modules` も壊れる。作業ツリーはコンテナと共有しているので、ブランチの切り替えはコンテナ側にも効く。
- `pnpm check` は `wrangler types` で `worker-configuration.d.ts`（gitignore）を作ってから tsc を走らせる。単体テストは Cloudflare plugin を通さず、Node で `app.request()` を呼ぶ。
- ローカルの変数は `apps/web/.dev.vars`（`.dev.vars.example` をコピーし、`RP_ID=localhost`）。
- migration（`apps/web/drizzle/`）を書く前に okayus-skills の skill `cloudflare-d1-drizzle-migration` を読む。

## 書き方

- TypeScript は関数だけで書き、`class` を使わない。ドメインロジックは純粋関数に寄せ、I/O は境界に置く。
- UI はブラウザのネイティブ機能を先に使う。`<dialog>`、popover、`<details>`、フォームのネイティブ検証、anchor positioning、container queries、`:has()` を React で作り直さない（詳しくは skill `modern-web-guidance`）。可視化は自作の SVG。
- API は記憶で断定せず、公式 docs で確かめる（`cloudflare-docs` MCP、`context7` MCP、各サイトの `/llms.txt`）。コンテナの firewall は allowlist 外の URL を通さない。Claude Code 自体の機能・設定は https://code.claude.com/docs/llms.txt で確かめる。

## git と merge

- `claude/<topic>` に commit し、push して `gh pr create` する。PR の題は Conventional Commits で書く（commit が 2 つ以上だと `--fill` の題がブランチ名になる — #39）。PR 本文の修正は `gh pr comment` で行う（`gh pr edit` は古い gh で落ちる）。
- コードを変える PR（`apps/web/src/`、`apps/web/worker/`、`apps/web/drizzle/`）は、arm の前にコンテナで `pnpm e2e` を流し、結果を PR に書く（CI は e2e を走らせない）。
- CI が green になったのを確かめたら、`gh pr merge --auto --squash <PR番号>` で arm してよい（`--auto` は required check `ci` が通るまで merge を待たせる）。コンテナの gh（2.23）は、green で clean な PR への `--auto` を「Pull request is in clean status」で弾く。そのときだけ `gh pr merge --squash <PR番号>` を使う（hook が clean を確かめる）。それ以外の `--auto` なしの merge と `--admin` は使わない。持ち主に merge を頼まれたときは `/merge` の手順で進める。
- `apps/web/drizzle/`、`.github/**`、`.claude/**`、`docs/adr/**` を触る PR は自分から arm しない。持ち主が差分を見たうえで merge を頼んだときだけ（PR ができる前の「merge まで進めて」は含まない）、`/merge` で arm する。migration の PR はさらに、merge の直前にホストで `node ~/.config/d1-backup/d1-bookmark.mjs kokemusu <PR番号>` を実行してもらい、D1 Time Travel の bookmark が PR にコメントされるまで arm しない（コンテナには Cloudflare の資格情報がない）。既存行の書き換え・テーブルの再構築・DROP を含む migration なら、PR 本文に戻し方を書く。
- token は印字しない・URL に埋めない・`gh auth` 系は使わない。コンテナでは token は `./shell.sh` が開いたシェルにだけある（無いシェルでは push できない）。ホストでは持ち主の gh の認証で push と PR 操作ができる。
- `.github/workflows/**` はコンテナの token では push できない（workflows 権限がない）。CI の中身は `package.json` の `ci` script、`.node-version`、`.claude/hooks/` で変えられる。
