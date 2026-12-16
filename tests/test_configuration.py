import json
import tomllib
import unittest
from unittest.mock import patch

from tools import configuration as fk

VECTORS = json.loads((fk.DATA / "vectors.json").read_bytes())
POWER = (fk.DATA / VECTORS["exchange"]["preset"]).read_bytes()
CATALOG = fk.EXAMPLE


def document(config):
    return json.dumps({**json.loads(POWER), "configuration": config}).encode()


def wire(strings):
    return [s.encode("ascii") for s in strings]


class ConfigurationTests(unittest.TestCase):
    def test_only_change_shift_b(self):
        x = VECTORS["exchange"]
        desired = fk.preset(POWER, CATALOG)
        dest = ("FAV", "B")
        self.assertEqual(desired, {dest: "MENU:1603"})
        resources = fk.discover("C", wire(x["resources"]))
        probe, answer = wire(x["probe"])
        self.assertEqual(fk.match(probe, answer)[-1], "Y")
        before = fk.match(*wire(x["before"]))
        self.assertEqual(before, ("V", *dest, "MENU:1601"))

        def diff(read):
            return fk.plan(desired, resources, {dest: answer}, {dest: read}, CATALOG)

        self.assertEqual(diff(x["before"][1].encode()), wire(x["change"][:1]))
        effective = fk.match(*wire(x["change"]))
        self.assertEqual(effective, fk.match(*wire(x["verify"])))
        self.assertEqual(effective, ("V", *dest, desired[dest]))
        self.assertEqual(diff(x["verify"][1].encode()), [])

    def test_each_destination_and_action(self):
        for bank, slot, kind, key, request, response in VECTORS["bindings"]:
            with self.subTest(request=request):
                desired = fk.preset(
                    document({bank: {slot: {"type": kind, "id": key}}}), CATALOG
                )
                _, resource, target, value = fk.match(
                    request.encode(), response.encode()
                )
                dest = (resource, target)
                self.assertEqual(desired, {dest: value})
                writes = fk.plan(
                    desired,
                    {resource: 0xFFF},
                    {dest: f"FK01Q,{resource},{slot},{value},Y;".encode()},
                    {dest: f"FK01V,{resource},{slot},TOOL:NEW;".encode()},
                    CATALOG,
                )
                self.assertEqual(writes, [request.encode()])

    def test_unordered_json_before_version_specific_decoding(self):
        for outcome, text in VECTORS["presets"]:
            with self.subTest(text=text):
                if outcome == "OK":
                    fk.preset(text.encode(), CATALOG)
                elif outcome == "VERSION":
                    with (
                        patch.object(fk, "_bindings_v1") as decode,
                        self.assertRaises(fk.VersionError),
                    ):
                        fk.preset(text.encode(), CATALOG)
                    decode.assert_not_called()
                else:
                    self.assertEqual(outcome, "FORMAT")
                    with self.assertRaises(ValueError) as error:
                        fk.preset(text.encode(), CATALOG)
                    self.assertNotIsInstance(error.exception, fk.VersionError)
        self.assertEqual(
            fk.preset(POWER.rjust(16384), CATALOG), fk.preset(POWER, CATALOG)
        )
        for raw in (
            POWER.rjust(16385),
            POWER + b"\xff",
            b"\xef\xbb\xbf" + POWER,
            POWER.replace(b'"name":', b'"extra":'),
            POWER.replace(b'"FT-891"', b"NaN"),
        ):
            with self.assertRaises(ValueError):
                fk.preset(raw, CATALOG)

    def test_invalid_or_ambiguous_target(self):
        width = {"type": "function", "id": "WIDTH"}
        for config in [
            {},
            {"favorites": {}},
            {"favorites": {"A": None}},
            {"future": {"B": width}},
            {"favorites": {"Z": width}},
            {"plain": {"A": width}, "pages": {"P2B": width}},
            {"plain": {"A": width}, "modes": {"SSBB": width}},
            *(
                {"favorites": {"A": width, "B": action}}
                for action in [
                    {**width, "extra": 1},
                    {**width, "id": "NEW"},
                    {**width, "type": "other"},
                    {"type": "menu", "id": "1603"},
                    {"type": "menu", "id": "16-24"},
                ]
            ),
        ]:
            with self.subTest(config=config), self.assertRaises(ValueError):
                fk.preset(document(config), CATALOG)

    def test_frame_rejections_are_distinct(self):
        classes = {
            "VERSION": fk.VersionError,
            "STOCK": fk.StockRejection,
            "FORMAT": ValueError,
        }
        for direction, text, why in VECTORS["reject"]:
            with (
                self.subTest(text=text),
                patch.object(fk, "_payload", wraps=fk._payload) as decode,
            ):
                with self.assertRaises(ValueError) as caught:
                    fk.frame(text.encode(), reply=direction == "reply")
                self.assertIs(type(caught.exception), classes[why])
                if why == "VERSION":
                    decode.assert_not_called()

    def test_frame_boundaries(self):
        limits = VECTORS["limits"]
        write = limits["write"].encode()
        self.assertEqual(len(write), 46)
        fk.match(write, write.replace(b"01W", b"01V"))
        self.assertEqual(len(limits["reply"]), 56)
        fk.match(limits["request"].encode(), limits["reply"].encode())
        # These are proposed ISR/handler vectors, not a simulation of stock dispatch.
        version, folded, at_cap, overflow = VECTORS["transport"]
        self.assertTrue(version[0].endswith(";"))
        self.assertLessEqual(len(version[0]), 54)
        with self.assertRaises(fk.VersionError):
            fk.frame(version[0].encode(), reply=False)
        fk.match(folded[0].upper().encode(), folded[1].encode())
        self.assertEqual([len(at_cap[0]), len(overflow[0])], [54, 55])
        self.assertEqual(overflow[1], "?;")
        for request, response in [version, at_cap]:
            with self.assertRaises(ValueError):
                fk.frame(request.encode(), reply=False)
            self.assertEqual(fk.frame(response.encode(), reply=True)[0], "E")

    def test_discovery_must_finish(self):
        self.assertEqual(fk.discover("C", [b"FK01C,00,END;"]), {})
        self.assertEqual(
            fk.discover("C", [b"FK01C,00,NEW,001,01;", b"FK01C,01,END;"]), {"NEW": 1}
        )
        for request, replies in VECTORS["badLists"]:
            with self.subTest(replies=replies), self.assertRaises(ValueError):
                fk.discover(request, wire(replies))

    def test_one_denial_blocks_whole_plan_but_live_policy_beats_cache(self):
        case = VECTORS["blocked"]
        desired = fk.preset(document(case["configuration"]), CATALOG)
        grid, tool = ("PAGES", "P1A"), ("PAGES", "P1B")
        resources = fk.discover("C", wire(case["resources"]))
        for dest, allowed in [(grid, True), (tool, False)]:
            listing = fk.discover("A,PAGES," + dest[1], wire(case["slots"][dest[1]]))
            self.assertEqual(listing, {desired[dest]: allowed})
        probes = dict(zip([grid, tool], wire(case["probes"]), strict=True))
        reads = dict(zip([grid, tool], wire(case["reads"]), strict=True))
        with self.assertRaisesRegex(ValueError, "cannot assign"):
            fk.plan(desired, resources, probes, reads, CATALOG)
        with self.assertRaisesRegex(ValueError, "VALUE"):
            fk.match(case["request"].encode(), case["error"].encode())
        probes[tool] = probes[tool].replace(b",N;", b",Y;")
        self.assertFalse(CATALOG.offline_assignable["TOOL:PROFL"])
        self.assertEqual(len(fk.plan(desired, resources, probes, reads, CATALOG)), 2)
        for bad in [
            b"",
            b"?;",
            b"FK01Q,PAGES,P1B,PAGE:MODS,Y;",
            b"FK01Q,PAGES,P1A,TOOL:OTHER,Y;",
            b"FK01Q,PAGES,P1A,PAGE:MODS,N;",
        ]:
            with self.assertRaises(ValueError):
                fk.plan(desired, resources, {**probes, grid: bad}, reads, CATALOG)
        with self.assertRaisesRegex(ValueError, "missing destination"):
            fk.plan(desired, {"PAGES": 0x038}, probes, reads, CATALOG)

    def test_full_stock_registry_and_momentary_favorites(self):
        stock = CATALOG.actions
        self.assertEqual(len([k for k in stock if k[0] == "menu"]), 159)
        funcs = [v for (kind, _), v in stock.items() if kind == "function"]
        self.assertCountEqual(funcs, [f"FUNC:{i:02}" for i in range(43)])
        self.assertEqual(
            CATALOG.fav_excluded, {"FUNC:18", "FUNC:19", "FUNC:41", "FUNC:42"}
        )
        dest = ("FAV", "A")
        for key in ("MOX", "TXW", "ATASUP", "ATASDOWN"):
            action = {"type": "function", "id": key}
            value = stock["function", key]
            with (
                self.subTest(key=key),
                self.assertRaisesRegex(ValueError, "invalid binding"),
            ):
                fk.preset(document({"favorites": {"A": action}}), CATALOG)
            self.assertEqual(
                fk.preset(document({"plain": {"A": action}}), CATALOG),
                {("KEYS", "A"): value},
            )
            with self.assertRaisesRegex(ValueError, "invalid binding"):
                fk.plan(
                    {dest: value},
                    {"FAV": 7},
                    {dest: f"FK01Q,FAV,A,{value},Y;".encode()},
                    {dest: b"FK01V,FAV,A,FUNC:10;"},
                    CATALOG,
                )

    def test_injected_registry(self):
        manifest = tomllib.loads((fk.DATA / "actions.toml").read_text(encoding="utf-8"))
        entry = {"type": "tool", "id": "EXAMPLE", "label": "TEST"}
        manifest["actions"].append(entry)
        catalog = fk.registry(manifest)
        self.assertFalse(catalog.offline_assignable["TOOL:EXAMPLE"])
        raw = document({"pages": {"P2C": {"type": "tool", "id": "EXAMPLE"}}})
        self.assertEqual(fk.preset(raw, catalog), {("PAGES", "P2C"): "TOOL:EXAMPLE"})
        manifest["actions"].append({**entry, "label": "OTHER"})
        with self.assertRaises(ValueError):
            fk.registry(manifest)
