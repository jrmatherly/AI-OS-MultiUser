/** Which database the browser tests' servers run on, read from `E2E_ENGINE` and `E2E_PG_URL`. */
export type EnginePlan =
  | { engine: "pglite" }
  | { engine: "postgres"; superUrl: string };

/** CI sets `E2E_ENGINE=postgres` too, so a lost `E2E_PG_URL` fails the run instead of running on PGlite again. */
export function enginePlan(env: NodeJS.ProcessEnv): EnginePlan {
  const superUrl = env.E2E_PG_URL;
  if (env.E2E_ENGINE === "postgres" && !superUrl) {
    throw new Error(
      "E2E_ENGINE is postgres but E2E_PG_URL is unset: set E2E_PG_URL to a superuser URL",
    );
  }
  return superUrl ? { engine: "postgres", superUrl } : { engine: "pglite" };
}
