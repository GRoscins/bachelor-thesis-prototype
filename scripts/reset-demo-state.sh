#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

COLLECTION="${QDRANT_ARTIFACT_COLLECTION:-thesis_backlog_artifacts}"
TRACE_COLLECTION="${QDRANT_TRACEABILITY_COLLECTION:-thesis_requirement_traceability}"
VECTOR_SIZE="${QDRANT_VECTOR_SIZE:-1024}"
VECTOR_DISTANCE="${QDRANT_VECTOR_DISTANCE:-Cosine}"

echo "Ensuring Qdrant is running..."
docker compose up -d qdrant >/dev/null
until curl -fsS http://localhost:6333/healthz >/dev/null; do
  sleep 1
done

echo "Recreating Qdrant artifact memory collection for a clean vector index..."
curl -fsS -X DELETE "http://localhost:6333/collections/${COLLECTION}" >/dev/null || true
curl -fsS -X PUT "http://localhost:6333/collections/${COLLECTION}" \
  -H "Content-Type: application/json" \
  -d "{\"vectors\":{\"size\":${VECTOR_SIZE},\"distance\":\"${VECTOR_DISTANCE}\"},\"on_disk_payload\":true}" | jq .

if [[ "${RESET_TRACEABILITY:-false}" == "true" ]]; then
  echo "Recreating Qdrant requirement traceability collection..."
  curl -fsS -X DELETE "http://localhost:6333/collections/${TRACE_COLLECTION}" >/dev/null || true
fi

if ! curl -fsS "http://localhost:6333/collections/${TRACE_COLLECTION}" >/dev/null 2>&1; then
  echo "Creating Qdrant requirement traceability collection..."
  curl -fsS -X PUT "http://localhost:6333/collections/${TRACE_COLLECTION}" \
    -H "Content-Type: application/json" \
    -d "{\"vectors\":{\"size\":${VECTOR_SIZE},\"distance\":\"${VECTOR_DISTANCE}\"},\"on_disk_payload\":true}" | jq .
fi

if [[ "${RESET_N8N_EXECUTIONS:-false}" == "true" ]]; then
  echo "Stopping n8n and clearing execution history..."
  docker compose stop n8n
  rm -f n8n_data/database.sqlite-shm n8n_data/database.sqlite-wal n8n_data/crash.journal
  mkdir -p .tmp
  sqlite3 n8n_data/database.sqlite "select apiKey from user_api_keys limit 1;" > .tmp/n8n_api_key 2>/dev/null || true
  sqlite3 n8n_data/database.sqlite \
    "PRAGMA foreign_keys=ON; DELETE FROM execution_entity; DELETE FROM insights_raw; DELETE FROM insights_metadata; DELETE FROM insights_by_period; VACUUM; PRAGMA integrity_check;"
  rm -f n8n_data/database.sqlite-shm n8n_data/database.sqlite-wal n8n_data/crash.journal
  docker compose up -d n8n
  until curl -fsS http://localhost:5678/healthz >/dev/null; do
    sleep 1
  done
fi

echo "Demo state reset complete."
