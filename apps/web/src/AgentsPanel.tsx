import { useEffect, useState } from "react";
import { describeApiError } from "./api";
import { ConfirmDialog } from "./ConfirmDialog";
import { fmtDate } from "./format";
import { SCOPE_LABELS } from "./grant";
import {
  deleteAgent,
  issueAgent,
  listAgents,
  listGrants,
  revokeGrant,
  type GrantSummary,
  type IssuedAgent,
} from "./grants-api";

/**
 * エージェント in the settings (features.md §9, ADR-0013). The lists are read when
 * the panel opens, not with the page: every reading takes two of the 1,000 list
 * operations that KV's free plan has a day.
 */
export function AgentsPanel() {
  const [open, setOpen] = useState(false);
  return (
    <details className="panel" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>エージェント（MCP）</summary>
      {open && <AgentsSection />}
    </details>
  );
}

/** How to connect one, the 許可 given, and the Client IDs issued here. */
function AgentsSection() {
  const [grants, setGrants] = useState<GrantSummary[] | null>(null);
  const [agents, setAgents] = useState<IssuedAgent[] | null>(null);
  // The ones waiting in a confirm dialog, which is mounted only then.
  const [revoking, setRevoking] = useState<GrantSummary | null>(null);
  const [deleting, setDeleting] = useState<IssuedAgent | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([listGrants(), listAgents()]).then(
      ([nextGrants, nextAgents]) => {
        setGrants(nextGrants);
        setAgents(nextAgents);
      },
      (e: unknown) => setError(describeApiError(e)),
    );
  }, []);

  // `fn` puts its own change into the lists. Reading them back would undo it on
  // screen: KV lists what is gone, and misses what is new, for a minute or so.
  const run = async (fn: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(describeApiError(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const url = new URL("/mcp", window.location.origin).href;
  return (
    <>
      <p className="hint">
        AI エージェント（Claude、ChatGPT など）が、許可の範囲で庭を読み、苔片を積み、編集する。エージェントの MCP
        の設定に下の URL を入れると、許可を選ぶ画面が開く。苔片の削除と付け替え、設定の操作は、エージェントにはできない。
      </p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="token-once">
        <strong>エージェントに入れる URL</strong>
        <code>{url}</code>
        <CopyButton text={url} />
      </div>

      <h3 className="panel-sub">出している許可</h3>
      {grants === null ? (
        <p className="quiet">…</p>
      ) : grants.length === 0 ? (
        <p className="quiet">まだありません。</p>
      ) : (
        <ul className="tokens agents">
          {grants.map((g) => (
            <li key={g.id}>
              <div>
                <strong>
                  <bdi>{g.agent.name}</bdi>
                </strong>
                {g.scopes.map((scope) => (
                  <span key={scope} className="badge">
                    {SCOPE_LABELS[scope]}
                  </span>
                ))}
              </div>
              <p className="hint">
                {g.agent.domain ?? "この庭で発行したクライアント ID"} ／ 送り先 {g.agent.redirectHost}
                <br />
                許可 {fmtDate(g.createdAt)} ／{" "}
                {g.expiresAt === null
                  ? "エージェントはまだ受け取っていない"
                  : `使われなければ ${fmtDate(g.expiresAt)} に切れる`}
              </p>
              <button type="button" disabled={busy} onClick={() => setRevoking(g)}>
                取り消す
              </button>
            </li>
          ))}
        </ul>
      )}

      <h3 className="panel-sub">クライアント ID</h3>
      <p className="hint">
        自分のクライアント ID を公開していないエージェント（Gemini CLI など）だけに要る。発行した ID は、エージェントの
        MCP の設定に入れる。秘密ではない。
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const data = new FormData(form);
          const field = (name: string) => String(data.get(name) ?? "").trim();
          void run(async () => {
            const issued = await issueAgent({
              name: field("agentName"),
              redirectUri: field("agentRedirectUri"),
            });
            setAgents((now) => [issued, ...(now ?? [])]);
          }).then((ok) => ok && form.reset());
        }}
      >
        <div className="field">
          <label htmlFor="agentName">エージェントの名前</label>
          <input
            id="agentName"
            name="agentName"
            required
            maxLength={100}
            autoComplete="off"
            placeholder="Gemini CLI など"
          />
        </div>
        {/* The pattern is worker/core/grant.ts isRedirectUri's, as far as one can say it. */}
        <div className="field">
          <label htmlFor="agentRedirectUri">リダイレクト URI</label>
          <input
            id="agentRedirectUri"
            name="agentRedirectUri"
            type="url"
            required
            maxLength={2048}
            pattern="https://.+|http://(localhost|127\.0\.0\.1|\[::1\])(:|/).*"
            title="https:// か http://localhost/ で始まる URL"
            autoComplete="off"
            placeholder="http://localhost/oauth/callback"
            aria-describedby="agentRedirectUri-hint"
          />
          <p className="hint" id="agentRedirectUri-hint">
            許可のあとに戻る先で、エージェントの文書に書いてある。localhost なら、ポートは違っていてもつながる。
          </p>
        </div>
        <button type="submit" disabled={busy}>
          発行
        </button>
      </form>
      {agents === null ? (
        <p className="quiet">…</p>
      ) : agents.length === 0 ? (
        <p className="quiet">まだ発行していません。</p>
      ) : (
        <ul className="tokens agents">
          {agents.map((a) => (
            <li key={a.id}>
              <div>
                <strong>{a.name}</strong>
              </div>
              <code>{a.id}</code>
              <p className="hint">
                {a.redirectUri}
                <br />
                発行 {fmtDate(a.createdAt)}
              </p>
              <div className="token-once-actions">
                <CopyButton text={a.id} />
                <button type="button" disabled={busy} onClick={() => setDeleting(a)}>
                  削除
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="hint">発行も取り消しも、行き渡るまで 1 分ほどかかることがある。</p>

      {revoking !== null && (
        <ConfirmDialog
          labelId="confirm-revoke-grant"
          message={
            <>
              <strong>「{revoking.agent.name}」の許可を取り消します。</strong>
              このエージェントは庭に入れなくなります。つなぎ直すには、許可を出し直します。
            </>
          }
          action="取り消す"
          onClose={(confirmed) => {
            setRevoking(null);
            if (!confirmed) return;
            void run(async () => {
              await revokeGrant(revoking.id);
              setGrants((now) => now?.filter((g) => g.id !== revoking.id) ?? null);
            });
          }}
        />
      )}
      {deleting !== null && (
        <ConfirmDialog
          labelId="confirm-delete-agent"
          message={
            <>
              <strong>「{deleting.name}」のクライアント ID を削除します。</strong>
              この ID に出した許可も、すべて取り消します。
            </>
          }
          action="削除する"
          onClose={(confirmed) => {
            setDeleting(null);
            if (!confirmed) return;
            void run(async () => {
              await deleteAgent(deleting.id);
              setAgents((now) => now?.filter((a) => a.id !== deleting.id) ?? null);
              setGrants((now) => now?.filter((g) => g.clientId !== deleting.id) ?? null);
            });
          }}
        />
      )}
    </>
  );
}

function CopyButton(props: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.text);
      setCopied(true);
    } catch {
      // クリップボードが使えない環境では <code> の user-select: all が受け皿。
    }
  };
  return (
    <button type="button" onClick={() => void copy()}>
      {copied ? "コピーしました" : "コピー"}
    </button>
  );
}
