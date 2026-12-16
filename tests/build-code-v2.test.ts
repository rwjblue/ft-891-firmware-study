// Reference vectors for docs/build-code-v2.md, independent of the production writer.
import assert from "node:assert/strict";
import { test } from "node:test";

function radius(n: number, bits: number) {
  let remaining = 2n ** BigInt(bits);
  let count = 1n; // C(n, 0)
  for (let k = 0; k <= n; k++) {
    if (count > remaining) return k - 1;
    remaining -= count;
    count = count * BigInt(n - k) / BigInt(k + 1);
  }
  return n;
}

test("complete size classes per preset, including the first loss of coverage", () => {
  const choices = [20, 29, 30, 35, 40, 50, 61, 62, 64, 100, 128, 256, 512, 1000];
  assert.deepEqual(choices.map(n => radius(n, 29)), [20, 29, 14, 10, 9, 7, 7, 6, 6, 5, 5, 4, 3, 3]);
  assert.deepEqual(choices.map(n => radius(n, 35)), [20, 29, 30, 35, 13, 10, 9, 9, 9, 7, 6, 5, 4, 3]);
  const tradeoff = (revisionBits: number) => [40, 50, 64, 100].map(n => radius(n, 40 - revisionBits));
  assert.deepEqual(tradeoff(10), [9, 8, 7, 5]);
  assert.deepEqual(tradeoff(11), [9, 7, 6, 5]);
  assert.deepEqual(tradeoff(12), [8, 7, 6, 5]);
});

const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

// Evaluate the symbol polynomial at x in GF(32), reducing by x^5 + x^2 + 1.
function remainder(word: string) {
  let s = 0;
  for (const c of word) {
    const digit = alphabet.indexOf(c);
    assert.notEqual(digit, -1);
    s = (s * 2) ^ (s >= 16 ? 0b100101 : 0) ^ digit;
  }
  return s;
}

function checked(data: string) {
  return data + alphabet[remainder(data + "0")];
}

// Enumerate the five-choice fixture directly, without using a binomial ranker.
// Sorting equal-size sets by their numeric mask gives colex order.
const choices = Array.from({ length: 32 }, (_, mask) =>
  [..."ABCDE"].filter((_, i) => Math.floor(mask / 2 ** i) % 2).join("")
).sort((a, b) => a.length - b.length);

function canonical(selection: string) {
  return ["", "ABDE", "AE"].map((preset, base) => {
    const delta = [..."ABCDE"].filter(id => preset.includes(id) !== selection.includes(id)).join("");
    return { base, rank: choices.indexOf(delta), count: delta.length };
  }).sort((a, b) => a.count - b.count || a.base - b.base)[0];
}

function wordFor(revision: number, custom: boolean, base: number, rank: number) {
  const bits = BigInt(revision - 1).toString(2).padStart(11, "0") + (custom ? "1" : "0")
    + base.toString(2).padStart(2, "0") + rank.toString(2).padStart(29, "0");
  assert.equal(bits.length, 43);
  const marked = bits.slice(0, 15) + "1" + bits.slice(15, 19) + "1" + bits.slice(19);
  return checked(marked.match(/.{5}/g)!.map(group => alphabet[parseInt(group, 2)]).join(""));
}

test("v2 wire boundaries and correctly checked but invalid fields", () => {
  assert.equal(wordFor(1, true, 0, 0), "008GG0000T");
  assert.equal(wordFor(2048, true, 0, 2 ** 29 - 1), "ZZSZZZZZZA");
  assert.equal(wordFor(49, false, 3, 0), "0R6GG0000N"); // Reserved base.
  assert.equal(wordFor(49, false, 0, choices.length), "0R0GG00106"); // Past the last set.
});

test("revision 49: nearest base, ties, additions, removals and single-symbol errors", () => {
  for (const [selection, custom, expected] of [
    ["ABDE", false, "0R2GG0000F"], ["AE", false, "0R4GG0000R"],
    ["A", false, "0R0GG00010"], ["ACDE", true, "0RAGG0008E"],
  ] as const) {
    const { base, rank } = canonical(selection);
    const word = wordFor(49, custom, base, rank);
    assert.equal(word, expected);
    assert.equal(remainder(word), 0);
    for (let i = 0; i < word.length; i++) {
      for (const c of alphabet) {
        if (c !== word[i]) assert.notEqual(remainder(word.slice(0, i) + c + word.slice(i + 1)), 0);
      }
    }
  }
});

test("all 45 pairs of positions detect swaps of unequal symbols", () => {
  // Other positions cancel when comparing the two remainders.
  for (let i = 0; i < 10; i++) {
    for (let j = i + 1; j < 10; j++) {
      const pair = (a: string, b: string) => "0".repeat(i) + a + "0".repeat(j - i - 1) + b + "0".repeat(9 - j);
      for (const a of alphabet) {
        for (const b of alphabet) {
          if (a !== b) assert.notEqual(remainder(pair(a, b)), remainder(pair(b, a)));
        }
      }
    }
  }
});

test("no single deletion or hyphen substitution falls back to v1", async t => {
  const { decodeBuildCode } = await import(new URL("../site/web/build_id.js", import.meta.url).href);
  assert.equal(decodeBuildCode("0CA000000").version, 1); // Unmarked counterexample.
  function accepted(input: string) {
    let decoded;
    try { decoded = decodeBuildCode(input); } catch { return false; }
    assert.notEqual(decoded.version, 1, input);
    return true;
  }
  let experimental = 0;
  for (const a of alphabet.slice(16)) {
    for (const b of alphabet.slice(16)) {
      const word = checked("0CA" + a + b + "0000");
      for (let i = 0; i < word.length; i++) {
        const short = word.slice(0, i) + word.slice(i + 1);
        assert.ok(alphabet.slice(16).includes(short[3]));
        if (accepted(short)) experimental++;
      }
      const hyphenated = word.slice(0, 3) + "-" + word.slice(4);
      accepted(hyphenated);
    }
  }
  t.diagnostic(`Non-v1 deletions accepted by the current reader: ${experimental} of 2560`);
});
