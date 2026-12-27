"""Copies images for the manual: python3 images.py FROM TO, names (relative to FROM) on stdin, one per line.
A PNG becomes a lossless WebP with at most 256 colours (screens have few colours); an SVG is copied."""
import os, shutil, sys
from concurrent.futures import ProcessPoolExecutor
from PIL import Image, ImageChops

source, target = sys.argv[1], sys.argv[2]
SEEN = 30  # a deviation (0-255) in a block of 4x4 pixels that the eye notices
OFF = 24  # a pixel further off than this gets a colour from the second palette
RARE = 48  # the size of that palette


def few_colours(image, n):
    return image.quantize(n, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).convert('RGB')


def deviation(a, b):
    red, green, blue = ImageChops.difference(a, b).split()
    return ImageChops.lighter(ImageChops.lighter(red, green), blue)


# One palette goes to the colours of the large areas, and small icons fade: a green tree turns brown. So where that shows,
# the pixels that are far off get a palette of their own.
def reduce_colours(image):
    result = few_colours(image, 256)
    if deviation(image.reduce(4), result.reduce(4)).getextrema()[1] <= SEEN:
        return result
    result = few_colours(image, 256 - RARE)
    off = [i for i, d in enumerate(deviation(image, result).getdata()) if d > OFF]
    before, after = list(image.getdata()), list(result.getdata())
    line = Image.new('RGB', (len(off), 1))
    line.putdata([before[i] for i in off])
    for i, colour in zip(off, few_colours(line, RARE).getdata()):
        after[i] = colour
    result.putdata(after)
    return result


def convert(name):
    src, dst = os.path.join(source, name), os.path.join(target, name)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    if not name.endswith('.png'):
        shutil.copyfile(src, dst)
        return
    image = Image.open(src).convert('RGB')
    if image.getcolors(256) is None:
        image = reduce_colours(image)
    image.save(dst[:-4] + '.webp', lossless=True, quality=100, method=6)


if __name__ == '__main__':
    with ProcessPoolExecutor() as pool:
        list(pool.map(convert, sys.stdin.read().split('\n')))
