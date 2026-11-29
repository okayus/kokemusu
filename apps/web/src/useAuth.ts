import { useCallback, useEffect, useState } from "react";
import * as authApi from "./auth-api";

export type AuthState =
  | { status: "loading" }
  | { status: "anonymous" }
  | { status: "authed"; user: authApi.AuthUser };

export function useAuth() {
  const [state, setState] = useState<AuthState>({ status: "loading" });

  const refresh = useCallback(async () => {
    try {
      const user = await authApi.me();
      setState(user ? { status: "authed", user } : { status: "anonymous" });
    } catch {
      // Network hiccup etc. — show the login screen rather than spin forever.
      setState({ status: "anonymous" });
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return {
    state,
    login: async () => {
      setState({ status: "authed", user: await authApi.login() });
    },
    register: async (input: Parameters<typeof authApi.register>[0]) => {
      setState({ status: "authed", user: await authApi.register(input) });
    },
    registerWithInvite: async (input: Parameters<typeof authApi.registerWithInvite>[0]) => {
      const user = await authApi.registerWithInvite(input);
      // The 招待 is used up: its link leaves the address bar before the 庭
      // renders, so the 庭 never mistakes it for one opened while logged in.
      window.history.replaceState(null, "", "/");
      setState({ status: "authed", user });
    },
    logout: async () => {
      await authApi.logout();
      setState({ status: "anonymous" });
    },
    // Any 401 from a later API call should funnel here too (PR4+).
    toAnonymous: () => setState({ status: "anonymous" }),
  };
}
