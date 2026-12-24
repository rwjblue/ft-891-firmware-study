/**
 * Declarative multi-tick scripted test runner for the virtual FT-891 simulator.
 *
 * Executes `.sim.toml` operator-flow scripts (boot, key taps/holds/chords,
 * VFO/MULTI encoder turns, PTT, virtual meters, CAT commands, power-cycles,
 * FRAM/LCD snapshots, and RAM/FRAM/DSP/LED/LCD region assertions) against
 * user-supplied stock or patched MAIN + PANEL firmware images.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  FRAM_SIZE,
  LCD_HEIGHT,
  LCD_WIDTH,
  RadioSim,
  lcdPixel,
  lcdRegionPopcount,
  loadRadioImages,
  type DspSummary,
  type RadioSimOptions,
} from "./radiosim.ts";
import { parseToml } from "./toml.ts";

export class ScriptAssertionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScriptAssertionError";
  }
}

export interface StepRecord {
  readonly index: number;
  readonly action: string;
  readonly label: string;
  readonly simMs: number;
  readonly detail: string;
}

export interface ScriptResult {
  readonly name: string;
  readonly passed: boolean;
  readonly simMs: number;
  readonly stepsRun: number;
  readonly records: readonly StepRecord[];
  readonly error: string | null;
  readonly dspRt: Record<string, unknown> | null;
  toDict(): Record<string, unknown>;
}

export type ScriptDoc = Record<string, unknown>;
export type BootCache = Map<string, { snapshot: Uint8Array; elapsed: number }>;

function makeScriptResult(fields: Omit<ScriptResult, "toDict">): ScriptResult {
  return {
    ...fields,
    toDict(): Record<string, unknown> {
      const out: Record<string, unknown> = {
        name: fields.name,
        passed: fields.passed,
        sim_ms: fields.simMs,
        steps_run: fields.stepsRun,
        error: fields.error,
        records: fields.records.map((r) => ({
          index: r.index,
          action: r.action,
          label: r.label,
          sim_ms: r.simMs,
          detail: r.detail,
        })),
      };
      if (fields.dspRt !== null) {
        out.dsp_rt = fields.dspRt;
      }
      return out;
    },
  };
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function requireInt(step: Record<string, unknown>, key: string, where: string): number {
  const val = step[key];
  if (typeof val !== "number" || !Number.isInteger(val)) {
    throw new Error(`${where}: expected integer for ${JSON.stringify(key)}`);
  }
  return val;
}

function optionalInt(
  step: Record<string, unknown>,
  key: string,
  defaultVal: number,
  where: string,
): number {
  if (!(key in step) || step[key] === undefined) return defaultVal;
  return requireInt(step, key, where);
}

function requireStr(step: Record<string, unknown>, key: string, where: string): string {
  const val = step[key];
  if (typeof val !== "string" || val.length === 0) {
    throw new Error(`${where}: expected non-empty string for ${JSON.stringify(key)}`);
  }
  return val;
}

function parseRect(
  raw: unknown,
  where: string,
  allowNone = false,
): [number, number, number, number] | null {
  if ((raw === undefined || raw === null) && allowNone) return null;
  if (
    !Array.isArray(raw) ||
    raw.length !== 4 ||
    !raw.every((x) => typeof x === "number" && Number.isInteger(x))
  ) {
    throw new Error(`${where}: rect must be [x0, y0, x1, y1] ints`);
  }
  const [x0, y0, x1, y1] = raw as [number, number, number, number];
  if (!(0 <= x0 && x0 < x1 && x1 <= LCD_WIDTH && 0 <= y0 && y0 < y1 && y1 <= LCD_HEIGHT)) {
    throw new Error(`${where}: rect ${JSON.stringify(raw)} out of bounds for ${LCD_WIDTH}x${LCD_HEIGHT} LCD`);
  }
  return [x0, y0, x1, y1];
}

function lcdRectDiff(
  a: Uint8Array,
  b: Uint8Array,
  rect: [number, number, number, number] | null = null,
): number {
  if (rect === null) {
    if (a.length !== b.length) {
      throw new Error(`LCD length mismatch: ${a.length} vs ${b.length}`);
    }
    let diffs = 0;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) diffs++;
    }
    return diffs;
  }
  const [x0, y0, x1, y1] = rect;
  let diffs = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      if (lcdPixel(a, x, y) !== lcdPixel(b, x, y)) diffs++;
    }
  }
  return diffs;
}

function fmtHex2(n: number): string {
  return `0x${n.toString(16).padStart(2, "0")}`;
}

function checkBytePredicates(
  val: number,
  step: Record<string, unknown>,
  targetDesc: string,
  where: string,
): string {
  let masked = val;
  if ("mask" in step && step.mask !== undefined) {
    const mask = requireInt(step, "mask", where);
    masked = val & mask;
  }
  const checks: string[] = [];
  if ("equals" in step && step.equals !== undefined) {
    const exp = requireInt(step, "equals", where);
    if (masked !== exp) {
      throw new ScriptAssertionError(
        `${where}: ${targetDesc} = ${fmtHex2(masked)} (${masked}), expected ${fmtHex2(exp)} (${exp})`,
      );
    }
    checks.push(`==${fmtHex2(exp)}`);
  }
  if ("not_equals" in step && step.not_equals !== undefined) {
    const bad = requireInt(step, "not_equals", where);
    if (masked === bad) {
      throw new ScriptAssertionError(
        `${where}: ${targetDesc} = ${fmtHex2(masked)}, expected != ${fmtHex2(bad)}`,
      );
    }
    checks.push(`!=${fmtHex2(bad)}`);
  }
  if ("min" in step && step.min !== undefined) {
    const lo = requireInt(step, "min", where);
    if (masked < lo) {
      throw new ScriptAssertionError(`${where}: ${targetDesc} = ${masked}, expected >= ${lo}`);
    }
    checks.push(`>=${lo}`);
  }
  if ("max" in step && step.max !== undefined) {
    const hi = requireInt(step, "max", where);
    if (masked > hi) {
      throw new ScriptAssertionError(`${where}: ${targetDesc} = ${masked}, expected <= ${hi}`);
    }
    checks.push(`<=${hi}`);
  }
  if (checks.length === 0) {
    throw new Error(`${where}: byte assertion requires at least one of equals/not_equals/min/max`);
  }
  return `${targetDesc}=${fmtHex2(masked)} (${checks.join(", ")})`;
}

function assertDspCommands(
  sim: RadioSim,
  step: Record<string, unknown>,
  snapshots: ReadonlyMap<string, DspSummary>,
  where: string,
): string {
  const name = requireStr(step, "since", where);
  const snap = snapshots.get(name);
  if (!snap) {
    throw new Error(`${where}: unknown DSP snapshot ${JSON.stringify(name)} in this power cycle`);
  }
  const ops = step.ops;
  if (
    !Array.isArray(ops) ||
    ops.length === 0 ||
    !ops.every((op) => typeof op === "number" && Number.isInteger(op) && op >= 0 && op < 0x80)
  ) {
    throw new Error(`${where}: ops must be a nonempty list of 7-bit command IDs`);
  }
  const opSet = new Set(ops as number[]);
  const expected = step.equals;
  if (
    !Array.isArray(expected) ||
    !expected.every(
      (pair) =>
        Array.isArray(pair) &&
        pair.length === 2 &&
        typeof pair[0] === "number" &&
        Number.isInteger(pair[0]) &&
        opSet.has(pair[0]) &&
        typeof pair[1] === "number" &&
        Number.isInteger(pair[1]) &&
        pair[1] >= 0 &&
        pair[1] <= 0xffff,
    )
  ) {
    throw new Error(`${where}: equals must list [selected opcode, uint16 argument] pairs`);
  }

  const current = sim.dspSummary();
  const count = current.cmdCount - snap.cmdCount;
  const log = sim.dspLog();
  if (!(count >= 0 && count <= log.length)) {
    throw new ScriptAssertionError(
      `${where}: incomplete DSP history since ${JSON.stringify(name)} (${count} commands, ${log.length} retained); move the snapshot closer`,
    );
  }
  const window = log.slice(log.length - count);
  const actual = window.filter((cmd) => opSet.has(cmd.op)).map((cmd) => [cmd.op, cmd.arg]);
  const expPairs = expected as Array<[number, number]>;
  const equal =
    actual.length === expPairs.length &&
    actual.every((pair, i) => pair[0] === expPairs[i][0] && pair[1] === expPairs[i][1]);
  if (!equal) {
    throw new ScriptAssertionError(
      `${where}: DSP commands since ${JSON.stringify(name)}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expPairs)}`,
    );
  }
  let detail = `${actual.length} matching commands out of ${count} since ${JSON.stringify(name)}`;
  if ("rx_rebuilds" in step && step.rx_rebuilds !== undefined) {
    const want = requireInt(step, "rx_rebuilds", where);
    const delta = current.rxRebuildCount - snap.rxRebuildCount;
    if (delta !== want) {
      throw new ScriptAssertionError(
        `${where}: predicted ${delta} RX filter rebuilds, expected ${want}`,
      );
    }
    detail += `, ${delta} predicted RX filter rebuilds`;
  }
  return detail;
}

export function loadScript(path: string): ScriptDoc {
  const data = parseToml(readFileSync(path, "utf8"));
  if (!Array.isArray(data.step) || data.step.length === 0) {
    throw new Error(`${path}: script must define at least one [[step]]`);
  }
  return data;
}

const READ_ONLY_ACTIONS = new Set([
  "snapshot_dsp",
  "snapshot_lcd",
  "save_fram",
  "assert_dsp_commands",
  "assert_main_ram",
  "assert_panel_ram",
  "assert_fram",
  "assert_dsp",
  "assert_dsp_rt",
  "assert_leds",
  "assert_wdt",
  "assert_fc50",
  "assert_atas",
  "assert_lcd_region",
  "assert_lcd_changed",
  "assert_lcd_unchanged",
]);

/** Run a parsed `.sim.toml` script object against an already-initialized RadioSim. */
export function runScript(
  sim: RadioSim,
  script: ScriptDoc,
  options: { bootCache?: BootCache | null } = {},
): ScriptResult {
  const name = String(script.name ?? "unnamed");
  const steps = script.step;
  if (!Array.isArray(steps)) {
    throw new Error("script must contain a 'step' list");
  }

  const bootCache = options.bootCache ?? null;
  const dspSnaps = new Map<string, DspSummary>();
  const lcdSnaps = new Map<string, Uint8Array>();
  const framSnaps = new Map<string, Uint8Array>();
  const meterState: Record<string, number> = {
    smeter: 0x20,
    vdd_adc: 0x8a,
    fwd_power: 0x80,
    rev_power: 0x08,
    alc: 0x40,
    id_current: 0x50,
    tx_comp: 0x00,
  };
  const records: StepRecord[] = [];
  let coldUnmutated = bootCache !== null && sim.status().simMs === 0;

  const captureDspRt = (): Record<string, unknown> | null => {
    try {
      const rt = sim.dspRtStatus();
      if (rt && rt.attached) return rt.toDict();
    } catch {
      // Ignore if mock or closed.
    }
    return null;
  };

  try {
    for (let idx = 0; idx < steps.length; idx++) {
      const rawStep = steps[idx];
      if (!isPlainRecord(rawStep)) {
        throw new Error(`step[${idx}]: expected table`);
      }
      const action = requireStr(rawStep, "action", `step[${idx}]`);
      const label = rawStep.label !== undefined ? String(rawStep.label) : action;
      const where = `step[${idx}] (${label})`;
      let detail = "";

      if (action === "boot") {
        const timeout = optionalInt(rawStep, "timeout_ms", 4500, where);
        const poll = optionalInt(rawStep, "poll_ms", 100, where);
        if (timeout < 0) throw new Error(`${where}: timeout_ms must be >= 0`);
        if (poll <= 0) throw new Error(`${where}: poll_ms must be > 0`);
        const cacheKey = `${timeout}:${poll}`;
        const cached = coldUnmutated && bootCache ? bootCache.get(cacheKey) : undefined;
        let elapsed: number;
        if (cached) {
          sim.restore(cached.snapshot);
          elapsed = cached.elapsed;
        } else {
          elapsed = sim.bootToOperating({ timeoutMs: timeout, pollMs: poll });
        }
        const dsp = sim.dspSummary();
        const st = sim.status();
        const txSeq = sim.readMainRam(0xff23fc);
        if (!(dsp.linkReady && st.lcdWriteCount > 0 && txSeq === 0)) {
          throw new ScriptAssertionError(
            `${where}: boot timed out after ${elapsed} ms ` +
              `(dsp.link_ready=${dsp.linkReady}, lcd_write_count=${st.lcdWriteCount}, tx_rx_seq_state=${txSeq})`,
          );
        }
        if (!cached && coldUnmutated && bootCache) {
          bootCache.set(cacheKey, { snapshot: sim.snapshot(), elapsed });
        }
        coldUnmutated = false;
        detail = `booted in ${elapsed} ms`;
      } else if (action === "step_ms") {
        const ms = requireInt(rawStep, "ms", where);
        if (ms < 0) throw new Error(`${where}: ms must be >= 0`);
        sim.stepMs(ms);
        detail = `+${ms} ms`;
      } else if (action === "key_down") {
        const key = requireStr(rawStep, "key", where);
        sim.keyDown(key);
        detail = `down ${key}`;
      } else if (action === "key_up") {
        const key = requireStr(rawStep, "key", where);
        sim.keyUp(key);
        detail = `up ${key}`;
      } else if (action === "key_tap") {
        const key = requireStr(rawStep, "key", where);
        const holdMs = optionalInt(rawStep, "hold_ms", 80, where);
        const settleMs = optionalInt(rawStep, "settle_ms", 100, where);
        sim.keyTap(key, { holdMs, settleMs });
        detail = `tap ${key} (${holdMs}+${settleMs} ms)`;
      } else if (action === "key_hold") {
        const key = requireStr(rawStep, "key", where);
        const holdMs = optionalInt(rawStep, "hold_ms", 1200, where);
        const settleMs = optionalInt(rawStep, "settle_ms", 120, where);
        sim.keyHold(key, { holdMs, settleMs });
        detail = `hold ${key} (${holdMs}+${settleMs} ms)`;
      } else if (action === "key_chord") {
        const heldKey = requireStr(rawStep, "held_key", where);
        const secondKey = requireStr(rawStep, "second_key", where);
        const preHoldMs = optionalInt(rawStep, "pre_hold_ms", 300, where);
        const chordMs = optionalInt(rawStep, "chord_ms", 100, where);
        const settleMs = optionalInt(rawStep, "settle_ms", 120, where);
        sim.keyChord(heldKey, secondKey, { preHoldMs, chordMs, settleMs });
        detail = `chord ${heldKey}+${secondKey}`;
      } else if (action === "turn_main_dial") {
        const stepsN = requireInt(rawStep, "steps", where);
        const stepMs = optionalInt(rawStep, "step_ms", 15, where);
        sim.turnMainDial(stepsN, { stepMs });
        detail = `dial ${stepsN >= 0 ? `+${stepsN}` : stepsN}`;
      } else if (action === "turn_multi") {
        const detents = requireInt(rawStep, "detents", where);
        const stepMs = optionalInt(rawStep, "step_ms", 35, where);
        sim.turnMulti(detents, { stepMs });
        detail = `multi ${detents >= 0 ? `+${detents}` : detents}`;
      } else if (action === "turn_enc3") {
        const stepsN = requireInt(rawStep, "steps", where);
        const stepMs = optionalInt(rawStep, "step_ms", 35, where);
        sim.turnEnc3(stepsN, { stepMs });
        detail = `enc3 ${stepsN >= 0 ? `+${stepsN}` : stepsN}`;
      } else if (action === "set_af_pot") {
        const val = requireInt(rawStep, "value", where);
        sim.setAfPot(val);
        detail = `af_pot=${val}`;
      } else if (action === "set_ptt") {
        const mic = Boolean(rawStep.mic ?? false);
        const data = Boolean(rawStep.data ?? false);
        sim.setPtt({ mic, data });
        detail = `ptt mic=${Number(mic)} data=${Number(data)}`;
      } else if (action === "set_cw_key") {
        const dot = Boolean(rawStep.dot ?? false);
        const dash = Boolean(rawStep.dash ?? false);
        const txReq = Boolean(rawStep.tx_req ?? false);
        sim.setCwKey({ dot, dash, txReq });
        detail = `cw dot=${Number(dot)} dash=${Number(dash)} tx_req=${Number(txReq)}`;
      } else if (action === "set_fc50") {
        const attached = Boolean(rawStep.attached ?? true);
        const waitMs = optionalInt(rawStep, "wait_ms", 250, where);
        sim.setFc50({ attached, waitMs });
        detail = `fc50 attached=${Number(attached)} wait_ms=${waitMs}`;
      } else if (action === "set_fc50_load") {
        const antSwr = optionalInt(rawStep, "antenna_swr10", 32, where);
        const matchSwr = optionalInt(rawStep, "matched_swr10", 11, where);
        const tuneMs = optionalInt(rawStep, "tune_ms", 800, where);
        sim.setFc50Load({ antennaSwr10: antSwr, matchedSwr10: matchSwr, tuneMs });
        detail = `fc50 load ant=${(antSwr / 10).toFixed(1)}:1 matched=${(matchSwr / 10).toFixed(1)}:1 tune_ms=${tuneMs}`;
      } else if (action === "set_atas") {
        const attached = Boolean(rawStep.attached ?? true);
        const posUm = optionalInt(rawStep, "pos_um", -1, where);
        const minSwr10 = optionalInt(rawStep, "min_swr10", 12, where);
        const coastMs = optionalInt(rawStep, "coast_ms", 45, where);
        const overcurrent = Boolean(rawStep.overcurrent ?? false);
        sim.setAtas({ attached, posUm, minSwr10, coastMs, overcurrent });
        detail = `atas attached=${Number(attached)} pos_um=${posUm} min_swr=${(minSwr10 / 10).toFixed(1)}:1 coast_ms=${coastMs} oc=${Number(overcurrent)}`;
      } else if (action === "set_wdt_timeout") {
        const mainMs = optionalInt(rawStep, "main_ms", 0, where);
        const panelMs = optionalInt(rawStep, "panel_ms", 0, where);
        sim.setWdtTimeout({ mainMs, panelMs });
        detail = `wdt_timeout main=${mainMs}ms panel=${panelMs}ms`;
      } else if (action === "set_meters") {
        for (const mk of Object.keys(meterState)) {
          if (mk in rawStep && rawStep[mk] !== undefined) {
            meterState[mk] = requireInt(rawStep, mk, where);
          }
        }
        sim.setMeters({
          smeter: meterState.smeter,
          vddAdc: meterState.vdd_adc,
          fwdPower: meterState.fwd_power,
          revPower: meterState.rev_power,
          alc: meterState.alc,
          idCurrent: meterState.id_current,
          txComp: meterState.tx_comp,
        });
        detail = "meters updated";
      } else if (action === "set_dvs_playback") {
        const durationMs = optionalInt(rawStep, "duration_ms", 0, where);
        const emptyMask = optionalInt(rawStep, "empty_mask", 0, where);
        sim.setDvsPlayback(durationMs, emptyMask);
        detail = `dvs duration_ms=${durationMs} empty_mask=0x${emptyMask.toString(16)}`;
      } else if (action === "cat") {
        const cmd = requireStr(rawStep, "cmd", where);
        const waitMs = optionalInt(rawStep, "wait_ms", 80, where);
        const reply = sim.cat(cmd, { waitMs });
        detail = `${cmd} -> ${JSON.stringify(reply)}`;
      } else if (action === "power_cycle") {
        const seedPowerOn = Boolean(rawStep.seed_power_on ?? true);
        sim.powerCycle({ seedPowerOn });
        dspSnaps.clear();
        detail = "power-cycled";
      } else if (action === "snapshot_dsp") {
        const snapName = requireStr(rawStep, "name", where);
        dspSnaps.set(snapName, sim.dspSummary());
        detail = `saved DSP command position ${JSON.stringify(snapName)}`;
      } else if (action === "assert_dsp_commands") {
        detail = assertDspCommands(sim, rawStep, dspSnaps, where);
      } else if (action === "snapshot_lcd") {
        const snapName = requireStr(rawStep, "name", where);
        lcdSnaps.set(snapName, sim.lcdBytes());
        detail = `saved lcd snapshot ${JSON.stringify(snapName)}`;
      } else if (action === "save_fram") {
        const snapName = requireStr(rawStep, "name", where);
        framSnaps.set(snapName, sim.framBytes());
        detail = `saved fram snapshot ${JSON.stringify(snapName)}`;
      } else if (action === "load_fram") {
        const snapName = requireStr(rawStep, "name", where);
        const snap = framSnaps.get(snapName);
        if (!snap) throw new Error(`${where}: unknown fram snapshot ${JSON.stringify(snapName)}`);
        sim.loadFram(snap);
        detail = `loaded fram snapshot ${JSON.stringify(snapName)}`;
      } else if (action === "assert_cat") {
        const cmd = requireStr(rawStep, "cmd", where);
        const waitMs = optionalInt(rawStep, "wait_ms", 80, where);
        const reply = sim.cat(cmd, { waitMs });
        let checked = false;
        if ("equals" in rawStep && rawStep.equals !== undefined) {
          const exp = rawStep.equals;
          if (typeof exp !== "string") {
            throw new Error(`${where}: expected string for 'equals'`);
          }
          if (reply !== exp) {
            throw new ScriptAssertionError(
              `${where}: CAT ${JSON.stringify(cmd)} replied ${JSON.stringify(reply)}, expected ${JSON.stringify(exp)}`,
            );
          }
          checked = true;
        }
        if ("startswith" in rawStep && rawStep.startswith !== undefined) {
          const pref = requireStr(rawStep, "startswith", where);
          if (!reply.startsWith(pref)) {
            throw new ScriptAssertionError(
              `${where}: CAT ${JSON.stringify(cmd)} replied ${JSON.stringify(reply)}, expected prefix ${JSON.stringify(pref)}`,
            );
          }
          checked = true;
        }
        if ("contains" in rawStep && rawStep.contains !== undefined) {
          const sub = requireStr(rawStep, "contains", where);
          if (!reply.includes(sub)) {
            throw new ScriptAssertionError(
              `${where}: CAT ${JSON.stringify(cmd)} replied ${JSON.stringify(reply)}, expected substring ${JSON.stringify(sub)}`,
            );
          }
          checked = true;
        }
        if (!checked) {
          throw new Error(`${where}: assert_cat requires equals, startswith, or contains`);
        }
        detail = `${cmd} -> ${JSON.stringify(reply)}`;
      } else if (action === "assert_main_ram") {
        const addr = requireInt(rawStep, "addr", where);
        if (addr < 0xff0000 || addr >= 0xffc000) {
          throw new Error(`${where}: MAIN RAM addr 0x${addr.toString(16)} out of range 0xff0000..0xffbfff`);
        }
        const val = sim.readMainRam(addr);
        detail = checkBytePredicates(val, rawStep, `MAIN[0x${addr.toString(16).padStart(6, "0")}]`, where);
      } else if (action === "assert_panel_ram") {
        const addr = requireInt(rawStep, "addr", where);
        if (addr < 0xff0000 || addr >= 0xffc000) {
          throw new Error(`${where}: PANEL RAM addr 0x${addr.toString(16)} out of range 0xff0000..0xffbfff`);
        }
        const val = sim.readPanelRam(addr);
        detail = checkBytePredicates(val, rawStep, `PANEL[0x${addr.toString(16).padStart(6, "0")}]`, where);
      } else if (action === "assert_fram") {
        const addr = requireInt(rawStep, "addr", where);
        if (addr < 0 || addr >= FRAM_SIZE) {
          throw new Error(`${where}: FRAM addr 0x${addr.toString(16)} out of range`);
        }
        const val = sim.framBytes()[addr];
        detail = checkBytePredicates(val, rawStep, `FRAM[0x${addr.toString(16).padStart(4, "0")}]`, where);
      } else if (action === "assert_dsp") {
        const dsp = sim.dspSummary();
        const checkedFields: string[] = [];
        const fieldMap: readonly [string, keyof DspSummary][] = [
          ["link_ready", "linkReady"],
          ["tx_active", "txActive"],
          ["rx_mode", "rxMode"],
          ["rx_mode_name", "rxModeName"],
          ["rx_width_op", "rxWidthOp"],
          ["rx_width_code", "rxWidthCode"],
          ["tx_mode", "txMode"],
          ["tx_mode_name", "txModeName"],
          ["cw_pitch_10hz", "cwPitch10hz"],
          ["dnr_level", "dnrLevel"],
          ["auto_notch", "autoNotch"],
          ["manual_notch", "manualNotch"],
        ];
        for (const [snake, camel] of fieldMap) {
          if (snake in rawStep && rawStep[snake] !== undefined) {
            const got = dsp[camel];
            const exp = rawStep[snake];
            if (got !== exp) {
              throw new ScriptAssertionError(
                `${where}: dsp.${snake} = ${JSON.stringify(got)}, expected ${JSON.stringify(exp)}`,
              );
            }
            checkedFields.push(`${snake}=${JSON.stringify(got)}`);
          }
        }
        if ("min_cmd_count" in rawStep && rawStep.min_cmd_count !== undefined) {
          const minC = requireInt(rawStep, "min_cmd_count", where);
          if (dsp.cmdCount < minC) {
            throw new ScriptAssertionError(`${where}: dsp.cmd_count = ${dsp.cmdCount}, expected >= ${minC}`);
          }
          checkedFields.push(`cmds=${dsp.cmdCount}>=${minC}`);
        }
        if ("saw_op" in rawStep && rawStep.saw_op !== undefined) {
          const wantOp = requireInt(rawStep, "saw_op", where);
          const ops = new Set(sim.dspLog().map((e) => e.op));
          if (!ops.has(wantOp)) {
            throw new ScriptAssertionError(
              `${where}: DSP opcode ${fmtHex2(wantOp)} not found in recent log`,
            );
          }
          checkedFields.push(`saw_op=${fmtHex2(wantOp)}`);
        }
        if (checkedFields.length === 0) {
          throw new Error(`${where}: assert_dsp requires at least one DSP field predicate`);
        }
        detail = checkedFields.join(", ");
      } else if (action === "assert_dsp_rt") {
        const rt = sim.dspRtStatus();
        const checkedRt: string[] = [];
        const boolFields: readonly [string, "attached" | "reachedMain" | "aotActive" | "dvsFlashGuard"][] = [
          ["attached", "attached"],
          ["reached_main", "reachedMain"],
          ["aot_active", "aotActive"],
          ["dvs_flash_guard", "dvsFlashGuard"],
        ];
        for (const [snake, camel] of boolFields) {
          if (snake in rawStep && rawStep[snake] !== undefined) {
            const got = rt[camel];
            const exp = Boolean(rawStep[snake]);
            if (got !== exp) {
              throw new ScriptAssertionError(`${where}: dsp_rt.${snake} = ${got}, expected ${exp}`);
            }
            checkedRt.push(`${snake}=${got}`);
          }
        }
        const eqFields: readonly [
          string,
          "emifaWrites" | "emifaSblFaults" | "audioFrameOverruns" | "int5Overruns" | "frame4msOverruns",
        ][] = [
          ["emifa_writes", "emifaWrites"],
          ["emifa_sbl_faults", "emifaSblFaults"],
          ["audio_frame_overruns", "audioFrameOverruns"],
          ["int5_overruns", "int5Overruns"],
          ["frame4ms_overruns", "frame4msOverruns"],
        ];
        for (const [snake, camel] of eqFields) {
          if (snake in rawStep && rawStep[snake] !== undefined) {
            const got = rt[camel];
            const exp = requireInt(rawStep, snake, where);
            if (got !== exp) {
              throw new ScriptAssertionError(`${where}: dsp_rt.${snake} = ${got}, expected ${exp}`);
            }
            checkedRt.push(`${snake}=${got}`);
          }
        }
        const minFields: readonly [
          string,
          string,
          "totalCycles" | "int5Frames" | "megpdSleepCycles" | "uartRxCount" | "uartTxCount",
        ][] = [
          ["min_total_cycles", "total_cycles", "totalCycles"],
          ["min_int5_frames", "int5_frames", "int5Frames"],
          ["min_megpd_sleep_cycles", "megpd_sleep_cycles", "megpdSleepCycles"],
          ["min_uart_rx_count", "uart_rx_count", "uartRxCount"],
          ["min_uart_tx_count", "uart_tx_count", "uartTxCount"],
          ["uart_rx_min", "uart_rx_count", "uartRxCount"],
          ["uart_tx_min", "uart_tx_count", "uartTxCount"],
        ];
        for (const [key, fld, camel] of minFields) {
          if (key in rawStep && rawStep[key] !== undefined) {
            const lo = requireInt(rawStep, key, where);
            const got = rt[camel];
            if (got < lo) {
              throw new ScriptAssertionError(`${where}: dsp_rt.${fld} = ${got}, expected >= ${lo}`);
            }
            checkedRt.push(`${fld}=${got}>=${lo}`);
          }
        }
        const maxFields: readonly [string, string, "emifaWrites" | "audioFrameOverruns"][] = [
          ["emifa_writes_max", "emifa_writes", "emifaWrites"],
          ["audio_overruns_max", "audio_frame_overruns", "audioFrameOverruns"],
        ];
        for (const [key, fld, camel] of maxFields) {
          if (key in rawStep && rawStep[key] !== undefined) {
            const hi = requireInt(rawStep, key, where);
            const got = rt[camel];
            if (got > hi) {
              throw new ScriptAssertionError(`${where}: dsp_rt.${fld} = ${got}, expected <= ${hi}`);
            }
            checkedRt.push(`${fld}=${got}<=${hi}`);
          }
        }
        if (checkedRt.length === 0) {
          throw new Error(`${where}: assert_dsp_rt requires at least one predicate`);
        }
        detail = checkedRt.join(", ");
      } else if (action === "assert_leds") {
        const st = sim.status();
        const checkedLeds: string[] = [];
        if ("tx" in rawStep && rawStep.tx !== undefined) {
          const expTx = Boolean(rawStep.tx);
          if (st.txLed !== expTx) {
            throw new ScriptAssertionError(`${where}: tx_led = ${st.txLed}, expected ${expTx}`);
          }
          checkedLeds.push(`tx=${st.txLed}`);
        }
        if ("rx" in rawStep && rawStep.rx !== undefined) {
          const expRx = Boolean(rawStep.rx);
          if (st.rxLed !== expRx) {
            throw new ScriptAssertionError(`${where}: rx_led = ${st.rxLed}, expected ${expRx}`);
          }
          checkedLeds.push(`rx=${st.rxLed}`);
        }
        if ("raw" in rawStep && rawStep.raw !== undefined) {
          const expRaw = requireInt(rawStep, "raw", where);
          if (st.panelLeds !== expRaw) {
            throw new ScriptAssertionError(
              `${where}: panel_leds = ${fmtHex2(st.panelLeds)}, expected ${fmtHex2(expRaw)}`,
            );
          }
          checkedLeds.push(`raw=${fmtHex2(st.panelLeds)}`);
        }
        if (checkedLeds.length === 0) {
          throw new Error(`${where}: assert_leds requires tx, rx, or raw predicate`);
        }
        detail = checkedLeds.join(", ");
      } else if (action === "assert_wdt") {
        const st = sim.status();
        const checkedWdt: string[] = [];
        if ("main_enabled" in rawStep && rawStep.main_enabled !== undefined) {
          const exp = Boolean(rawStep.main_enabled);
          if (st.mainWdtEnabled !== exp) {
            throw new ScriptAssertionError(
              `${where}: main_wdt_enabled = ${st.mainWdtEnabled}, expected ${exp}`,
            );
          }
          checkedWdt.push(`main_en=${st.mainWdtEnabled}`);
        }
        if ("panel_enabled" in rawStep && rawStep.panel_enabled !== undefined) {
          const exp = Boolean(rawStep.panel_enabled);
          if (st.panelWdtEnabled !== exp) {
            throw new ScriptAssertionError(
              `${where}: panel_wdt_enabled = ${st.panelWdtEnabled}, expected ${exp}`,
            );
          }
          checkedWdt.push(`panel_en=${st.panelWdtEnabled}`);
        }
        if ("min_main_kicks" in rawStep && rawStep.min_main_kicks !== undefined) {
          const lo = requireInt(rawStep, "min_main_kicks", where);
          if (st.mainWdtKicks < lo) {
            throw new ScriptAssertionError(
              `${where}: main_wdt_kicks = ${st.mainWdtKicks}, expected >= ${lo}`,
            );
          }
          checkedWdt.push(`main_kicks=${st.mainWdtKicks}>=${lo}`);
        }
        if ("min_panel_kicks" in rawStep && rawStep.min_panel_kicks !== undefined) {
          const lo = requireInt(rawStep, "min_panel_kicks", where);
          if (st.panelWdtKicks < lo) {
            throw new ScriptAssertionError(
              `${where}: panel_wdt_kicks = ${st.panelWdtKicks}, expected >= ${lo}`,
            );
          }
          checkedWdt.push(`panel_kicks=${st.panelWdtKicks}>=${lo}`);
        }
        if ("max_main_gap_ms" in rawStep && rawStep.max_main_gap_ms !== undefined) {
          const hi = requireInt(rawStep, "max_main_gap_ms", where);
          if (st.mainWdtMaxGapMs > hi) {
            throw new ScriptAssertionError(
              `${where}: main_wdt_max_gap_ms = ${st.mainWdtMaxGapMs}, expected <= ${hi}`,
            );
          }
          checkedWdt.push(`main_gap=${st.mainWdtMaxGapMs}<=${hi}`);
        }
        if ("max_panel_gap_ms" in rawStep && rawStep.max_panel_gap_ms !== undefined) {
          const hi = requireInt(rawStep, "max_panel_gap_ms", where);
          if (st.panelWdtMaxGapMs > hi) {
            throw new ScriptAssertionError(
              `${where}: panel_wdt_max_gap_ms = ${st.panelWdtMaxGapMs}, expected <= ${hi}`,
            );
          }
          checkedWdt.push(`panel_gap=${st.panelWdtMaxGapMs}<=${hi}`);
        }
        if ("main_overflows" in rawStep && rawStep.main_overflows !== undefined) {
          const exp = requireInt(rawStep, "main_overflows", where);
          if (st.mainWdtOverflows !== exp) {
            throw new ScriptAssertionError(
              `${where}: main_wdt_overflows = ${st.mainWdtOverflows}, expected ${exp}`,
            );
          }
          checkedWdt.push(`main_ovf=${st.mainWdtOverflows}`);
        }
        if ("panel_overflows" in rawStep && rawStep.panel_overflows !== undefined) {
          const exp = requireInt(rawStep, "panel_overflows", where);
          if (st.panelWdtOverflows !== exp) {
            throw new ScriptAssertionError(
              `${where}: panel_wdt_overflows = ${st.panelWdtOverflows}, expected ${exp}`,
            );
          }
          checkedWdt.push(`panel_ovf=${st.panelWdtOverflows}`);
        }
        if (checkedWdt.length === 0) {
          throw new Error(`${where}: assert_wdt requires at least one WDT predicate`);
        }
        detail = checkedWdt.join(", ");
      } else if (action === "assert_fc50") {
        const st = sim.status();
        const checkedFc: string[] = [];
        if ("attached" in rawStep && rawStep.attached !== undefined) {
          const exp = Boolean(rawStep.attached);
          if (st.fc50Attached !== exp) {
            throw new ScriptAssertionError(
              `${where}: fc50_attached = ${st.fc50Attached}, expected ${exp}`,
            );
          }
          checkedFc.push(`attached=${st.fc50Attached}`);
        }
        if ("wait_active" in rawStep && rawStep.wait_active !== undefined) {
          const exp = Boolean(rawStep.wait_active);
          if (st.fc50WaitActive !== exp) {
            throw new ScriptAssertionError(
              `${where}: fc50_wait_active = ${st.fc50WaitActive}, expected ${exp}`,
            );
          }
          checkedFc.push(`wait=${st.fc50WaitActive}`);
        }
        if ("min_cmd_count" in rawStep && rawStep.min_cmd_count !== undefined) {
          const lo = requireInt(rawStep, "min_cmd_count", where);
          if (st.fc50CmdCount < lo) {
            throw new ScriptAssertionError(
              `${where}: fc50_cmd_count = ${st.fc50CmdCount}, expected >= ${lo}`,
            );
          }
          checkedFc.push(`cmds=${st.fc50CmdCount}>=${lo}`);
        }
        if ("matched" in rawStep && rawStep.matched !== undefined) {
          const exp = Boolean(rawStep.matched);
          if (st.fc50Matched !== exp) {
            throw new ScriptAssertionError(
              `${where}: fc50_matched = ${st.fc50Matched}, expected ${exp}`,
            );
          }
          checkedFc.push(`matched=${st.fc50Matched}`);
        }
        if ("bypassed" in rawStep && rawStep.bypassed !== undefined) {
          const exp = Boolean(rawStep.bypassed);
          if (st.fc50Bypassed !== exp) {
            throw new ScriptAssertionError(
              `${where}: fc50_bypassed = ${st.fc50Bypassed}, expected ${exp}`,
            );
          }
          checkedFc.push(`bypassed=${st.fc50Bypassed}`);
        }
        if ("min_tune_count" in rawStep && rawStep.min_tune_count !== undefined) {
          const lo = requireInt(rawStep, "min_tune_count", where);
          if (st.fc50TuneCount < lo) {
            throw new ScriptAssertionError(
              `${where}: fc50_tune_count = ${st.fc50TuneCount}, expected >= ${lo}`,
            );
          }
          checkedFc.push(`tunes=${st.fc50TuneCount}>=${lo}`);
        }
        if ("min_mem_count" in rawStep && rawStep.min_mem_count !== undefined) {
          const lo = requireInt(rawStep, "min_mem_count", where);
          if (st.fc50MemCount < lo) {
            throw new ScriptAssertionError(
              `${where}: fc50_mem_count = ${st.fc50MemCount}, expected >= ${lo}`,
            );
          }
          checkedFc.push(`mem=${st.fc50MemCount}>=${lo}`);
        }
        if ("max_swr10" in rawStep && rawStep.max_swr10 !== undefined) {
          const hi = requireInt(rawStep, "max_swr10", where);
          if (st.fc50Swr10 > hi) {
            throw new ScriptAssertionError(
              `${where}: fc50_swr10 = ${st.fc50Swr10}, expected <= ${hi}`,
            );
          }
          checkedFc.push(`swr10=${st.fc50Swr10}<=${hi}`);
        }
        if (checkedFc.length === 0) {
          throw new Error(`${where}: assert_fc50 requires at least one FC-50 predicate`);
        }
        detail = checkedFc.join(", ");
      } else if (action === "assert_atas") {
        const st = sim.status();
        const checkedAt: string[] = [];
        if ("attached" in rawStep && rawStep.attached !== undefined) {
          const exp = Boolean(rawStep.attached);
          if (st.atasAttached !== exp) {
            throw new ScriptAssertionError(
              `${where}: atas_attached = ${st.atasAttached}, expected ${exp}`,
            );
          }
          checkedAt.push(`attached=${st.atasAttached}`);
        }
        if ("motor_dir" in rawStep && rawStep.motor_dir !== undefined) {
          const exp = requireInt(rawStep, "motor_dir", where);
          if (st.atasMotorDir !== exp) {
            throw new ScriptAssertionError(
              `${where}: atas_motor_dir = ${st.atasMotorDir}, expected ${exp}`,
            );
          }
          checkedAt.push(`dir=${st.atasMotorDir}`);
        }
        if ("max_swr10" in rawStep && rawStep.max_swr10 !== undefined) {
          const hi = requireInt(rawStep, "max_swr10", where);
          if (st.atasSwr10 > hi) {
            throw new ScriptAssertionError(
              `${where}: atas_swr10 = ${st.atasSwr10}, expected <= ${hi}`,
            );
          }
          checkedAt.push(`swr10=${st.atasSwr10}<=${hi}`);
        }
        if ("min_swr10" in rawStep && rawStep.min_swr10 !== undefined) {
          const lo = requireInt(rawStep, "min_swr10", where);
          if (st.atasSwr10 < lo) {
            throw new ScriptAssertionError(
              `${where}: atas_swr10 = ${st.atasSwr10}, expected >= ${lo}`,
            );
          }
          checkedAt.push(`swr10=${st.atasSwr10}>=${lo}`);
        }
        if ("min_move_ms" in rawStep && rawStep.min_move_ms !== undefined) {
          const lo = requireInt(rawStep, "min_move_ms", where);
          if (st.atasMoveMs < lo) {
            throw new ScriptAssertionError(
              `${where}: atas_move_ms = ${st.atasMoveMs}, expected >= ${lo}`,
            );
          }
          checkedAt.push(`move_ms=${st.atasMoveMs}>=${lo}`);
        }
        if ("overcurrent" in rawStep && rawStep.overcurrent !== undefined) {
          const exp = Boolean(rawStep.overcurrent);
          if (st.atasOvercurrent !== exp) {
            throw new ScriptAssertionError(
              `${where}: atas_overcurrent = ${st.atasOvercurrent}, expected ${exp}`,
            );
          }
          checkedAt.push(`oc=${st.atasOvercurrent}`);
        }
        if (checkedAt.length === 0) {
          throw new Error(`${where}: assert_atas requires at least one ATAS predicate`);
        }
        detail = checkedAt.join(", ");
      } else if (action === "assert_lcd_region") {
        const rect = parseRect(rawStep.rect, where)!;
        const fb = sim.lcdBytes();
        const px = lcdRegionPopcount(fb, rect[0], rect[1], rect[2], rect[3]);
        let checked = false;
        if ("equals_pixels" in rawStep && rawStep.equals_pixels !== undefined) {
          const exp = requireInt(rawStep, "equals_pixels", where);
          if (px !== exp) {
            throw new ScriptAssertionError(
              `${where}: LCD rect ${JSON.stringify(rect)} popcount=${px}, expected ${exp}`,
            );
          }
          checked = true;
        }
        if ("min_pixels" in rawStep && rawStep.min_pixels !== undefined) {
          const lo = requireInt(rawStep, "min_pixels", where);
          if (px < lo) {
            throw new ScriptAssertionError(
              `${where}: LCD rect ${JSON.stringify(rect)} popcount=${px}, expected >= ${lo}`,
            );
          }
          checked = true;
        }
        if ("max_pixels" in rawStep && rawStep.max_pixels !== undefined) {
          const hi = requireInt(rawStep, "max_pixels", where);
          if (px > hi) {
            throw new ScriptAssertionError(
              `${where}: LCD rect ${JSON.stringify(rect)} popcount=${px}, expected <= ${hi}`,
            );
          }
          checked = true;
        }
        if (!checked) {
          throw new Error(
            `${where}: assert_lcd_region requires equals_pixels, min_pixels, or max_pixels`,
          );
        }
        detail = `rect ${JSON.stringify(rect)} px=${px}`;
      } else if (action === "assert_lcd_changed" || action === "assert_lcd_unchanged") {
        const snapName = requireStr(rawStep, "against", where);
        const snap = lcdSnaps.get(snapName);
        if (!snap) throw new Error(`${where}: unknown lcd snapshot ${JSON.stringify(snapName)}`);
        const rect = parseRect(rawStep.rect, where, true);
        const diffs = lcdRectDiff(snap, sim.lcdBytes(), rect);
        if (action === "assert_lcd_changed" && diffs === 0) {
          throw new ScriptAssertionError(
            `${where}: LCD did not change relative to ${JSON.stringify(snapName)} (rect=${JSON.stringify(rect)})`,
          );
        }
        if (action === "assert_lcd_unchanged" && diffs !== 0) {
          throw new ScriptAssertionError(
            `${where}: LCD changed by ${diffs} pixels/bytes relative to ${JSON.stringify(snapName)} (rect=${JSON.stringify(rect)})`,
          );
        }
        detail = `diff vs ${JSON.stringify(snapName)} = ${diffs}`;
      } else {
        throw new Error(`${where}: unknown script action ${JSON.stringify(action)}`);
      }

      if (action !== "boot" && !READ_ONLY_ACTIONS.has(action)) {
        coldUnmutated = false;
      }

      records.push({
        index: idx,
        action,
        label,
        simMs: sim.status().simMs,
        detail,
      });
    }
  } catch (err) {
    return makeScriptResult({
      name,
      passed: false,
      simMs: sim.status().simMs,
      stepsRun: records.length,
      records,
      error: err instanceof Error ? err.message : String(err),
      dspRt: captureDspRt(),
    });
  }

  return makeScriptResult({
    name,
    passed: true,
    simMs: sim.status().simMs,
    stepsRun: records.length,
    records,
    error: null,
    dspRt: captureDspRt(),
  });
}

export interface MainHooks {
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  runScriptFn?: typeof runScript;
}

export function main(
  argv: readonly string[] = process.argv.slice(2),
  hooks: MainHooks = {},
): number {
  const out = hooks.stdout ?? ((s: string) => console.log(s));
  const errOut = hooks.stderr ?? ((s: string) => console.error(s));
  const runner = hooks.runScriptFn ?? runScript;

  let mainPath: string | null = null;
  let panelPath: string | null = null;
  let dspPath: string | null = null;
  let noAot = false;
  let dspWavIn: string | null = null;
  let dspWavOut: string | null = null;
  let dspWavBits = 16;
  let dspWavOutStereo = false;
  let dspFailOnOverrun = false;
  let allowDvsFlash = false;
  let profilePath: string | null = null;
  let jsonOut = false;
  const patches: string[] = [];
  const scripts: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`missing value for ${arg}`);
      return argv[++i];
    };
    if (arg === "--main") mainPath = next();
    else if (arg === "--panel") panelPath = next();
    else if (arg === "--dsp") dspPath = next();
    else if (arg === "--no-aot") noAot = true;
    else if (arg === "--dsp-wav-in") dspWavIn = next();
    else if (arg === "--dsp-wav-out") dspWavOut = next();
    else if (arg === "--dsp-wav-bits") {
      dspWavBits = Number.parseInt(next(), 10);
      if (dspWavBits !== 16 && dspWavBits !== 24) {
        throw new Error("--dsp-wav-bits must be 16 or 24");
      }
    } else if (arg === "--dsp-wav-out-stereo") dspWavOutStereo = true;
    else if (arg === "--dsp-fail-on-overrun") dspFailOnOverrun = true;
    else if (arg === "--allow-dvs-flash") allowDvsFlash = true;
    else if (arg === "--patch") patches.push(next());
    else if (arg === "--profile") profilePath = next();
    else if (arg === "--script") scripts.push(next());
    else if (arg === "--json") jsonOut = true;
    else if (arg === "-h" || arg === "--help") {
      out(
        "usage: node tools/scriptsim.ts --main PATH --panel PATH --script PATH [--script PATH]... [options]",
      );
      return 0;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }

  if (!mainPath || !panelPath || scripts.length === 0) {
    throw new Error("--main, --panel, and at least one --script are required");
  }

  const { mainBytes, panelBytes, applied } = loadRadioImages(mainPath, panelPath, patches, {
    profile: profilePath,
  });
  const dspImage = dspPath ? readFileSync(dspPath) : null;
  const simOptions: RadioSimOptions = {
    dspImage,
    dspAot: !noAot,
    dspAllowDvsFlash: allowDvsFlash,
    dspFailOnOverrun,
    dspWavIn,
    dspWavOut,
    dspWavBits,
    dspWavOutStereo,
  };

  const results: ScriptResult[] = [];
  if (scripts.length === 1 || dspImage !== null) {
    for (const scriptPath of scripts) {
      const scriptData = loadScript(scriptPath);
      using sim = new RadioSim(mainBytes, panelBytes, simOptions);
      results.push(runner(sim, scriptData));
    }
  } else {
    const bootCache: BootCache = new Map();
    using sim = new RadioSim(mainBytes, panelBytes);
    const coldBaseline = sim.snapshot();
    scripts.forEach((scriptPath, idx) => {
      const scriptData = loadScript(scriptPath);
      if (idx > 0) {
        sim.restore(coldBaseline);
      }
      results.push(runner(sim, scriptData, { bootCache }));
    });
  }

  const allPassed = results.every((r) => r.passed);
  if (jsonOut) {
    out(
      JSON.stringify(
        {
          passed: allPassed,
          patches: applied,
          scripts: results.map((r) => r.toDict()),
        },
        null,
        2,
      ),
    );
  } else {
    const tag = applied.length > 0 ? `patched (${applied.join(", ")})` : "stock";
    for (const r of results) {
      const status = r.passed ? "PASS" : "FAIL";
      out(`[${status}] ${r.name} (${tag}): ${r.stepsRun} steps, ${r.simMs} virtual ms`);
      if (r.error) {
        errOut(`  ERROR: ${r.error}`);
      }
    }
  }

  return allPassed ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
