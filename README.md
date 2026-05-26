# AI-Assisted Product Backlog Planning Prototype

This repository contains the prototype developed for a bachelor thesis on AI-assisted product and sprint backlog planning for agile IT projects.

The prototype combines n8n workflows, a local UX console, Qdrant vector storage, OpenAI language models, and optional Jira Cloud integration. It is intended as a research prototype, not as a production-ready project management system.

## What Is Included

- `workflows/` - exported n8n workflows for requirement intake, backlog generation, Jira export, and backlog grooming.
- `console/` - a local Node.js console that wraps the main workflow journey.
- `schemas/` - JSON schemas for normalized requirements, backlog artifacts, traceability records, and grooming results.
- `prompts/` - prompts used by the generation and validation workflows.
- `examples/` - safe sample input data for local testing.
- `scripts/` - helper scripts for importing workflows and resetting local demo state.

Runtime databases, execution logs, API keys, Jira data, n8n owner accounts, and experiment result files are intentionally not included.

## Architecture

```text
Requirement documents
        |
        v
1. Requirement Intake & Normalization
        |
        v
2. Backlog Generation + RAG + INVEST checks
        |
        +--> Qdrant artifact memory
        |
        v
3. Optional Jira Export

4. Jira Backlog Grooming & Sync can read existing Jira backlog items,
   compare them with artifact memory, and propose conservative updates.
```

## Requirements

- Docker and Docker Compose
- Node.js 20 or newer
- n8n-compatible credentials configured locally:
  - OpenAI API credential
  - Qdrant credential
  - optional Jira HTTP Basic Auth credential

The exported workflows do not include real credential IDs or secrets. After importing them into n8n, reconnect credentials in the n8n UI.

## Setup

Copy the environment template and fill in your own values:

```bash
cp .env.example .env
```

Start Qdrant and n8n:

```bash
docker compose up -d
```

Open n8n:

```text
http://localhost:5678
```

Create your local n8n owner account if this is a fresh instance. Then configure the required credentials and import the workflows:

```bash
./scripts/import-workflows.sh
```

Start the local console:

```bash
npm run console
```

The console runs at:

```text
http://localhost:3090
```

## Main Workflows

| Workflow | Purpose |
| --- | --- |
| `1. Requirement Intake & Normalization` | Uploads `.txt` or `.md` project material, extracts requirement candidates, normalizes them, and stores traceability records. |
| `2. Backlog Generation (AI Agent + RAG + INVEST Verification)` | Generates epics, user stories, acceptance criteria, open questions, and traceability links. |
| `3. Jira Export (Backlog → Jira Cloud)` | Produces a dry-run Jira export by default and can create issues only when explicitly enabled. |
| `4. Jira Backlog Grooming & Sync` | Reads a Jira backlog, compares it with artifact memory, validates MoSCoW priorities, and proposes safe updates. |

## Safety Notes

- Jira write operations are disabled by default.
- Real Jira updates require explicit flags in the workflow or console.
- The repository does not include n8n runtime data, Qdrant storage, execution logs, `.env`, API keys, or personal Jira account details.
- The workflows can be inspected directly as JSON files without access to the original author's n8n instance.

## Example Input

A safe sample project charter is available at:

```text
examples/sample_charter.txt
```

Use it to test the intake workflow without exposing private project data.

## Repository Purpose

This repository is provided as supporting material for the bachelor thesis. It demonstrates the prototype structure, workflow logic, schemas, and local run instructions.
