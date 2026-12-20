#!/usr/bin/env python3
"""Create approved Fenrir narration using an already-provisioned Kokoro model.
No remote fallback, no credential use, no automatic model downloads."""
import argparse, os, re, wave
from pathlib import Path
import numpy as np
def main():
    p=argparse.ArgumentParser();p.add_argument('script',type=Path);p.add_argument('output',type=Path);a=p.parse_args()
    text=a.script.read_text().strip()
    if not 45<=len(text.split())<=100 or re.search(r'\b(?:bama\s*coast|jimmy\s+thies)\b',text,re.I):raise SystemExit('Narration must be 45–100 words and must not say brand or surname.')
    os.environ['HF_HUB_OFFLINE']='1';os.environ['TRANSFORMERS_OFFLINE']='1'
    try:
        from kokoro import KPipeline
        pipeline=KPipeline(lang_code='a',repo_id='hexgrad/Kokoro-82M')
        def synth(speed):
            clips=[np.asarray(audio.detach().cpu() if hasattr(audio,'detach') else audio,dtype=np.float32) for _,_,audio in pipeline(text,voice='am_fenrir',speed=speed) if audio is not None]
            if not clips or any(not np.all(np.isfinite(c)) for c in clips):raise ValueError('No valid audio')
            return np.concatenate(clips)
        samples=synth(.94);seconds=len(samples)/24000
        if seconds<22 or seconds>42:
            samples=synth(.84 if seconds<22 else 1.04);seconds=len(samples)/24000
        if not 22<=seconds<=42:raise ValueError(f'Narration duration {seconds:.2f}s outside target; revise script')
        if np.sqrt(np.mean(samples*samples))<.005:raise ValueError('Silent narration')
        a.output.parent.mkdir(parents=True,exist_ok=True)
        with wave.open(str(a.output),'wb') as f:
            f.setnchannels(1);f.setsampwidth(2);f.setframerate(24000);f.writeframes((np.clip(samples,-.98,.98)*32767).astype('<i2').tobytes())
        print('Natural voice generated:',round(seconds,2),'seconds')
    except Exception as exc:
        raise SystemExit('HOLD: natural narration failed ('+type(exc).__name__+'). '+(str(exc)[:180] if os.environ.get('BC_SYNTHETIC_TEST')=='1' else 'No fallback generated.')) from None
if __name__=='__main__':main()
