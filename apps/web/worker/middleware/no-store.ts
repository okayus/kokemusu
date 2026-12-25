import { createMiddleware } from "hono/factory";
import type { Env } from "../types";

/** For answers that carry the diary or a credential: no browser or proxy keeps a copy. */
export const noStore = createMiddleware<Env>(async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});
