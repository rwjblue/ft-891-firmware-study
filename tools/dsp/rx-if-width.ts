// DSP 02-05: final effects of one direct selector on synthetic L2 RAM.
// The SSB builder and FM stage loader return immediately without side effects.
const L2 = 0x11800000, STATE = 0x1182db8c, STAGES = 0x1182e370;
const COMMAND = { usb: 0x11832072, lsb: 0x11832070, fm: 0x1183207c, am: 0x1183207a };
const f = Math.fround;

export type RxIfSelector = keyof typeof COMMAND;
type HelperEntry = { target: number; link: number; a4: number; b4: number; a6?: number };

export function selectRxIfWidth(ram: Buffer, selector: RxIfSelector, base = STATE): HelperEntry | null {
  const half = (address: number) => ram.readUInt16LE(address - L2);
  const word = (address: number) => ram.readUInt32LE(address - L2);
  const setHalf = (address: number, x: number) => ram.writeUInt16LE(x, address - L2);
  const setWord = (address: number, x: number) => ram.writeUInt32LE(x, address - L2);
  if (base !== STATE && base !== STATE + 4096) throw new Error("unexpected RX IF state address");
  const slot = half(base);
  if (slot >= 10) throw new Error("outside the ten RX IF width slots");
  const raw = half(COMMAND[selector]);
  const index = Math.min(raw, selector === "fm" ? 1 : selector === "am" ? 3 : 20);
  let call: HelperEntry | null = null;
  if (selector === "usb" || selector === "lsb") {
    const usb = selector === "usb";
    const center = ram.readFloatLE((usb ? 0x1182d038 : 0x1182cfe0) + 4 * index - L2);
    ram.writeFloatLE(center, base + 24 - L2);
    ram.writeFloatLE(f(center * f(1 / 96000)) * f(2 * Math.PI), base + 28 - L2);
    setWord(0x11835df8, usb ? 0x1182d270 : 0x1182d218);
    call = { target: 0x118024d0, link: usb ? 0x11802710 : 0x11802790, a4: base, b4: index };
  } else {
    const fm = selector === "fm";
    const count = half((fm ? 0x1182db68 : 0x1182da08) + 2 * index);
    const b = word((fm ? 0x1182db70 : 0x1182da10) + 4 * index);
    const a = word((fm ? 0x1182db80 : 0x1182da20) + 4 * index);
    if (count !== (fm ? 7 : index === 0 ? 24 : 15)) throw new Error("unexpected RX IF stage count");
    for (const bank of [base + 36, base + 1024]) {
      setHalf(bank, count);
      setWord(bank + 4, b);
      setWord(bank + 12, a);
      if (!fm && word(bank + 8) !== b) {
        setWord(bank + 8, b);
        for (const offset of [0, 4, 8]) setWord(bank + 16 + offset, word(b + offset));
        for (let i = 1; i < count; i++) {
          const dst = bank + 16 + 12 * i;
          setWord(dst, 0x3f800000);
          setWord(dst + 4, word(b + 4 * (i + 2)));
          setWord(dst + 8, 0x3f800000);
        }
      }
    }
    if (fm) call = { target: 0x11802320, link: 0x1180281a, a4: base, b4: base + 1024, a6: 0x1182db70 };
    for (const offset of [32, 1020, 2012]) setWord(base + offset, 0);
    for (const address of [base + 628, base + 1616, STAGES]) ram.fill(0, address - L2, address + 384 - L2);
  }
  setHalf(base + 2 + 2 * slot, index);
  setHalf(0x11835e04, index);
  setHalf(0x11835e06, 1);
  return call;
}
