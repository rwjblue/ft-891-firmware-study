import { maxCheckerNameBytes, readExactly, serveChecker } from "./checker-batch.ts";
import { checkerGroups, validateCheckerGroups } from "./checker-groups.ts";

serveChecker(import.meta.dirname, () => {
  const groups = validateCheckerGroups(checkerGroups);
  // A uint32 LE name length and that many ASCII bytes precede the selected group's slots.
  const length = readExactly(4).readUInt32LE();
  if (length < 1 || length > maxCheckerNameBytes) throw new Error("invalid DSP group name length");
  // Unlike Node's ASCII decoder, latin1 cannot mask high bits into valid names.
  const group = readExactly(length).toString("latin1");
  const slots = groups.get(group);
  if (!slots) throw new Error("unknown DSP checker group");
  return { slots, responseHeader: { version: 2, group } };
});
