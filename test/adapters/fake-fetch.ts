import type { FetchLike } from "../../src/index.js";

export interface FakeCall {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown>;
  readonly redirect: string;
}

export interface FakeFetch {
  readonly fetch: FetchLike;
  readonly calls: FakeCall[];
}

type Behaviour =
  | { readonly status: number; readonly body: unknown }
  | { readonly throws: Error }
  | { readonly hangs: true }
  | { readonly brokenJson: true };

/** A stand-in for `fetch` that never touches the network. */
export function fakeFetch(behaviour: Behaviour): FakeFetch {
  const calls: FakeCall[] = [];
  return {
    calls,
    fetch: (url, init) => {
      calls.push({
        url,
        headers: init.headers,
        body: JSON.parse(init.body) as Record<string, unknown>,
        redirect: init.redirect,
      });
      if ("throws" in behaviour) return Promise.reject(behaviour.throws);
      if ("hangs" in behaviour) {
        return new Promise((_, reject) => {
          init.signal.addEventListener("abort", () => {
            reject(new DOMException("This operation was aborted", "AbortError"));
          });
        });
      }
      if ("brokenJson" in behaviour) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.reject(new SyntaxError("Unexpected token <")),
        });
      }
      return Promise.resolve({
        ok: behaviour.status >= 200 && behaviour.status < 300,
        status: behaviour.status,
        json: () => Promise.resolve(behaviour.body),
      });
    },
  };
}
