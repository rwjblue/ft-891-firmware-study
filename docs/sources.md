# Inputs, provenance and evidence

| Source | Used for |
| --- | --- |
| [FT-891 Firmware Update Information, 2022-12-26](https://www.yaesu.com/Files/BB2B47AE-1018-01AF-FAE48FDCB1919193/FT-891%20Update%20Firmware%20Information%2012-26-22.pdf) | YAESU's version numbers and release dates. MAIN and DSP are dated 2022-12-26; PANEL 01-01 is dated 2017-09-06 and was carried in the later bundle. |
| [FT-891 product/download page](https://www.yaesu.com/product-detail.aspx?Model=FT-891) · [December 2022 ZIP at Yaesu](https://www.yaesu.com/Files/BB2B47AE-1018-01AF-FAE48FDCB1919193/FT-891_Firmware_Update_2022_12.zip) | Source for the operator's own local archive. Nothing in CI fetches it. |
| [Firmware Upgrade Manual, 2212-C](https://www.yaesu.com/Files/BB2B47AE-1018-01AF-FAE48FDCB1919193/FT-891_Firmware_Ver_Up_Manual_ENG_2212-C.pdf) | Important Notes (p. 1), version displays and distribution filenames (p. 2). Yaesu's notes prohibit modification, reverse engineering, decompiling and redistribution of its software. Consult the terms applicable to your copy. This project's MIT license grants no rights to Yaesu material. |
| [English Operating Manual, EH065H201 1611A-BO](https://www.yaesu.com/Files/4CB893D7-1018-01AF-FA97E9E9AD48B50C/FT-891_OM_ENG_EH065H201_1611A-BO-2.pdf) · [Advance Manual, 1806-F](https://www.yaesu.com/Files/4CB893D7-1018-01AF-FA97E9E9AD48B50C/FT-891_Advance_Manual_ENG_1806-F.pdf) | Operator controls, labels and printed page numbers. We reference the manuals rather than hosting them. |
| [fventuri/ft891-internals](https://github.com/fventuri/ft891-internals/tree/156933cc63c55f244a45c2d22953d5cfb19d82d6) · [fventuri/891flash](https://github.com/fventuri/891flash/tree/80c6c2838abe86ac4e0b9ad85d46b2265f705943) | Prior MAIN/PANEL research and the distinction between distribution files and decoded images. No code or firmware from either project is vendored here. |

## What the commands accept

`inventory` reads the ZIP as-is. It checks the outer SHA-256, then independently checks each of the three named firmware members without extracting them. It reports size/hash mismatches, missing and duplicate members. A repacked ZIP can contain three identical images while not being the same archive; the command reports those facts separately and returns nonzero. Measured hashes are in the [release profile](../data/stock-2022-12.toml); they are **not** a vendor signature.

The UI and CW studies expect a **decoded 393,216-byte MAIN image**, not the ZIP, the update wrapper (`.SFL`), the DSP `.dat`, PANEL, or an already modified image. If you already use 891flash, this is its offline `ft891patch decode` MAIN output. The PANEL image is the same size, so the file's name or length alone is not enough. All study commands are offline and read-only.

Evidence in this study is identified as **manual** (what the manufacturer documents), **stock binary** (a value or path that can be checked against this exact image), **CPU observation** (what happened with a specified starting state), or **bench** (what someone measured on hardware). In the [firmware map](firmware-map.md), **upstream** means a claim from another project that has not been independently checked here. Do not promote one category to another without new evidence.
