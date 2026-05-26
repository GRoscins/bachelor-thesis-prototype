#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

workflows=(
  "1. Ingestion & Data Preparation.json"
  "2. Backlog Generation (AI Agent + RAG + INVEST Verification).json"
  "3. Jira Export (Backlog → Jira Cloud).json"
  "4. Jira Backlog Grooming & Sync.json"
)

docker compose up -d qdrant
docker compose stop n8n >/dev/null 2>&1 || true

for workflow in "${workflows[@]}"; do
  echo "Importing $workflow"
  docker compose run --rm \
    -v "$ROOT_DIR/workflows/$workflow:/tmp/workflow.json:ro" \
    n8n import:workflow --input=/tmp/workflow.json
done

for workflow_id in \
  "19PtRRDIuCaGIHJkho93T" \
  "-6CMMipzdCZSIfC84AdyY" \
  "k3vQ9LEMti7ji2Al" \
  "lmHFMy9uYRIbXeJL1gDh"
do
  echo "Publishing $workflow_id"
  docker compose run --rm n8n publish:workflow --id="$workflow_id"
done

docker compose up -d n8n
until curl -fsS http://localhost:5678/healthz >/dev/null; do
  sleep 1
done

echo "n8n is ready at http://localhost:5678"
