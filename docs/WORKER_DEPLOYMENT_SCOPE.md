# Cloudflare Worker deployment scope

This repository uses separate GitHub Actions deployment workflows for each production Worker. A push to `main` deploys only the component whose runtime code, Wrangler configuration, or explicitly listed runtime dependency changed.

## Production deployment map

| Component | Deployment workflow | Runtime path dependencies |
|---|---|---|
| BETFAN adapter | `.github/workflows/deploy-betfan-adapter-production.yml` | `workers/betfan/index.ts`, `workers/betfan/mapping.ts`, `market-catalogue.ts`, `player-identity.ts`, `canonical-event-db.ts`, `event-identity.ts`, BETFAN Wrangler config |
| Betclic PL adapter | `.github/workflows/deploy-betclic-adapter-production.yml` | `workers/betclic/client.ts`, `index.ts`, `normalization.ts`, `protobuf.ts`, `sync.ts`, `market-catalogue.ts`, Betclic Wrangler config |
| Odds orchestrator | `.github/workflows/deploy-odds-orchestrator-production.yml` | `workers/odds-orchestrator/batch-workflow.ts`, `index.ts`, `safety.ts`, `workflow.ts`, orchestrator Wrangler config |
| Superbet | `.github/workflows/deploy-superbet-production.yml` | `workers/superbet/index.ts`, `normalization.ts`, `sync.ts`, `market-catalogue.ts`, Superbet Wrangler config |
| LVBet | `.github/workflows/deploy-lvbet-production.yml` | `workers/lvbet/index.ts`, `normalization.ts`, `sync.ts`, `market-catalogue.ts`, LVBet Wrangler config |
| eFortuna | `.github/workflows/deploy-efortuna-worker-production.yml` | `workers/efortuna/index.ts`, `sync.ts`, `market-catalogue.ts`, eFortuna Wrangler config |
| STS | `.github/workflows/deploy-sts-production.yml` | `workers/sts/index.ts`, `normalization.ts`, `sync.ts`, `market-catalogue.ts`, STS Wrangler config |
| Public odds API | `.github/workflows/deploy-public-api.yml` | `workers/public-api/index.ts`, `market-catalogue.ts`, Public API Wrangler config |
| User API | `.github/workflows/deploy-user-api.yml` | `workers/user-api/index.ts`, User API Wrangler config |

The shared `workers/shared/market-catalogue.ts` module is imported by all provider adapters and the public API, so changing it intentionally deploys those consumers. BETFAN additionally imports `player-identity.ts` and `canonical-event-db.ts`, which transitively import `event-identity.ts`; those identity changes deploy BETFAN only.

Root dependency manifest/lock changes (`package.json`, `package-lock.json`) trigger the affected Worker deployment workflows because every Worker build installs from the root package manifest. Worker deployment filters list production runtime source files explicitly; README files, test files, and workflow-definition changes do not trigger production deployments. Workers CI still validates source and workflow changes. Other files under `workers/shared/**`, including tests, do not trigger production deployment unless they are added as an actual runtime dependency of a Worker.

## Orchestration and secrets

- The Cloudflare Cron on `predyktor-odds-orchestrator` remains the only scheduled bookmaker collection entry point. Provider Workers remain on-demand adapters.
- Deploying the orchestrator does not deploy provider adapters and does not rewrite provider secrets.
- Routine Betclic code deployments preserve the existing paired adapter/orchestrator sync token; they do not rotate credentials. Token provisioning or rotation must be a separate explicitly approved operation.
- Existing provider tokens for other adapters are preserved by ordinary code deployments.
- Superbet's one-event production write probe runs only on a manual dispatch with `confirm_production=true`; automatic pushes deploy and verify health/discovery without writing an event.
- BETFAN's separate manually gated deployment workflow is retained as a recovery path; it is not a scheduler.

## Pull request safety

Production deployment workflows deploy only on pushes to `main` (or an explicitly confirmed manual dispatch where supported). Pull request events may run validation jobs, but must never deploy production Workers or mutate Cloudflare secrets.

When adding a Worker or importing another shared runtime module, update this matrix and the exact `paths` filters of every consumer workflow. Do not use a blanket `workers/shared/**` deployment trigger.
