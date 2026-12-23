const STOCK = {
  entry: 0x11816f00, stack: 0x11835d24, alignedStack: 0x11835d20, dataPage: 0x11835d28,
  target: 0x118164e0, linkField: 6, a4High: 0x1181,
  // Admissible prepared-entry fixture declaration, not reset state or observed redirect results.
  seeds: { a4: 0x648abdab, b3: 0x34000080, b4: 0x45000240, b14: 0x82990840, b15: 0xb456b014,
    ilc: 5, rilc: 7, pce1: 0x56000140, modelPc: 0x78234540 },
};
const SYNTHETIC = {
  entry: 0x8400, stack: 0x002135fc, alignedStack: 0x002135f8, dataPage: 0x00214570,
  target: 0x00016a70, linkField: 0x6f, a4High: 0x51ab,
  seeds: { a4: 0x3a5c2468, b3: 0x31415926, b4: 0x27182819, b14: 0x53a1b2c3, b15: 0x62d4e5f6,
    ilc: 3, rilc: 2, pce1: 0x8380, modelPc: 0x8300 },
};
const IMAGE_SHA256 = "158d8fa0f207fd201089e72b8bdfca383b5acc7690d8af38e1007b2b23ec68ba";
const COVER_SHA256 = "386b10155693cff1629f52ffa1ee57ea5b49b959f43fb6c35d75ce4fe36e038a";
const NO_DIGEST = "00".repeat(32);
const NO_WRITER = 0xffffffff;
const A4 = 4, B3 = 35, B4 = 36, B14 = 46, B15 = 47;
const FADCR = 64, FMCR = 65, FAUCR = 66, AMR = 67, ILC = 68, RILC = 69, PCE1 = 70;

const COMMIT = 1, MVC_SOURCE = 2, CAPTURE = 3, LINK_BASE = 4, LINK_IMMEDIATE = 5, LINK_ADD = 6;
const CONSUME = 7, PC_WRITE = 8, REDIRECT = 9, FRAME_BRANCH = 10, PC_READ = 11;
const FADCR_DEF = 1, FMCR_DEF = 2, CAPTURE_DEF = 3, BASE_DEF = 4, DISPLACEMENT_DEF = 5, LINK_DEF = 6;
const commit = (image: number, reg: number, value: number, input = 0) => [COMMIT, reg, 4, value, input, image];

export function checkStartupFirstRedirect(report: Buffer) {
  const expectedBytes = 1104;
  if (report.length !== expectedBytes) {
    throw new Error(`startup-first-redirect report length mismatch: expected ${expectedBytes}, got ${report.length}`);
  }
  let offset = 0;
  function word(): number {
    const value = report.readUInt32LE(offset);
    offset += 4;
    return value;
  }
  function expect(label: string, ...expected: number[]): void {
    for (const [i, value] of expected.entries()) {
      if (word() !== value) throw new Error(`startup-first-redirect ${label} word ${i} mismatch`);
    }
  }
  function expectDigest(label: string, hex: string): void {
    if (report.toString("hex", offset, offset + 32) !== hex) {
      throw new Error(`startup-first-redirect ${label} fingerprint mismatch`);
    }
    offset += 32;
  }

  expect("version", 2);
  const profile = word();
  if (profile !== 0 && profile !== 1) throw new Error("startup-first-redirect unknown profile");
  const synthetic = profile === 1;
  // These are compared measurements, not a substitute for authenticating the live Program before lifting.
  expect("identity lengths", synthetic ? 0 : 262144, synthetic ? 0 : 68);
  expectDigest("decoded image", synthetic ? NO_DIGEST : IMAGE_SHA256);
  expectDigest("live cover", synthetic ? NO_DIGEST : COVER_SHA256);

  const { entry, stack, alignedStack, dataPage, target, linkField, a4High, seeds } = synthetic ? SYNTHETIC : STOCK;
  const branch = entry + 0x28, linkSlot = entry + 0x30;
  const linkBase = (linkSlot & ~31) >>> 0;
  const linkOffset = ((linkField << 25) >> 25) * 4;
  const link = (linkBase + linkOffset) >>> 0;
  const a4Low = synthetic ? seeds.a4 & 0xffff : 0x7400;
  const state = new Map([
    [A4, seeds.a4], [B3, seeds.b3], [B4, seeds.b4], [B14, seeds.b14], [B15, seeds.b15],
    [FADCR, 0], [FMCR, 0], [FAUCR, 0], [AMR, 0], [ILC, seeds.ilc], [RILC, seeds.rilc], [PCE1, seeds.pce1],
  ]);
  expect("entry state", ...state.values(), seeds.modelPc);

  const issueEvents: ((image: number) => number[][])[] = [
    image => [commit(image, B15, stack & 0xffff)],
    image => [commit(image, B15, stack)],
    image => [commit(image, B15, alignedStack)],
    image => [commit(image, B14, dataPage & 0xffff)],
    image => [commit(image, B14, dataPage)],
    image => [commit(image, B4, 0)],
    image => [[MVC_SOURCE, B4, 4, 0, image, FADCR_DEF, 18, 0], commit(image, FADCR, 0, FADCR_DEF)],
    image => [[MVC_SOURCE, B4, 4, 0, image, FMCR_DEF, 20, 0], commit(image, FMCR, 0, FMCR_DEF)],
    image => [commit(image, B4, target & 0xffff)],
    image => [commit(image, B4, target)],
    image => [[CAPTURE, B4, 4, target, image, CAPTURE_DEF]],
    image => [synthetic ? commit(image, B4, 0xa5b6c7d8) : commit(image, A4, a4Low)],
    // The add's two reaching paths are reported by operand role, not by p-code evaluation order.
    image => [
      [LINK_BASE, linkSlot, 4, linkBase, BASE_DEF],
      [LINK_IMMEDIATE, linkField, 2, 4, linkOffset >>> 0, DISPLACEMENT_DEF, 2],
      [LINK_ADD, BASE_DEF, DISPLACEMENT_DEF, 4, link, LINK_DEF],
      commit(image, B3, link, LINK_DEF),
    ],
    image => [
      commit(image, A4, (a4High << 16) | a4Low),
      [CONSUME, branch, CAPTURE_DEF, 4, target],
      [PC_WRITE, 4, target],
      [REDIRECT, 1, target],
      [FRAME_BRANCH, branch],
      [PC_READ, 4, target],
    ],
  ];
  const advanceCount = issueEvents.length + 2;
  expect("advance count", advanceCount);
  let issued = 0, previousWriter = NO_WRITER;
  for (let index = 0; index < advanceCount; index++) {
    const advance = `advance ${index + 1}`;
    const idleDebt = index === 13 ? 2 : index === 14 ? 1 : 0;
    const branchAge = Math.max(0, index - 10);
    // Compiler metadata joined to this stepped marker, not live executor pending state.
    // The producer must authenticate the actual issued instruction's address/width and enforce compiler closure.
    expect(`${advance} scheduler`, entry + 4 * issued, idleDebt, branchAge, previousWriter);
    expect(`${advance} scheduler issue`, idleDebt ? 0 : 1);
    // Image IDs count issues (not advances) in the independent schedule; the two idles consume no IDs.
    const events = idleDebt ? [] : issueEvents[issued](issued + 1);
    expect(`${advance} event count`, events.length);
    if (!idleDebt) issued++;
    previousWriter = NO_WRITER;
    for (const [i, event] of events.entries()) {
      expect(`${advance} event ${i + 1}`, ...event);
      const [kind, reg, , value] = event;
      if (kind === COMMIT) {
        state.set(reg, value);
        if (reg < 64) previousWriter = reg;
      }
    }
  }
  expect("final state", ...state.values());
  if (offset !== report.length) throw new Error("trailing startup-first-redirect data");
  return { syntheticEntries: synthetic ? 1 : 0, stockEntries: synthetic ? 0 : 1 };
}
