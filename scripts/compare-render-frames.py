import argparse
import json
import warnings
from pathlib import Path

from PIL import Image, ImageChops


def load_frame(path):
    with path.open("rb") as stream:
        header = stream.read(26)
    with Image.open(path, formats=["PNG", "TIFF"]) as source:
        if source.format == "PNG":
            supported = len(header) == 26 and header[12:16] == b"IHDR" and header[24] == 8
        else:
            bits = source.tag_v2.get(258, ())
            sample_format = source.tag_v2.get(339, (1,))
            supported = bool(bits) and all(bit == 8 for bit in bits) and all(kind == 1 for kind in sample_format)
        if not supported:
            raise ValueError("Expected an unsigned 8-bit PNG or TIFF frame")
        if getattr(source, "n_frames", 1) != 1:
            raise ValueError("Expected a single rendered frame")
        return source.convert("RGBA")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("reference", type=Path)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("tolerance", type=int)
    parser.add_argument("ignore_transparent_rgb", choices=("true", "false"))
    options = parser.parse_args()
    Image.MAX_IMAGE_PIXELS = 4096 * 4096
    warnings.simplefilter("error", Image.DecompressionBombWarning)
    reference = load_frame(options.reference)
    candidate = load_frame(options.candidate)
    if reference.size != candidate.size:
        raise ValueError(f"Frame dimensions differ: {reference.size} vs {candidate.size}")

    channels = ImageChops.difference(reference, candidate).split()
    if options.ignore_transparent_rgb == "true":
        keep = ImageChops.lighter(reference.getchannel("A"), candidate.getchannel("A")).point(lambda n: 255 if n else 0)
        channels = tuple(ImageChops.multiply(channel, keep) for channel in channels[:3]) + (channels[3],)
    maximum = channels[0]
    for channel in channels[1:]:
        maximum = ImageChops.lighter(maximum, channel)
    histogram = maximum.histogram()
    over = sum(histogram[options.tolerance + 1:])
    print(json.dumps({
        "width": reference.width, "height": reference.height, "tolerance": options.tolerance,
        "pixelsOverTolerance": over, "maxDifferenceByChannel": [c.getextrema()[1] for c in channels],
        "ignoreTransparentRgb": options.ignore_transparent_rgb == "true", "matches": over == 0
    }))


if __name__ == "__main__":
    main()
