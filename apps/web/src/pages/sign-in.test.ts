import { describe, expect, it } from "vitest";
import { PROVIDER_ERRORS } from "./SignIn";

describe("the sign-in page's provider errors", () => {
  it("explains an incomplete sign-in link", () => {
    expect(PROVIDER_ERRORS.get("invalid_request")).toBe(
      "That sign-in link was incomplete. Start again from here.",
    );
  });

  it("tells a person the directory has not sent why", () => {
    expect(PROVIDER_ERRORS.get("DIRECTORY_NOT_PROVISIONED")).toBe(
      "Your organization's directory has not sent your account to this server yet. That can take up to 40 minutes after you are assigned. Ask an administrator.",
    );
  });
});
