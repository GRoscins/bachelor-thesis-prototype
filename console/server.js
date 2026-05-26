const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(__dirname, 'public');
const SNAPSHOT_DIR = path.join(ROOT, 'data', 'jira-snapshots');
const INTAKE_BATCH_DIR = path.join(ROOT, 'data', 'intake-batches');

const PORT = Number(process.env.CONSOLE_PORT || 3090);
const N8N_BASE_URL = (process.env.N8N_BASE_URL || 'http://localhost:5678').replace(/\/$/, '');
const QDRANT_BASE_URL = (process.env.QDRANT_BASE_URL || 'http://localhost:6333').replace(/\/$/, '');
const INTAKE_WORKFLOW_ID = '19PtRRDIuCaGIHJkho93T';
const BACKLOG_WORKFLOW_ID = '-6CMMipzdCZSIfC84AdyY';
const GROOMING_WORKFLOW_ID = 'lmHFMy9uYRIbXeJL1gDh';
const INTAKE_FORM_PATH = '/form/e1d24680-cd26-4706-963e-c0476ab6ab5b';
const GROOMING_FORM_PATH = '/form/jira-backlog-grooming-form';
const BACKLOG_WEBHOOK_PATH = '/webhook/backlog-generate';
const JIRA_EXPORT_PATH = '/webhook/jira-export';
const LARGE_SCOPE_THRESHOLD = Number(process.env.JIRA_LARGE_SCOPE_THRESHOLD || 50);
const DEFAULT_JIRA_BASE_URL = 'https://your-jira-domain.example.com';
const DEFAULT_JIRA_PROJECT_KEY = 'DEMO';

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function readApiKey() {
  if (process.env.N8N_API_KEY) return process.env.N8N_API_KEY.trim();
  return '';
}

function readEnvValue(name) {
  if (process.env[name]) return process.env[name].trim();
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return '';
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^([^=]+)=(.*)$/);
    if (!match) continue;
    if (match[1].trim() !== name) continue;
    return match[2].trim().replace(/^['"]|['"]$/g, '');
  }
  return '';
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function sendError(res, statusCode, message, detail) {
  sendJson(res, statusCode, { error: true, message, detail });
}

function safeBatchId(value) {
  const id = String(value || '').trim();
  if (!/^[a-zA-Z0-9._-]{8,120}$/.test(id)) return '';
  return id;
}

function createBatchId() {
  return `batch-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 8)}`;
}

function writeIntakeBatch(data) {
  const summary = data.summary || {};
  const normalizedRequirements = Array.isArray(summary.normalized_requirements)
    ? summary.normalized_requirements
    : [];
  if (normalizedRequirements.length === 0) {
    throw new Error('Cannot save intake batch without normalized_requirements.');
  }
  const batchId = safeBatchId(data.batch_id) || createBatchId();
  const batch = {
    batch_id: batchId,
    created_at: new Date().toISOString(),
    source: data.source || 'console',
    executions: Array.isArray(data.executions) ? data.executions : [],
    summary,
    normalized_requirements: normalizedRequirements,
    requirement_candidates: Array.isArray(summary.requirement_candidates) ? summary.requirement_candidates : [],
    traceability_records: Array.isArray(summary.traceability_records) ? summary.traceability_records : [],
  };
  fs.mkdirSync(INTAKE_BATCH_DIR, { recursive: true });
  fs.writeFileSync(path.join(INTAKE_BATCH_DIR, `${batchId}.json`), JSON.stringify(batch, null, 2));
  return batch;
}

function readIntakeBatch(batchId) {
  const safeId = safeBatchId(batchId);
  if (!safeId) return null;
  const filePath = path.join(INTAKE_BATCH_DIR, `${safeId}.json`);
  if (!filePath.startsWith(INTAKE_BATCH_DIR) || !fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const body = await readBody(req);
  if (!body.length) return {};
  return JSON.parse(body.toString('utf8'));
}

async function n8nFetch(pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  const apiKey = readApiKey();
  if (apiKey) headers['X-N8N-API-KEY'] = apiKey;
  const response = await fetch(N8N_BASE_URL + pathname, { ...options, headers });
  const text = await response.text();
  let body = text;
  try {
    body = text ? JSON.parse(text) : {};
  } catch (_) {
    body = text;
  }
  if (!response.ok) {
    const detail = typeof body === 'string' ? body : JSON.stringify(body);
    throw new Error(`n8n ${response.status}: ${detail}`);
  }
  return body;
}

async function qdrantFetch(pathname, options = {}) {
  const response = await fetch(QDRANT_BASE_URL + pathname, {
    ...options,
    headers: {
      'content-type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  const body = text ? JSON.parse(text) : {};
  if (!response.ok) {
    throw new Error(`Qdrant ${response.status}: ${text}`);
  }
  return body;
}

async function jiraFetch(baseUrl, pathname, options = {}) {
  const email = readEnvValue('JIRA_USER_EMAIL') || readEnvValue('JIRA_EMAIL');
  const token = readEnvValue('JIRA_API_TOKEN');
  if (!email || !token) {
    throw new Error('Jira credentials are missing. Set JIRA_USER_EMAIL and JIRA_API_TOKEN in the environment or .env.');
  }
  const response = await fetch(baseUrl.replace(/\/$/, '') + pathname, {
    ...options,
    headers: {
      authorization: `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`,
      accept: 'application/json',
      'content-type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  let body = text;
  try {
    body = text ? JSON.parse(text) : {};
  } catch (_) {}
  if (!response.ok) {
    const detail = typeof body === 'string' ? body : JSON.stringify(body);
    throw new Error(`Jira ${response.status}: ${detail}`);
  }
  return body;
}

async function searchJiraBacklog({ jiraBaseUrl, projectKey, jql }) {
  const effectiveJql = (jql || `project = ${projectKey} AND issuetype in (Epic, Story) ORDER BY created DESC`).trim();
  const issues = [];
  let nextPageToken = null;
  for (let page = 0; page < 20; page += 1) {
    const body = {
      jql: effectiveJql,
      maxResults: 100,
      fields: ['summary', 'issuetype', 'status', 'parent'],
    };
    if (nextPageToken) body.nextPageToken = nextPageToken;
    const result = await jiraFetch(jiraBaseUrl, '/rest/api/3/search/jql', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    issues.push(...(result.issues || []));
    nextPageToken = result.nextPageToken;
    if (!nextPageToken || result.isLast === true) break;
  }
  return {
    jql: effectiveJql,
    issues: issues.map((issue) => ({
      id: issue.id,
      key: issue.key,
      summary: issue.fields?.summary || '',
      issue_type: issue.fields?.issuetype?.name || '',
      issue_type_untranslated: issue.fields?.issuetype?.untranslatedName || '',
      issue_type_id: issue.fields?.issuetype?.id || '',
      status: issue.fields?.status?.name || '',
      parent_key: issue.fields?.parent?.key || null,
    })),
  };
}

async function latestExecutionId() {
  const body = await n8nFetch('/api/v1/executions?limit=1&includeData=false');
  return Number(body.data?.[0]?.id || 0);
}

async function waitForWorkflowExecution(workflowId, afterId, timeoutMs = 180000) {
  const startedAt = Date.now();
  const finalStatuses = new Set(['success', 'error', 'crashed', 'canceled']);
  while (Date.now() - startedAt < timeoutMs) {
    const body = await n8nFetch('/api/v1/executions?limit=10&includeData=false');
    const execution = (body.data || [])
      .filter((item) => item.workflowId === workflowId)
      .filter((item) => Number(item.id) > Number(afterId || 0))
      .find((item) => item.finished === true || finalStatuses.has(item.status));
    if (execution) return execution;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error(`Timed out waiting for workflow ${workflowId}`);
}

async function fetchExecution(executionId) {
  return n8nFetch(`/api/v1/executions/${executionId}?includeData=true`);
}

function getRunJson(execution, nodeName) {
  return execution?.data?.resultData?.runData?.[nodeName]?.[0]?.data?.main?.[0]?.[0]?.json || null;
}

function buildFallbackIngestionSummary(execution) {
  const candidateSummary = getRunJson(execution, 'Requirement Candidate Validator');
  const parsedFile = getRunJson(execution, 'Parse Uploaded File') || {};
  if (!candidateSummary) return null;

  const candidates = candidateSummary.candidates || [];
  return {
    status: candidates.length > 0 ? 'PARTIAL_NO_NORMALIZED_REQUIREMENTS' : 'SKIPPED_NO_REQUIREMENTS',
    document_mode: candidateSummary.document_mode || 'unknown',
    document_summary: candidateSummary.document_summary || '',
    source_document_type_guess: candidateSummary.source_document_type_guess || parsedFile.document_type_guess || '',
    explicit_requirements_detected: candidateSummary.source_explicit_requirement_count || 0,
    candidates_extracted: candidateSummary.candidates_extracted || candidates.length,
    candidates_high_confidence: candidateSummary.candidates_high_confidence || 0,
    candidates_need_confirmation: candidateSummary.candidates_need_confirmation || 0,
    candidate_issues: candidateSummary.candidate_issues || [],
    traceability_memory: {
      traceability_memory_status: 'SKIPPED_NO_NORMALIZED_REQUIREMENTS',
      collection: 'thesis_requirement_traceability',
      prepared_documents: 0,
      stored_documents: 0,
    },
    traceability_records: [],
    requirements_received: candidates.length,
    requirements_normalized: 0,
    requirements_failed: 0,
    requirements_skipped: candidates.length === 0 ? 1 : 0,
    qdrant_storage: 'SKIPPED_REQUIREMENTS_ARE_NOT_STORED',
    next_step: candidates.length > 0
      ? 'This execution did not reach normalized requirements. Review candidate output in n8n.'
      : 'No product requirements were found in this source document.',
    requirement_candidates: candidates,
    normalized_requirements: [],
    failed_details: [],
  };
}

async function waitForRunJson(executionId, nodeName, timeoutMs = 30000) {
  const startedAt = Date.now();
  let latestExecution = null;
  while (Date.now() - startedAt < timeoutMs) {
    latestExecution = await fetchExecution(executionId);
    const json = getRunJson(latestExecution, nodeName);
    if (json) return { execution: latestExecution, json };
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  return { execution: latestExecution, json: null };
}

function parseBacklogResponse(body) {
  let json = typeof body === 'string' ? JSON.parse(body) : body;
  if (Array.isArray(json)) {
    json = json[0]?.json || json[0] || {};
  }
  let artifactJson = json.artifact_json;
  if (typeof artifactJson === 'string') {
    try {
      artifactJson = JSON.parse(artifactJson);
    } catch (_) {
      artifactJson = null;
    }
  }
  return {
    ...json,
    artifact_json: artifactJson || null,
  };
}

async function sendRecoveredBacklogGeneration(res, beforeId, webhookError) {
  const execution = await waitForWorkflowExecution(BACKLOG_WORKFLOW_ID, beforeId, 600000);
  const result = await waitForRunJson(execution.id, 'Format Final Output', 30000);
  if (!result.json) {
    return sendError(res, 500, 'Backlog generation completed, but final output was not available.', {
      webhook_error: webhookError,
      execution,
    });
  }
  return sendJson(res, 200, {
    ...parseBacklogResponse(result.json),
    recovered_from_webhook_error: true,
    webhook_error: webhookError,
    execution: {
      id: execution.id,
      status: execution.status,
      startedAt: execution.startedAt,
      stoppedAt: execution.stoppedAt,
    },
  });
}

function parseTraceContent(content = '') {
  const record = {};
  for (const line of String(content).split('\n')) {
    const index = line.indexOf(':');
    if (index === -1) continue;
    const key = line.slice(0, index).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    const value = line.slice(index + 1).trim();
    if (key) record[key] = value;
  }
  return { ...record, content };
}

function safeFilePart(value) {
  return String(value || 'unknown')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'unknown';
}

function hasProjectScope(jql = '', projectKey = '') {
  const escapedKey = String(projectKey).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const direct = new RegExp(`\\bproject\\s*=\\s*["']?${escapedKey}["']?\\b`, 'i');
  const list = new RegExp(`\\bproject\\s+in\\s*\\([^)]*["']?${escapedKey}["']?[^)]*\\)`, 'i');
  return direct.test(jql) || list.test(jql);
}

function validateJiraScope({ projectKey, jql, issues }) {
  const errors = [];
  const warnings = [];
  const issueList = Array.isArray(issues) ? issues : [];
  const localizedStoryName = '\u0418\u0441\u0442\u043e\u0440\u0438\u044f'.toLowerCase();
  const localizedEpicName = '\u042d\u043f\u0438\u043a'.toLowerCase();
  const allowedIssueTypes = new Set(['epic', 'story', 'user story', localizedStoryName, localizedEpicName]);
  if (!hasProjectScope(jql, projectKey)) {
    errors.push(`JQL must explicitly scope the operation to project ${projectKey}.`);
  }
  if (!/\bissuetype\b/i.test(jql)) {
    warnings.push('JQL does not explicitly constrain issuetype. Only Epic and Story results will be accepted.');
  }
  const disallowedIssues = issueList.filter((issue) => {
    const type = String(issue.issue_type_untranslated || issue.issue_type || '').toLowerCase();
    return type && !allowedIssueTypes.has(type);
  });
  if (disallowedIssues.length > 0) {
    errors.push(`JQL returned non Epic/Story issues: ${disallowedIssues.map((issue) => issue.key).join(', ')}.`);
  }
  if (issueList.length === 0) {
    warnings.push('JQL matched no Jira issues.');
  }
  if (issueList.length > LARGE_SCOPE_THRESHOLD) {
    warnings.push(`Large scope: ${issueList.length} issues. Extra confirmation is required before deletion.`);
  }
  return {
    valid: errors.length === 0,
    errors,
    warnings,
    large_scope_threshold: LARGE_SCOPE_THRESHOLD,
    large_scope_confirmation_required: issueList.length > LARGE_SCOPE_THRESHOLD,
    large_scope_confirmation_value: issueList.length > LARGE_SCOPE_THRESHOLD ? `${issueList.length} ISSUES` : null,
  };
}

function collectBacklogItems(backlog = {}) {
  const epics = Array.isArray(backlog.epics) ? backlog.epics : [];
  const epicItems = [];
  const storyItems = [];
  for (const epic of epics) {
    epicItems.push({
      item_type: 'Epic',
      id: epic.epic_id || '',
      jira_key: epic.jira_key || null,
      summary: epic.title || epic.summary || 'Untitled epic',
      traceability: epic.traceability || [],
    });
    const stories = Array.isArray(epic.user_stories) ? epic.user_stories : (Array.isArray(epic.stories) ? epic.stories : []);
    for (const story of stories) {
      storyItems.push({
        item_type: 'Story',
        id: story.story_id || '',
        jira_key: story.jira_key || null,
        summary: story.story || story.title || story.summary || 'Untitled story',
        priority: story.priority || null,
        traceability: story.traceability || [],
        open_questions: Array.isArray(story.open_questions) ? story.open_questions : [],
      });
    }
  }
  return { epicItems, storyItems, allItems: [...epicItems, ...storyItems] };
}

function buildReplacementPreview({ projectKey, jql, currentIssues, groomedBacklog, duplicateResolutionPlan, duplicateCandidates }) {
  const duplicateIssueKeys = new Set();
  for (const item of Array.isArray(duplicateResolutionPlan) ? duplicateResolutionPlan : []) {
    for (const key of item.duplicate_issue_keys || []) duplicateIssueKeys.add(key);
  }

  const { epicItems, storyItems, allItems } = collectBacklogItems(groomedBacklog);
  const canonicalKeys = new Set(allItems.map((item) => item.jira_key).filter(Boolean));
  const actions = [];

  for (const issue of currentIssues) {
    const oldSummary = issue.summary || '';
    if (duplicateIssueKeys.has(issue.key)) {
      const plan = (duplicateResolutionPlan || []).find((item) => (item.duplicate_issue_keys || []).includes(issue.key));
      actions.push({
        action: 'remove_duplicate',
        issue_key: issue.key,
        issue_type: issue.issue_type,
        summary: oldSummary,
        canonical_issue_key: plan?.canonical_issue_key || null,
        confidence: plan?.confidence || 'unknown',
        reason: plan?.reason || 'Marked as semantic duplicate by grooming.',
      });
      continue;
    }
    if (canonicalKeys.has(issue.key)) {
      actions.push({
        action: 'recreate_canonical',
        issue_key: issue.key,
        issue_type: issue.issue_type,
        summary: oldSummary,
        reason: 'Current issue is represented in the canonical groomed backlog and will be recreated with fresh Jira keys.',
      });
      continue;
    }
    actions.push({
      action: 'delete_not_in_groomed_backlog',
      issue_key: issue.key,
      issue_type: issue.issue_type,
      summary: oldSummary,
      reason: 'Current issue is in the replacement scope but not present in the groomed canonical backlog.',
    });
  }

  for (const item of epicItems) {
    actions.push({
      action: 'create_epic',
      source_jira_key: item.jira_key,
      summary: item.summary,
      traceability: item.traceability,
    });
  }
  for (const item of storyItems) {
    actions.push({
      action: 'create_story',
      source_jira_key: item.jira_key,
      summary: item.summary,
      priority: item.priority,
      traceability: item.traceability,
      open_questions: item.open_questions,
    });
  }

  const openQuestions = storyItems.flatMap((item) => item.open_questions.map((question) => ({
    source_jira_key: item.jira_key,
    story_id: item.id,
    question,
  })));

  return {
    project_key: projectKey,
    jql,
    current_issue_count: currentIssues.length,
    groomed_epic_count: epicItems.length,
    groomed_story_count: storyItems.length,
    duplicate_count: duplicateIssueKeys.size,
    duplicate_issue_keys: Array.from(duplicateIssueKeys),
    duplicate_resolution_plan: duplicateResolutionPlan || [],
    duplicate_candidates: duplicateCandidates || [],
    open_questions: openQuestions,
    summary: {
      delete_from_jira: currentIssues.length,
      create_epics: epicItems.length,
      create_stories: storyItems.length,
      remove_duplicates: duplicateIssueKeys.size,
      carry_open_questions: openQuestions.length,
    },
    actions,
  };
}

function writeJiraSnapshot({ operation, jiraBaseUrl, projectKey, jql, issues, replacementBacklog, duplicateResolutionPlan, preview }) {
  fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
  const createdAt = new Date().toISOString();
  const filename = `${createdAt.replace(/[:.]/g, '-')}-${safeFilePart(operation)}-${safeFilePart(projectKey)}.json`;
  const absolutePath = path.join(SNAPSHOT_DIR, filename);
  const snapshot = {
    created_at: createdAt,
    operation,
    jira_base_url: jiraBaseUrl,
    jira_project_key: projectKey,
    jql,
    old_jira_issues: issues || [],
    replacement_backlog: replacementBacklog || null,
    duplicate_resolution_plan: duplicateResolutionPlan || [],
    preview: preview || null,
  };
  fs.writeFileSync(absolutePath, JSON.stringify(snapshot, null, 2) + '\n');
  return {
    path: absolutePath,
    relative_path: path.relative(ROOT, absolutePath),
    created_at: createdAt,
  };
}

async function handleHealth(res) {
  const n8nHealth = await fetch(`${N8N_BASE_URL}/healthz`).then((r) => r.json()).catch((error) => ({ error: error.message }));
  const collections = await qdrantFetch('/collections').catch((error) => ({ error: error.message }));
  sendJson(res, 200, {
    console: 'ok',
    n8n: n8nHealth,
    qdrant: collections.result?.collections?.map((collection) => collection.name) || [],
    api_key_configured: Boolean(readApiKey()),
  });
}

async function handleIntakeUpload(req, res) {
  const beforeId = await latestExecutionId();
  const body = await readBody(req);
  const contentType = req.headers['content-type'];
  if (!contentType || !contentType.includes('multipart/form-data')) {
    return sendError(res, 400, 'Expected multipart/form-data upload.');
  }

  const formResponse = await fetch(N8N_BASE_URL + INTAKE_FORM_PATH, {
    method: 'POST',
    headers: { 'content-type': contentType },
    body,
  });
  const formText = await formResponse.text();
  if (!formResponse.ok) {
    return sendError(res, formResponse.status, 'n8n intake form rejected upload.', formText);
  }

  const execution = await waitForWorkflowExecution(INTAKE_WORKFLOW_ID, beforeId, 360000);
  const { execution: fullExecution, json: summary } = await waitForRunJson(execution.id, 'Ingestion Summary', 60000);
  const finalSummary = summary || buildFallbackIngestionSummary(fullExecution);
  if (!finalSummary) {
    return sendJson(res, 200, { execution, form_response: formText, summary: null, fullExecution });
  }

  sendJson(res, 200, {
    execution: {
      id: execution.id,
      status: execution.status,
      startedAt: execution.startedAt,
      stoppedAt: execution.stoppedAt,
    },
    summary: finalSummary,
  });
}

async function handleBacklogGenerate(req, res) {
  const data = await readJsonBody(req);
  const batch = data.intake_batch_id ? readIntakeBatch(data.intake_batch_id) : null;
  const normalized = batch?.normalized_requirements || data.normalized_requirements || [];
  if (!Array.isArray(normalized) || normalized.length === 0) {
    return sendError(res, 400, 'intake_batch_id or normalized_requirements with a non-empty array is required.');
  }

  const beforeId = await latestExecutionId();
  const instruction = data.instruction || 'Generate backlog artifacts from these normalized requirements. Preserve traceability. Store artifacts in Qdrant. Do not export to Jira. export_to_jira=false.';
  const payload = data.intake_batch_id
    ? {
        instruction,
        intake_batch_id: data.intake_batch_id,
        sessionId: data.sessionId || `console-batch-${data.intake_batch_id}`,
        export_to_jira: data.export_to_jira === true,
      }
    : {
        instruction,
        normalized_requirements: normalized,
        sessionId: data.sessionId || `console-${Date.now()}`,
        export_to_jira: data.export_to_jira === true,
      };

  let response;
  try {
    response = await fetch(N8N_BASE_URL + BACKLOG_WEBHOOK_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    return await sendRecoveredBacklogGeneration(res, beforeId, {
      status: 'FETCH_ERROR',
      detail: error.message,
    });
  }
  const text = await response.text();
  let body = text;
  try {
    body = JSON.parse(text);
  } catch (_) {}
  if (!response.ok) {
    try {
      return await sendRecoveredBacklogGeneration(res, beforeId, {
        status: response.status,
        detail: body,
      });
    } catch (error) {
      return sendError(res, response.status, 'Backlog generation failed and execution recovery failed.', {
        webhook_error: body,
        recovery_error: error.message,
      });
    }
    return sendError(res, response.status, 'Backlog generation failed.', body);
  }
  sendJson(res, 200, parseBacklogResponse(body));
}

async function handleIntakeBatchSave(req, res) {
  const data = await readJsonBody(req);
  const batch = writeIntakeBatch({ ...data, source: 'console_frontend' });
  sendJson(res, 200, {
    batch_id: batch.batch_id,
    created_at: batch.created_at,
    normalized_requirement_count: batch.normalized_requirements.length,
    candidate_count: batch.requirement_candidates.length,
    traceability_record_count: batch.traceability_records.length,
  });
}

async function handleIntakeBatchGet(res, batchId) {
  const batch = readIntakeBatch(batchId);
  if (!batch) return sendError(res, 404, 'Intake batch not found.');
  sendJson(res, 200, batch);
}

async function handleGroomingRun(req, res) {
  const data = await readJsonBody(req);
  const beforeId = await latestExecutionId();
  const formData = new FormData();
  const projectKey = data.jira_project_key || process.env.JIRA_PROJECT_KEY || DEFAULT_JIRA_PROJECT_KEY;
  formData.append('field-0', data.jira_base_url || process.env.JIRA_BASE_URL || DEFAULT_JIRA_BASE_URL);
  formData.append('field-1', projectKey);
  formData.append('field-2', data.jql || `project = ${projectKey} AND issuetype in (Epic, Story) AND statusCategory != Done ORDER BY Rank ASC`);
  formData.append('field-3', data.apply_jira_updates ? 'true' : 'false');

  const formResponse = await fetch(N8N_BASE_URL + GROOMING_FORM_PATH, {
    method: 'POST',
    body: formData,
  });
  const formText = await formResponse.text();
  if (!formResponse.ok) {
    return sendError(res, formResponse.status, 'n8n grooming form rejected request.', formText);
  }

  const execution = await waitForWorkflowExecution(GROOMING_WORKFLOW_ID, beforeId, 240000);
  const success = await waitForRunJson(execution.id, 'Grooming Sync Summary', 30000);
  const failed = success.json ? success : await waitForRunJson(execution.id, 'MoSCoW Validation Failed Summary', 30000);
  const summary = success.json || failed.json;

  sendJson(res, 200, {
    execution: {
      id: execution.id,
      status: execution.status,
      startedAt: execution.startedAt,
      stoppedAt: execution.stoppedAt,
    },
    summary,
    form_response: formText,
  });
}

async function handleJiraExport(req, res) {
  const data = await readJsonBody(req);
  if (!data.artifact_json) return sendError(res, 400, 'artifact_json is required.');
  const onlineMode = data.jira_mode === 'online' || data.apply_jira_export === true || data.dry_run === false;
  const body = {
    jira_base_url: data.jira_base_url || process.env.JIRA_BASE_URL || DEFAULT_JIRA_BASE_URL,
    jira_project_key: data.jira_project_key || process.env.JIRA_PROJECT_KEY || DEFAULT_JIRA_PROJECT_KEY,
    jira_epic_link_field: data.jira_epic_link_field || process.env.JIRA_EPIC_LINK_FIELD || '',
    jira_story_parent_mode: data.jira_story_parent_mode || process.env.JIRA_STORY_PARENT_MODE || 'parent',
    dry_run: !onlineMode,
    apply_jira_export: onlineMode,
    artifact_json: data.artifact_json,
  };
  const response = await fetch(N8N_BASE_URL + JIRA_EXPORT_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let parsed = text;
  try {
    parsed = JSON.parse(text);
  } catch (_) {}
  if (!response.ok) return sendError(res, response.status, 'Jira export failed.', parsed);
  sendJson(res, 200, {
    jira_mode: onlineMode ? 'online' : 'dry-run',
    request: {
      jira_base_url: body.jira_base_url,
      jira_project_key: body.jira_project_key,
      jira_story_parent_mode: body.jira_story_parent_mode,
      jira_epic_link_field: body.jira_epic_link_field,
      dry_run: body.dry_run,
      apply_jira_export: body.apply_jira_export,
    },
    result: parsed,
  });
}

async function handleJiraDeletePlan(req, res) {
  const data = await readJsonBody(req);
  const projectKey = (data.jira_project_key || readEnvValue('JIRA_PROJECT_KEY') || DEFAULT_JIRA_PROJECT_KEY).trim();
  const jiraBaseUrl = data.jira_base_url || readEnvValue('JIRA_BASE_URL') || DEFAULT_JIRA_BASE_URL;
  const jql = data.jql || `project = ${projectKey} AND issuetype in (Story, Epic) ORDER BY issuetype DESC, created DESC`;
  const result = await searchJiraBacklog({ jiraBaseUrl, projectKey, jql });
  const scopeValidation = validateJiraScope({ projectKey, jql: result.jql, issues: result.issues });
  sendJson(res, 200, {
    mode: 'dry-run',
    jira_base_url: jiraBaseUrl,
    jira_project_key: projectKey,
    jql: result.jql,
    scope_validation: scopeValidation,
    issue_count: result.issues.length,
    issues: result.issues,
    message: scopeValidation.valid
      ? `Dry-run only. ${result.issues.length} Jira Epic/Story issues match the cleanup JQL.`
      : `Dry-run only. Scope is blocked: ${scopeValidation.errors.join(' ')}`,
  });
}

async function handleJiraReplacePreview(req, res) {
  const data = await readJsonBody(req);
  const projectKey = (data.jira_project_key || readEnvValue('JIRA_PROJECT_KEY') || DEFAULT_JIRA_PROJECT_KEY).trim();
  const jiraBaseUrl = data.jira_base_url || readEnvValue('JIRA_BASE_URL') || DEFAULT_JIRA_BASE_URL;
  const jql = data.jql || `project = ${projectKey} AND issuetype in (Epic, Story) AND statusCategory != Done ORDER BY Rank ASC`;
  const groomedBacklog = data.artifact_json || data.groomed_backlog;
  if (!groomedBacklog || !Array.isArray(groomedBacklog.epics)) {
    return sendError(res, 400, 'artifact_json or groomed_backlog with an epics array is required.');
  }

  const result = await searchJiraBacklog({ jiraBaseUrl, projectKey, jql });
  const scopeValidation = validateJiraScope({ projectKey, jql: result.jql, issues: result.issues });
  const preview = buildReplacementPreview({
    projectKey,
    jql: result.jql,
    currentIssues: result.issues,
    groomedBacklog,
    duplicateResolutionPlan: data.duplicate_resolution_plan || [],
    duplicateCandidates: data.duplicate_candidates || [],
  });

  sendJson(res, 200, {
    mode: 'replace-preview',
    jira_base_url: jiraBaseUrl,
    jira_project_key: projectKey,
    jql: result.jql,
    scope_validation: scopeValidation,
    can_replace: scopeValidation.valid && result.issues.length > 0,
    large_scope_confirmation_value: scopeValidation.large_scope_confirmation_value,
    preview,
  });
}

async function handleJiraDeleteAll(req, res) {
  const data = await readJsonBody(req);
  const projectKey = (data.jira_project_key || readEnvValue('JIRA_PROJECT_KEY') || DEFAULT_JIRA_PROJECT_KEY).trim();
  const jiraBaseUrl = data.jira_base_url || readEnvValue('JIRA_BASE_URL') || DEFAULT_JIRA_BASE_URL;
  const expectedConfirmation = `DELETE ${projectKey}`;
  if (data.confirmation !== expectedConfirmation) {
    return sendError(res, 400, `Confirmation must be exactly "${expectedConfirmation}".`);
  }
  const jql = data.jql || `project = ${projectKey} AND issuetype in (Story, Epic) ORDER BY issuetype DESC, created DESC`;
  const result = await searchJiraBacklog({ jiraBaseUrl, projectKey, jql });
  const scopeValidation = validateJiraScope({ projectKey, jql: result.jql, issues: result.issues });
  if (!scopeValidation.valid) {
    return sendError(res, 400, 'Jira deletion scope is not safe.', scopeValidation);
  }
  if (scopeValidation.large_scope_confirmation_required && data.large_scope_confirmation !== scopeValidation.large_scope_confirmation_value) {
    return sendError(
      res,
      400,
      `Large deletion scope requires confirmation "${scopeValidation.large_scope_confirmation_value}".`,
      scopeValidation,
    );
  }
  const snapshot = writeJiraSnapshot({
    operation: data.snapshot_context?.operation || 'delete-all',
    jiraBaseUrl,
    projectKey,
    jql: result.jql,
    issues: result.issues,
    replacementBacklog: data.snapshot_context?.replacement_backlog || null,
    duplicateResolutionPlan: data.snapshot_context?.duplicate_resolution_plan || [],
    preview: data.snapshot_context?.preview || null,
  });
  const orderedIssues = [...result.issues].sort((a, b) => {
    const rank = (issue) => {
      const type = String(issue.issue_type_untranslated || issue.issue_type || '').toLowerCase();
      return type === 'epic' || type === '\u042d\u043f\u0438\u043a'.toLowerCase() ? 1 : 0;
    };
    return rank(a) - rank(b);
  });
  const deleted = [];
  const failed = [];
  for (const issue of orderedIssues) {
    try {
      await jiraFetch(jiraBaseUrl, `/rest/api/3/issue/${encodeURIComponent(issue.key)}?deleteSubtasks=true`, {
        method: 'DELETE',
      });
      deleted.push(issue);
    } catch (error) {
      failed.push({ issue, error: error.message });
    }
  }
  sendJson(res, failed.length ? 207 : 200, {
    mode: 'online-delete',
    jira_base_url: jiraBaseUrl,
    jira_project_key: projectKey,
    jql: result.jql,
    scope_validation: scopeValidation,
    snapshot,
    deleted_count: deleted.length,
    failed_count: failed.length,
    deleted,
    failed,
  });
}

async function handleTraceabilitySearch(req, res, url) {
  const query = (url.searchParams.get('q') || '').trim().toLowerCase();
  const limit = Math.min(Number(url.searchParams.get('limit') || 40), 100);
  const result = await qdrantFetch('/collections/thesis_requirement_traceability/points/scroll', {
    method: 'POST',
    body: JSON.stringify({
      limit: 100,
      with_payload: true,
      with_vector: false,
    }),
  });
  const records = (result.result?.points || [])
    .map((point) => ({ id: point.id, ...parseTraceContent(point.payload?.content || '') }))
    .filter((record) => !query || JSON.stringify(record).toLowerCase().includes(query))
    .slice(0, limit);
  sendJson(res, 200, { records });
}

async function handleQdrantStats(res) {
  const names = ['thesis_backlog_artifacts', 'thesis_requirement_traceability'];
  const stats = {};
  for (const name of names) {
    const data = await qdrantFetch(`/collections/${name}`).catch((error) => ({ error: error.message }));
    stats[name] = data.error ? data : {
      points_count: data.result?.points_count,
      indexed_vectors_count: data.result?.indexed_vectors_count,
      status: data.result?.status,
    };
  }
  sendJson(res, 200, stats);
}

async function handleResetDemoState(req, res) {
  const data = await readJsonBody(req);
  const resetTraceability = data.reset_traceability !== false;
  const resetJsonl = data.reset_jsonl !== false;

  execFile(
    path.join(ROOT, 'scripts', 'reset-demo-state.sh'),
    [],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        RESET_TRACEABILITY: resetTraceability ? 'true' : 'false',
        RESET_N8N_EXECUTIONS: 'false',
      },
    },
    (error, stdout, stderr) => {
      if (error) return sendError(res, 500, 'Demo reset failed.', stderr || error.message);
      const jsonlPath = path.join(ROOT, 'data', 'traceability', 'requirement_traceability.jsonl');
      if (resetJsonl) {
        fs.mkdirSync(path.dirname(jsonlPath), { recursive: true });
        fs.writeFileSync(jsonlPath, '');
      }
      fs.rmSync(INTAKE_BATCH_DIR, { recursive: true, force: true });
      fs.mkdirSync(INTAKE_BATCH_DIR, { recursive: true });
      sendJson(res, 200, {
        status: 'RESET_COMPLETE',
        reset_traceability: resetTraceability,
        reset_jsonl: resetJsonl,
        reset_intake_batches: true,
        reset_n8n_executions: false,
        message: 'Demo state reset complete. Jira issues were not changed.',
        output: stdout.trim(),
      });
    },
  );
}

async function handleTraceabilityExport(req, res, executionId) {
  if (!executionId) return sendError(res, 400, 'executionId is required.');
  execFile(path.join(ROOT, 'scripts', 'export-traceability-from-execution.sh'), [executionId], { cwd: ROOT }, (error, stdout, stderr) => {
    if (error) return sendError(res, 500, 'Traceability export failed.', stderr || error.message);
    sendJson(res, 200, { message: stdout.trim() });
  });
}

function serveStatic(req, res, pathname) {
  const safePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const filePath = path.normalize(path.join(PUBLIC_DIR, safePath));
  if (!filePath.startsWith(PUBLIC_DIR)) return sendError(res, 403, 'Forbidden.');
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return sendError(res, 404, 'Not found.');
  const ext = path.extname(filePath);
  res.writeHead(200, {
    'content-type': mimeTypes[ext] || 'application/octet-stream',
    'cache-control': 'no-store',
  });
  fs.createReadStream(filePath).pipe(res);
}

async function route(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (req.method === 'GET' && url.pathname === '/api/health') return await handleHealth(res);
    if (req.method === 'GET' && url.pathname === '/api/qdrant/stats') return await handleQdrantStats(res);
    if (req.method === 'POST' && url.pathname === '/api/reset') return await handleResetDemoState(req, res);
    if (req.method === 'POST' && url.pathname === '/api/intake/upload') return await handleIntakeUpload(req, res);
    if (req.method === 'POST' && url.pathname === '/api/intake-batches') return await handleIntakeBatchSave(req, res);
    if (req.method === 'GET' && url.pathname.startsWith('/api/intake-batches/')) {
      return await handleIntakeBatchGet(res, decodeURIComponent(url.pathname.split('/').pop()));
    }
    if (req.method === 'POST' && url.pathname === '/api/backlog/generate') return await handleBacklogGenerate(req, res);
    if (req.method === 'POST' && url.pathname === '/api/grooming/run') return await handleGroomingRun(req, res);
    if (req.method === 'POST' && (url.pathname === '/api/jira/dry-run' || url.pathname === '/api/jira/export')) {
      return await handleJiraExport(req, res);
    }
    if (req.method === 'POST' && url.pathname === '/api/jira/delete-plan') return await handleJiraDeletePlan(req, res);
    if (req.method === 'POST' && url.pathname === '/api/jira/replace-preview') return await handleJiraReplacePreview(req, res);
    if (req.method === 'POST' && url.pathname === '/api/jira/delete-all') return await handleJiraDeleteAll(req, res);
    if (req.method === 'GET' && url.pathname === '/api/traceability/search') return await handleTraceabilitySearch(req, res, url);
    if (req.method === 'POST' && url.pathname.startsWith('/api/traceability/export/')) {
      return await handleTraceabilityExport(req, res, decodeURIComponent(url.pathname.split('/').pop()));
    }
    if (req.method === 'GET') return serveStatic(req, res, url.pathname);
    sendError(res, 405, 'Method not allowed.');
  } catch (error) {
    sendError(res, 500, error.message, error.stack);
  }
}

http.createServer(route).listen(PORT, () => {
  console.log(`Backlog Grooming Console running at http://localhost:${PORT}`);
  console.log(`n8n: ${N8N_BASE_URL}`);
  console.log(`Qdrant: ${QDRANT_BASE_URL}`);
});
