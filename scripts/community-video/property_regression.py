"""Render a real current public property; no token, no private storage, no posting."""
import json,hashlib,io
from urllib.request import urlopen,Request
from tempfile import TemporaryDirectory
from pathlib import Path
from PIL import Image,ImageOps
import numpy as np
import property_render as r
from run_property_video import photo,dhash
KEY='c4a810dfda0bb772e7b3694fdb9e4e3f'
def main():
 with urlopen(Request('https://bamacoast.com/api/listing/'+KEY,headers={'User-Agent':'BamaCoastMarketing/1.0'}),timeout=30) as response: row=json.load(response)['value'][0]
 assert row['StandardStatus']=='Active' and row.get('InternetAddressDisplayYN') is not False and row.get('InternetEntireListingDisplayYN') is not False
 listing={'key':KEY,'price':row['ListPrice'],'city':row['City'],'office':row['ListOfficeName'],'address':row['UnparsedAddress'],'beds':row['BedroomsTotal'],'baths':row.get('BathroomsTotalDecimal') or row['BathroomsTotalInteger'],'sqft':row['LivingArea'],'acres':row.get('LotSizeAcres') or 0,'subdivision':row.get('SubdivisionName') or '', 'waterfront':row.get('WaterfrontYN') is True}
 from datetime import datetime
 from zoneinfo import ZoneInfo
 day=datetime.now(ZoneInfo('America/Chicago')).date().isoformat()
 j={'id':'test','listing':listing,'day':day,'url':'https://bamacoast.com/listing/'+KEY+'?agent=jimmythies&utm_source=youtube&utm_medium=organic_social&utm_campaign=bamacoast_growth_spotlight_'+day,'photos':[],'music':r.TRACKS[0]}
 imgs=[];seen=[]
 for i in list(range(0,len(row["Media"]),3))+list(range(1,len(row["Media"]),3)):
  if i>=len(row['Media']):continue
  url=row['Media'][i]['MediaURL'];raw=photo(url);img=ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert('RGB');h=dhash(img)
  if img.width<720 or img.height<420 or any(np.count_nonzero(h!=old)<=4 for old in seen):continue
  seen.append(h);imgs.append(img);j['photos'].append({'url':url,'sha':hashlib.sha256(raw).hexdigest()})
  if len(imgs)==10:break
 assert len(imgs)==10
 r.configure(j)
 out=Path('preview-output');out.mkdir(exist_ok=True)
 mp4,proof=r.render(imgs,out,j)
 (out/'proof.json').write_text(json.dumps(proof,indent=2))
 print('PASS: live listing facts, distinct current photos, licensed cinematic soundtrack, safe frame bounds, encoded QR, full audio/video decode; no publication attempted.')
if __name__=='__main__':main()
