import { MENU_BUS_ITEMS } from "./menu_bus_data.js";

const metadata = new Map();
const keyOf = ({ type, id }) => `${type}:${id}`;
const two = n => String(n).padStart(2, "0");

function add(type, id, category, entry) {
  const [description, ...aliases] = typeof entry === "string" ? [entry] : entry;
  metadata.set(keyOf({ type, id }), { category, description, aliases });
}

function menu(section, first, category, entries) {
  entries.forEach((entry, index) => add("menu", `${two(section)}-${two(first + index)}`, category, entry));
}

function named(type, category, entries) {
  for (const [id, entry] of Object.entries(entries)) add(type, id, category, entry);
}

menu(1, 1, "Receive", ["fast", "medium", "slow"].map(speed => [
  `Sets how long the ${speed} automatic gain control holds before recovering.`, `agc ${speed}`, "agc hang time",
]));
menu(2, 1, "Display", [
  ["Adjusts how strongly the LCD characters stand out from the background.", "dimmer"],
  ["Sets the brightness of the panel key backlights.", "button lighting"],
  ["Sets the brightness of the LCD backlight.", "screen brightness", "dimmer"],
  ["Sets the brightness of the transmit and receive activity indicator.", "tx busy led"],
  ["Keeps the peak-hold tick visible briefly on the live RX/TX meter bar (separate from Menu 19-09 TX badge).", "s meter peak", "meter peak hold"],
  ["Turns the CW tuning indicator on or off.", "zero beat led", "zin led"],
  ["Chooses whether status messages appear over the operating screen.", "popup"],
]);
menu(3, 1, "Audio", [
  ["Sets how loud recorded voice messages sound through the speaker or headphones.", "dvs rx playback", "voice memory"],
  ["Sets the level of recorded voice messages sent over the air.", "dvs tx playback", "voice memory"],
]);
menu(4, 1, "CW", [
  ["Chooses the keyer behavior for a straight key or paddles.", "key type", "iambic", "bug"],
  ["Swaps which paddle makes dots and which makes dashes.", "reverse paddle", "dit dah"],
  ["Changes the balance between dot and dash lengths.", "cw weight", "dit dah ratio"],
  ["Sets the pause between repeats of a CW beacon message.", "cw beacon repeat"],
  ["Chooses how CW contest serial numbers are sent, including shortened digits.", "cut numbers"],
  ["Sets the serial number used by the CW contest counter.", "contest serial number"],
  ...Array.from({ length: 5 }, (_, i) => [
    `Chooses how to enter a message in CW memory ${i + 1}: with the keyer or as text.`, `cw message ${i + 1}`, `cw mem ${i + 1}`,
  ]),
]);
menu(5, 1, "Receive", [
  ["Sets how long the noise blanker treats a pulse as interference.", "nb width", "impulse noise"],
  ["Sets how strongly the noise blanker suppresses detected pulses.", "nb rejection", "impulse noise"],
  ["Sets the detection level for the noise blanker.", "nb level", "impulse noise"],
]);
menu(5, 4, "Radio setup", [["Sets the loudness of panel and control beeps.", "key tone", "beep level"]]);
menu(5, 5, "Receive", [["Chooses whether the front-panel knob controls receiver gain or squelch.", "rf sql", "rf gain knob"]]);
menu(5, 6, "Radio setup", [
  ["Sets the serial speed a computer must use to control the radio.", "cat speed", "usb serial"],
  ["Sets how long the radio waits for a computer-control command to finish.", "cat tot", "cat time out timer", "cat timer", "serial timeout"],
  ["Chooses whether the CAT connection uses RTS handshaking.", "flow control", "usb serial"],
]);
menu(5, 9, "Tuning & memories", [["Chooses whether memory channels are divided into groups.", "memory bank", "mem group"]]);
menu(5, 10, "FM & repeaters", [["Controls access to the quick settings for FM operation.", "fm setting"]]);
menu(5, 11, "Audio", [["Controls access to voice recording and playback settings.", "rec setting", "dvs"]]);
menu(5, 12, "Transmit", [["Controls access to the ATAS antenna adjustment functions.", "antenna tuning", "atas setting"]]);
menu(5, 13, "Tuning & memories", [["Sets the transmit frequency offset applied by Quick Split.", "q split", "vfo offset"]]);
menu(5, 14, "Transmit", [["Limits how long the radio can transmit continuously.", "tot", "tx timer"]]);
menu(5, 15, "Tuning & memories", [
  ["Allows the microphone buttons to start a scan.", "mic scan"],
  ["Chooses when a scan starts moving again after stopping on a signal.", "scan restart"],
]);
menu(5, 17, "Radio setup", [["Fine-tunes the radio's frequency reference for calibration. Changing this shifts transmit and receive frequency accuracy.", "ref freq", "calibrate frequency"]]);
menu(5, 18, "Tuning & memories", [["Chooses which frequency the clarifier offsets: receive, transmit, or both.", "rit", "xit", "clar"]]);
menu(5, 19, "Radio setup", [
  ["Sets how long the radio can sit idle before shutting itself off.", "apo", "sleep timer"],
  ["Chooses how the cooling fan operates.", "fan mode"],
]);

function receiveCuts(section, first, mode) {
  menu(section, first, "Filters", [
    [`Moves the lower edge of the ${mode} receive audio filter.`, "high pass", "low cutoff", "rx filter"],
    [`Changes how steeply the filter rolls off below the ${mode} low cut.`, "high pass slope", "rx filter"],
    [`Moves the upper edge of the ${mode} receive audio filter.`, "low pass", "high cutoff", "rx filter"],
    [`Changes how steeply the filter rolls off above the ${mode} high cut.`, "low pass slope", "rx filter"],
  ].map(([description, ...aliases]) => [description, ...aliases.map(alias => `${mode} ${alias}`)]));
}
receiveCuts(6, 1, "AM");
receiveCuts(7, 1, "CW");
receiveCuts(8, 5, "data");
receiveCuts(10, 1, "RTTY");
receiveCuts(11, 1, "SSB");

const audioInput = mode => [`Chooses where ${mode} transmit audio comes from.`, `${mode} mic select`, `${mode} audio source`];
const outputLevel = mode => [`Sets the level of ${mode} receive audio sent to the rear data jack.`, `${mode} out level`, `${mode} af output`];
const pttInput = mode => [`Chooses which input can key the transmitter in ${mode}.`, `${mode} ptt select`, `${mode} keying source`];
for (const [section, first, mode, ptt] of [[6, 5, "AM", "AM"], [9, 1, "FM", "packet"], [11, 5, "SSB", "SSB"]]) {
  menu(section, first, "Transmit", [audioInput(mode)]);
  menu(section, first + 1, "Audio", [outputLevel(mode)]);
  menu(section, first + (mode === "SSB" ? 3 : 2), "Transmit", [pttInput(ptt)]);
}
menu(7, 5, "Audio", [outputLevel("CW")]);
menu(7, 6, "CW", [
  ["Allows the CW key to work while the radio is in SSB. Keying can transmit when break-in is on.", "cw auto mode"],
  ["Chooses the sideband the radio uses for CW reception.", "cw bfo", "cw reverse", "cw usb lsb"],
  ["Chooses whether reception returns between CW elements or after a pause.", "bki", "bk in type", "full semi qsk"],
  ["Sets how long semi break-in waits after keying before returning to receive.", "bki delay", "cw hang time"],
  ["Sets how sharply the CW signal rises and falls as it is keyed.", "cw wave shape", "cw envelope"],
  ["Chooses whether the displayed CW frequency includes the pitch offset.", "cw freq display", "cw pitch offset"],
  ["Chooses which USB serial control line can key CW.", "pc keying", "cw dtr rts", "computer keying"],
  ["Sets the keying delay for full break-in operation.", "full break in delay"],
]);
menu(8, 1, "Data", [
  ["Chooses the operating setup to use in DATA mode.", "data mode select", "digital mode", "ft8", "ft4", "js8call"],
  ["Sets the audio tone frequency used by the PSK setup.", "psk pitch", "psk frequency"],
  ["Changes the frequency shown on the display in DATA mode.", "data dial offset"],
  ["Offsets the reference carrier frequency used in DATA mode.", "data shift", "data carrier offset"],
]);
menu(8, 9, "Data", [
  [...audioInput("data"), "data in select", "ft8"],
  [...pttInput("data"), "ft8"],
  outputLevel("data"),
  ["Chooses which sideband DATA mode uses.", "data bfo", "data usb lsb", "data u l", "ft8"],
]);
const sixMeters = ["6m", "6 m", "6 meter", "6 metre", "50mhz"];
menu(9, 4, "FM & repeaters", [
  ["Sets the magnitude of the FM repeater shift on 10 meters.", "10m", "10 meter repeater", "28mhz", "rpt offset"],
  ["Sets the magnitude of the FM repeater shift on 6 meters.", ...sixMeters, "rpt offset"],
  ["Chooses normal or inverted DCS codes for receive and transmit.", "dcs invert", "digital coded squelch"],
]);
menu(10, 5, "Data", [
  ["Chooses the input used for RTTY keying.", "fsk keying", "rtty ptt select"],
  ["Swaps the mark and space sense used to decode RTTY.", "fsk rx reverse", "rtty rx invert"],
  ["Swaps the mark and space sense sent when transmitting RTTY.", "fsk tx reverse", "rtty tx invert"],
  outputLevel("RTTY"),
  ["Sets the difference in frequency between the RTTY mark and space tones.", "fsk shift", "rtty tone spacing"],
  ["Sets the audio frequency of the RTTY mark tone.", "fsk mark", "rtty pitch"],
  ["Chooses which sideband is used for RTTY.", "rtty bfo", "rtty usb lsb"],
]);
menu(11, 7, "Transmit", [["Chooses USB, LSB or automatic sideband selection for SSB.", "ssb sideband", "ssb usb lsb"]]);
menu(11, 9, "Transmit", [["Sets the audio passband of an SSB transmission.", "ssb tx bandwidth", "tx bpf", "tx filter"]]);
menu(12, 1, "Filters", [
  ["Sets how tightly the audio peak filter focuses on a CW tone.", "apf width", "cw peak bandwidth"],
  ["Sets how much CONTOUR boosts or cuts the selected part of the passband.", "cnt gain", "contour level"],
  ["Sets how much of the passband CONTOUR affects.", "cnt width", "contour bandwidth"],
  ["Chooses how wide a slice of the passband the manual notch removes.", "nch width", "if notch", "notch bandwidth"],
]);
menu(13, 1, "Display", [
  ["Sets how often the spectrum scope updates.", "scp interval", "scope refresh"],
  ["Sets how much spectrum the scope shows around the tuned frequency.", "scp span", "scope bandwidth"],
]);
menu(14, 1, "Tuning & memories", [
  ["Sets how far each step of the Quick Dial moves the frequency.", "quick step", "fast tune"],
  ...["SSB/CW", "AM", "FM"].map(mode => [`Sets the main dial tuning step in ${mode}.`, `${mode} tuning increment`]),
  ["Sets the general frequency resolution of the main dial.", "main dial resolution", "fine tuning"],
  ...["AM", "FM"].map(mode => [`Sets the spacing used for stepped ${mode} channel tuning.`, `${mode} ch step`, `${mode} channel spacing`]),
]);
for (const [first, eq, alias] of [[1, "microphone", "mic eq"], [10, "speech processor", "prc eq"]]) {
  menu(15, first, "Audio", [1, 2, 3].flatMap(band => [
    [`Chooses the center frequency of ${eq} EQ band ${band}.`, `${alias} ${band} freq`, `peq ${band} freq`],
    [`Sets how much ${eq} EQ band ${band} boosts or cuts its frequencies.`, `${alias} ${band} level`, `peq ${band} gain`],
    [`Sets how wide a range of frequencies ${eq} EQ band ${band} affects.`, `${alias} ${band} bandwidth`, `peq ${band} q`],
  ]));
}
for (const [first, band, aliases] of [[1, "HF", []], [4, "6 meters", sixMeters]]) {
  menu(16, first, "Transmit", ["SSB", "AM", "CW, FM, RTTY and data"].map(mode => [
    `Sets the transmit power for ${mode} on ${band}.`, ...aliases, "pwr", "tx pwr", "rf pwr", "tx power", "watts", "rf output",
  ]));
}
const txModes = ["SSB", "AM", "FM", "data"];
menu(16, 7, "Transmit", txModes.map(mode => [`Sets the microphone input level for ${mode} transmit audio.`, `${mode} mic level`]));
menu(16, 11, "Transmit", txModes.map(mode => [
  `Sets the rear data jack input level for ${mode} transmit audio.`, `${mode} data gain`, `${mode} line level`,
  ...(mode === "data" ? ["ft8"] : []),
]));
menu(16, 15, "Transmit", [
  ["Selects the type of antenna tuner or ATAS equipment connected to the radio.", "tuner select", "atu"],
  ["Chooses which audio source can trigger automatic transmit.", "vox select", "dvox source"],
  ...["voice", "data"].flatMap(source => [
    [`Sets how sensitive automatic transmit is to ${source} audio.`, `${source} vox sensitivity`, source === "data" ? "dvox gain" : "mic vox gain"],
    [`Sets how long automatic transmit stays keyed after ${source} audio stops.`, `${source} vox hang time`, source === "data" ? "dvox delay" : "mic vox delay"],
    [`Reduces unwanted ${source} VOX triggering from receive audio.`, `anti ${source} vox`, source === "data" ? "anti dvox" : "anti vox gain"],
  ]),
]);
menu(16, 23, "Tuning & memories", [["Controls whether the preset emergency channel is available.", "emg", "emergency memory"]]);
menu(17, 1, "Radio setup", [["Opens the reset choices. A reset can erase saved settings or memories.", "factory reset", "initialize"]]);
menu(18, 1, "Radio setup", ["MAIN board", "DSP", "front panel"].map(part => [
  `Shows the installed ${part} firmware version.`, `${part} firmware`,
]));
for (const item of MENU_BUS_ITEMS) {
  const aliases = new Set([
    item.modId,
    item.modId.replaceAll("-", " "),
    item.cat.toLowerCase(),
    item.title.toLowerCase(),
    "group 19",
    "menu 19",
    "mods",
  ]);
  add("menu", item.menu, "Menu 19 (MODS)", [item.summary, ...aliases]);
}

named("function", "Transmit", {
  TUNER: ["Controls the connected antenna tuner. Starting a tune can transmit a carrier.", "atu", "antenna match"],
  VOX: ["Enables automatic transmit from audio. Once enabled, sound can key the radio.", "voice operated transmit", "hands free ptt"],
  PROCESSOR: ["Controls transmit speech compression so voice peaks vary less.", "speech compressor", "proc"],
  MONITOR: ["Lets you listen to your own transmit audio and set its monitor level.", "moni", "tx monitor", "sidetone monitor"],
  METER: ["Chooses which measurement the meter shows during transmit.", "alc", "swr", "tx meter"],
  MOX: ["Manually keys the transmitter without using the microphone PTT.", "manual transmit", "ptt"],
  MICEQ: ["Switches transmit microphone equalization on or off.", "mic eq", "peq", "microphone equalizer"],
  ATASUP: ["Moves a connected ATAS antenna toward a higher tuned frequency.", "atas frequency up", "atas inc"],
  ATASDOWN: ["Moves a connected ATAS antenna toward a lower tuned frequency.", "atas frequency down", "atas dec"],
});
named("function", "Receive", {
  IPO: ["Bypasses the receive preamp to help when strong signals overload the receiver.", "preamp off", "intercept point"],
  ATTENUATOR: ["Reduces the signal level at the receiver input to help prevent overload.", "rx attenuator", "pad"],
  NOISEBLANKER: ["Suppresses short pulses such as ignition noise on receive.", "impulse noise", "noise blanker"],
  AGC: ["Chooses how the receiver automatically adjusts gain as signals change.", "automatic gain control", "agc speed"],
  DNR: ["Reduces background noise in received audio with DSP.", "digital noise reduction", "noise reducer", "nr"],
});
named("function", "Filters", {
  NARROW: ["Switches to a narrower receive filter for the current mode.", "narrow bandwidth", "narrow rx filter"],
  SHIFT: ["Moves the receive passband without retuning the station.", "if shift", "filter shift", "passband shift"],
  WIDTH: ["Changes how wide the receive passband is without moving its center.", "filter width", "bandwidth", "bw", "if bandwidth", "passband width"],
  NOTCH: ["Manually cuts out a single interfering tone in the receive passband.", "manual notch", "heterodyne", "if notch"],
  DNF: ["Automatically suppresses steady interfering tones in received audio.", "digital notch filter", "auto notch", "heterodyne"],
  CONTOUR: ["Boosts or cuts a selected region within the receive passband.", "contour filter", "passband shape"],
  APF: ["Emphasizes the wanted CW tone in received audio.", "audio peak filter", "cw peaking filter"],
});
named("function", "Tuning & memories", {
  SPLIT: ["Uses different VFOs for receive and transmit. Check the transmit frequency before keying.", "split vfo", "dx split"],
  TXW: ["Lets you listen on the split transmit frequency while the key is held, without transmitting.", "tx watch", "listen tx"],
  QMB: ["Opens the quick memory bank for recalling saved frequencies.", "quick memory bank", "scratch memory"],
});
named("function", "Display", {
  SCOPE: ["Displays nearby signals across a range of frequencies.", "band scope", "spectrum display", "panadapter"],
});
named("function", "Messages", {
  SERIALDECREMENT: ["Steps the CW contest serial number back by one.", "contest number", "serial down"],
  PLAYBACKTX: ["Allows recorded messages to transmit instead of playing only for practice.", "tx playback", "playback transmit", "message send"],
  RECORDMESSAGE: ["Starts the process of saving a voice or CW message to a memory slot.", "record memory", "dvs record", "cw message record"],
  ...Object.fromEntries([1, 2, 3, 4, 5].map(n => [`MESSAGE${n}`, [
    `Plays stored message ${n}. Playback can transmit.`, `voice memory ${n}`, `cw memory ${n}`,
  ]])),
});
named("function", "CW", {
  SPEED: ["Adjusts the CW keyer speed in words per minute.", "key speed", "wpm", "cw speed"],
  ZEROIN: ["Helps align your tuning with the pitch of a received CW signal.", "zero beat", "cw spot", "cw tune"],
  PITCH: ["Sets the CW listening pitch and keying sidetone.", "cw tone", "sidetone"],
  KEYER: ["Switches the radio's built-in CW keyer on or off.", "electronic keyer", "paddle keyer"],
  BREAKIN: ["Enables the CW key to switch the radio from receive to transmit.", "bk in", "qsk", "semi break in"],
});
named("function", "FM & repeaters", {
  TONEDCS: ["Chooses whether FM uses a tone, a digital squelch code, or neither.", "td", "tone squelch", "tsql"],
  CTCSS: ["Selects the subaudible tone frequency used for FM access or squelch.", "pl tone", "tone frequency", "encode tone"],
  DCS: ["Selects the digital code used for FM access or squelch.", "digital coded squelch", "dc squelch"],
  REPEATERSHIFT: ["Chooses the direction of the transmit offset for a repeater.", "rpt shift", "rptr offset", "duplex"],
  REVERSE: ["Swaps the FM repeater input and output so you can listen on the input.", "repeater reverse", "repeater input"],
});
named("page", "MODS", {
  MODS: ["Opens the MODS grid without starting any tool.", "mods grid", "mod tools"],
});
named("tool", "MODS", {
  QTUNE: ["Requests a low-power tuning carrier. Using the shortcut can transmit immediately.", "quick tune", "tune carrier", "manual tuner"],
  SWEEP: ["Runs one sweep to measure SWR across frequencies. Using the shortcut can transmit.", "swr sweep", "antenna sweep", "swr scan"],
  PROFL: ["Opens the controls for saving or recalling operating profiles.", "profile", "profile recall", "operation settings"],
  PLOT: ["Opens the manual SWR plotting tool.", "swr plot", "manual swr", "swr graph"],
  PWR: ["Adjusts transmit power for the active TX band and mode (16-01 through 16-06) automatically.", "tx power", "dynamic power", "rf power", "watts", "hf 50 mhz power"],
  ECO: ["Toggles Eco backlight dimming between dark and awake, or opens the timeout picker in MODS.", "eco", "dim", "backlight", "dark", "battery", "power"],
  CWDEC: ["Toggles live CW send decoding on the sub-frequency row (Menu 19-10).", "cw decode", "morse decode", "cw send", "sidetone practice"],
  MODE: ["Opens Mode & Sideband Select (including per-band USB/LSB picker for SSB).", "mode select", "sideband", "usb lsb", "ssb bfo"],
  WSPR: ["Launches the standalone WSPR-2 beacon and band hopper (Menus 19-20..19-26). Can transmit RF automatically.", "wspr", "beacon", "band hopping", "propagation", "qrp"],
  SMAT: ["Launches the standalone SOTAmāt FT8 self-spotter (Menus 19-27..19-30). Can transmit RF automatically.", "sotamat", "sota", "pota", "ft8", "self-spot", "spotter"],
  EQ: ["Opens the 6-cell RX Parametric Equalizer preset picker (OFF, VOICE, CW, DX, USR1, USR2; edit curves in Menu 19-31).", "rx eq", "equalizer", "parametric eq", "peq", "audio"],
});

function metadataFor(action) {
  const key = keyOf(action);
  const entry = metadata.get(key);
  if (!entry) throw new Error(`Missing preset action metadata: ${key}.`);
  return entry;
}

export function actionInfo(action) {
  const { category, description } = metadataFor(action);
  return { category, description };
}

export function actionSearchTags(action) {
  return [...metadataFor(action).aliases];
}

const words = text => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];

function oneEditApart(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length > b.length) [a, b] = [b, a];
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length !== b.length) return a.slice(i) === b.slice(i + 1);
  if (i === a.length) return false;
  return a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

function tokenScore(token, word) {
  if (token === word) return 4;
  // A partial or mistyped number must not select a different menu row or band.
  if (/\d/.test(token) || /\d/.test(word)) return 0;
  if (word.startsWith(token)) return 3;
  if (token.length >= 4 && oneEditApart(token, word)) return 2;
  // Common compressed spellings (pwr, spd) keep the first letter and omit at most two.
  if (token.length < 3 || token[0] !== word[0] || word.length - token.length > 2) return 0;
  let matched = 0;
  for (const letter of word) if (letter === token[matched]) matched++;
  return matched === token.length ? 1 : 0;
}

export function searchActions(actions, query) {
  const trimmed = query.trim();
  const tokens = words(query);
  if (!tokens.length) return [...actions];
  const phrase = tokens.join(" ");
  const pairMatch = /^(\d{1,2})[-.\s]+(\d{1,2})$/.exec(trimmed);
  const normalizedMenu = pairMatch ? `${two(Number(pairMatch[1]))} ${two(Number(pairMatch[2]))}` : null;
  const ranked = [];
  for (const action of actions) {
    const id = words(action.id);
    const labels = (action.label ?? "").split(" · ").map(words);
    const aliases = metadataFor(action).aliases.map(words);
    let score = 0;
    if (normalizedMenu) {
      if (action.type === "menu" && id.join(" ") === normalizedMenu) score = 7;
    } else if (phrase === id.join(" ") || (action.type === "menu" && phrase === id.join(""))) score = 7;
    else if (action.type === "menu" && /^\d{1,3}$/.test(trimmed) && id.join("").startsWith(trimmed)) score = 4;
    else if (labels.some(label => phrase === label.join(" "))) score = 6;
    else if (aliases.some(alias => phrase === alias.join(" "))) score = 5;
    else {
      // Require all terms; a match may combine an ID, panel label and aliases.
      const candidates = new Set([...id, ...labels.flat(), ...aliases.flat()]);
      let total = 0;
      for (const token of tokens) {
        let best = 0;
        for (const word of candidates) best = Math.max(best, tokenScore(token, word));
        // Keep plain-language matches below even compressed names and aliases.
        if (!best && token.length >= 4 && /^[a-z]+$/.test(token) &&
            words(metadataFor(action).description).some(word => word.startsWith(token))) best = 0.5;
        if (!best) { total = 0; break; }
        total += best;
      }
      score = total / tokens.length;
    }
    if (!score) continue;
    const idMatch = tokens.length === 1 && id.length === 1 ? tokenScore(tokens[0], id[0]) : 0;
    const labelPhrase = labels.some(label => ` ${label.join(" ")} `.includes(` ${phrase} `)) ? 1 : 0;
    const labelWords = labels.flat();
    let labelMatch = 0;
    for (const token of tokens) {
      let best = 0;
      for (const word of labelWords) best = Math.max(best, tokenScore(token, word));
      labelMatch += best;
    }
    ranked.push({ action, score, idMatch, labelPhrase, labelMatch });
  }
  return ranked
    .sort((a, b) => b.score - a.score || b.idMatch - a.idMatch || b.labelPhrase - a.labelPhrase || b.labelMatch - a.labelMatch)
    .map(({ action }) => action);
}
