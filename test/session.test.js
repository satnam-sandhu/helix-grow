import assert from "node:assert/strict";
import test from "node:test";

import { findProject, parseWhoAmI } from "../dist/session.js";

const me = parseWhoAmI({
  user: { id: "user_1", email: "ada@example.com", display_name: "Ada" },
  organizations: [
    {
      id: "org_1",
      name: "Nitro",
      plan_tier: "pro",
      projects: [{ id: "proj_1", name: "Nitro Stack", status: "active" }],
    },
  ],
});

test("reads the dashboard /auth/me shape", () => {
  assert.equal(me.user.email, "ada@example.com");
  assert.equal(me.user.displayName, "Ada");
  assert.equal(me.organizations[0].planTier, "pro");
  assert.equal(me.organizations[0].projects[0].name, "Nitro Stack");
});

test("finds a project inside its organization", () => {
  const match = findProject(me, "proj_1");
  assert.ok(match);
  assert.equal(match.org.id, "org_1");
  assert.equal(findProject(me, "missing"), null);
});
