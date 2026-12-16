"""Offline validators for FT-891 button presets and individual FK frames."""

import argparse
import json
import re
import tomllib
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data/configuration/v1"
SCHEMA = json.loads((ROOT / "site/web/schemas/ft-891-preset-v1.json").read_bytes())
BANKS = SCHEMA["properties"]["configuration"]["properties"]
MAX_FILE = 16384
MAX_REQUEST = 46
MAX_REPLY = 56
Destination = tuple[str, str]


class VersionError(ValueError):
    """An FK frame or JSON document lacks a supported version."""


class StockRejection(ValueError):
    """Stock CAT rejected a command, possibly before dispatch."""


@dataclass(frozen=True)
class Catalog:
    resources: dict[str, str]
    actions: dict[tuple[str, str], str]
    fav_excluded: frozenset[str]
    offline_assignable: dict[str, bool]

    def check_binding(self, resource: str, value: str) -> None:
        if value not in self.actions.values() or (
            resource == "FAV" and value in self.fav_excluded
        ):
            raise ValueError(f"invalid binding: {value}")


def registry(manifest) -> Catalog:
    stock = manifest["stock"]
    actions = {
        ("menu", f"{section:02}-{row:02}"): f"MENU:{section:02}{row:02}"
        for section, count in enumerate(stock["menu_counts"], 1)
        for row in range(1, count + 1)
    }
    for name, code in stock["functions"].items():
        actions["function", name] = f"FUNC:{code:02}"
    excluded = frozenset(f"FUNC:{n:02}" for n in stock["fav_excluded"])
    offline = {}
    for entry in manifest.get("actions", []):
        kind, key = entry["type"], entry["id"]
        allowed = entry.get("assignable", False)
        if (
            kind not in ("tool", "page")
            or not re.fullmatch(r"[A-Z][A-Z0-9]{0,17}", key)
            or (kind, key) in actions
            or type(allowed) is not bool
        ):
            raise ValueError(f"invalid or duplicate declaration: {kind}:{key}")
        token = f"{kind.upper()}:{key}"
        actions[kind, key] = token
        offline[token] = allowed
    return Catalog(manifest["resources"], actions, excluded, offline)


EXAMPLE = registry(tomllib.loads((DATA / "actions.toml").read_text(encoding="utf-8")))


def _unique(pairs):
    result = {}
    for name, value in pairs:
        if name in result:
            raise ValueError(f"duplicate key: {name}")
        result[name] = value
    return result


def _non_json(token):
    raise ValueError(f"invalid JSON number: {token}")


def _check_unicode(doc):
    # JSON escapes can introduce lone surrogates even in valid UTF-8 input.
    stack = [doc]
    while stack:
        value = stack.pop()
        if isinstance(value, str):
            value.encode("utf-8")
        elif isinstance(value, dict):
            stack.extend(value)
            stack.extend(value.values())
        elif isinstance(value, list):
            stack.extend(value)


def preset(raw: bytes, catalog: Catalog) -> dict[Destination, str]:
    """Parse the JSON envelope before handing any fields to the v1 decoder."""
    if len(raw) > MAX_FILE:
        raise ValueError("oversized preset")
    try:
        doc = json.loads(
            raw.decode("utf-8"), object_pairs_hook=_unique, parse_constant=_non_json
        )
    except RecursionError as exc:
        raise ValueError("excessive nesting") from exc
    _check_unicode(doc)
    version = doc.get("protocolVersion") if isinstance(doc, dict) else None
    if type(version) not in (int, float) or version != 1:
        raise VersionError("unsupported protocolVersion")
    return _bindings_v1(doc, catalog)


def _bindings_v1(doc, catalog):
    if doc.pop("$schema", SCHEMA["$id"]) != SCHEMA["$id"]:
        raise ValueError("wrong preset schema")
    if doc.keys() != set(SCHEMA["required"]) or doc["radio"] != "FT-891":
        raise ValueError("unexpected fields or radio")
    name = doc["name"]
    if not isinstance(name, str) or not 1 <= len(name) <= 80:
        raise ValueError("invalid name")
    config = doc["configuration"]
    if not isinstance(config, dict) or not config:
        raise ValueError("empty configuration")
    if "plain" in config and ("pages" in config or "modes" in config):
        raise ValueError("conflicting plain key layouts")
    bindings = {}
    for section, entries in config.items():
        if section not in BANKS or not isinstance(entries, dict) or not entries:
            raise ValueError(f"unknown or empty bank: {section}")
        for slot, action in entries.items():
            if slot not in BANKS[section]["propertyNames"]["enum"]:
                raise ValueError(f"unknown slot: {slot}")
            if section == "pages" and "modes" in config and slot.startswith("P1"):
                raise ValueError("page 1 is owned by modes")
            if not isinstance(action, dict) or action.keys() != {"type", "id"}:
                raise ValueError("expected one action")
            kind, key = action["type"], action["id"]
            if (
                not isinstance(kind, str)
                or not isinstance(key, str)
                or (kind, key) not in catalog.actions
            ):
                raise ValueError("unknown action")
            resource = catalog.resources[section]
            value = catalog.actions[kind, key]
            catalog.check_binding(resource, value)
            bindings[resource, slot] = value
    return bindings


# The wire grammar does not depend on this client's installed tools.
RESOURCE = r"[A-Z][A-Z0-9]{0,7}"
DEST = RESOURCE + r",[A-Z][A-Z0-9]{0,5}"
DYNAMIC = r"(?:PAGE|TOOL):[A-Z][A-Z0-9]{0,17}"
VALUE = rf"(?:MENU:[0-9]{{4}}|FUNC:[0-9]{{2}}|{DYNAMIC})"
REQUEST = {
    "C": r"[0-9]{2}",
    "A": DEST + r",[0-9]{3}",
    "Q": DEST + "," + VALUE,
    "R": DEST,
    "W": DEST + "," + VALUE,
}
REPLY = {
    "C": rf"[0-9]{{2}},(?:END|{RESOURCE},[0-9A-F]{{3}},[0-9]{{2}})",
    "A": DEST + rf",[0-9]{{3}},(?:END|{DYNAMIC},[YN],[0-9]{{3}})",
    "Q": DEST + "," + VALUE + ",[YN]",
    "V": DEST + "," + VALUE,
    "E": r"VERSION|FORMAT|RESOURCE|SLOT|CURSOR|VALUE|BUSY|SAVE",
}


def _payload(raw, reply):
    grammar = REPLY if reply else REQUEST
    if len(raw) > (MAX_REPLY if reply else MAX_REQUEST) or not raw.endswith(b";"):
        raise ValueError("oversized or unterminated frame")
    op, _, fields = raw[4:-1].decode("ascii").partition(",")
    if op not in grammar or not re.fullmatch(grammar[op], fields):
        raise ValueError("invalid frame")
    return (op, *fields.split(","))


def frame(raw: bytes, *, reply: bool) -> tuple[str, ...]:
    """Validate canonical sender spelling, not the stock ISR's case-folded copy."""
    if reply and raw == b"?;":
        raise StockRejection("stock CAT rejection")
    if not raw.startswith(b"FK"):
        raise ValueError("expected an FK frame")
    if raw[2:4] != b"01":
        raise VersionError("expected FK01")
    return _payload(raw, reply)


def match(request: bytes, response: bytes) -> tuple[str, ...]:
    """Validate the reply to a single outstanding request, including cursor progress."""
    op, *args = frame(request, reply=False)
    result = frame(response, reply=True)
    if result[0] == "E":
        raise ValueError(result[1])
    expected = "V" if op in ("R", "W") else op
    if result[: len(args) + 1] != (expected, *args):
        raise ValueError("wrong reply, destination, value or cursor")
    if (
        op in ("C", "A")
        and result[-1] != "END"
        and int(result[-1]) != int(args[-1]) + 1
    ):
        raise ValueError("cursor did not advance by one")
    return result


def discover(request: str, replies: list[bytes]) -> dict[str, int]:
    """C returns resource masks; A,res,slot returns dynamic actions with 1=Y, 0=N."""
    cursor = "00" if request == "C" else "000"
    entries = {}
    for index, reply in enumerate(replies):
        row = match(f"FK01{request},{cursor};".encode("ascii"), reply)
        if row[-1] == "END":
            if index + 1 != len(replies):
                raise ValueError("trailing rows")
            return entries
        key, field = row[-3:-1]
        if key in entries:
            raise ValueError("duplicate listing")
        if request == "C":
            mask = int(field, 16)
            if not mask:
                raise ValueError("empty resource")
            entries[key] = mask
        else:
            entries[key] = int(field == "Y")
        cursor = row[-1]
    raise ValueError("incomplete discovery")


def plan(bindings, resources, probes, reads, catalog: Catalog) -> list[bytes]:
    """Propose a diff from complete Q and R replies keyed by destination. No I/O."""
    slots = {
        catalog.resources[name]: bank["propertyNames"]["enum"]
        for name, bank in BANKS.items()
    }
    writes = []
    for dest, value in sorted(bindings.items()):
        resource, slot = dest
        if slot not in slots.get(resource, ()) or not resources.get(resource, 0) & (
            1 << slots[resource].index(slot)
        ):
            raise ValueError(f"missing destination: {dest}")
        catalog.check_binding(resource, value)
        target = f"{resource},{slot}".encode("ascii")
        change = target + b"," + value.encode("ascii") + b";"
        if match(b"FK01Q," + change, probes.get(dest, b""))[-1] != "Y":
            raise ValueError(f"cannot assign {value} to {dest}")
        current = match(b"FK01R," + target + b";", reads.get(dest, b""))[-1]
        if value != current:
            writes.append(b"FK01W," + change)
    return writes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kind", choices=("preset", "request", "reply"))
    parser.add_argument("input", help="preset filename or one literal CAT frame")
    args = parser.parse_args()
    try:
        if args.kind == "preset":
            with Path(args.input).open("rb") as source:
                bindings = preset(source.read(MAX_FILE + 1), EXAMPLE)
            for (resource, slot), value in sorted(bindings.items()):
                print(f"{resource},{slot} = {value}")
        else:
            fields = frame(args.input.encode("utf-8"), reply=args.kind == "reply")
            print(",".join(fields))
    except (OSError, ValueError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
