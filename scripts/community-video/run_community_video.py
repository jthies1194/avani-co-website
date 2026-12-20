#!/usr/bin/env python3
"""Scoped remote renderer; server alone controls YouTube and private storage."""
import os,re,json,time,hashlib,base64,subprocess,sys,io
from pathlib import Path
from urllib.request import Request,build_opener,HTTPRedirectHandler
from urllib.error import HTTPError
from urllib.parse import urlparse, urlencode
from tempfile import TemporaryDirectory
from PIL import Image
from render_spotlight import verify_qr
ROOT=Path(__file__).resolve().parent
API="https://bamacoast.com/api/internal/community-video"
class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None
opener=build_opener(NoRedirect())
def get(url,token=None,data=None,limit=1024*1024,timeout=45):
    u=urlparse(url)
    if token:
        if url!=API:raise ValueError('invalid token destination')
    elif u.scheme!='https' or u.netloc not in ('upload.wikimedia.org','thumb.wikimedia.org') or not u.path.startswith('/wikipedia/commons/'):raise ValueError('invalid source')
    headers={'User-Agent':'BamaCoastMarketing/1.0 (https://bamacoast.com/contact; 251-229-3216)','Accept':'application/json' if token else 'image/jpeg'}
    if token:headers['Authorization']='Bearer '+token
    if data is not None:headers['Content-Type']='application/json'
    with opener.open(Request(url,data=json.dumps(data).encode() if data is not None else None,headers=headers),timeout=timeout) as r:
        result=r.read(limit+1)
    if len(result)>limit:raise ValueError('response exceeds bound')
    return result
def identity():
    url=os.environ.get('ACTIONS_ID_TOKEN_REQUEST_URL','')
    bearer=os.environ.get('ACTIONS_ID_TOKEN_REQUEST_TOKEN','')
    u=urlparse(url)
    if u.scheme!='https' or not u.hostname or not u.hostname.endswith('.actions.githubusercontent.com') or not bearer:raise ValueError('Missing GitHub hosted workflow identity')
    query=('&' if u.query else '?')+urlencode({'audience':API})
    with opener.open(Request(url+query,headers={'Authorization':'Bearer '+bearer,'Accept':'application/json'}),timeout=30) as r:
        value=json.loads(r.read(30000))['value']
    if not re.fullmatch(r'[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+',value):raise ValueError('Unexpected identity')
    return value
STEP="startup"
def main():
    global STEP
    STEP="retrieve checked job"
    for _ in range(30):
        job=json.loads(get(API,identity()))
        if job['state']!='preparing':break
        time.sleep(10)
    if job['state'] in ('already-attempted','already-staged'):
        print(job['state']);return
    if job['state']!='ready':raise ValueError('Source job held: '+job['state'])
    if not re.fullmatch('community-[a-f0-9]{24}',job['id']) or not 4<=len(job['photos'])<=8:raise ValueError('invalid job')
    with TemporaryDirectory() as tmp:
        p=Path(tmp);photos=[]
        STEP="download verified public photographs"
        for i,photo in enumerate(job['photos']):
            raw=get(photo['downloadUrl'],limit=800000)
            if hashlib.sha256(raw).hexdigest()!=photo['sha']:raise ValueError('source bytes changed')
            with Image.open(io.BytesIO(raw)) as im:
                if im.format!='JPEG' or im.width<900 or im.height<480:raise ValueError('image gate failed')
                im.verify()
            name=f'photo{i}.jpg';(p/name).write_bytes(raw)
            photos.append({'file':name,'actualCommunity':True,'constructionScene':False,'city':photo['city'],'credit':photo['author'][:60]+' | '+photo['license']+(' | Archival' if photo.get('archiveId') else '')})
        script="What would it look like to make your next move on the Alabama Gulf Coast? From time by the water to exploring a different community, there is a lot to discover. Start with the places that fit the way you want to live, then compare the homes and neighborhoods available today. A local real estate broker can help you narrow down your choices. Scan the code or visit the website link on our channel profile to get started."
        if any(x.get('archiveId') for x in job['photos']):script='Take a glimpse into the coastal communities of Alabama. These historical photographs offer a look at places along the Gulf Coast, from time near the water to the natural scenery along local trails. Think about the type of neighborhood you would enjoy, and how you would spend your weekends. If you are considering a move today, explore current homes and ask a local real estate broker about the details that matter to you. Scan the code or visit our channel profile for current properties.'
        STEP='generate narration'
        (p/'script.txt').write_text(script)
        result=subprocess.run([sys.executable,str(ROOT/'narrate_spotlight.py'),str(p/'script.txt'),str(p/'voice.wav')],capture_output=True,text=True,env={**os.environ,'BC_SYNTHETIC_TEST':'1'})
        if result.returncode:
            safe=' '.join(x for x in result.stderr.splitlines() if x.startswith('HOLD: natural narration failed'))
            raise ValueError(safe[:150] or 'Narration generation failed without a duration result')
        print(result.stdout.strip())
        m={'kind':'community','factsChecked':True,'privatePreview':False,'publicationCandidate':True,'rightsVerified':True,'voiceModel':'kokoro:am_fenrir','voiceFile':'voice.wav','photos':photos,'url':job['url'],'source':'Wikimedia Commons','credit':'Community photo credit in video description','day':job['day'],'headline':'Discover Alabama’s Gulf Coast','subheadline':'Explore coastal communities'}
        (p/'manifest.json').write_text(json.dumps(m))
        STEP='render and decode video'
        out=p/'community.mp4'
        subprocess.run([sys.executable,str(ROOT/'render_spotlight.py'),str(p/'manifest.json'),str(out)],check=True)
        proof=json.loads(out.with_suffix('.json').read_text())
        proof['qrVerified']=verify_qr(out,proof['duration'],job['url'])
        data=out.read_bytes()
        if not proof['qrVerified'] or hashlib.sha256(data).hexdigest()!=proof['sha256']:raise ValueError('QR or render hash failed')
        STEP='stage verified media and publish'
        result=json.loads(get(API,identity(),{'id':job['id'],'media':base64.b64encode(data).decode(),'proof':proof},timeout=240))
        if result.get('state')!='accepted' or result.get('privacy')!='public' or not re.fullmatch('[a-zA-Z0-9_-]{11}',result.get('id') or ''):raise ValueError('Public upload not confirmed: '+str(result.get('state')))
        print('PUBLIC https://www.youtube.com/shorts/'+result['id'])
if __name__=='__main__':
    try:main()
    except Exception as e:
        # Suppress sensitive request data and URLs; preserve explicit gate messages.
        detail=('HTTP '+str(e.code)) if isinstance(e,HTTPError) else (str(e) if isinstance(e,ValueError) else type(e).__name__)
        print('::error::'+STEP+' — '+detail[:160].replace('\n',' '),flush=True)
        raise SystemExit(1) from None
