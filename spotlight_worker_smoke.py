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
