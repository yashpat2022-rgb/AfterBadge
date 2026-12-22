import test from "node:test";
import assert from "node:assert/strict";
import { matches, mileage, groupMiles, compareText, snapshot } from "../src/insights.ts";

const c = {odi_number:"123", summary:"At 25,000 miles the pedal sank", components:["SERVICE BRAKES"]};
test("search across text, source label and ID", () => {
  assert.ok(matches(c,"brakes PEDAL"));
  assert.ok(matches(c,"ODI #123"));
  assert.ok(!matches(c,"engine"));
});
test("skip speeds, trip lengths and conflicting readings", () => {
  for (const x of ["at 34 miles per hour", "drove 400 miles", "at 4,000 miles and at 8k miles", "at 34 mi/h"]) assert.equal(mileage(x),null);
  assert.equal(mileage("The car had about 42k miles."),42000);
});
test("group by mileage with unique report IDs", () => {
  assert.deepEqual(groupMiles([c,c]).map(x=>x.size),[0,1,0,0,0]);
});
const car = {year:2024,make:"Test",model:"Car",complaint_count:10,recall_count:0};
test("compare shares even if the raw counts are different", () => {
  const report = {left:car,right:{...car,complaint_count:100},component_comparison:[
    {name:"brakes",left_count:1,right_count:10},{name:"engine",left_count:2,right_count:1}]};
  assert.match(compareText(report),/engine/);
  assert.match(compareText({...report,left:{...car,complaint_count:0}}),/both vehicles/);
});
test("the share link excludes private fields and report text", () => {
  const d = decodeURIComponent(snapshot({...car,complaints:[c],notes:"private",top_components:[],problem_patterns:[],recalls:[]},groupMiles([c])));
  assert.doesNotMatch(d,/private|pedal/);
  assert.equal(JSON.parse(d).miles[1],1);
});
