// JSON lines bridge for verify_preset_menu_cat.py. Keep all codecs in the browser module.
import { createInterface } from "node:readline";
import { menuValues, encodeMenuSet, decodeMenuReply } from "../../site/web/preset_menu_values.js";

const operations = {
  list: () => menuValues,
  encode: encodeMenuSet,
  decode: decodeMenuReply,
};
for await (const line of createInterface({ input: process.stdin })) {
  const [operation, ...args] = JSON.parse(line);
  const result = operations[operation](...args);
  if (result === undefined) throw new Error(`Unexpected undefined from ${operation}`);
  console.log(JSON.stringify(result));
}
