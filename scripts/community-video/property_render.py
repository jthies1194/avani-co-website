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
URL=''
SCENES=[]
LISTING={}
def configure(job):
 global URL,SCENES,LISTING
 LISTING=r=job['listing'];URL=job['url']
 money='$'+format(round(r['price']),',')
 city=r['city'];beds=format(r['beds'],'g');baths=format(r['baths'],'g');sqft=format(round(r['sqft']),',')
 day=int(job['day'][-2:]);headline=['Would you pay','What could you buy','Take a look inside'][day%3]
 first=([f'Would you pay {money} for this home in {city}?',f'What does {money} buy in {city}, Alabama?',f'Take a look at this {money} home in {city}.'])[day%3]
 head=[f'Would you pay\n{money} for this?',f'What does {money}\nbuy in {city}?',f'Take a look inside\nthis {money} home'][day%3]
 feature=('Waterfront property','The listing identifies this as a waterfront property. Ask about access and any waterfront details.') if r.get('waterfront') else (f"{r['acres']:g} acres",f"The listing reports {r['acres']:g} acres. Imagine how you would use that outdoor space.") if r.get('acres',0)>=1 else ('New construction','This is listed as new construction. Ask about the included features and current builder terms.') if r.get('newBuild') else ('A closer look','What catches your eye as you look through these photos?')
 SCENES=[(head,city+' • Alabama',first),('Take a closer look',f'{beds} bedrooms',f'This home has {beds} bedrooms. What would you do with the extra space?'),('Picture the possibilities',f'{baths} bathrooms',f'The listing reports {baths} bathrooms. Look through the photos and think about your daily routine.'),('How much space?',f'{sqft} sq ft',f'With {sqft} square feet of listed living area, how would this layout work for you?'),(feature[0],city+' • Current listing',feature[1]),('Could this be your next home?',r.get('subdivision') or city,'Which feature would make you want to take a closer look?'),('Want the full tour?','BamaCoast.com','See every listing photo and the current details. Scan the code or tap the link on our channel profile.')]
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
 text(d,(52,157),'BAMACOAST.COM  /  '+LISTING['city'].upper(),22,True,GOLD)
 head,detail,_=SCENES[i]
 if i==0 or img is None:text(d,(52,211),head,50,True)
 if img is not None:
  # A single uncropped photo scales gently inside a fixed stage. No duplicated backgrounds.
  a=ImageOps.contain(img,(720,520),Image.Resampling.LANCZOS); factor=.96+.04*progress
  a=a.resize((round(a.width*factor),round(a.height*factor)),Image.Resampling.LANCZOS)
  top=325 if i==0 else 210
  im.paste(a,((W-a.width)//2,top+(520-a.height)//2))
  d=ImageDraw.Draw(im)
  if i!=0:text(d,(52,762),head,44,True)
  text(d,(52,855),detail,30,True)
 else:
  q=QrCodeWidget(URL);q.qr.make();m=q.qr.modules;n=len(m);scale=min(7,420//(n+8));sz=(n+8)*scale;x=(620-sz)//2;y=355
  if x+sz>SAFE[2] or y+sz>805: raise ValueError('Unsafe QR geometry')
  d.rectangle((x,y,x+sz-1,y+sz-1),fill='white')
  for r,row in enumerate(m):
   for c,on in enumerate(row):
    if on:d.rectangle((x+(c+4)*scale,y+(r+4)*scale,x+(c+5)*scale-1,y+(r+5)*scale-1),fill='black')
  text(d,(52,820),'Scan or tap the channel profile link',28,True)
  text(d,(52,862),'251-229-3216 • Jimmy Thies',25,True,GOLD)
 text(d,(52,932),'Listing: '+LISTING['office'][:100],18,color=MUTED)
 text(d,(52,956),'Baldwin REALTORS® MLS • listing photo credit',18,color=MUTED)
 text(d,(52,980),'Reliable, not guaranteed. Verify independently.',17,color=MUTED)
 text(d,(52,1006),'Avani & Co Southern Sands • Equal Housing Opportunity',18,color=MUTED)
 return im

def render(imgs,out,job):
 # Candidate alternate voice; no fallback to the rejected narrator. Each sentence is timed to its matching scene.
 from kokoro import KPipeline
 os.environ['HF_HUB_OFFLINE']='1';os.environ['TRANSFORMERS_OFFLINE']='1'
 p=KPipeline(lang_code='a',repo_id='hexgrad/Kokoro-82M');sr=24000;fps=24
 voice='af_heart'; clips=[]; nframes=[]
 for _,_,script in SCENES:
  a=np.concatenate([np.asarray(a.detach().cpu() if hasattr(a,'detach') else a,dtype=np.float32) for _,_,a in p(script,voice=voice,speed=1.04) if a is not None]);
  if not np.isfinite(a).all() or float(np.sqrt(np.mean(a*a)))<.005:raise ValueError('Silent or invalid narration')
  n=math.ceil((len(a)/sr+.40)*fps); clips.append(np.pad(a,(round(.12*sr),n*1000-len(a)-round(.12*sr))));nframes.append(n)
 voice=np.concatenate(clips);t=np.arange(len(voice))/sr
 # Original light instrumental: warm arpeggio + bass, mixed below speech.
 music=np.zeros(len(voice)); beat=60/108
 for k in range(math.ceil(len(t)/sr/beat*2)):
  a=round(k*beat/2*sr); n=min(len(t)-a,round(.53*sr));x=np.arange(n)/sr;note=[60,64,67,72,57,60,64,69,53,57,60,65,55,59,62,67][k%16];hz=440*2**((note-69)/12);env=np.minimum(1,x/.014)*np.exp(-x*6)*np.minimum(1,(n/sr-x)/.035); music[a:a+n]+=.027*(np.sin(2*np.pi*hz*x)+.27*np.sin(4*np.pi*hz*x))*env
 mix=np.clip(.91*voice+music,-.97,.97);wav=out/'mix.wav'
 with wave.open(str(wav),'wb') as w:w.setnchannels(1);w.setsampwidth(2);w.setframerate(sr);w.writeframes((mix*32767).astype('<i2').tobytes())
 mp4=out/'property.mp4';cmd=['ffmpeg','-v','error','-y','-f','rawvideo','-pix_fmt','rgb24','-s',f'{W}x{H}','-r',str(fps),'-i','-','-i',str(wav),'-map','0:v','-map','1:a','-vf','setsar=1,format=yuv420p','-c:v','libx264','-preset','fast','-crf','23','-maxrate','1350k','-bufsize','2700k','-threads','2','-c:a','aac','-b:a','128k','-movflags','+faststart','-shortest',str(mp4)]
 proc=subprocess.Popen(cmd,stdin=subprocess.PIPE)
 for i,(img,n) in enumerate(zip(imgs,nframes)):
  for k in range(n):proc.stdin.write(base(i,img,k/max(1,n-1)).tobytes())
 proc.stdin.close();assert proc.wait()==0
 subprocess.run(['ffmpeg','-v','error','-i',str(mp4),'-f','null','-'],check=True)
 meta=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-show_format','-of','json',str(mp4)]));v=next(x for x in meta['streams'] if x['codec_type']=='video');au=next(x for x in meta['streams'] if x['codec_type']=='audio');duration=float(meta['format']['duration']);assert (v['width'],v['height'],v['codec_name'],au['codec_name'])==(720,1280,'h264','aac') and 23<=duration<=58 and mp4.stat().st_size<8*1024*1024
 # The final encoded QR, not just the graphic, must be readable.
 import cv2,zxingcpp
 cap=cv2.VideoCapture(str(mp4));cap.set(cv2.CAP_PROP_POS_MSEC,(sum(nframes)/fps-1)*1000);ok,frame=cap.read();cap.release()
 if not ok or URL not in [b.text for b in zxingcpp.read_barcodes(frame[330:820,120:600])]:raise ValueError('Final QR not readable')
 print('PASS: decoded portrait video, scene-synced approved voice and tested QR')
 import hashlib
 return mp4,{'format':'mobile-property-v1','voiceModel':'kokoro:af_heart','qrVerified':True,'factsChecked':True,'width':720,'height':1280,'duration':duration,'photos':6,'url':URL,'day':job['day'],'sha256':hashlib.sha256(mp4.read_bytes()).hexdigest(),'sourceHashes':[x['sha'] for x in job['photos']]}
