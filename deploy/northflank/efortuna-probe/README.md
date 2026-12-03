# PREDYKTOR eFortuna Northflank probe

Isolated Node.js HTTP service for a controlled eFortuna connectivity test.

## Safety
- GET /health makes no provider requests.
- POST /probe makes exactly one eFortuna catalogue request.
- No retry, database connection, persistence, scheduled task or write endpoint.
- POST /probe requires the PROBE_TOKEN environment variable via the x-probe-token header.

## Northflank configuration
- Source repository: nocturneONS/predyktor
- Branch: feat/efortuna-render-workflow-test
- Dockerfile path: deploy/northflank/efortuna-probe/Dockerfile
- Build context: deploy/northflank/efortuna-probe
- Exposed port: 8080 (or the PORT injected by the platform)
- Environment: PROBE_TOKEN (generate a unique random value and keep it private)

## Endpoints
- GET /health
- POST /probe with header x-probe-token: <PROBE_TOKEN>
