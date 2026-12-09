import type { D1Database } from "@cloudflare/workers-types";
import app from "vinext/server/fetch-handler";
import { notesApi } from "./notes";

export default {
  fetch(request: Request, env: { DB: D1Database }, ctx: ExecutionContext) {
    const url = new URL(request.url);
    if (url.pathname === "/api/notes" || url.pathname.startsWith("/api/notes/")) {
      return notesApi(request, env.DB);
    }
    return app.fetch(request, env, ctx);
  },
};
