# いま（status hub）

<!-- 上限 40 行 / 3 KB。見出し 4 つは固定。終わった項目は消して docs/log.md の先頭へ（取り消し線は禁止）。
     8 行を超える節は docs/plans/<topic>.md に切り出す。更新は /handoff。
     セッション開始時に .claude/hooks/session-start.sh がこのファイルを注入する。 -->

## フェーズ

**Phase 2 — #100 まで本番稼働（招待 ADR-0011、Worker の身元 ADR-0012、エージェントの許可 ADR-0013）。** 次は エクスポート。回帰検知は `pnpm e2e`、目視は使い捨て spec。

## 次の 3 手

1. **エクスポートの決定**（`grill-with-docs`: 形式・範囲・出し方・復号は Worker（ADR-0001）・ADR-0003 の受け皿・再認証（[plans/review-2026-11.md](plans/review-2026-11.md) ⑥）→ 欠番の ADR-0010 ＋ docs。実装は次の PR）。
2. **実データ目視 ＋ 石の目盛り**（持ち主が本番で #51〜#70 を見る: 見かた 2 つ・選んだ石・厚み・同じ石に積む の向き・年表の吹き出し・付け替え。`nodeRadius` は量 ≈ 46 で飽和 — 据え置きか決める。総草の年の切り替えも決める — 同 plans ⑤）。
3. **skill 書き戻し**（[plans/skill-writeback.md](plans/skill-writeback.md)）。

その後: 累積グラフ → `Idempotency-Key`。

## 詰まり・人手待ち

- **#97 の本番確認（人手）**: Cloudflare のダッシュボードで Worker `kokemusu` の Issues が有効か（この設定の書き込みに失敗しても、deploy は成功になる）→ `Authorization` か `Cookie` の付いた要求で最初に立った Issue で、その値が伏せられているか（見えていたときの対処は #97 のコメント）。
- **#95 の接続確認（人手）**: ホストで `claude mcp login kokemusu` → 開いたブラウザで許可する → 読めるか → Workers Logs で `/mcp` の CPU 時間（Free は 10 ms）→ 許可を取り消して読めなくなるか。
- **#64 の実機確認（人手）**: iPhone の Chrome で Markdown の文字と幅、長いコードブロックの横スクロール。
- **#80 の初回確認（人手）**: `wrangler tail` で毎時の `[cron] swept expired sessions: N`。
- **skill の更新（人手）**: `modern-web-guidance` が 2026_09_04 版で古い。
- **透き通るの導線待ち**: できたら senders.md の送り側一覧に足す。
- **開発機の不調（人手）**: メモリの 1 bit 化けの疑い。SIGILL / SIGSEGV / abort で落ちたら、コードを疑う前に数分おいて再実行。手当ては memtest86+。

## 進行中 PR

- #101（`hono` を 4.13.28 に上げ、週次の audit を通す）: merge 待ち。
- #84（例外時の画面）・#85（アイコンと manifest）・#86（axe と jsx-a11y）: 2026-11-15 から OPEN。merge か close を決める。
