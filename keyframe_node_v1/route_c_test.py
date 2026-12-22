import unittest
from tempfile import TemporaryDirectory
from pathlib import Path
import cv2 as cv
import numpy as np
from route_c import crop


class Registration(unittest.TestCase):
    def test_offset_and_pixel_identity(self):
        rng = np.random.default_rng(47)
        base = np.full((432,768,3), 200, np.uint8)
        for x,y in rng.integers([0,0],[768,432],(300,2)):
            cv.circle(base,(int(x),int(y)),int(rng.integers(3,13)),(92,112,115),-1)
        frame = cv.warpAffine(base,np.float32([[1,0,12],[0,1,-17]]),(768,432),borderMode=cv.BORDER_REPLICATE)
        cv.rectangle(frame,(335,143),(405,371),(10,30,230),-1)
        with TemporaryDirectory() as d:
            a,b,out = [str(Path(d)/f) for f in ('base.png','frame.png','out.png')]
            cv.imwrite(a,base)
            cv.imwrite(b,frame)
            info = crop(a,b,out,[.25,.25,.5,.5])
            x,y,w,h = info['box']
            self.assertEqual(w*9,h*16)
            self.assertAlmostEqual(x+w/2,396,delta=2)
            self.assertAlmostEqual(y+h/2,199,delta=2)
            np.testing.assert_array_equal(cv.imread(out),frame[y:y+h,x:x+w])

    def test_blank_background_falls_back(self):
        with TemporaryDirectory() as d:
            a,out = [str(Path(d)/f) for f in ('base.png','out.png')]
            cv.imwrite(a,np.zeros((432,768,3),np.uint8))
            self.assertIn('reason',crop(a,a,out,[.25,.25,.5,.5]))
            self.assertFalse(Path(out).exists())


if __name__ == '__main__':
    unittest.main()
