#!/usr/bin/env python3
"""Fetch checked property job using existing scoped GitHub identity; stage only validated render."""
import base64,hashlib,io,json,re,time,sys
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
from urllib.request import Request
from PIL import Image,ImageOps
import numpy as np
from run_community_video import identity, get, API, opener
import property_render as render
def photo(url):
 v=urlsplit(url)
 if v.scheme!='https' or v.netloc!='media.perchwell.com' or not re.fullmatch(r'/property_images/pictures/(?:\d+/)+watermark/(?:PI-[a-z0-9-]+\.(?:jpg|jpeg|png|webp)|open-uri\d{8}-[a-z0-9-]+)',v.path,re.I):raise ValueError('Invalid listing photo source')
 with opener.open(Request(url,headers={'User-Agent':'BamaCoastMarketing/1.0'}),timeout=25) as r:
  data=r.read(8*1024*1024+1)
 if len(data)>8*1024*1024:raise ValueError('Image too large')
 return data
def dhash(im):
 a=np.array(im.convert('L').resize((9,8),Image.Resampling.LANCZOS));return a[:,1:]>a[:,:-1]
def main():
 for _ in range(45):
  j=json.loads(get(API,identity()))
  if j['state']!='preparing':break
  time.sleep(8)
 if j['state'] in ('already-attempted','already-staged'):print(j['state']);return
 if j['state']!='ready' or j.get('format')!=render.FORMAT:raise ValueError('Checked property not ready: '+j['state'])
 if not re.fullmatch(r'property-[a-f0-9]{24}',j['id']) or len(j['photos'])!=10:raise ValueError('Invalid job')
 u=urlsplit(j['url'])
 if u.scheme!='https' or u.netloc!='bamacoast.com' or u.path!='/listing/'+j['listing']['key']:raise ValueError('Wrong destination')
 with TemporaryDirectory() as tmp:
  imgs=[];seen=[]
  for p in j['photos']:
   raw=photo(p['url'])
   if hashlib.sha256(raw).hexdigest()!=p['sha']:raise ValueError('Photo changed')
   a=ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert('RGB')
   if a.width<720 or a.height<420 or a.width*a.height>40_000_000:raise ValueError('Photo too small or large')
   h=dhash(a)
   if any(np.count_nonzero(h!=old)<=4 for old in seen):raise ValueError('Near duplicate photo')
   seen.append(h);imgs.append(a)
  render.configure(j);mp4,proof=render.render(imgs,Path(tmp),j)
  payload={'id':j['id'],'media':base64.b64encode(mp4.read_bytes()).decode(),'proof':proof}
  result=json.loads(get(API,identity(),payload,timeout=240))
  if j.get('purpose')=='tiktok-only':
   if result.get('state')!='staged-for-tiktok':raise ValueError('TikTok staging not confirmed: '+str(result.get('state')))
   print('TIKTOK STAGED: '+str(result.get('tiktokState','waiting-worker')));return
  if result.get('state')!='accepted' or result.get('privacy')!='public' or not re.fullmatch(r'[A-Za-z0-9_-]{11}',result.get('id') or ''):raise ValueError('Public upload not confirmed: '+str(result.get('state')))
  print('PUBLIC https://www.youtube.com/shorts/'+result['id'])
if __name__=='__main__':
 try:main()
 except Exception as e:raise SystemExit('HOLD: '+(str(e)[:180] if isinstance(e,ValueError) else type(e).__name__)) from None

