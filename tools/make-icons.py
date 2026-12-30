# Optional: replace the app icon.  pip install pillow ;  python make-icons.py my-icon.png
import base64, io, pathlib, re, sys
from PIL import Image

app = pathlib.Path(__file__).parent.parent / "worker" / "app.js"
source = Image.open(sys.argv[1]).convert("RGBA")   # square PNG, at least 512 x 512
block = "const ICONS = {\n"
for size in (192, 512):
    buffer = io.BytesIO()
    source.resize((size, size), Image.LANCZOS).save(buffer, "PNG", optimize=True)
    block += f'  "/icon-{size}-v2.png": "{base64.b64encode(buffer.getvalue()).decode()}",\n'
text, count = re.subn(r"const ICONS = \{\n.*?\n\};\n", lambda m: block + "};\n", app.read_text(), flags=re.S)
assert count == 1
app.write_text(text)
print("Icons updated. Deploy again and reinstall the app.")
