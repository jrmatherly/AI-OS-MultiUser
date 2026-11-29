import { expect, it } from "vitest";
import { authStatements } from "./migrate-all.js";

const create = 'create table "auth"."user" ("id" text not null primary key)';
const index = 'create index "user_idx" on "auth"."user" ("id")';

it("drops the leading create schema and keeps the rest", () => {
  expect(
    authStatements(
      `create schema if not exists "auth";\n\n${create};\n\n${index};`,
    ),
  ).toEqual([create, index]);
});

it("has nothing to run when Better Auth has nothing to do", () => {
  expect(authStatements(";")).toEqual([]);
});

it("refuses any other create schema", () => {
  expect(() => authStatements(`${create};\n\ncreate schema "other";`)).toThrow(
    /Unexpected/,
  );
});

it("refuses a statement outside schema auth", () => {
  expect(() =>
    authStatements('create table "public"."x" ("id" text);'),
  ).toThrow(/Unexpected/);
});
