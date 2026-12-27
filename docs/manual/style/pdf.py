"""python3 pdf.py IN.html OUT.pdf: the printed manual with WeasyPrint.
WeasyPrint stores every PNG or WebP as 24-bit colour. The screens in the manual have at most 256 colours, and stored with
a palette they take less than half the space without losing anything; hence the replacement of one method below. When a
later WeasyPrint has no such method any more, the PDF is still correct, only larger."""
import io, struct, sys
import pydyf
import weasyprint
from weasyprint import images
from PIL import Image

original = getattr(images.RasterImage, 'get_x_object', None)


def png_parts(data):
    """(bits per sample, compressed data) of a PNG file."""
    at, idat, bits = 8, [], 8
    while at < len(data):
        length, = struct.unpack('!I', data[at:at + 4])
        kind, body = data[at + 4:at + 8], data[at + 8:at + 8 + length]
        if kind == b'IHDR':
            bits = body[8]
        elif kind == b'IDAT':
            idat.append(body)
        at += length + 12
    return bits, b''.join(idat)


def with_palette(self, interpolate, dpi_ratio):
    if self.format == 'PNG' and self.mode == 'RGB' and dpi_ratio == 1:
        image = Image.open(io.BytesIO(self.image_data.data)).convert('RGB')
        if image.getcolors(256) is not None:
            small = image.quantize(256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
            if small.convert('RGB').tobytes() == image.tobytes():
                out = io.BytesIO()
                small.save(out, format='PNG', optimize=True)
                bits, data = png_parts(out.getvalue())
                palette = bytes(small.getpalette()[:3 * 2 ** bits]).ljust(3, b'\0')
                return pydyf.Stream([self.cache_image_data(data)], pydyf.Dictionary({
                    'Type': '/XObject', 'Subtype': '/Image', 'Width': image.width, 'Height': image.height,
                    'ColorSpace': f'[/Indexed /DeviceRGB {len(palette) // 3 - 1} <{palette.hex()}>]', 'BitsPerComponent': bits,
                    'Interpolate': 'true' if interpolate else 'false', 'Filter': '/FlateDecode',
                    'DecodeParms': pydyf.Dictionary({'Predictor': 15, 'Colors': 1, 'BitsPerComponent': bits, 'Columns': image.width}),
                }))
    return original(self, interpolate, dpi_ratio)


if original:
    images.RasterImage.get_x_object = with_palette
weasyprint.HTML(sys.argv[1]).write_pdf(sys.argv[2])
