"""The single fixed N1RWJ PANEL 01-01 source link. No user-supplied sections."""

import re
import subprocess

from . import splashproof as proof
from .h8cc import ROOT, compile_c

UNITS = {
    "boot.o": "c/panel_boot_h8.c",
    "legend.o": "c/panel_legend_h8.c",
    "title.o": "c/panel_title_h8.c",
    "indicator.o": "c/panel_indicator_h8.c",
    "tiles.o": "c/panel_tiles_h8.c",
}
HEADERS = ("c/panel_letters.h", "c/panel_splash.h")
LINKER = "c/panel_callsign_h8.x"
# Original objects and relocated loadable sections, not ranges to discover by
# looking for erased storage. The blank-view change is one pointer, not code.
OWNERS = {
    ".blank_view": "tiles.o",
    ".voltage": "tiles.o",
    ".ink": "tiles.o",
    ".panel_logo": "boot.o",
    ".panel_fill": "boot.o",
    ".panel_black": "boot.o",
    ".legend": "legend.o",
    ".volts": "legend.o",
    ".caption": "title.o",
    ".show": "indicator.o",
    ".hide": "indicator.o",
    ".phase_render": "indicator.o",
    ".phase_flush": "indicator.o",
}
LAYOUT = {
    ".blank_view": (
        0x1FDC,
        4,
        "bc2522a90c4998649c07d7b3c79071a79139129199688fe2d68936224bc09fdc",
    ),
    ".panel_logo": (
        0x219C,
        38,
        "b0eb508d31be6b5e9171f221ce4210130c440c8ddc89f54a982429492f0c1feb",
    ),
    ".legend": (
        0x21C4,
        130,
        "52d22ddb4855abebcd7af38c14ef5e866858203233af69d0a15d25487005f7e6",
    ),
    ".volts": (
        0x2246,
        24,
        "2c01ebc4582e813cbcd51d762d7f2c49c358dfefb9ee0d40d3b721fbf0e4e246",
    ),
    ".caption": (
        0x225E,
        66,
        "e364976d89aca4a36e52b09e41f5d52d90562804f930e26a6048cf5d9a11e20a",
    ),
    ".show": (
        0x22DC,
        20,
        "93e86f0f9054ac73bd008347d34faa06080197d7819d569a17710f4bbfc1e612",
    ),
    ".phase_render": (
        0x22F0,
        16,
        "2a8b4fb8f99a37cb1ec1de07ffaf8163941b53cee60ed6acc0d51b81de32c8e4",
    ),
    ".hide": (
        0x2300,
        28,
        "efa4af7fdb492c933f4112a9360057be360208ab2ae1b63278786978f73b8461",
    ),
    ".phase_flush": (
        0x231C,
        6,
        "dc28c16a67deb59aa00af6564fa870ed43a895758233d1bb709ad50ab9f721d3",
    ),
    ".panel_black": (
        0x5B88,
        16,
        "db5aca03533b0f23c099b8367f6fbf002c8428871168d45f126ea1a6fa7dbdde",
    ),
    ".panel_fill": (
        0x5BA6,
        20,
        "5afeea2231529fe41e4e58404990b315caa33e94f19956324921e3653f63bc9a",
    ),
    ".voltage": (
        0x9F70,
        11,
        "fd823177fc73139aead45faa2b4020bfcfdbe9f0429f69979f82b52c7c34c86e",
    ),
    ".ink": (
        0x9F7C,
        25,
        "deb45637a2167567242fc9416b1dbf0bd3af8a76f95dd6c00f91ee097272cc52",
    ),
}
DECODED = "2fe8713a0da94c18aa50aad01cb1eb2396bb5cc30394131a91f407ad62973a03"
PACKED = "ede9d8293547aebe79f3599bb0e92ffab922e6ed6e22817a17f9e836e42e7872"
FONT_VIEW, OFF_TILE, OFF_END = 0x6510, 0x9F70, 0x9F99


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def check_map(parts, link_map):
    require(
        set(parts) == set(OWNERS) == set(LAYOUT), "unexpected callsign loadable section"
    )
    mapped = [
        (n, int(a, 16), int(z, 16), obj)
        for n, a, z, obj in re.findall(
            r"^[ \t]+(\.\S+)[ \t]+(0x[\da-f]+)[ \t]+(0x[\da-f]+)[ \t]+(\S+\.o)[ \t]*$",
            link_map,
            re.M,
        )
        if n in LAYOUT
    ]
    require(
        sorted(mapped)
        == sorted((n, a, z, OWNERS[n]) for n, (a, z, _) in LAYOUT.items()),
        "wrong callsign object map contribution",
    )
    for name, section in parts.items():
        require(
            (section.address, len(section.data), proof.digest(section.data))
            == LAYOUT[name],
            f"wrong fixed linked bytes: {name}",
        )
        is_data = OWNERS[name] == "tiles.o"
        require(
            "READONLY" in section.flags
            and ("CODE" in section.flags) != is_data
            and ("DATA" in section.flags) == is_data,
            "wrong display section type",
        )
    return mapped


def build(t, bindir, docker):
    root = t / "source"
    hashes = {}
    for path in (*UNITS.values(), *HEADERS, LINKER):
        data = (ROOT / path).read_bytes()
        dest = root / path
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        hashes[path] = proof.digest(data)
    objects = {}
    for obj, path in UNITS.items():
        compile_c(
            path,
            t / obj,
            bindir,
            docker,
            root=root,
            headers=HEADERS,
            defines=("PANEL_SPLASH_CALLSIGN",),
        )
        objects[obj] = proof.digest((t / obj).read_bytes())
    subprocess.run(
        [
            bindir / "h8300-elf-ld",
            "-m",
            "h8300sxelf",
            "--relax",
            "-Map",
            "callsign.map",
            "-T",
            root / LINKER,
            "-o",
            "callsign.elf",
            *UNITS,
        ],
        cwd=t,
        check=True,
    )
    parts = proof.sections(bindir, t / "callsign.elf")
    mapped = check_map(parts, (t / "callsign.map").read_text())
    require(
        all(proof.digest((root / k).read_bytes()) == v for k, v in hashes.items())
        and all(proof.digest((t / k).read_bytes()) == v for k, v in objects.items()),
        "callsign input changed during link",
    )
    return parts, {
        "sources": hashes,
        "objects": objects,
        "defines": ["PANEL_SPLASH_CALLSIGN"],
        "linker_script": LINKER,
        "link_map_sections": mapped,
    }


def audit_assets(image):
    """Check the known consumers and extent of the data being represented.

    The only 24/32-bit literal anywhere in stock pointing inside the old tile
    is the off descriptor. The other 16-bit sequence straddles instructions.
    This isn't a proof about every possible computed pointer on a radio.
    """
    import struct

    descriptors = [struct.unpack_from(">BBIIBB", image, a) for a in (0x1FCA, 0x1FD6)]
    require(
        descriptors == [(2, 6, 0xFF2776, s, 41, 8) for s in (0x9F46, OFF_TILE)],
        "wrong registered indicator descriptor",
    )
    blank = image[OFF_TILE:OFF_END]
    require(
        blank == bytes(41)
        and all(image[0x9F46 : 0x9F46 + 41])
        and image[0x5C42 + 0x82 : 0x5C42 + 0x88] == bytes(range(98, 104))
        and FONT_VIEW == 0x6262 + 7 * 98
        and image[FONT_VIEW : FONT_VIEW + 42] == bytes(42),
        "blank indicator is not represented inside the mapped wide font",
    )
    for width, wanted in (
        (2, [(0x1FDE, OFF_TILE), (0x4C49, 0x9F73)]),
        (3, [(0x1FDD, OFF_TILE)]),
        (4, [(0x1FDC, OFF_TILE)]),
    ):
        hits = sorted(
            (m.start(), value)
            for value in range(OFF_TILE, OFF_END)
            for m in re.finditer(re.escape(value.to_bytes(width, "big")), image)
        )
        require(hits == wanted, "unexpected reference to the indicator data")
    return {
        "off_tile_columns": 41,
        "font_view": [FONT_VIEW, FONT_VIEW + 41],
        "font_indices": [98, 103],
        "off_referenced_by": 0x1FDC,
        "off_and_view_sha256": proof.digest(blank),
    }
