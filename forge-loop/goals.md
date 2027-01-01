# Project goals: MyBuildy

- MyBuildy is a free desktop app that watches a non-technical builder's Claude Code terminal and tells them, in plain words and by voice, what happened and what to type next.
- It runs locally. Voice, listening and project memory stay on the user's computer.
- It ships only licences that allow it (checked by `scripts/check-licences.mjs`).
- Installed copies update from published GitHub Releases of SukinShetty/mybuildy.

## What the Forge Loop System protects

1. Dependencies stay free of known advisories, or each advisory has a recorded decision.
2. CI, release and packaging config change only on purpose.
3. Releases stay human-controlled: `release.yml` runs only on `v*` tags, and nothing publishes automatically.
4. No secrets enter the repo.
5. The update feed keeps pointing at the right place.
