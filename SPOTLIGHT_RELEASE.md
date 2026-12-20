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
