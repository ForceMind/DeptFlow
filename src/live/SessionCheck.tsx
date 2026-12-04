"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { request, type Failure } from "./api";

type CheckState = "checking" | "failed" | "ready";

export function useSessionCheck<T>(onAuthenticated: (session: T) => void, enabled = true) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<CheckState>(enabled ? "checking" : "ready");
  const authenticated = useEffectEvent(onAuthenticated);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let current = true;
    const timer = window.setTimeout(() => {
      current = false;
      controller.abort();
      setState("failed");
    }, 12_000);
    request<T>("/api/session", { signal: controller.signal })
      .then((session) => {
        if (!current) return;
        authenticated(session);
        setState("ready");
      })
      .catch((error: Failure) => {
        if (current) setState(error.status === 401 ? "ready" : "failed");
      })
      .finally(() => window.clearTimeout(timer));
    return () => {
      current = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [attempt, enabled]);

  return {
    state,
    retry() {
      setState("checking");
      setAttempt((value) => value + 1);
    },
  };
}

export function SessionCheckNotice({ state, retry }: { state: CheckState; retry: () => void }) {
  if (state === "checking") return <p role="status">正在检查登录状态…</p>;
  if (state === "failed") return <>
    <p className="live-error" role="alert">暂时无法检查登录状态</p>
    <button type="button" className="live-button" onClick={retry}>重新检查</button>
  </>;
  return null;
}
