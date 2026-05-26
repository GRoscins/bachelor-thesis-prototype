# Backlog Grooming Console

Local UX wrapper over the exported n8n workflows and Qdrant. The console does not replace the workflows: it gathers the main user journey into one screen, lets the user edit generated backlog artifacts, and then sends them to Jira in dry-run or online mode.

## Run

```bash
node console/server.js
```

Defaults:

- Console: `http://localhost:3090`
- n8n: `http://localhost:5678`
- Qdrant: `http://localhost:6333`

Override example:

```bash
CONSOLE_PORT=3091 N8N_BASE_URL=http://localhost:5678 QDRANT_BASE_URL=http://localhost:6333 node console/server.js
```

## MVP Capabilities

- Upload one or more `.md` / `.txt` documents into Workflow 1.
- Review extracted requirement candidates, confidence, evidence, and normalized requirement summaries.
- Export traceability JSONL audit records for intake executions.
- Run Workflow 2 to generate backlog artifacts.
- Review Epics, Stories, priorities, acceptance criteria counts, open questions, and traceability coverage.
- Edit `artifact_json` before Jira export, with line numbers for JSON syntax repair.
- Run Jira export through Workflow 3 in `dry-run` or `online` mode.
- Run Jira backlog grooming through Workflow 4 with MoSCoW validation.
- Leave JQL empty in grooming to use all unfinished Epic and Story issues in the selected project.
- Export the groomed backlog to Jira from the Grooming tab.
- Preview and delete matching Jira Epics and Stories for clean tests.
- Reset demo state with `Reset test state` without changing Jira.
- Search traceability records in Qdrant.

## Limits

- The console expects the workflows to be imported and published in n8n.
- Waiting for Workflow 1 execution data requires an n8n API key in `N8N_API_KEY`.
- Online Jira mode creates real Jira issues. Review edited backlog JSON and the mode switch before running it.
- Jira cleanup deletes real Jira issues and is not reversible. Always run the preview first.
- `Reset test state` clears Qdrant artifact memory, Qdrant traceability collection, and `data/traceability/requirement_traceability.jsonl`; Jira issues and n8n execution history are not deleted.
- The repository does not include the original author's n8n account, credentials, execution history, or API keys.
