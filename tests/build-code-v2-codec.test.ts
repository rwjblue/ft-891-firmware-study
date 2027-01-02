import assert from "node:assert/strict";
import { test } from "node:test";
import { BuildCodeV2Error, decodeBuildCodeV2, encodeBuildCodeV2 } from "../site/web/build_code_v2.js";
import { readDistribution } from "../tools/firmware-distribution.ts";

const distribution1 = readDistribution(new URL("../data/firmware-distributions/1.json", import.meta.url));
const distribution16 = readDistribution(new URL("../data/firmware-distributions/16.json", import.meta.url));
const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function synthetic(revision: number, choices: string[], presets: Record<string, string[]> = {}) {
  return {
    revision,
    firmware: {
      ...distribution1.firmware,
      choices,
      presets: { stock: [], ...presets },
      catalog: choices.map((id, bitIndex) => ({ id, bitIndex, requires: [], conflicts: [] })),
      patches: Object.fromEntries(choices.map(id => [id, distribution1.firmware.patches.voltmeter])),
      providers: [],
      automaticMain: [],
    },
  };
}

const reference49 = synthetic(49, [..."ABCDE"], {
  recommended: [..."ABDE"], "recommended-modekeys": [..."AE"],
});
const lookup49 = (revision: number) => revision === 49 ? reference49 : undefined;
const lookup1 = (revision: number) => revision === 1 ? distribution1 : undefined;
const conformance = [
  ["ABDE", false, 1, 0, "0R2GG0000F"],
  ["AE", false, 2, 0, "0R4GG0000R"],
  ["A", false, 0, 1, "0R0GG00010"], // Stock wins the tie with Alternative.
  ["ACDE", true, 1, 8, "0RAGG0008E"], // Recommended wins the tie with Alternative.
] as const;

// Independent check for arbitrary wire digits, including fields the encoder would never emit.
function checked(data: string) {
  let remainder = 0;
  for (const symbol of data + "0") {
    remainder = (remainder * 2) ^ (remainder >= 16 ? 0b100101 : 0) ^ alphabet.indexOf(symbol);
  }
  return data + alphabet[remainder];
}

function error(code: BuildCodeV2Error["code"], message?: RegExp) {
  return (thrown: unknown) => thrown instanceof BuildCodeV2Error && thrown.code === code &&
    (message?.test(thrown.message) ?? true);
}

function numberedChoices(count: number) {
  return Array.from({ length: count }, (_, i) => `choice-${i}`);
}

test("build-code v2 codec matches the #571 vectors, including toggles, ties and aliases", () => {
  for (const [selection, custom, base, rank, word] of conformance) {
    assert.equal(encodeBuildCodeV2(reference49, [...selection].reverse(), custom), word);
    const decoded = decodeBuildCodeV2(word, lookup49);
    assert.equal(decoded.word, word);
    assert.equal(decoded.revision, 49);
    assert.equal(decoded.base, base);
    assert.equal(decoded.rank, rank);
    assert.equal(decoded.custom, custom);
    assert.deepEqual(decoded.choiceIds, [...selection]);
  }
  for (const alias of ["oR0gg000lO+beEF", "OrOggOOOi0+beef"]) {
    const decoded = decodeBuildCodeV2(alias, lookup49);
    assert.equal(decoded.word, "0R0GG00010");
    assert.equal(decoded.suffix, "BEEF");
  }
});

test("build-code v2 uses size then colex order for all 32 five-choice ranks", () => {
  const ids = [..."ABCDE"];
  const stockOnly = synthetic(49, ids);
  // Ascending binary masks are colex order within each cardinality.
  const ordered = Array.from({ length: 32 }, (_, mask) => ids.filter((_, i) => (mask & (1 << i)) !== 0))
    .sort((a, b) => a.length - b.length);
  for (const [rank, selection] of ordered.entries()) {
    const word = checked("0R0GG000" + alphabet[rank]);
    assert.equal(encodeBuildCodeV2(stockOnly, selection), word);
    const decoded = decodeBuildCodeV2(word, () => stockOnly);
    assert.equal(decoded.rank, rank);
    assert.deepEqual(decoded.choiceIds, selection);
  }
});

test("build-code v2 rejects corrupt framing, both missing markers, substitutions and swaps before history lookup", () => {
  const neverLookup = () => assert.fail("history lookup before validating the word");
  for (const invalid of [
    "0CA000000", "0CA-000000", "0R0-G00010", "0R0GG0001U", "0R0GG0001K", " 0R0GG00010", "0R0GG00010\n",
    "0R0GG00010+", "0R0GG00010++BEEF", "0R0GG00010+ABC", "0R0GG00010+ABCDE", "0R0GG00010+G000",
    "0R0GG00010+BEEF+1234", "0R0GG00010+BEEF\n",
  ]) {
    assert.throws(() => decodeBuildCodeV2(invalid, neverLookup), error("invalid-word"), invalid);
  }
  for (const data of ["0R2000000", "0R20G0000", "0R2G00000"]) {
    assert.throws(() => decodeBuildCodeV2(checked(data), neverLookup), error("invalid-word", /marker/));
  }
  assert.throws(() => decodeBuildCodeV2("0R6GG0000N", neverLookup), error("unsupported-format", /reserved/i));
  for (const [, , , , word] of conformance) {
    for (let i = 0; i < word.length; i++) {
      for (const symbol of alphabet) {
        if (symbol === word[i]) continue;
        const changed = word.slice(0, i) + symbol + word.slice(i + 1);
        assert.throws(() => decodeBuildCodeV2(changed, neverLookup), error("invalid-word"), changed);
      }
    }
  }
  const dense = checked("7K9MX2F4B");
  const distribution = synthetic(487, numberedChoices(29));
  assert.equal(decodeBuildCodeV2(dense, rev => rev === 487 ? distribution : undefined).word, dense);
  assert.equal(new Set(dense).size, 10);
  for (let i = 0; i < dense.length; i++) {
    for (let j = i + 1; j < dense.length; j++) {
      const swapped = dense.slice(0, i) + dense[j] + dense.slice(i + 1, j) + dense[i] + dense.slice(j + 1);
      assert.throws(() => decodeBuildCodeV2(swapped, neverLookup), error("invalid-word"), swapped);
    }
  }
});

test("build-code v2 rejects checked words with impossible, unavailable, illegal or noncanonical payloads", () => {
  assert.throws(() => decodeBuildCodeV2("0R0GG00106", lookup49), error("invalid-word", /rank/i));
  assert.throws(() => decodeBuildCodeV2("0R4GG0000R", () => synthetic(49, [..."ABCDE"])),
    error("invalid-word", /unavailable/i));
  // From Alternative, removing E yields A (rank 5). The canonical base is Stock.
  assert.throws(() => decodeBuildCodeV2(checked("0R4GG0005"), lookup49), error("invalid-word", /noncanonical/i));
  // Distribution 1 Stock's rank 71 asks for both IF Shift Preserve and Band Filters.
  assert.throws(() => decodeBuildCodeV2(checked("000GG0027"), lookup1), error("invalid-word", /conflicts/i));
  assert.throws(() => encodeBuildCodeV2(distribution1, ["modekeys", "softkey-pages"]), /conflicts/i);
  for (const id of ["key-bus", "swr-plot", "display-bus", "panel-relay", "not-a-mod"]) {
    assert.throws(() => encodeBuildCodeV2(distribution1, [id]), /not an independent choice/i, id);
  }
});

test("build-code v2 checks revision/rank boundaries and uses the last partial size class", () => {
  for (const revision of [0, 2049, 1.5, NaN]) {
    assert.throws(() => encodeBuildCodeV2({ ...reference49, revision }, []), /revision in 1\.\.2048/);
  }
  assert.equal(encodeBuildCodeV2(distribution1, [], true), "008GG0000T");
  assert.deepEqual(decodeBuildCodeV2("008GG0000T", lookup1).patchIds, []); // Custom presence supplies no patch IDs.
  const all29 = synthetic(2048, numberedChoices(29));
  const word = "ZZSZZZZZZA";
  assert.equal(encodeBuildCodeV2(all29, all29.firmware.choices, true), word);
  const highest = decodeBuildCodeV2(word, rev => rev === 2048 ? all29 : undefined);
  assert.equal(highest.revision, 2048);
  assert.equal(highest.rank, 2 ** 29 - 1);
  assert.deepEqual(highest.choiceIds, all29.firmware.choices);

  const choices = numberedChoices(30);
  const partial30 = synthetic(2048, choices);
  // Half of the 15-subsets contain position 29. The last encodable one does not;
  // its successor is the first to contain position 29 and has rank exactly 2^29.
  const last = choices.slice(14, 29);
  const firstUnencodable = [...choices.slice(0, 14), choices[29]];
  assert.equal(encodeBuildCodeV2(partial30, last, true), word);
  assert.deepEqual(decodeBuildCodeV2(word, () => partial30).choiceIds, last);
  assert.throws(() => encodeBuildCodeV2(partial30, firstUnencodable), error("selection-overflow", /cannot fit/));
  // Both bases are 15 changes away, but only Recommended has an encodable rank.
  const withPreset = synthetic(2048, choices, { recommended: [choices[14], choices[29]] });
  const fromPreset = decodeBuildCodeV2(encodeBuildCodeV2(withPreset, firstUnencodable), () => withPreset);
  assert.equal(fromPreset.base, 1);
  assert.deepEqual(fromPreset.choiceIds, firstUnencodable);
});

test("build-code v2 selection overflow reports closest base, partial boundary class, and guaranteed limit", () => {
  // Partial boundary class on 30 choices: guaranteed limit is 14; class 15 is partially covered.
  const choices30 = numberedChoices(30);
  const partial30 = synthetic(2048, choices30);
  const firstUnencodable = [...choices30.slice(0, 14), choices30[29]];
  assert.throws(
    () => encodeBuildCodeV2(partial30, firstUnencodable),
    (thrown: unknown) => {
      assert.ok(thrown instanceof BuildCodeV2Error);
      assert.equal(thrown.code, "selection-overflow");
      assert.deepEqual(thrown.details, {
        closestBase: 0,
        closestPreset: "stock",
        distance: 15,
        added: 15,
        removed: 0,
        maxGuaranteedDistance: 14,
        overBy: 1,
        choiceCount: 30,
        inPartialBoundaryClass: true,
        bases: [{ base: 0, preset: "stock", distance: 15, added: 15, removed: 0 }],
      });
      return true;
    }
  );
  // Distance 16 is strictly beyond the partial boundary class.
  assert.throws(
    () => encodeBuildCodeV2(partial30, choices30.slice(0, 16)),
    (thrown: unknown) => {
      assert.ok(thrown instanceof BuildCodeV2Error);
      assert.equal(thrown.code, "selection-overflow");
      assert.equal(thrown.details?.distance, 16);
      assert.equal(thrown.details?.maxGuaranteedDistance, 14);
      assert.equal(thrown.details?.overBy, 2);
      assert.equal(thrown.details?.inPartialBoundaryClass, false);
      return true;
    }
  );

  // Closest preset reporting across stock, recommended, and recommended-modekeys on 37 choices (limit 10).
  const choices37 = numberedChoices(37);
  const rec = choices37.slice(0, 19);
  const recModekeys = [...choices37.slice(0, 10), ...choices37.slice(19, 22)];
  const dist37 = synthetic(16, choices37, { recommended: rec, "recommended-modekeys": recModekeys });
  // Uncheck the first 7 Recommended choices (shared with recommended-modekeys) and add the last 4 opt-in choices:
  // distance 11 from recommended (7 removed, 4 added), 16 from stock, 23 from recommended-modekeys.
  const nearRec = [...rec.slice(7), ...choices37.slice(33, 37)];
  assert.throws(
    () => encodeBuildCodeV2(dist37, nearRec),
    (thrown: unknown) => {
      assert.ok(thrown instanceof BuildCodeV2Error);
      assert.equal(thrown.code, "selection-overflow");
      assert.deepEqual(thrown.details, {
        closestBase: 1,
        closestPreset: "recommended",
        distance: 11,
        added: 4,
        removed: 7,
        maxGuaranteedDistance: 10,
        overBy: 1,
        choiceCount: 37,
        inPartialBoundaryClass: true,
        bases: [
          { base: 0, preset: "stock", distance: 16, added: 16, removed: 0 },
          { base: 1, preset: "recommended", distance: 11, added: 4, removed: 7 },
          { base: 2, preset: "recommended-modekeys", distance: 23, added: 13, removed: 10 },
        ],
      });
      return true;
    }
  );
  // Closest to recommended-modekeys: keep 7 of its choices, remove 6, add 6 opt-in (distance 12).
  const nearModekeys = [...recModekeys.slice(0, 7), ...choices37.slice(31, 37)];
  assert.throws(
    () => encodeBuildCodeV2(dist37, nearModekeys),
    (thrown: unknown) => {
      assert.ok(thrown instanceof BuildCodeV2Error);
      assert.equal(thrown.code, "selection-overflow");
      assert.equal(thrown.details?.closestBase, 2);
      assert.equal(thrown.details?.closestPreset, "recommended-modekeys");
      assert.equal(thrown.details?.distance, 12);
      assert.equal(thrown.details?.added, 6);
      assert.equal(thrown.details?.removed, 6);
      assert.equal(thrown.details?.maxGuaranteedDistance, 10);
      assert.equal(thrown.details?.overBy, 2);
      assert.equal(thrown.details?.inPartialBoundaryClass, false);
      return true;
    }
  );
  // Tie-breaking matches canonicalRank (base 0 stock wins over base 1 recommended).
  const evenRec = choices37.slice(0, 18);
  const tiedDist = synthetic(16, choices37, { recommended: evenRec });
  const tiedSelection = [...evenRec.slice(0, 9), ...choices37.slice(34, 37)];
  assert.throws(
    () => encodeBuildCodeV2(tiedDist, tiedSelection),
    (thrown: unknown) => {
      assert.ok(thrown instanceof BuildCodeV2Error);
      assert.equal(thrown.code, "selection-overflow");
      assert.equal(thrown.details?.closestBase, 0);
      assert.equal(thrown.details?.closestPreset, "stock");
      assert.equal(thrown.details?.distance, 12);
      assert.deepEqual(thrown.details?.bases, [
        { base: 0, preset: "stock", distance: 12, added: 12, removed: 0 },
        { base: 1, preset: "recommended", distance: 12, added: 3, removed: 9 },
      ]);
      return true;
    }
  );

  // Guaranteed radius boundaries (including 37/38 and 61/62 transitions).
  for (const [count, radius] of [[37, 10], [38, 9], [61, 7], [62, 6]] as const) {
    const c = numberedChoices(count);
    const d = synthetic(1, c);
    assert.throws(
      () => encodeBuildCodeV2(d, c.slice(count - radius - 1)),
      (thrown: unknown) => {
        assert.ok(thrown instanceof BuildCodeV2Error);
        assert.equal(thrown.code, "selection-overflow");
        assert.equal(thrown.details?.maxGuaranteedDistance, radius);
        assert.equal(thrown.details?.distance, radius + 1);
        assert.equal(thrown.details?.overBy, 1);
        assert.equal(thrown.details?.inPartialBoundaryClass, true);
        return true;
      }
    );
  }

  // Real Distribution 16 scenario (#765): 7 Recommended unchecked + 4 opt-in added = 11 differences.
  const d16Rec = distribution16.firmware.presets.recommended;
  const d16Removed = d16Rec.slice(0, 7);
  const d16Added = ["swr-sweep", "eco-dim", "s-meter-hold", "swr-hold"];
  const d16Selection = [...d16Rec.filter(id => !d16Removed.includes(id)), ...d16Added];
  assert.throws(
    () => encodeBuildCodeV2(distribution16, d16Selection),
    (thrown: unknown) => {
      assert.ok(thrown instanceof BuildCodeV2Error);
      assert.equal(thrown.code, "selection-overflow");
      assert.equal(thrown.details?.closestPreset, "recommended");
      assert.equal(thrown.details?.distance, 11);
      assert.equal(thrown.details?.removed, 7);
      assert.equal(thrown.details?.added, 4);
      assert.equal(thrown.details?.maxGuaranteedDistance, 10);
      assert.equal(thrown.details?.overBy, 1);
      assert.equal(thrown.details?.choiceCount, 37);
      assert.equal(thrown.details?.inPartialBoundaryClass, true);
      return true;
    }
  );
});

test("build-code v2 guaranteed radii include the 61/62-choice boundary", () => {
  for (const [count, radius] of [
    [20, 20], [29, 29], [30, 14], [35, 10], [40, 9], [50, 7], [61, 7],
    [62, 6], [64, 6], [100, 5], [128, 5], [256, 4], [512, 3], [1000, 3],
  ]) {
    const choices = numberedChoices(count);
    const distribution = synthetic(1, choices);
    // The last colex set in each size class bounds the whole class.
    const lastGuaranteed = choices.slice(count - radius);
    const word = encodeBuildCodeV2(distribution, lastGuaranteed);
    assert.deepEqual(decodeBuildCodeV2(word, () => distribution).choiceIds, lastGuaranteed);
    if (radius < count) {
      assert.throws(() => encodeBuildCodeV2(distribution, choices.slice(count - radius - 1)), /cannot fit/,
        `${count} choices should not guarantee ${radius + 1} changes`);
    }
  }
});

test("build-code v2 uses the word's historical choices, presets and dependencies or reports missing history", () => {
  const { firmware } = distribution1;
  const today = {
    revision: 2,
    firmware: {
      ...firmware,
      choices: firmware.choices.filter(id => id !== "swr-sweep").reverse(),
      presets: { recommended: ["menu-favorites", "swr-hold"] },
      catalog: firmware.catalog.filter(mod => mod.id !== "swr-sweep").map(mod =>
        mod.id === "menu-favorites" ? { ...mod, requires: [] } : mod),
      patches: { ...firmware.patches, "menu-favorites": { ...firmware.patches["menu-favorites"], requires: [] } },
    },
  };
  const history = new Map<number, { revision: number; firmware: typeof firmware }>([[1, distribution1], [2, today]]);
  const selection = ["menu-favorites", "swr-hold"];
  const oldWord = encodeBuildCodeV2(distribution1, selection);
  const old = decodeBuildCodeV2(oldWord, revision => history.get(revision));
  const current = decodeBuildCodeV2(encodeBuildCodeV2(today, selection), revision => history.get(revision));
  assert.equal(old.revision, 1);
  assert.equal(old.base, 0);
  assert.deepEqual(old.choiceIds, selection);
  assert.ok(old.patchIds.includes("key-bus"));
  assert.equal(current.revision, 2);
  assert.equal(current.base, 1);
  assert.deepEqual(current.choiceIds, [...selection].reverse());
  assert.ok(!current.patchIds.includes("key-bus"));
  assert.throws(() => decodeBuildCodeV2(oldWord, rev => rev === 2 ? today : undefined),
    error("missing-history", /distribution 1/i));
  assert.throws(() => decodeBuildCodeV2(oldWord, () => today), /wrong distribution/);
});

test("build-code v2 distribution 1 realistic recipes retain providers, targets and superseded choices", () => {
  const { firmware } = distribution1;
  for (const [ids, data] of [
    [firmware.presets.recommended, "002GG0000"], [firmware.presets["recommended-modekeys"], "004GG0000"],
    [[...firmware.presets["recommended-modekeys"].filter(id => id !== "band-filters"), "ifshift_preserve"], "004GG0027"],
  ] as const) {
    const word = checked(data);
    assert.equal(encodeBuildCodeV2(distribution1, ids), word);
    assert.deepEqual(decodeBuildCodeV2(word, lookup1).choiceIds, firmware.choices.filter(id => ids.includes(id)));
  }
  const sweep = encodeBuildCodeV2(distribution1, ["swr-sweep"], true);
  assert.equal(sweep, checked("008GG000M"));
  const decodedSweep = decodeBuildCodeV2(sweep, lookup1);
  assert.deepEqual(decodedSweep.catalogIds, ["key-bus", "swr-sweep"]);
  assert.deepEqual(decodedSweep.patchIds, ["lifecycle-bus", "function-pages", "scratch-bus", "swr-meter", "swr-replay",
    "tx-bus", "key-bus", "swr-sweep", "build-version", "panel-relay"]);
  assert.deepEqual(decodedSweep.targets, ["main", "panel"]);
  const badgeScope = encodeBuildCodeV2(distribution1, ["s-meter-hold", "scope"]);
  assert.equal(badgeScope, checked("000GG005M"));
  const decodedScope = decodeBuildCodeV2(badgeScope, lookup1);
  assert.deepEqual(decodedScope.patchIds, ["display-bus", "badge-bus", "scope", "s-meter-hold", "build-version", "panel-relay"]);
  assert.deepEqual(decodedScope.targets, ["main", "dsp"]);
});

test("build-code v2 round-trips all 589,824 legal distribution 1 sets with and without custom uploads", () => {
  const { choices } = distribution1.firmware;
  assert.equal(choices.length, 20);
  const pairMask = (a: string, b: string) => (1 << choices.indexOf(a)) | (1 << choices.indexOf(b));
  const conflicts = [pairMask("modekeys", "softkey-pages"), pairMask("ifshift_preserve", "band-filters")];
  let legal = 0;
  for (let mask = 0; mask < 2 ** choices.length; mask++) {
    if (conflicts.some(pair => (mask & pair) === pair)) continue;
    const selection = choices.filter((_, i) => (mask & (1 << i)) !== 0);
    for (const custom of [false, true]) {
      const word = encodeBuildCodeV2(distribution1, selection, custom);
      const decoded = decodeBuildCodeV2(word, lookup1);
      assert.equal(decoded.custom, custom, word);
      assert.deepEqual(decoded.choiceIds, selection, word);
    }
    legal++;
  }
  assert.equal(legal, 589_824);
});

test("build-code v2 skips retired base 2 when absent from newer distributions while still decoding historical base 2", () => {
  const { firmware } = distribution1;
  const dist31Like = {
    revision: 31,
    firmware: {
      ...firmware,
      presets: {
        stock: [],
        recommended: firmware.presets.recommended,
      },
    },
  };
  const lookup = (rev: number) => (rev === 1 ? distribution1 : rev === 31 ? dist31Like : undefined);

  // Historical Dist 1 base 2 (recommended-modekeys) still decodes cleanly
  const historicalWord = checked("004GG0000");
  const historical = decodeBuildCodeV2(historicalWord, lookup);
  assert.equal(historical.revision, 1);
  assert.equal(historical.base, 2);
  assert.deepEqual(historical.choiceIds, firmware.choices.filter(id => firmware.presets["recommended-modekeys"].includes(id)));

  // Dist 31+ without recommended-modekeys encodes cleanly against stock/recommended (never base 2)
  const modekeysSelection = firmware.presets["recommended-modekeys"];
  const dist31Word = encodeBuildCodeV2(dist31Like, modekeysSelection);
  const decodedDist31 = decodeBuildCodeV2(dist31Word, lookup);
  assert.equal(decodedDist31.revision, 31);
  assert.notEqual(decodedDist31.base, 2);
  assert.deepEqual(decodedDist31.choiceIds, firmware.choices.filter(id => modekeysSelection.includes(id)));

  // Fabricated Dist 31 word claiming base 2 is rejected as unavailable
  const badBase2For31 = checked("0F4GG0000"); // rev=31 ((31-1)=30=0x1E -> 0F...), custom=0, base=2, rank=0
  assert.throws(() => decodeBuildCodeV2(badBase2For31, lookup), error("invalid-word", /unavailable v2 base/i));
});
