"""stdin: HTML; stdout: JSON list of the characters that DejaVu Sans lacks (or that are pictures: U+1F000 and up)."""
import json, sys
from fontTools.ttLib import TTFont
have = TTFont('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf').getBestCmap()
print(json.dumps(sorted(c for c in set(sys.stdin.buffer.read().decode()) if ord(c) > 0x2000 and c != '\ufe0f' and (ord(c) not in have or ord(c) >= 0x1F000))))
