import test from "node:test";
import assert from "node:assert/strict";
import { groupMakes } from "../src/makeGroups.ts";

test("popular US-market brands come first, both groups alphabetical", () => {
  assert.deepEqual(groupMakes(["TOYOTA","ZENN","BMW","4 STAR","FORD","ACURA"]), [
    {label:"Popular makes", makes:["ACURA","BMW","FORD","TOYOTA"]},
    {label:"Other makes", makes:["4 STAR","ZENN"]},
  ]);
});
test("preserves a saved selection without duplicates or empty sections", () => {
  assert.deepEqual(groupMakes(["BMW","bmw"],"BMW"), [{label:"Popular makes",makes:["BMW"]}]);
  assert.deepEqual(groupMakes([], "Datsun"), [{label:"Other makes",makes:["Datsun"]}]);
  assert.deepEqual(groupMakes([]), []);
});
