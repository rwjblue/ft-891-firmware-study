import assert from "node:assert/strict";
import { test } from "node:test";
import { checkAudioPipelineInit } from "../../tools/dsp/audio-pipeline-init.ts";

import { syntheticAudioPipelineInitReport, syntheticAudioPipelineInitTrial as syntheticTrial } from "./audio-pipeline-init-fixtures.ts";

type Trial = ReturnType<typeof syntheticTrial>;
const encode = (trial: Trial) => Buffer.concat(Object.values(trial));
const second = encode(syntheticTrial(true));
const withSecond = (trial: Trial) => Buffer.concat([encode(trial), second]);

test("audio initializer separates live memset arguments, caller resumption and retired stores", () => {
  assert.deepEqual(checkAudioPipelineInit(syntheticAudioPipelineInitReport()), {
    initializations: 2, clearStores: 24, postCallStores: 4,
  });
  // The aligned 40-byte fill has no one- or two-byte tail portion left after return.
  const fullyRetired = Buffer.concat([encode(syntheticTrial(false, 0)), encode(syntheticTrial(true, 0))]);
  assert.deepEqual(checkAudioPipelineInit(fullyRetired), {
    initializations: 2, clearStores: 24, postCallStores: 0,
  });
});

test("audio initializer rejects bad links, arguments, stack and premature retirement", () => {
  for (const [field, offset, error] of [
    ["save", 8, /ABI entry link/], ["fill", 8, /memset frame/], ["fill", 12, /memset frame/],
    ["fill", 16, /memset frame/], ["fill", 20, /memset frame/], ["resume", 0, /caller resumption/],
    ["resume", 4, /memset result/], ["after", 8, /retired store count/],
  ] as const) {
    const trial = syntheticTrial(false);
    trial[field][offset] ^= 1;
    assert.throws(() => checkAudioPipelineInit(withSecond(trial)), error);
  }
  for (const count of [9, 13]) {
    const trial = syntheticTrial(false);
    trial.resume.writeUInt32LE(count, 8);
    assert.throws(() => checkAudioPipelineInit(withSecond(trial)), /resume store count/);
  }
  const early = syntheticTrial(false);
  early.atResume[47] = 0;
  assert.throws(() => checkAudioPipelineInit(withSecond(early)), /state at resumption/);
  for (const pc of [0x11804824, 0x118049e8]) {
    const trial = syntheticTrial(false);
    trial.after.writeUInt32LE(pc);
    assert.throws(() => checkAudioPipelineInit(withSecond(trial)), /retirement frontier/);
  }
  const late = syntheticTrial(false);
  late.retired[47] = late.before[47];
  assert.throws(() => checkAudioPipelineInit(withSecond(late)), /retired clear/);
});

test("audio initializer rejects extra writes, wrong order and widths, and changed guards", () => {
  for (const [field, offset, error] of [
    ["before", 8, /pre-clear guarded state/], ["retired", 7, /RAM guard/], ["retired", 48, /RAM guard/],
    ["stackGuards", 0, /low stack guard/], ["stackGuards", 15, /high stack guard/],
    ["stores", 4, /store width/], ["stores", 5, /store value/], ["stores", 94, /store address/],
  ] as const) {
    const trial = syntheticTrial(false);
    trial[field][offset] ^= 1;
    assert.throws(() => checkAudioPipelineInit(withSecond(trial)), error);
  }
  const reordered = syntheticTrial(false);
  const trace = reordered.stores;
  reordered.stores = Buffer.concat([trace.subarray(13, 26), trace.subarray(0, 13), trace.subarray(26)]);
  assert.throws(() => checkAudioPipelineInit(withSecond(reordered)), /store address\/order/);
  const extra = Buffer.concat([withSecond(syntheticTrial(false)), trace.subarray(-6)]);
  assert.throws(() => checkAudioPipelineInit(extra), /trailing data/);
});

test("audio initializer requires both ordered trials and a complete trace", () => {
  const first = encode(syntheticTrial(false));
  const report = Buffer.concat([first, second]);
  assert.throws(() => checkAudioPipelineInit(first), /trial 1: truncated/);
  assert.throws(() => checkAudioPipelineInit(Buffer.concat([second, first])), /pre-clear guarded state/);
  assert.throws(() => checkAudioPipelineInit(report.subarray(0, -6)), /truncated clear store/);
  assert.throws(() => checkAudioPipelineInit(withSecond(syntheticTrial(false, 0))), /seed changed the boundaries or retirement/);
});
