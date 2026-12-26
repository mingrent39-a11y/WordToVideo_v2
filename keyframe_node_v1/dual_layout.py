"""Draw normalized visible bounds at the target shot's aspect ratio."""
import json
import sys

import cv2
import numpy as np


width, height = map(int, sys.argv[3:5]) if len(sys.argv) >= 5 else (1280, 720)


def point(x, y):
    return round(x * (width - 1) / 1000), round(y * (height - 1) / 1000)


canvas = np.full((height, width, 3), 245, dtype=np.uint8)
colors = [(159, 97, 24), (45, 104, 204), (82, 136, 30), (177, 78, 133)]
for i, (box, head) in enumerate(json.loads(sys.argv[2])):
    left, top = point(*box[:2])
    right, bottom = point(*box[2:])
    color = colors[i % len(colors)]
    cv2.rectangle(canvas, (left, top), (right, bottom), color, 4)
    if head is not None:
        cv2.circle(canvas, point(*head), 12, color, -1, cv2.LINE_AA)
    cv2.putText(canvas, str(i+1), ((left+right)//2-14, (top+bottom)//2+14),
                cv2.FONT_HERSHEY_SIMPLEX, 1.3, color, 3, cv2.LINE_AA)
if not cv2.imwrite(sys.argv[1], canvas):
    raise OSError('无法写入人物布局示意图')
