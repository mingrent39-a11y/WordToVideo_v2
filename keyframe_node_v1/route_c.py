"""Register an empty camera plate to a rendered frame. Only crop original pixels."""
import json
import math
import sys

import cv2 as cv
import numpy as np


def foreground(plate, frame, matrix, roi):
    # Ignore small edge offsets in the background. Differences are candidates,
    # not person detections. Keep only substantial regions touching the crop.
    h, w = frame.shape[:2]
    aligned = cv.warpAffine(plate, matrix, (w,h), borderMode=cv.BORDER_REPLICATE)
    size = (768,432)
    base, actual = [cv.GaussianBlur(cv.resize(im,size),(5,5),1) for im in (aligned,frame)]
    kernel = np.ones((13,13),np.uint8)
    delta = cv.max(cv.subtract(actual,cv.dilate(base,kernel)),
                   cv.subtract(cv.erode(base,kernel),actual))
    mask = (delta.max(axis=2)>36).astype(np.uint8)
    mask = cv.morphologyEx(mask,cv.MORPH_OPEN,np.ones((3,3),np.uint8))
    mask = cv.morphologyEx(mask,cv.MORPH_CLOSE,kernel)
    stats = cv.connectedComponentsWithStats(mask)[2][1:]
    x,y,r,b = roi*768/w
    boxes = []
    for left,top,width,height,area in stats:
        if area<650 or height<42 or left>=r or left+width<=x or top>=b or top+height<=y:
            continue
        boxes.append(np.array([left,top,left+width])*w/768)
    return boxes


def crop(source, rendered, output, rect):
    plate,frame = [cv.imread(path) for path in (source,rendered)]
    if plate is None or frame is None:
        return dict(reason='无法读取底图或前镜')
    h,w = frame.shape[:2]
    if abs(w/h-16/9)>.01 or abs(plate.shape[1]/plate.shape[0]-16/9)>.01:
        return dict(reason='非宽屏机位')
    plate = cv.resize(plate,(w,h))
    sift = cv.SIFT_create(nfeatures=3000)
    (a,u),(b,v) = [sift.detectAndCompute(cv.cvtColor(im,cv.COLOR_BGR2GRAY),None)
                   for im in (plate,frame)]
    if u is None or v is None or len(v)<2:
        return dict(reason='缺少环境特征')
    pairs = [m for m,n in cv.BFMatcher().knnMatch(u,v,k=2) if m.distance<.72*n.distance]
    if len(pairs)<12:
        return dict(reason='匹配点过少')
    src = np.float32([a[m.queryIdx].pt for m in pairs])
    dst = np.float32([b[m.trainIdx].pt for m in pairs])
    matrix,valid = cv.estimateAffinePartial2D(src,dst,ransacReprojThreshold=w*.005)
    if matrix is None:
        return dict(reason='无法对齐')
    points = src[valid.ravel()>0]
    info = dict(matches=len(pairs),inliers=len(points))
    if (len(points)<12 or len(points)<.45*len(pairs)
            or np.any(np.ptp(points,axis=0)<[w*.45,h*.3])
            or abs(matrix[0,1])>.025 or abs(matrix[0,0]-1)>.08
            or np.any(abs(matrix[:,2])>[w*.1,h*.1])):
        return dict(info,reason='环境配准不可靠')
    x,y,cw,ch = np.array(rect)*[w,h,w,h]
    info['theory'] = np.rint([x,y,cw,ch]).astype(int).tolist()
    cx,cy = matrix @ [x+cw/2,y+ch/2,1]
    cw,ch = np.array([cw,ch])*matrix[0,0]
    roi = np.array([cx-cw/2,cy-ch/2,cx+cw/2,cy+ch/2])
    left,top,right,bottom = roi
    if left<0 or top<0 or right>w or bottom>h:
        return dict(info,reason='配准后超出前镜范围')
    boxes = foreground(plate,frame,matrix,roi)
    if not boxes:
        return dict(info,reason='缺少清晰前景')
    # Keep room for heads and shoulders. A medium shot may intentionally omit feet.
    for l,t,r in boxes:
        left,top,right = min(left,l-w*.022),min(top,t-h*.035),max(right,r+w*.022)
    unit = math.ceil(max((right-left)/16,(bottom-top)/9))
    width,height = unit*16,unit*9
    if left<0 or top<0 or right>w or width>w or height>h or width>cw*1.25:
        return dict(info,reason='前景超出安全构图范围')
    x = int(np.clip(round(cx-width/2),max(0,math.ceil(right-width)),min(math.floor(left),w-width)))
    y = int(np.clip(round(cy-height/2),max(0,math.ceil(bottom-height)),min(math.floor(top),h-height)))
    if not cv.imwrite(output,frame[y:y+height,x:x+width]):
        raise IOError('无法保存裁切图')
    return dict(info,box=[x,y,width,height],matrix=matrix.tolist())


if __name__ == '__main__':
    cv.setNumThreads(1)
    print(json.dumps(crop(*sys.argv[1:4],json.loads(sys.argv[4]))))
