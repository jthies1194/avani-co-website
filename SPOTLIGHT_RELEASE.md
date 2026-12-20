# BamaCoast growth review candidate — December 20, 2026
**Do not deploy or merge yet.** Base: dbfff693218774a5a0cb95a864f93844ae5e9760. Proposed index v472/server v271.

- Daily broker-only queue chooses eligible active homes or rotating builder/community topics; deduplicates, prepares a script and tracked landing links, and fails closed when data or media rights cannot be verified.
- Homepage discovery cards and three new public landing routes; existing QR codes preserved. Existing opt-in saved-search followups retained, with no marketing enrollment solely from registration.
- Source-specific traffic, registration, and inquiry counts; tracked links for campaigns.
- Private review upload and fresh MLS snapshot checks before managed YouTube uploads. No text-only fallback. No public uploads without explicit approval.
- Local tests: JS syntax; discovery routes; Google integration mock; 99 inline scripts and existing CRM safeguards; spotlight eligibility, dedup, stale data, media hash, authorization, storage privacy and CSRF. Responsive Chromium isolated homepage preview tested at desktop and mobile sizes.

## Release blockers
1. Verify real Baldwin feed fields/eligible results in isolated staging with no outbound publication; verify real storage quota and configure a dedicated private Supabase bucket with BC_SPOTLIGHT_BUCKET if using private staging.
2. End-to-end unattended production media renderer (natural voice/music, correctly licensed real photos, stable output) is not implemented in this Node candidate. The scheduled ChatGPT draft task may render where its tools permit, but an unattended run has not been demonstrated. Keep media approval and upload disabled until tested.
3. Community/builder facts and permission evidence still require review; no unverified incentives are promised. Confirm current official sources. Existing consent-based alerts remain; no new personalized drip based on passive browsing.
4. Test actual authenticated CRM on staging, first private upload/playback, UTM registration attribution and published-link flow; no live provider calls were exercised by local tests.
5. Review screenshots with owner; preserve production and current live scheduler until approval; no paid service assumed.

## Follow-up eligibility and rendering test
- Live GoDaddy preview reports healthy and points to production base; the preview uses main and was not repointed or published. Live /discover signup link preserves tracking into the real registration form (no test account submitted). Live Fairhope listing reports 4 rounded baths versus 3.5 in remarks; managed spotlights now require actual full and half bath values and hash all photo URLs. Changed photos, rounded/missing bathrooms, stale price and status hold the draft.
- Analytics writes serialize and merge in-flight registrations/traffic back into the buffer after failure; analytics-retry-test.cjs passes.
- render_spotlight.py is a reusable, private-only offline video assembler using FFmpeg, Pillow, NumPy and reportlab. The real-asset regression rendered 8 photos, previous approved natural narration, original music and tracked QR to a 28.77-second 720x1280 H.264/AAC MP4 (1.18 MB), completely decoded without errors. Fixture assets are not committed. QR graphic inspected, independent QR decoder not available.
- narrate_spotlight.py supports the offline Kokoro/Fenrir model; missing model is a hard hold, verified locally. Actual fresh voice generation remains a release blocker. Do not claim an automated end-to-end render or publish readiness until a new topic can run unattended with an approved model, rights-cleared photos, auth and private storage.
- Supabase live inspection found one private existing uploads bucket, zero objects; no dedicated spotlight storage configured, no DB changes. Do not reuse unrelated bucket without policy review. No live account, contact, outbound posts or production changes.
