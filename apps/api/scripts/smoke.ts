/**
 * The smoke test of a release (CICD-05@cloud FR 4): `node scripts/smoke.ts http://api-<slot>:8080`, run by
 * /opt/willowsum/deploy in the new image (`docker compose run smoke`) with smoke.env (WS_SMOKE_EMAIL and
 * WS_SMOKE_PASSWORD of the test space's smoke account). Exit 0 = passed, 1 = failed, 2 = not configured.
 */
import { runSmoke, SmokeFailure } from "../src/platform/smoke.ts";

const baseUrl = process.argv[2] ?? "";
const email = process.env["WS_SMOKE_EMAIL"];
const password = process.env["WS_SMOKE_PASSWORD"];
if (process.argv.length !== 3 || !/^http:\/\/api-[ab]:8080$/.test(baseUrl) || !email || !password) {
  console.error("usage: smoke.ts http://api-<a|b>:8080, with WS_SMOKE_EMAIL and WS_SMOKE_PASSWORD set");
  process.exit(2);
}
try {
  await runSmoke({ baseUrl, email, password });
} catch (error) {
  // Our own step message only: never the password, a cookie or a response.
  console.error(`smoke failed: ${error instanceof SmokeFailure ? error.message : "unexpected error"}`);
  process.exit(1);
}
