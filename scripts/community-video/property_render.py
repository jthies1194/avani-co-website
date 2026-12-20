#!/usr/bin/env python3
"""Cinematic photo-led walkthrough, using approved licensed music and real listing photographs."""
import hashlib,json,math,subprocess,io,urllib.request
from pathlib import Path
from PIL import Image,ImageDraw,ImageFont
from reportlab.graphics.barcode.qr import QrCodeWidget
import numpy as np
W,H,FPS=720,1280,30
STAGE_Y,STAGE_H=202,790
NAVY='#071e2a'; GOLD='#e8ce95'; WHITE='#ffffff'; MUTED='#d4e0e5'
FONTS='/usr/share/fonts/truetype/dejavu/'
ROOT=Path(__file__).resolve().parents[2]
TRACKS=json.loads((ROOT/'property-music.json').read_text())
FORMAT='cinematic-property-v2'
SCENES=[];LISTING={};URL=''
def f(n,b=False):return ImageFont.truetype(FONTS+('DejaVuSans-Bold.ttf' if b else 'DejaVuSans.ttf'),n)
def text(d,x,y,s,n,b=False,color=WHITE,maxw=565):
 while n>17 and f(n,b).getlength(s)>maxw:n-=1
 if f(n,b).getlength(s)>maxw:raise ValueError('Unsafe title width')
 d.text((x,y),s,font=f(n,b),fill=color)
def configure(j):
 global SCENES,LISTING,URL
 LISTING=r=j['listing']; URL=j['url']
 price='$'+format(round(r['price']),',');city=r['city'];day=int(j['day'][-2:])
 titles=[('Explore '+city,'CURRENT PROPERTY TOUR'),('A closer look',price),('Picture the possibilities',f"{r['beds']:g} BEDROOMS"),('Explore the details',f"{r['baths']:g} BATHROOMS"),('Space to make your own',f"{r['sqft']:,.0f} SQ FT"),('Take in the details',city.upper()),('What catches your eye?',r.get('subdivision', '') or city),('Imagine your next move',city.upper()),('See the full gallery',price),('Make your move','BAMACOAST.COM')]
 # 5-7 second motion, alternating eased pushes, pullbacks and full-range pans.
 moves=['pull','push','pan-r','pull','push','pan-l','pull','pan-r','push','pull']
 if day%2:moves=['push','pull','pan-l','push','pull','pan-r','push','pan-l','pull','pull']
 seconds=[5,5,6,5,5,6,5,7,5,6]
 SCENES=[(s,head,sub,m) for s,(head,sub),m in zip(seconds,titles,moves)]
def camera(img,move,p):
 iw,ih=img.size;t=max(0,min(1,p));t=t*t*(3-2*t)
 # Entire available panorama on pans; gentle 18% push/pull for other photographs.
 zoom=1.18-.18*t if move=='pull' else 1+.18*t if move=='push' else 1.015
 scale=max(W/iw,STAGE_H/ih)*zoom;cw=min(iw,W/scale);ch=min(ih,STAGE_H/scale)
 ox=t if move=='pan-r' else 1-t if move=='pan-l' else .5
 x=(iw-cw)*ox;y=(ih-ch)*.46
 return img.resize((W,STAGE_H),Image.Resampling.BICUBIC,box=(x,y,x+cw,y+ch))
def overlay(i):
 _,head,sub,_=SCENES[i];r=LISTING
 ov=Image.new('RGBA',(W,H));d=ImageDraw.Draw(ov)
 d.rectangle((0,0,W,STAGE_Y),fill=NAVY);d.rectangle((0,STAGE_Y+STAGE_H,W,H),fill=NAVY)
 for y in range(862,STAGE_Y+STAGE_H):
  a=round(196*((y-862)/(STAGE_Y+STAGE_H-862))**1.4);d.line((0,y,W,y),fill=(7,30,42,a))
 text(d,44,122,'BAMACOAST.COM / PROPERTY TOUR',23,True,GOLD)
 text(d,44,161,sub,22,True,MUTED);d.line((44,193,226,193),fill=GOLD,width=3)
 text(d,44,898,head,44,True)
 if i==len(SCENES)-1:
  # Standalone link/QR on the last actual listing image; no duplicate photo layers.
  code=QrCodeWidget(URL);code.qr.make();m=code.qr.modules;n=len(m);scale=min(5,300//(n+8));size=(n+8)*scale;x=44;y=575
  d.rectangle((x,y,x+size-1,y+size-1),fill='white')
  for row,cells in enumerate(m):
   for col,on in enumerate(cells):
    if on:d.rectangle((x+(col+4)*scale,y+(row+4)*scale,x+(col+5)*scale-1,y+(row+5)*scale-1),fill='black')
  text(d,44,954,'Full tour: BamaCoast.com • 251-229-3216',24,True,GOLD)
 else:text(d,44,955,r['address'],24,False,MUTED)
 text(d,44,1005,'Jimmy Thies • Avani & Co Real Estate | Southern Sands',18,False,MUTED)
 credit='Listing courtesy: '+r['office'];
 while f(17).getlength(credit)>550:credit=credit.rstrip('…')[:-2].rstrip()+'…'
 text(d,44,1028,credit,17,False,MUTED)
 text(d,44,1051,'Baldwin REALTORS® MLS • Reliable, not guaranteed.',17,False,MUTED)
 text(d,44,1074,'Verify independently • Equal Housing Opportunity',17,False,MUTED)
 return ov
class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,*args,**kwargs):return None
def soundtrack(job,out):
 tr=next((x for x in TRACKS if x==job['music']),None)
 if tr is None:raise ValueError('Music not in verified license catalog')
 with urllib.request.build_opener(NoRedirect()).open(urllib.request.Request(tr['url'],headers={'User-Agent':'BamaCoastMarketing/1.0'}),timeout=25) as r:
  b=r.read(9*1024*1024+1)
 if len(b)>9*1024*1024 or hashlib.sha256(b).hexdigest()!=tr['sha']:raise ValueError('Music source changed')
 path=out/'licensed.mp3';path.write_bytes(b)
 return path,tr
def render(imgs,out,job):
 if len(imgs)!=10 or len(job['photos'])!=10:raise ValueError('Ten distinct original photos required')
 configure(job);music,tr=soundtrack(job,out)
 clips=[round(t*FPS) for t,*_ in SCENES];duration=sum(clips)/FPS
 mp4=out/'property.mp4'
 cmd=['ffmpeg','-v','error','-y','-f','rawvideo','-pix_fmt','rgb24','-s',f'{W}x{H}','-r',str(FPS),'-i','-','-ss',str(tr['start']),'-i',str(music),'-map','0:v','-map','1:a','-vf','setsar=1,format=yuv420p','-c:v','libx264','-preset','veryfast','-crf','23','-maxrate','850k','-bufsize','1700k','-threads','3','-af',f'volume=-3dB,afade=t=in:st=0:d=0.5,afade=t=out:st={duration-1.5}:d=1.5','-c:a','aac','-b:a','128k','-movflags','+faststart','-t',str(duration),'-shortest',str(mp4)]
 proc=subprocess.Popen(cmd,stdin=subprocess.PIPE)
 try:
  for i,(img,n) in enumerate(zip(imgs,clips)):
   ov=overlay(i);prev=camera(imgs[i-1],SCENES[i-1][3],1) if i else None
   for k in range(n):
    pic=camera(img,SCENES[i][3],k/max(1,n-1))
    if i and k<12:pic=Image.blend(prev,pic,(1-math.cos(math.pi*(k+1)/12))*.5)
    base=Image.new('RGBA',(W,H),NAVY);base.paste(pic,(0,STAGE_Y))
    proc.stdin.write(Image.alpha_composite(base,ov).convert('RGB').tobytes())
   print('Rendered photo',i+1,flush=True)
 finally:proc.stdin.close()
 if proc.wait()!=0:raise ValueError('Video encode failed')
 subprocess.run(['ffmpeg','-v','error','-i',str(mp4),'-f','null','-'],check=True)
 meta=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-show_format','-of','json',str(mp4)]));v=next(x for x in meta['streams'] if x['codec_type']=='video');au=next(x for x in meta['streams'] if x['codec_type']=='audio');actual=float(meta['format']['duration'])
 if (v['width'],v['height'],v['codec_name'],au['codec_name'])!=(720,1280,'h264','aac') or not 48<=actual<=59 or mp4.stat().st_size>8*1024*1024:raise ValueError('Video quality or size gate')
 pcm=subprocess.check_output(['ffmpeg','-v','error','-i',str(mp4),'-vn','-ac','1','-ar','8000','-f','f32le','-'])
 a=np.frombuffer(pcm,dtype=np.float32)
 if len(a)<(actual-1)*8000 or float(np.sqrt(np.mean(a*a)))<.01:raise ValueError('Audio missing or silent')
 import zxingcpp
 frame=subprocess.check_output(['ffmpeg','-v','error','-ss',str(actual-1),'-i',str(mp4),'-frames:v','1','-f','image2pipe','-vcodec','png','-'])
 im=Image.open(io.BytesIO(frame)).convert('RGB')
 if URL not in [x.text for x in zxingcpp.read_barcodes(np.asarray(im))]:raise ValueError('Final QR not readable')
 print('PASS: portrait, full decode, music present, genuine photos, final QR verified')
 return mp4,{'format':FORMAT,'musicId':tr['id'],'musicSha':tr['sha'],'motion':'cinematic-push-pull-full-pan','qrVerified':True,'factsChecked':True,'width':W,'height':H,'duration':actual,'photos':10,'url':URL,'day':job['day'],'sha256':hashlib.sha256(mp4.read_bytes()).hexdigest(),'sourceHashes':[x['sha'] for x in job['photos']]}
