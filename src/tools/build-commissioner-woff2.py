#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["fonttools==4.69.1", "brotli==1.2.1"]
# ///
"""Build the self-hosted Commissioner 1.012 variable WOFF2 font and license file.

Usage:
  uv run src/tools/build-commissioner-woff2.py
  uv run src/tools/build-commissioner-woff2.py --zip /path/to/Commissioner_1.012.zip
"""

from __future__ import annotations

import argparse
import hashlib
import io
import os
import tempfile
import urllib.request
import zipfile
from pathlib import Path

from fontTools.subset import Options, Subsetter, parse_unicodes
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

COMMISSIONER_VERSION = "1.012"
RELEASE_URL = (
    "https://github.com/kosbarts/Commissioner/releases/download/1.012/Commissioner_1.012.zip"
)
RELEASE_SHA256 = "32ce19ee0517421d2c4c312fed8cf761ab2a6a12ed29957eaab7f790d6bdc46f"
TTF_MEMBER = (
    "Commissioner_1.012/Kostas_Bartsokas_Commissioner_1.012/"
    "fonts/variable/Commissioner[FLAR,VOLM,wght].ttf"
)
OFL_MEMBER = "Commissioner_1.012/Kostas_Bartsokas_Commissioner_1.012/OFL.txt"

UNICODE_RANGES = (
    "U+0020-007E,"
    "U+00A0-00FF,"
    "U+0100-017F,"
    "U+02BC,"
    "U+02C6,"
    "U+02DA,"
    "U+02DC,"
    "U+0304,"
    "U+0308,"
    "U+2007-200B,"
    "U+2010-2027,"
    "U+2030-205E,"
    "U+20AC,"
    "U+2122,"
    "U+2190-2193,"
    "U+2212,"
    "U+2215,"
    "U+221E"
)

OUTPUT_WOFF2_NAME = "commissioner-1.012-latin-ext.woff2"
OUTPUT_OFL_NAME = "COMMISSIONER-OFL.txt"
MAX_OUTPUT_BYTES = 48_000
EXPECTED_WEIGHT_CLASS = 400
EXPECTED_WGHT_AXIS = ("wght", 400.0, 400.0, 700.0)
EXPECTED_TNUM_WIDTH = 1356


def verify_sha256(path: Path, expected: str) -> None:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    actual = digest.hexdigest()
    if actual != expected:
        raise ValueError(
            f"SHA-256 mismatch for {path}: expected {expected}, got {actual}"
        )


def download_release(dest: Path) -> None:
    request = urllib.request.Request(
        RELEASE_URL,
        headers={"User-Agent": "LocalCardboard/build-commissioner-woff2"},
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        dest.write_bytes(response.read())


def atomic_write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
        os.chmod(tmp_name, 0o644)
        os.replace(tmp_name, path)
    except BaseException:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise


def build_woff2(raw_ttf: bytes) -> bytes:
    font = TTFont(io.BytesIO(raw_ttf), recalcTimestamp=False)
    # Force lazy gvar decompilation and re-serialize before subsetting; fontTools
    # raises KeyError('acute') if Subsetter runs directly on an instanced lazy gvar.
    list(font["gvar"].variations.keys())
    instanced = instantiateVariableFont(
        font,
        {"FLAR": 0, "VOLM": 0, "wght": (400, 700)},
    )
    instanced_buf = io.BytesIO()
    instanced.save(instanced_buf)
    instanced_buf.seek(0)

    subset_font = TTFont(instanced_buf, recalcTimestamp=False)
    options = Options(layout_features=["*"], flavor="woff2")
    subsetter = Subsetter(options=options)
    subsetter.populate(unicodes=parse_unicodes(UNICODE_RANGES))
    subsetter.subset(subset_font)
    subset_font.flavor = "woff2"

    out_buf = io.BytesIO()
    subset_font.save(out_buf)
    return out_buf.getvalue()


def assert_woff2(raw: bytes, label: str = OUTPUT_WOFF2_NAME) -> dict[str, object]:
    if len(raw) > MAX_OUTPUT_BYTES:
        raise AssertionError(
            f"{label} is {len(raw)} bytes, exceeding {MAX_OUTPUT_BYTES} byte limit"
        )

    font = TTFont(io.BytesIO(raw))
    version = font["name"].getDebugName(5) or ""
    if f"Version {COMMISSIONER_VERSION}" not in version:
        raise AssertionError(f"Unexpected version string: {version!r}")

    weight_class = font["OS/2"].usWeightClass
    if weight_class != EXPECTED_WEIGHT_CLASS:
        raise AssertionError(
            f"Expected OS/2.usWeightClass == {EXPECTED_WEIGHT_CLASS}, got {weight_class}"
        )

    axes = [
        (axis.axisTag, axis.minValue, axis.defaultValue, axis.maxValue)
        for axis in font["fvar"].axes
    ]
    if axes != [EXPECTED_WGHT_AXIS]:
        raise AssertionError(f"Expected fvar axes [{EXPECTED_WGHT_AXIS}], got {axes}")

    cmap = font.getBestCmap()
    hmtx = font["hmtx"].metrics
    gsub = font["GSUB"].table
    tnum_lookups = sorted(
        {
            lookup_index
            for record in gsub.FeatureList.FeatureRecord
            if record.FeatureTag == "tnum"
            for lookup_index in record.Feature.LookupListIndex
        }
    )
    if not tnum_lookups:
        raise AssertionError("Missing GSUB tnum feature")

    tabular_widths: dict[str, int] = {}
    proportional_widths: dict[str, int] = {}
    for digit in "0123456789":
        glyph = cmap[ord(digit)]
        proportional_widths[digit] = hmtx[glyph][0]
        mapped = None
        for lookup_index in tnum_lookups:
            for subtable in gsub.LookupList.Lookup[lookup_index].SubTable:
                if glyph in subtable.mapping:
                    mapped = subtable.mapping[glyph]
                    break
            if mapped is not None:
                break
        if mapped is None:
            raise AssertionError(f"Digit {digit!r} ({glyph}) has no GSUB tnum mapping")
        tabular_widths[digit] = hmtx[mapped][0]

    unique_tabular = set(tabular_widths.values())
    if unique_tabular != {EXPECTED_TNUM_WIDTH}:
        raise AssertionError(
            f"Expected uniform tnum digit width {EXPECTED_TNUM_WIDTH}, got {tabular_widths}"
        )
    if len(set(proportional_widths.values())) <= 1:
        raise AssertionError(
            f"Expected proportional digit widths to vary, got {proportional_widths}"
        )

    return {
        "bytes": len(raw),
        "glyphs": len(font.getGlyphOrder()),
        "version": version,
        "usWeightClass": weight_class,
        "axes": axes,
        "tnumWidth": EXPECTED_TNUM_WIDTH,
    }


def main() -> None:
    default_out_dir = Path(__file__).resolve().parents[1] / "app" / "fonts"
    parser = argparse.ArgumentParser(
        description="Build the self-hosted Commissioner 1.012 variable WOFF2 font."
    )
    parser.add_argument(
        "--zip",
        type=Path,
        dest="zip_path",
        help="Path to an already-downloaded Commissioner_1.012.zip",
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=default_out_dir,
        help="Directory to write the WOFF2 and OFL files into",
    )
    args = parser.parse_args()

    with tempfile.TemporaryDirectory(prefix="commissioner-build-") as tmp_dir:
        if args.zip_path is not None:
            zip_path = args.zip_path
        else:
            zip_path = Path(tmp_dir) / "Commissioner_1.012.zip"
            download_release(zip_path)

        verify_sha256(zip_path, RELEASE_SHA256)

        with zipfile.ZipFile(zip_path) as archive:
            raw_ttf = archive.read(TTF_MEMBER)
            ofl_bytes = archive.read(OFL_MEMBER)

    woff2_bytes = build_woff2(raw_ttf)
    woff2_path = args.out_dir / OUTPUT_WOFF2_NAME
    ofl_path = args.out_dir / OUTPUT_OFL_NAME

    summary = assert_woff2(woff2_bytes, str(woff2_path))

    atomic_write(woff2_path, woff2_bytes)
    atomic_write(ofl_path, ofl_bytes)

    print(
        f"Built {woff2_path} ({summary['bytes']} B, {summary['glyphs']} glyphs, "
        f"{summary['version']}, usWeightClass={summary['usWeightClass']}, "
        f"axes={summary['axes']}, tnum={summary['tnumWidth']} upm) and {ofl_path}"
    )


if __name__ == "__main__":
    main()
