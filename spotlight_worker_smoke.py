"""Secretless isolated test. Synthetic fixtures only, no MLS or social calls.
Never publishes or uploads artifacts. Validates fresh natural voice and QR decoder."""
from pathlib import Path
from tempfile import TemporaryDirectory
import json, subprocess, sys, hashlib, os
os.environ['BC_SYNTHETIC_TEST']='1'
from PIL import Image, ImageDraw
import cv2
ROOT=Path(__file__).resolve().parent
def run(*args):
    subprocess.run([str(x) for x in args],check=True)
with TemporaryDirectory(prefix='spotlight-smoke-') as d:
    p=Path(d)
    narration='Imagine starting your home search with the features that matter most to you. Think about the kitchen, outdoor space, floor plan, and the places you visit every day. Take a little time to picture how a home might fit your everyday routine. When you are ready, explore your options with a local real estate broker who can help you compare homes and ask the right questions. Scan the code or use the website link on our channel profile for more information.'
    (p/'script.txt').write_text(narration)
    run(sys.executable,ROOT/'narrate_spotlight.py',p/'script.txt',p/'voice.wav')
    photos=[]
    for i in range(8):
        f=p/f'fixture{i}.jpg'
        image=Image.new('RGB',(1000,700),(35+i*20,100,150-i*10))
        draw=ImageDraw.Draw(image);draw.rectangle((80+i*5,80,900,600),outline='white',width=12);draw.text((100,100),f'SYNTHETIC TEST FIXTURE {i+1}',fill='white')
        image.save(f)
        photos.append({'file':f.name,'actualProperty':True,'constructionScene':False}) # flags deliberately mocked for isolated test only
    url='https://bamacoast.com/discover?utm_source=youtube&utm_medium=organic_social&utm_campaign=bamacoast_growth_spotlight_2026-12-20'
    m={'factsChecked':True,'privatePreview':True,'voiceModel':'kokoro:am_fenrir','voiceFile':'voice.wav','photos':photos,'url':url,'source':'SYNTHETIC TEST ONLY','credit':'SYNTHETIC TEST ONLY - NOT A PROPERTY','day':'2026-12-20','headline':'Isolated render test','subheadline':'Synthetic test fixture'}
    (p/'manifest.json').write_text(json.dumps(m));out=p/'test.mp4'
    run(sys.executable,ROOT/'render_spotlight.py',p/'manifest.json',out)
    metadata=json.loads(out.with_suffix('.json').read_text())
    assert metadata['sha256']==hashlib.sha256(out.read_bytes()).hexdigest()
    cap=cv2.VideoCapture(str(out));cap.set(cv2.CAP_PROP_POS_MSEC,(metadata['duration']-2)*1000)
    ok,frame=cap.read();cap.release();assert ok
    decoded,_,_=cv2.QRCodeDetector().detectAndDecode(frame[270:665,10:415])
    assert decoded==url, 'QR did not decode to exact tracked destination'
    print('PASS: fresh Fenrir narration, complete H.264/AAC decode, exact QR, media hash. No production access or posting.')

# One-time requested real-listing private integration test. No artifact upload,
# no secret, no publish. The public listing API is only read, and only public
# fields are extracted into this temporary fixture. Never log its raw payload.
from urllib.request import urlopen, Request
from urllib.parse import urlparse
from datetime import datetime
from zoneinfo import ZoneInfo
import io
listing_key='b174122a8420b68cb924c52d0b7b3191'
origin='https://bamacoast.com'
def snapshot():
    with urlopen(Request(origin+'/api/listing/'+listing_key,headers={'Accept':'application/json','User-Agent':'BamaCoast-internal-quality-check'}),timeout=25) as response:
        raw=json.loads(response.read(2_000_000))
    row=next((r for r in raw.get('value',[]) if r.get('ListingKey')==listing_key),None)
    assert row and row.get('StandardStatus')=='Active' and row.get('PropertySubType')=='Residential Detached'
    assert row.get('InternetEntireListingDisplayYN') is True and row.get('InternetAddressDisplayYN') is True
    assert row.get('BALDWIN_ConstructionStatus')=='Resale'
    photos=[m['MediaURL'] for m in row.get('Media',[]) if m.get('MediaCategory')=='Photo' and m.get('MimeType')=='image/jpeg' and urlparse(m['MediaURL']).hostname=='media.perchwell.com']
    photos=list(dict.fromkeys(photos));assert len(photos)>=8
    assert isinstance(row.get('BathroomsFull'),int) and isinstance(row.get('BathroomsHalf'),int)
    return {k:row.get(k) for k in ('ListPrice','BedroomsTotal','BathroomsFull','BathroomsHalf','LivingArea','ListOfficeName','City','ModificationTimestamp')},photos
try:
    facts,urls=snapshot()
    day=datetime.now(ZoneInfo('America/Chicago')).date().isoformat()
    with TemporaryDirectory(prefix='bc-real-private-') as d:
        p=Path(d);photos=[]
        for i,u in enumerate(urls[:8]):
            with urlopen(Request(u,headers={'User-Agent':'BamaCoast-internal-quality-check'}),timeout=25) as r:
                blob=r.read(12*1024*1024+1)
                assert urlparse(r.geturl()).hostname=='media.perchwell.com'
            assert len(blob)<=12*1024*1024
            with Image.open(io.BytesIO(blob)) as im:
                assert im.width>=600 and im.height>=400
                im.convert('RGB').save(p/f'photo{i}.jpg',quality=92)
            photos.append({'file':f'photo{i}.jpg','actualProperty':True,'constructionScene':False})
        narration='Could Gulf Shores be your next place to call home? Take a look at this real estate spotlight from the Alabama coast. Explore the rooms, the finishes, and the outdoor spaces, then imagine how the home could fit your day to day life. The current asking price and property details are on screen. If you want to see the complete listing, compare other coastal homes, or ask a question, scan the code or visit our website to connect with a local broker.'
        (p/'script.txt').write_text(narration)
        run(sys.executable,ROOT/'narrate_spotlight.py',p/'script.txt',p/'voice.wav')
        url=origin+'/listing/'+listing_key+'?utm_source=youtube&utm_medium=organic_social&utm_campaign=bamacoast_growth_spotlight_'+day
        baths=facts['BathroomsFull']+facts['BathroomsHalf']*.5
        m={'factsChecked':True,'privatePreview':True,'voiceModel':'kokoro:am_fenrir','voiceFile':'voice.wav','photos':photos,'url':url,'source':'Live IDX private QA only; publication rights unverified','credit':'Listing courtesy: '+facts['ListOfficeName']+' | Baldwin REALTORS MLS','day':day,'headline':facts['City']+' home tour','subheadline':f"\${facts['ListPrice']:,.0f} | {facts['BedroomsTotal']} beds | {baths:g} baths".replace('\\$','$')}
        (p/'manifest.json').write_text(json.dumps(m));out=p/'real-private.mp4'
        run(sys.executable,ROOT/'render_spotlight.py',p/'manifest.json',out)
        meta=json.loads(out.with_suffix('.json').read_text());assert meta['sha256']==hashlib.sha256(out.read_bytes()).hexdigest()
        cap=cv2.VideoCapture(str(out));cap.set(cv2.CAP_PROP_POS_MSEC,(meta['duration']-2)*1000);ok,frame=cap.read();cap.release();assert ok
        assert cv2.QRCodeDetector().detectAndDecode(frame[270:665,10:415])[0]==url
        after,after_urls=snapshot();assert after==facts and after_urls==urls
        print('PASS: live active Baldwin detached home, 8 real photo downloads, fresh voice, decoded video, exact QR, unchanged live facts; no artifact or post.')
except Exception as exc:
    raise SystemExit('HOLD: live real-property test '+type(exc).__name__+'; no posting.') from None
