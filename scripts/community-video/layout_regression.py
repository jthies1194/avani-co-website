#!/usr/bin/env python3
"""Offline visual-layout regression; synthetic assets only, no network."""
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from PIL import Image, ImageColor
import render_spotlight as r

def main():
    # Count the image placements on the actual output canvas, including any
    # duplicate backgrounds/close-ups. Do not count image-library internals.
    original_paste = Image.Image.paste
    original_fit = r.ImageOps.fit
    original_contain = r.ImageOps.contain
    with TemporaryDirectory() as tmp:
        root = Path(tmp)
        for kind in ('community', 'property'):
            for size in ((1600,900),(900,1600),(1000,1000),(2400,800)):
                src = root/'source.png'
                Image.new('RGB',size,(221,112,43)).save(src)
                out = root/'frame.png'
                m = dict(kind=kind,headline='Coastal Alabama',subheadline='See current listing details',
                         photos=[dict(city='Fairhope',credit='Layout test')],credit='Layout test',
                         day='2026-12-20',privatePreview=True,
                         url='https://bamacoast.com/homes/fairhope?utm_source=youtube&utm_campaign=layout')
                placements = []
                def track(self, image, box=None, mask=None):
                    if self.size == (r.W,r.H):
                        placements.append((image.size,box))
                    return original_paste(self,image,box,mask)
                with patch.object(Image.Image,'paste',track), patch.object(r.ImageOps,'fit',wraps=original_fit) as fit, patch.object(r.ImageOps,'contain',wraps=original_contain) as contain:
                    r.frame(src,m,0,1,out)
                    assert fit.call_count == 1 and contain.call_count == 0, 'Only a single source-photo transformation is permitted'
                assert len(placements)==1, f'Duplicate photo layers: {placements}'
                (w,h),(x,y)=placements[0]
                assert w==r.W and 560<=h<=900 and x==0 and 106<=y and y+h<=1006
                with Image.open(out) as im:
                    assert im.getpixel((r.W//2,y+h//2))==(221,112,43)
                    assert im.getpixel((r.W//2,1007))==ImageColor.getrgb(r.NAVY)
                r.frame(None,m,1,1,out)
                with Image.open(out) as im:
                    assert im.size==(r.W,r.H)
    print('PASS: one photo per scene, no duplicate layers, 8 landscape/portrait/square/panorama cases; CTA intact')
if __name__=='__main__':
    main()
