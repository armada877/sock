import assert from "node:assert/strict";
import { test } from "node:test";
import { inputShape } from "../../src/controller/input-shape.ts";

test("keys are sorted and each value type is named", () => {
  assert.equal(
    inputShape({ z: "s", b: 1, a: true, n: null, arr: [1], obj: { x: 1 } }),
    "a:boolean,arr:array,b:number,n:null,obj:object,z:string",
  );
});

test("an input that is not an object gives only its type", () => {
  assert.equal(inputShape("text"), "string");
  assert.equal(inputShape(null), "null");
  assert.equal(inputShape([1]), "array");
  assert.equal(inputShape(4), "number");
});

test("an untrusted key becomes a question mark", () => {
  assert.equal(inputShape({ "Bad Key": 1, "/home/x": "v", ok_key: "v" }), "?:string,?:number,ok_key:string");
});

test("30 keys give 24 keys and a count", () => {
  const input = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`k${String(index).padStart(2, "0")}`, 1]));
  const parts = inputShape(input).split(",");
  assert.equal(parts.length, 25);
  assert.equal(parts[24], "+6");
});

test("a long shape is cut at 400 characters and ends with +cut", () => {
  const input = Object.fromEntries(Array.from({ length: 24 }, (_, index) => [`${"k".repeat(36)}${String(index).padStart(2, "0")}`, "v"]));
  const shape = inputShape(input);
  assert.equal(shape.length, 400);
  assert.ok(shape.endsWith("+cut"));
});

test("the shape holds no value text", () => {
  const shape = inputShape({ token: "sk-SECRET-VALUE", path: "/home/someone/.ssh/key" });
  assert.equal(/SECRET|someone|ssh/.test(shape), false);
});
