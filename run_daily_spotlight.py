#!/usr/bin/env python3
"""Scoped, private-only worker. No login, lead data, social credentials or public publication.
Only runs after the deployment owner configures a private preview token and actual media grants."""
import base64, hashlib, io, json, os, re, socket, ipaddress, subprocess, sys
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlparse
from urllib.request import Request, build_opener, HTTPRedirectHandler
from PIL import Image
import cv2
ROOT=Path(__file__).resolve().parent
ENDPOINT='https://bamacoast.com/api/internal/spotlight-worker'
class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None
OPENER=build_opener(NoRedirect())
def request(url,token=None,payload=None,limit=12*1024*1024):
    u=urlparse(url)
    if u.scheme!='https' or not u.hostname or u.username or u.password or u.port not in (None,443): raise ValueError('Invalid HTTPS location')
    if not token:
        for info in socket.getaddrinfo(u.hostname,443,type=socket.SOCK_STREAM):
            if not ipaddress.ip_address(info[4][0]).is_global:raise ValueError('Nonpublic media destination')
    headers={'Accept':'application/json' if token else 'image/*'}
    if token:
        if url!=ENDPOINT:raise ValueError('Token destination denied')
        headers['Authorization']='Bearer '+token
    body=None
    if payload is not None:headers['Content-Type']='application/json';body=json.dumps(payload).encode()
    with OPENER.open(Request(url,data=body,headers=headers),timeout=30) as r:
        data=r.read(limit+1)
    if len(data)>limit:raise ValueError('Asset exceeds bound')
    return data
def main():
    token=os.environ.get('BC_SPOTLIGHT_WORKER_TOKEN','')
    if not re.fullmatch('[a-fA-F0-9]{64}',token):raise SystemExit('HOLD: worker token not configured')
    job=json.loads(request(ENDPOINT,token))
    state=job.get('state')
    if state!='ready-private':
        if state in ('hold-no-candidate','hold-media-rights','hold-stale-listing','already-staged'):print(state);return
        raise ValueError('Worker job unavailable')
    s=job['spotlight'];g=job['media']; public_candidate=job.get('renderMode')=='publication-candidate' and g.get('autoPublic') is True and s.get('kind')=='home'
    if not re.fullmatch('[a-f0-9]{24}',s['id']):raise ValueError('Unexpected ID')
    with TemporaryDirectory(prefix='bc-daily-') as d:
        p=Path(d);photos=[]
        for i,u in enumerate(g['photos']):
            raw=request(u,limit=12*1024*1024)
            with Image.open(io.BytesIO(raw)) as image:
                if image.width<600 or image.height<400 or image.width*image.height>40_000_000:raise ValueError('Photo quality gate')
                image.convert('RGB').save(p/f'photo{i}.jpg',quality=92)
            photos.append({'file':f'photo{i}.jpg','actualProperty':True,'constructionScene':False})
        # Neutral generic narration. Current numerical details appear visually only.
        script='Imagine starting your home search with the features that matter most to you. Think about the kitchen, outdoor space, floor plan, and the places you visit every day. Take a little time to picture how a home might fit your everyday routine. When you are ready, explore your options with a local real estate broker who can help you compare homes and ask the right questions. Scan the code or use the website link on our channel profile for more information.'
        if s['kind']=='community':
            script='Thinking about making a move to coastal Alabama? Explore the community featured here and see the kinds of places you could call home. Compare the location, available properties, and the details that matter to your plans. A local real estate broker can help you understand the differences and answer questions about current availability. Scan the code or use the website link on our channel profile to start exploring.'
        elif s['kind']=='builder':
            script='Thinking about building a home on the Alabama coast? Start with the floor plans, location, finishes, and lot options that fit your priorities. Ask about what is included, the construction timeline, and any current incentives in writing. A local real estate broker can help you compare the options before deciding. Scan the code or use the website link on our channel profile to explore your next steps.'
        (p/'script.txt').write_text(script)
        subprocess.run([sys.executable,str(ROOT/'narrate_spotlight.py'),str(p/'script.txt'),str(p/'voice.wav')],check=True)
        listing=s.get('listing')
        detail=f"${listing['price']:,.0f} | {listing['beds']} beds | {listing['baths']} baths" if listing else 'Explore current information and local guidance'
        manifest={'factsChecked':True,'privatePreview':not public_candidate,'publicationCandidate':public_candidate,'rightsVerified':public_candidate,'voiceModel':'kokoro:am_fenrir','voiceFile':'voice.wav','photos':photos,'url':s['link'],'source':g['source'],'credit':g['credit'],'day':s['day'],'headline':s['title'].replace(' · ',' in '),'subheadline':detail}
        (p/'manifest.json').write_text(json.dumps(manifest))
        out=p/'preview.mp4'
        subprocess.run([sys.executable,str(ROOT/'render_spotlight.py'),str(p/'manifest.json'),str(out)],check=True,stdout=subprocess.DEVNULL)
        result=json.loads(out.with_suffix('.json').read_text())
        from render_spotlight import verify_qr
        if not verify_qr(out,result['duration'],s['link']):raise ValueError('QR validation failed')
        data=out.read_bytes()
        if hashlib.sha256(data).hexdigest()!=result['sha256']:raise ValueError('Media hash mismatch')
        if public_candidate and (result.get('state')!='publication-candidate' or result.get('rightsVerified') is not True):raise ValueError('Publication render verification failed')
        answer=json.loads(request(ENDPOINT,token,{'spotlightId':s['id'],'mime':'video/mp4','renderMode':'publication-candidate' if public_candidate else 'private-review','media':base64.b64encode(data).decode()}))
        if answer.get('ok') is not True:raise ValueError('Preview was not staged')
        print('READY: private CRM video staged; public upload not attempted.')
if __name__=='__main__':
    try:main()
    except Exception as e:raise SystemExit('HOLD: private render or upload failed ('+type(e).__name__+'). No publication attempted.') from None

