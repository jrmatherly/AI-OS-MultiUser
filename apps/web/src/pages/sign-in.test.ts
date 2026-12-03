import { describe, expect, it } from "vitest";
import { PROVIDER_ERRORS } from "./SignIn";

describe("the sign-in page's provider errors", () => {
  it("explains an incomplete sign-in link", () => {
    expect(PROVIDER_ERRORS.get("invalid_request")).toBe(
      "That sign-in link was incomplete. Start again from here.",
    );
  });
});
