import assert from "node:assert/strict";
import { test } from "node:test";
import { toolSchemas } from "../../src/contracts/index.ts";
import { MAX_DESCRIPTION_LENGTH, toolDescriptions } from "../../src/interfaces/mcp/descriptions.ts";

test("each tool has a real description of at most 400 characters", () => {
  for (const name of Object.keys(toolSchemas)) {
    const description = toolDescriptions[name as keyof typeof toolDescriptions];
    assert.ok(description, `${name} has no description`);
    assert.ok(description.length > 60, `${name} description is too short`);
    assert.ok(description.length <= MAX_DESCRIPTION_LENGTH, `${name} description is too long`);
    assert.notEqual(description, `Socket tool ${name}.`);
  }
  assert.equal(Object.keys(toolDescriptions).length, 10);
});

test("socket_roster owner_id has its own filter description", () => {
  const description = toolSchemas.socket_roster.input.shape.owner_id.description;
  assert.ok(description?.startsWith("Optional filter."));
  assert.notEqual(description, "The ID of the owner agent.");
  assert.ok(toolSchemas.socket_roster.input.shape.owner_id.isOptional());
});
