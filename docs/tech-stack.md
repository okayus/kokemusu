# 技術選定

方針: **既存の好み（React 19 + Vite + TypeScript）に合わせる** ＋ **関数のみ・`class` を使わない**
（[[ts-functions-only-no-class]] のメモリ方針）＋ **セルフホストしやすい構成**。

## フロントエンド

- **React 19 + Vite + TypeScript**（既存プロジェクトと同じ）。
- スタイリング: Tailwind CSS（軽量・素早い）。または CSS Modules。
- 状態管理: まずは React 標準（hooks）＋ 必要なら軽量ライブラリ（Zustand など、関数志向）。
- 可視化: 重いライブラリを避け、自作 SVG/Canvas から。必要なら `visx` / `Observable Plot`。
- Markdown: パーサは `marked`（字句解析だけを使う。依存ゼロ）。**サニタイザは挟まず、トークンを
  React 要素の allowlist に写して描く**（HTML 文字列を作らない = `innerHTML` シンクが無い。
  [ADR-0004](adr/0004-markdown-renders-to-react-elements.md)）。
- PWA / オフライン対応は後フェーズ（[roadmap](roadmap.md)）。

## バックエンド / API

- **Hono**（軽量・関数志向・`class` 不要）。
  - Cloudflare Workers でも Node でも動く ＝ **デプロイ先を後で選べる**。これが今回の肝。
- バリデーション: Zod（型と実行時検証を一致させる）。
- 認証: `@simplewebauthn/server`（パスキー、single-user）。API 自動投稿は PAT か、Worker の OIDC トークン（どちらも Bearer）。詳細は [security.md](security.md)。
- AI エージェントの口: MCP（`@modelcontextprotocol/server`、stateless）を、OAuth 2.1 の許可（`@cloudflare/workers-oauth-provider`）で開ける（[ADR-0013](adr/0013-agents-act-within-a-grant.md)）。

## データベース

- **SQLite 系**で統一（軽量・セルフホスト向き・1ユーザーに十分すぎる）。
  - 真のセルフホスト: `better-sqlite3` / libSQL（ファイル1つ。バックアップが楽）。
  - Cloudflare: **D1**（SQLite 互換）。
- ORM: **Drizzle**（関数志向・型安全・SQLite/D1 両対応）。または生 SQL ＋ 薄いヘルパ。
- マイグレーション管理（Drizzle Kit など）。
- 例外は AI エージェントの許可の記録で、Workers KV に置く。OAuth のライブラリが KV を前提にしているためで、案B（Docker）では別の実装が要る。

## デプロイ方式 ── ✅ 決定: 案A（Cloudflare Workers + D1）

**2026-06-05 決定: 案A で進める。** 理由: Cloudflare のセキュリティ基盤が堅牢で信頼できること、
Workers / D1 / WebAuthn を実地で扱うのが学習になること。
将来の案B（Docker）対応も視野に、コアは引き続きランタイム非依存（Hono ＋ Drizzle）で作る。

### 案A: Cloudflare Workers + D1（← 採用）

- 各自が自分の Cloudflare アカウントにデプロイ＝ある種のセルフホスト。
- **メリット**: サーバ保守ほぼゼロ、無料枠で足りる、HTTPS 自動、既存スキル
  （`cloudflare-workers-deploy-skeleton` で SPA+API+Cron を1 Worker・D1）が即使える。
- **デプロイ経路は Workers Builds（キーレス）**: GitHub に Cloudflare トークンを置かない（`cloudflare-workers-builds-keyless-deploy`、[dev-environment.md](dev-environment.md)）。toolchain は wrangler 4 ＋ `@cloudflare/vite-plugin` 1.x、node 24。
- **デメリット**: データが Cloudflare 上に乗る → プライバシー懸念は本文のクライアント側暗号化(C)で緩和（[security.md](security.md)）。
- **注意**: WebAuthn の RP_ID は **`kokemusu.shiraoka.workers.dev`** で固定済み（初回パスキー登録前に変えないこと。スキルの RP_ID ロックルール）。

### 案B: Docker（Node + Hono + SQLite ファイル）（推奨：プライバシー最優先）

- 自分の VPS / 自宅サーバで動かす。**データが完全に自分の手元**。最もプライバシー要件に忠実。
- **メリット**: データ主権、ファイル1つでバックアップ簡単、ホスティング非依存。
- **デメリット**: HTTPS・更新・公開設定など運用は自分持ち。配布物として `docker compose up` 一発を整える必要。

### 結論（決定済み）

- **案A（Cloudflare Workers + D1）を採用。** MVP はこれで素早く動かす（既存スキル活用・保守最小）。
- **コアはランタイム非依存に作る**（Hono ＋ Drizzle で SQLite/D1 を抽象化、ドメインロジックは純粋関数）。
  → 将来 **案B（Docker）を「真のセルフホスト」配布形態**として後から足せる。
- データが Cloudflare 上に乗る点は、本文のアプリ層/クライアント側暗号化で緩和していく（[security.md](security.md)）。

## コーディング方針

- **`class` を使わない。純粋関数 ＋ モジュールで構成**（[[ts-functions-only-no-class]]）。
- ドメインロジック（投稿・タグ・集計）は副作用のない純粋関数に寄せ、I/O は境界に押し出す。
- 型は厳密に（`strict` ON）。Zod スキーマから型を導出して二重定義を避ける。
- テスト: Vitest（ドメイン純粋関数と API 境界を重点的に）。

## ディレクトリ構成（2026-08-22 の骨格）

```
kokemusu/
├── apps/web/            # 1 Worker: SPA（src/）＋ Hono API / Cron（worker/）＋ D1 マイグレ（drizzle/）＋ wrangler.jsonc
├── packages/core/       # （予定）ドメインロジック：純粋関数（投稿・タグ・集計）。ロジックが生えた時点で切る
└── docs/                # 本企画ドキュメント
```

> pnpm workspace（`apps/*` と `packages/*`）。Drizzle のスキーマは実スキーマが要る Phase 1 で `apps/web/worker/db/` に置き、
> 別パッケージ（`packages/db`）に切るかは規模を見てから。Node 向けエントリ（案B）は Hono の別 entry を足すだけなので `server/` は作らない。
