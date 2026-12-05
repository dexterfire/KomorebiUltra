# Komorebi — agent instructions

## Next sessions

Queued work for fresh sessions: `docs/agents/next-sessions.md`. When you finish a queued block, delete it there.

## Agent skills

### Issue tracker

GitHub Issues on the fork `dexterfire/KomorebiUltra` via `gh` (always `-R dexterfire/KomorebiUltra`, never upstream). See `docs/agents/issue-tracker.md`.

### Triage labels

Default five roles (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`) as GitHub labels. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root `GLOSSARY.md` + `docs/adr/`. See `docs/agents/domain.md`.

## Mila / Komorebi Ultra

- Start with `docs/devlog/MILA-RUNBOOK.md` for current setup, controls, providers, test commands, safe rollout and rollback. See `docs/devlog/2026-12-05-mila.md` for deployed behavior and evidence; `docs/MILA-COHOST-RU.md` is historical.
- Inspect Git and the running executable separately: the live build may include local changes not in the fork. Do not stage unrelated changes or replace the live executable in place.
- During streams use read-only health and filtered logs. Do not consume the live `/poll` queues, send public fixtures, change OBS, or restart the game.
- Do not copy credentials, local profiles, raw mic/chat data or capture frames into docs, commits, or Library. Voice mode commands must come from the host mic, not chat or vision.
- For Mila changes, record verification and gaps in `docs/devlog/`; mirror the current runbook and dated entry in the operator’s local library if one is configured.
