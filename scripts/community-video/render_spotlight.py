#!/usr/bin/env python3
"""Offline private-review video assembler. No network, uploads, or publishing.
Inputs must be authorized local photos and approved natural narration already fetched
by the scheduled preparation worker. No silent or robotic fallback.
"""
import argparse, hashlib, json, math, os, subprocess, tempfile, wave
from pathlib import Path
from urllib.parse import urlparse, parse_qs
from PIL import Image, ImageDraw, ImageFont, ImageOps
from reportlab.graphics.barcode.qr import QrCodeWidget
import numpy as np

W,H=720,1280
NAVY='#082a42'; GOLD='#dfc184'; IVORY='#faf8f3'; MUTED='#cbd9df'
def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()
def run(*argv):
    return subprocess.run(argv,check=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE).stdout
def probe(p):
    return json.loads(run('ffprobe','-v','error','-show_format','-show_streams','-of','json',str(p)))
def local(root,s):
    p=(root/s).resolve()
    if not p.is_file() or not p.is_relative_to(root): raise ValueError('Missing or out-of-directory asset')
    if p.stat().st_size>25*1024*1024: raise ValueError('Asset too large')
    return p
def font(n,bold=False):
    choices=[Path('/usr/share/fonts/truetype/artifacts/inter')/('Inter_700Bold.ttf' if bold else 'Inter_400Regular.ttf'),Path('/usr/share/fonts/truetype/dejavu')/('DejaVuSans-Bold.ttf' if bold else 'DejaVuSans.ttf')]
    return ImageFont.truetype(str(next(p for p in choices if p.exists())),n)
def txt(d,x,y,s,n,bold=False,color=IVORY,area=680):
    while n>14 and font(n,bold).getlength(s)>area: n-=1
    if font(n,bold).getlength(s)>area: raise ValueError('Text too long: '+s[:30])
    d.text((x,y),s,font=font(n,bold),fill=color,anchor='lt')
def qr(d,url,x,y,sz):
    q=QrCodeWidget(url);q.qr.make();m=q.qr.modules;n=len(m);s=sz//(n+8)
    if s<3:raise ValueError('QR too dense')
    d.rectangle((x,y,x+s*(n+8)-1,y+s*(n+8)-1),fill='white')
    for r,row in enumerate(m):
        for c,on in enumerate(row):
            if on:d.rectangle((x+(c+4)*s,y+(r+4)*s,x+(c+5)*s-1,y+(r+5)*s-1),fill='black')

def verify_qr(path,duration,expected):
    """Decode the actual encoded video, checking several last-slide frames."""
    import cv2, zxingcpp
    cap=cv2.VideoCapture(str(path))
    try:
        for seconds in (3,2,1):
            cap.set(cv2.CAP_PROP_POS_MSEC,(duration-seconds)*1000)
            ok,frame=cap.read()
            if not ok:continue
            crop=frame[245:812,75:650]
            gray=cv2.cvtColor(crop,cv2.COLOR_BGR2GRAY)
            for candidate in (gray,cv2.resize(gray,None,fx=2,fy=2,interpolation=cv2.INTER_NEAREST)):
                if any(b.text==expected for b in zxingcpp.read_barcodes(np.ascontiguousarray(candidate))):return True
                value,_,_=cv2.QRCodeDetector().detectAndDecode(candidate)
                if value==expected:return True
        return False
    finally:cap.release()

def validate(m,root):
    if m.get('factsChecked') is not True:raise ValueError('Checked facts required')
    if m.get('privatePreview') is not True and not (m.get('privatePreview') is False and m.get('publicationCandidate') is True and m.get('rightsVerified') is True):raise ValueError('Explicit publication candidate and rights required')
    if m.get('voiceModel')!='kokoro:am_fenrir':raise ValueError('Approved natural narrator required')
    u=urlparse(m['url']);q=parse_qs(u.query)
    if u.scheme!='https' or u.netloc!='bamacoast.com' or not u.path.startswith(('/listing/','/homes/','/discover')) or q.get('utm_source')!=['youtube'] or not q.get('utm_campaign'):raise ValueError('Invalid tracked destination')
    community=m.get('kind')=='community'
    if not ((4<=len(m['photos'])<=8) if community else (8<=len(m['photos'])<=12)):raise ValueError('Photo count unsuitable')
    photos=[local(root,x['file']) for x in m['photos']]
    if len(set(map(sha,photos)))!=len(photos):raise ValueError('Duplicate photos')
    if any((x.get('actualCommunity') is not True if community else x.get('actualProperty') is not True) or x.get('constructionScene') is not False for x in m['photos']):raise ValueError('Unverified photo suitability')
    if not m.get('source') or not m.get('credit') or not m.get('day'):raise ValueError('Source, credit and date required')
    voice=local(root,m['voiceFile']); meta=probe(voice)
    if not any(s['codec_type']=='audio' for s in meta['streams']):raise ValueError('Narration missing')
    duration=float(meta['format']['duration'])
    if not 22<=duration<=42:raise ValueError('Voice duration outside 22–42 seconds')
    return photos,voice,duration
def frame(photo,m,index,n,out):
    im=Image.new('RGB',(W,H),NAVY);d=ImageDraw.Draw(im)
    txt(d,20,16,'BAMACOAST.COM',23,True,GOLD);txt(d,20,50,m['headline'],34,True)
    if photo and m.get('kind')=='community':
        from PIL import ImageFilter
        with Image.open(photo) as orig:
            a=ImageOps.exif_transpose(orig).convert('RGB')
            bg=ImageOps.fit(a,(W,900)).filter(ImageFilter.GaussianBlur(24))
            im.paste(bg,(0,110))
            # Preserve the entire landscape on a photo-derived background, with
            # a second large cropped detail below, not a generic text slide.
            full=ImageOps.contain(a,(W,520))
            im.paste(full,((W-full.width)//2,125))
            detail=ImageOps.fit(a,(W,430),centering=(.53,.55))
            im.paste(detail,(0,575))
        d.rectangle((0,1005,W,1105),fill=NAVY)
        txt(d,20,1018,m['photos'][index]['city'].title()+', Alabama',32,True)
        txt(d,20,1060,'Explore current homes • Link on channel profile',22,color=IVORY)
    elif photo:
        with Image.open(photo) as orig:
            a=ImageOps.exif_transpose(orig).convert('RGB');a.thumbnail((W,760),Image.Resampling.LANCZOS)
            im.paste(a,((W-a.width)//2,106+(760-a.height)//2))
        d.rectangle((0,866,W,1105),fill='#0b354f')
        txt(d,22,890,m.get('subheadline','Explore coastal Alabama'),31,True)
        txt(d,22,945,'See current details on BamaCoast.com',23)
        txt(d,22,993,'Request a personalized home search',22,color=MUTED)
    else:
        d.rectangle((0,106,W,1105),fill='#0b354f')
        txt(d,24,150,'Find your next home',45,True)
        txt(d,24,219,'Scan the code or visit the channel profile.',24)
        qr(d,m['url'],92,260,536)
        txt(d,24,818,'Jimmy Thies  |  Qualifying Broker',30,True,GOLD)
        txt(d,24,868,'251-229-3216',34,True)
        txt(d,24,930,'Avani & Co Real Estate',26);txt(d,24,969,'Southern Sands',26)
    credit=m['photos'][index]['credit'] if photo and m.get('kind')=='community' else m['credit']
    txt(d,16,1123,credit,19,True)
    txt(d,16,1158,'Community photos, not listings; credit and license in description.' if m.get('kind')=='community' else 'Photos used with permission; rights remain with their owners.' if m.get('publicationCandidate') is True and m.get('rightsVerified') is True and m.get('privatePreview') is False else 'Photo rights require confirmation. PRIVATE REVIEW ONLY.',17,color=MUTED)
    txt(d,16,1190,'Information deemed reliable, not guaranteed. Verify independently.',16,color=MUTED)
    txt(d,16,1220,'Equal Housing Opportunity  |  Details checked '+m['day'],17,color=MUTED)
    im.save(out)
def audio(voice,duration,out):
    sr=48000; raw=run('ffmpeg','-v','error','-i',str(voice),'-f','s16le','-ac','1','-ar',str(sr),'-')
    narr=np.frombuffer(raw,dtype='<i2').astype(float)/32768
    if np.sqrt(np.mean(narr*narr))<.005:raise ValueError('Narration is silent')
    n=round(duration*sr); t=np.arange(n)/sr; music=np.zeros(n); beat=60/108
    chords=[[60,64,67,71],[57,60,64,67],[53,57,60,64],[55,59,62,67]]
    for i in range(math.ceil(duration/(beat/2))):
        start=round(i*beat/2*sr); ln=min(n-start,round(beat*.9*sr))
        if ln<=0:continue
        x=np.arange(ln)/sr; note=chords[(i//8)%4][[0,2,1,3,2,1,3,2][i%8]]+12
        f=440*2**((note-69)/12);music[start:start+ln]+=.045*np.sin(2*np.pi*f*x)*np.minimum(1,x/.008)*np.exp(-x*5)*np.minimum(1,(ln/sr-x)/.04)
    music*=np.minimum(1,t/.6)*np.minimum(1,(duration-t)/.8)
    signal=np.zeros(n);i=round(.35*sr);signal[i:i+len(narr)]=narr*.90
    stereo=np.column_stack((signal+music,signal+music));stereo*=min(1,.93/max(np.max(np.abs(stereo)),.01))
    with wave.open(str(out),'wb') as w:w.setnchannels(2);w.setsampwidth(2);w.setframerate(sr);w.writeframes((stereo*32767).astype('<i2').tobytes())
def main():
    a=argparse.ArgumentParser();a.add_argument('manifest',type=Path);a.add_argument('output',type=Path);args=a.parse_args()
    root=args.manifest.resolve().parent;m=json.loads(args.manifest.read_text());photos,voice,voice_duration=validate(m,root)
    total=max(25,voice_duration+2);out=args.output.resolve()
    if out.suffix.lower()!='.mp4':raise ValueError('MP4 output required')
    out.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='bc-render-',dir=out.parent) as tmp:
        d=Path(tmp); files=[]
        for i,p in enumerate([*photos,None]):
            item=d/f'{i}.png';frame(p,m,i,len(photos),item)
            sec=5 if p is None else (total-5)/len(photos)
            files.extend([f"file '{item}'",f'duration {sec:.6f}'])
        files.append(f"file '{item}'")
        concat=d/'concat.txt';concat.write_text('\n'.join(files)+'\n')
        mix=d/'mix.wav';audio(voice,total,mix)
        candidate=d/'preview.mp4'
        run('ffmpeg','-v','error','-y','-f','concat','-safe','0','-i',str(concat),'-i',str(mix),'-map','0:v','-map','1:a','-vf','fps=30,format=yuv420p','-c:v','libx264','-profile:v','baseline','-level','3.1','-preset','veryfast','-crf','23','-maxrate','1300k','-bufsize','2600k','-threads','2','-c:a','aac','-b:a','128k','-movflags','+faststart','-t',str(total),str(candidate))
        p=probe(candidate);v=next(x for x in p['streams'] if x['codec_type']=='video');au=next(x for x in p['streams'] if x['codec_type']=='audio')
        if (v['width'],v['height'],v['codec_name'],au['codec_name'])!=(720,1280,'h264','aac') or not 25<=float(p['format']['duration'])<=45 or candidate.stat().st_size>8*1024*1024:raise ValueError('Preview output failed quality gates')
        run('ffmpeg','-v','error','-i',str(candidate),'-f','null','-')
        out.parent.mkdir(parents=True,exist_ok=True);os.replace(candidate,out)
    result={'state':'publication-candidate' if m.get('privatePreview') is False else 'private-review-only','sha256':sha(out),'duration':float(p['format']['duration']),'bytes':out.stat().st_size,'photos':len(photos),'source':m['source'],'day':m['day'],'url':m['url'],'voiceModel':m['voiceModel'],'rightsVerified':m.get('privatePreview') is False and m.get('rightsVerified') is True}
    out.with_suffix('.json').write_text(json.dumps(result,indent=2));print(json.dumps(result))
if __name__=='__main__':main()

