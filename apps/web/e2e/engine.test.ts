import { expect, it } from "vitest";
import { enginePlan } from "./engine";

const url = "postgres://postgres:test@localhost:5432/postgres";

it("E2E_ENGINE=postgres without E2E_PG_URL throws a message naming both", () => {
  expect(() => enginePlan({ E2E_ENGINE: "postgres" })).toThrow(
    /E2E_ENGINE.*E2E_PG_URL/,
  );
  expect(() => enginePlan({ E2E_ENGINE: "postgres", E2E_PG_URL: "" })).toThrow(
    /E2E_ENGINE.*E2E_PG_URL/,
  );
});

it("with E2E_ENGINE=postgres and E2E_PG_URL the plan is PostgreSQL on that URL", () => {
  expect(enginePlan({ E2E_ENGINE: "postgres", E2E_PG_URL: url })).toEqual({
    engine: "postgres",
    superUrl: url,
  });
});

it("with neither variable the plan is PGlite", () => {
  expect(enginePlan({})).toEqual({ engine: "pglite" });
});
