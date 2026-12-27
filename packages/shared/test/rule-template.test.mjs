import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { AGENT_BRAIN_RULES_BODY_EN, buildManagedRuleBlock } from "../dist/index.js";

test("the example of the rule block is the block init writes", () => {
  const example = fs.readFileSync(new URL("../../../templates/agent-brain-rules.md", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.equal(example, `${buildManagedRuleBlock(AGENT_BRAIN_RULES_BODY_EN)}\n`);
});
