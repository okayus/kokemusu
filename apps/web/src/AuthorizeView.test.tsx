import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConsentForm } from "./AuthorizeView";
import type { GrantRequest } from "./grants-api";

const ASKED: GrantRequest = {
  agent: { name: "Agent", domain: "agent.example", redirectHost: "callback.example", local: false },
  requested: ["post:read"],
  refuseTo: "https://callback.example/?error=access_denied",
};

const render = (agent: Partial<GrantRequest["agent"]> = {}) =>
  renderToStaticMarkup(
    <ConsentForm
      asked={{ ...ASKED, agent: { ...ASKED.agent, ...agent } }}
      busy={false}
      error={null}
      onGive={() => {}}
    />,
  );

describe("the consent screen", () => {
  it("names who publishes the Client ID and where the token goes, next to the name it claims", () => {
    const html = render();
    expect(html).toContain("「<bdi>Agent</bdi>」に許可を出しますか");
    expect(html).toContain("<strong>agent.example</strong> が公開しているもの");
    expect(html).toContain("<strong>callback.example</strong>");
    expect(html).toContain('<a href="https://callback.example/?error=access_denied">許可しない</a>');
  });

  it("offers all three and ticks none, not even the one asked for", () => {
    const html = render();
    expect(html.match(/<input [^>]*type="checkbox"/g)).toHaveLength(3);
    expect(html).not.toContain("checked");
    expect(html.match(/求められている/g)).toHaveLength(1);
    expect(html).toMatch(/value="post:read"\/>読む<span class="badge">求められている/);
  });

  it("warns that a program on this machine can take another's name, when the token stays on it", () => {
    const warning = "端末で動く別のプログラムも同じ名前を名乗れます";
    expect(render()).not.toContain(warning);
    const local = render({ domain: null, redirectHost: "localhost", local: true });
    expect(local).toContain(warning);
    expect(local).toContain("この庭で発行したもの");
  });
});
