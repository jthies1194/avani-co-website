#!/usr/bin/env python3
"""Isolated editorial preview only. No publishing credentials or endpoints."""
import argparse, json, math, subprocess, wave, urllib.request, io, os
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageOps
from reportlab.graphics.barcode.qr import QrCodeWidget
import numpy as np
W,H=720,1280
SAFE=(48,155,590,1030)
NAVY='#071e2b'; WHITE='#ffffff'; GOLD='#e7c384'; MUTED='#d5dfe2'
KEY='fda793a4aba1332026408a76031808d1'
URL='https://bamacoast.com/listing/'+KEY+'?agent=jimmythies&utm_source=youtube&utm_medium=organic_social&utm_campaign=property_preview_2026-12-20'
IDS=[1,5,12,15,21,36]
# Specific scene descriptions match human-reviewed current source photographs.
SCENES=[('Would you pay\n$915K for this?', 'Fairhope • Tower Homes', 'Would you spend nine hundred fifteen thousand dollars on this custom home in Fairhope?'),('That kitchen!', 'Quartz • oversized island', 'The quartz island is the centerpiece of this kitchen.'),('Room to entertain', 'Open living • fireplace', 'And look at how the living room opens right into it.'),('Your own retreat', 'Freestanding soaking tub', 'The primary suite has a freestanding soaking tub.'),('4 beds · 3.5 baths', '3,005 sq ft • new construction', 'Four bedrooms and just over three thousand square feet give you room to spread out.'),('The Meadows at Point Clear', 'Community photo', 'This is the Meadows at Point Clear. The listing estimates completion this December; confirm with the builder.'),('Want the full tour?', 'BamaCoast.com', 'See all the listing photos and current details. Tap the link on our channel profile or scan the code.')]
FONTS='/usr/share/fonts/truetype/dejavu/'
def f(n,b=False):return ImageFont.truetype(FONTS+('DejaVuSans-Bold.ttf' if b else 'DejaVuSans.ttf'),n)
def text(d,pos,s,n,b=False,color=WHITE):
 x,y=pos; maxwidth=SAFE[2]-x
 while n>18 and max(f(n,b).getlength(z) for z in s.split('\n'))>maxwidth:n-=1
 box=d.multiline_textbbox((x,y),s,font=f(n,b),spacing=5)
 if box[0]<SAFE[0] or box[1]<SAFE[1] or box[2]>SAFE[2]+1 or box[3]>SAFE[3]:raise ValueError(('unsafe text',s,box))
 d.multiline_text((x,y),s,font=f(n,b),fill=color,spacing=5)
def base(i,img=None,progress=1):
 im=Image.new('RGB',(W,H),NAVY);d=ImageDraw.Draw(im)
 text(d,(52,157),'BAMACOAST.COM  /  FAIRHOPE',22,True,GOLD)
 head,detail,_=SCENES[i]
 if i==0 or img is None:text(d,(52,211),head,54,True)
 if img is not None:
  # A single uncropped photo scales gently inside a fixed stage. No duplicated backgrounds.
  a=ImageOps.contain(img,(720,520),Image.Resampling.LANCZOS); factor=.96+.04*progress
  a=a.resize((round(a.width*factor),round(a.height*factor)),Image.Resampling.LANCZOS)
  top=325 if i==0 else 210
  im.paste(a,((W-a.width)//2,top+(520-a.height)//2))
  d=ImageDraw.Draw(im)
  if i!=0:text(d,(52,762),head,48,True)
  text(d,(52,855),detail,30,True)
 else:
  q=QrCodeWidget(URL);q.qr.make();m=q.qr.modules;n=len(m);scale=7;x=166;y=355;sz=(n+8)*scale
  if x+sz>SAFE[2] or y+sz>805: raise ValueError('Unsafe QR geometry')
  d.rectangle((x,y,x+sz-1,y+sz-1),fill='white')
  for r,row in enumerate(m):
   for c,on in enumerate(row):
    if on:d.rectangle((x+(c+4)*scale,y+(r+4)*scale,x+(c+5)*scale-1,y+(r+5)*scale-1),fill='black')
  text(d,(52,820),'Scan or tap the channel profile link',28,True)
  text(d,(52,862),'251-229-3216 • Jimmy Thies',25,True,GOLD)
 text(d,(52,932),'Listing: Bellator Real Estate, LLC',18,color=MUTED)
 text(d,(52,956),'Baldwin REALTORS® MLS • photo credit',18,color=MUTED)
 text(d,(52,980),'Reliable, not guaranteed. Verify independently.',17,color=MUTED)
 text(d,(52,1006),'Avani & Co Southern Sands • Equal Housing Opportunity',18,color=MUTED)
 return im

def get(url,limit=8_000_000):
 with urllib.request.urlopen(urllib.request.Request(url,headers={'User-Agent':'BamaCoastPreview/1.0'}),timeout=25) as r:
  b=r.read(limit+1)
 if len(b)>limit:raise ValueError('Source too large')
 return b

def live(root):
 from urllib.parse import urlsplit
 j=json.loads(get('https://bamacoast.com/api/listing/'+KEY,2_000_000))['value'][0]
 if j.get('StandardStatus')!='Active' or j.get('ListPrice')!=915000 or j.get('BedroomsTotal')!=4 or j.get('BathroomsTotalDecimal')!=3.5 or j.get('LivingArea')!=3005 or j.get('ListOfficeName')!='Bellator Real Estate, LLC' or 'Tower Homes' not in j.get('PublicRemarks','') or 'Est. Completion: Dec 2026' not in j.get('PublicRemarks',''):raise ValueError('Live listing changed; preview must be rewritten')
 # Exact photo paths inspected before preparing this preview. Hold if reordered or changed.
 paths=['PI-8e1t3v18mm.jpg','PI-8d70q8fn68.jpg','PI-8d70prlt83.jpg','PI-8d70oj3010.jpg','PI-8d70qiaprq.jpg','open-uri20260803-1-1zk8wh']
 for i,expected in zip(IDS,paths):
  u=j['Media'][i]['MediaURL'];p=urlsplit(u)
  if p.scheme!='https' or p.hostname!='media.perchwell.com' or not p.path.endswith('/'+expected):raise ValueError('Photo identity changed')
  b=get(u); image=Image.open(io.BytesIO(b)); image.load();image.convert('RGB').save(root/f'actual-{i}.jpg',quality=95)

def frames(root,out):
 out.mkdir(parents=True,exist_ok=True)
 imgs=[ImageOps.exif_transpose(Image.open(root/f'actual-{i}.jpg')).convert('RGB') for i in IDS]+[None]
 preview=Image.new('RGB',(360*4,640*2),'#172d38')
 for i,img in enumerate(imgs):
  frame=base(i,img); frame.save(out/f'frame-{i}.png');preview.paste(frame.resize((360,640)),((i%4)*360,(i//4)*640))
 preview.save(out/'BamaCoast_Mobile_Storyboard.png')
 return imgs

def render(imgs,out):
 # Candidate alternate voice; no fallback to the rejected narrator. Each sentence is timed to its matching scene.
 from kokoro import KPipeline
 os.environ['HF_HUB_OFFLINE']='1';os.environ['TRANSFORMERS_OFFLINE']='1'
 p=KPipeline(lang_code='a',repo_id='hexgrad/Kokoro-82M');sr=24000;fps=24
 voice='af_heart'; clips=[]; nframes=[]
 for _,_,script in SCENES:
  a=np.concatenate([np.asarray(a.detach().cpu(),dtype=np.float32) for _,_,a in p(script,voice=voice,speed=1.04) if a is not None]);
  if not np.isfinite(a).all() or float(np.sqrt(np.mean(a*a)))<.005:raise ValueError('Silent or invalid narration')
  n=math.ceil((len(a)/sr+.40)*fps); clips.append(np.pad(a,(round(.12*sr),n*1000-len(a)-round(.12*sr))));nframes.append(n)
 voice=np.concatenate(clips);t=np.arange(len(voice))/sr
 # Original light instrumental: warm arpeggio + bass, mixed below speech.
 music=np.zeros(len(voice)); beat=60/108
 for k in range(math.ceil(len(t)/sr/beat*2)):
  a=round(k*beat/2*sr); n=min(len(t)-a,round(.53*sr));x=np.arange(n)/sr;note=[60,64,67,72,57,60,64,69,53,57,60,65,55,59,62,67][k%16];hz=440*2**((note-69)/12);env=np.minimum(1,x/.014)*np.exp(-x*6)*np.minimum(1,(n/sr-x)/.035); music[a:a+n]+=.027*(np.sin(2*np.pi*hz*x)+.27*np.sin(4*np.pi*hz*x))*env
 mix=np.clip(.91*voice+music,-.97,.97);wav=out/'mix.wav'
 with wave.open(str(wav),'wb') as w:w.setnchannels(1);w.setsampwidth(2);w.setframerate(sr);w.writeframes((mix*32767).astype('<i2').tobytes())
 mp4=out/'BamaCoast_Mobile_Property_Preview.mp4';cmd=['ffmpeg','-v','error','-y','-f','rawvideo','-pix_fmt','rgb24','-s',f'{W}x{H}','-r',str(fps),'-i','-','-i',str(wav),'-map','0:v','-map','1:a','-vf','format=yuv420p','-c:v','libx264','-preset','fast','-crf','21','-threads','2','-c:a','aac','-b:a','128k','-movflags','+faststart','-shortest',str(mp4)]
 proc=subprocess.Popen(cmd,stdin=subprocess.PIPE)
 for i,(img,n) in enumerate(zip(imgs,nframes)):
  for k in range(n):proc.stdin.write(base(i,img,k/max(1,n-1)).tobytes())
 proc.stdin.close();assert proc.wait()==0
 subprocess.run(['ffmpeg','-v','error','-i',str(mp4),'-f','null','-'],check=True)
 subprocess.run(['ffprobe','-v','error','-show_entries','stream=codec_name,width,height,sample_aspect_ratio,display_aspect_ratio:format=duration','-of','json',str(mp4)],check=True)
 # The final encoded QR, not just the graphic, must be readable.
 import cv2,zxingcpp
 cap=cv2.VideoCapture(str(mp4));cap.set(cv2.CAP_PROP_POS_MSEC,(sum(nframes)/fps-1)*1000);ok,frame=cap.read();cap.release()
 if not ok or URL not in [b.text for b in zxingcpp.read_barcodes(frame[330:820,120:600])]:raise ValueError('Final QR not readable')
 print('PASS: decoded portrait video, scene-synced alternate voice, tested QR; no public upload')
 for _,_,script in SCENES:print(script)
if __name__=='__main__':
 a=argparse.ArgumentParser();a.add_argument('--root',type=Path,required=True);a.add_argument('--out',type=Path,required=True);a.add_argument('--live',action='store_true');a.add_argument('--render',action='store_true');o=a.parse_args();o.root.mkdir(parents=True,exist_ok=True)
 if o.live: live(o.root)
 imgs=frames(o.root,o.out)
 if o.render:render(imgs,o.out)
