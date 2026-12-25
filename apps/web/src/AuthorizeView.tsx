import { useCallback, useEffect, useState } from "react";
import { describeApiError, isApiError } from "./api";
import type { AuthUser } from "./auth-api";
import { GRANT_SCOPES, SCOPE_LABELS, type GrantScope } from "./grant";
import { giveGrant, readGrantRequest, type GrantRequest } from "./grants-api";

/** What each lets out of the 管理人's hands (ADR-0013, Consequences). */
const SCOPE_NOTES: Record<GrantScope, string> = {
  "post:read": "苔片と石を読めます。本文は平文のまま、エージェントの事業者に渡ります。",
  "post:write": "新しい苔片を積めます。",
  "post:edit":
    "積んである苔片を書き換えられます。前の文面は残らず、元に戻せません。本文については、削除を許すのと変わりません。",
};

/**
 * /authorize (features.md §9, ADR-0013): where an エージェント sends the 管理人 to
 * ask for a 許可. The address bar holds the request, through the login as well.
 */
export function AuthorizeView(props: { user: AuthUser; onSessionLost: () => void }) {
  const [asked, setAsked] = useState<GrantRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { onSessionLost } = props;
  const fault = useCallback(
    (e: unknown) => {
      if (isApiError(e) && e.status === 401) onSessionLost();
      else setError(describeApiError(e));
    },
    [onSessionLost],
  );

  useEffect(() => {
    readGrantRequest(window.location.search).then(setAsked, fault);
  }, [fault]);

  const give = async (scopes: GrantScope[]) => {
    if (scopes.length === 0) {
      setError("許可することを、1 つは選んでください。");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { redirectTo } = await giveGrant(window.location.search, scopes);
      // Still busy: the page is leaving, and a second press would give a second 許可.
      window.location.assign(redirectTo);
    } catch (e) {
      fault(e);
      setBusy(false);
    }
  };

  return (
    <main className="shell">
      <header className="hero">
        <h1>苔むす</h1>
        <p className="quiet">{props.user.displayName} の庭。</p>
      </header>
      {asked !== null ? (
        <ConsentForm asked={asked} busy={busy} error={error} onGive={(scopes) => void give(scopes)} />
      ) : error !== null ? (
        <>
          <p role="alert" className="error">
            {error}
          </p>
          <p>
            <a href="/">庭に戻る</a>
          </p>
        </>
      ) : (
        <p className="quiet">…</p>
      )}
    </main>
  );
}

/**
 * Who asks, and what to allow of it. Nothing is ticked beforehand, not even
 * what was asked for: a click lured from another window gives nothing away.
 */
export function ConsentForm(props: {
  asked: GrantRequest;
  busy: boolean;
  error: string | null;
  onGive: (scopes: GrantScope[]) => void;
}) {
  const { agent, requested, refuseTo } = props.asked;
  return (
    <section className="panel" aria-labelledby="authorize-title">
      <h2 id="authorize-title">
        「<bdi>{agent.name}</bdi>」に許可を出しますか
      </h2>
      <dl className="facts">
        <dt>クライアント ID</dt>
        <dd>
          {agent.domain === null ? (
            "この庭で発行したもの"
          ) : (
            <>
              <strong>{agent.domain}</strong> が公開しているもの
            </>
          )}
        </dd>
        <dt>トークンの送り先</dt>
        <dd>
          <strong>{agent.redirectHost}</strong>
          {agent.local && "（この端末）"}
        </dd>
      </dl>
      <p>
        自分でこのエージェントをつなぎ始めたときだけ、許可してください。
        {agent.local && "送り先がこの端末なので、端末で動く別のプログラムも同じ名前を名乗れます。"}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const chosen = new FormData(e.currentTarget).getAll("scope");
          props.onGive(GRANT_SCOPES.filter((scope) => chosen.includes(scope)));
        }}
      >
        <fieldset className="grant-scopes">
          <legend>許可すること（要るものだけ）</legend>
          {GRANT_SCOPES.map((scope) => (
            <div key={scope}>
              <label>
                <input
                  type="checkbox"
                  name="scope"
                  value={scope}
                  aria-describedby={`${scope}-note`}
                />
                {SCOPE_LABELS[scope]}
                {requested.includes(scope) && <span className="badge">求められている</span>}
              </label>
              <p className="hint" id={`${scope}-note`}>
                {SCOPE_NOTES[scope]}
              </p>
            </div>
          ))}
        </fieldset>
        {props.error && (
          <p role="alert" className="error">
            {props.error}
          </p>
        )}
        <div className="grant-actions">
          <button type="submit" className="primary" disabled={props.busy}>
            許可する
          </button>
          <a href={refuseTo}>許可しない</a>
        </div>
        <p className="hint">
          許可は 30 日使われないと切れます。設定の「エージェント」から、いつでも取り消せます。
        </p>
      </form>
    </section>
  );
}
