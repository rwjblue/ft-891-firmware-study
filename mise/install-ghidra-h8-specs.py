"""Register alternate H8SX defaults in the dedicated Ghidra install only."""

import sys
import xml.etree.ElementTree as ET
from pathlib import Path


def install(languages):
    ldefs = languages / "h8.ldefs"
    definitions = ET.parse(ldefs)
    language = definitions.find("./language[@id='h8sx:BE:32:advanced']")
    gcc = language.find("compiler[@id='default']")
    original = languages / gcc.attrib["spec"]

    # The default belongs to the compiler spec, not to the program's options.
    # Promote the module's existing prototypes without duplicating their ABI rules.
    index = list(language).index(gcc)
    for i, name in enumerate(("__regparam2", "__regparam3"), start=1):
        spec = ET.parse(original)
        root = spec.getroot()
        default = root.find("default_proto")
        prototype = root.find(f"prototype[@name='{name}']")
        root.remove(prototype)
        root.insert(list(root).index(default) + 1, default[0])
        default[:] = [prototype]

        filename = f"ft891_h8_{name.removeprefix('__')}.cspec"
        ET.indent(spec, space="  ")
        spec.write(languages / filename, encoding="UTF-8", xml_declaration=True)
        language.insert(
            index + i,
            ET.Element("compiler", name=f"Renesas {name}", spec=filename, id=name),
        )

    ET.indent(definitions, space="  ")
    definitions.write(ldefs, encoding="UTF-8", xml_declaration=True)


if __name__ == "__main__":
    install(Path(sys.argv[1]))
