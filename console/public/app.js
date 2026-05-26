const state = {
  execution: null,
  executions: [],
  summary: null,
  backlog: null,
  artifactJson: null,
  groomedArtifactJson: null,
  groomingSummary: null,
  replacementPreview: null,
  intakeBatch: null,
  jiraMode: 'dry-run',
  filter: 'all',
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));

const refs = {
  healthStatus: $('#healthStatus'),
  resetDemoBtn: $('#resetDemoBtn'),
  uploadForm: $('#uploadForm'),
  sourceFile: $('#sourceFile'),
  progressList: $('#progressList'),
  intakeSummary: $('#intakeSummary'),
  candidateRows: $('#candidateRows'),
  exportTraceabilityBtn: $('#exportTraceabilityBtn'),
  generateBacklogBtn: $('#generateBacklogBtn'),
  backlogSummary: $('#backlogSummary'),
  backlogTree: $('#backlogTree'),
  backlogJsonEditor: $('#backlogJsonEditor'),
  backlogLineNumbers: $('#backlogLineNumbers'),
  backlogEditStatus: $('#backlogEditStatus'),
  validateBacklogEditBtn: $('#validateBacklogEditBtn'),
  qualityGrid: $('#qualityGrid'),
  jiraExportBtn: $('#jiraExportBtn'),
  jiraModeToggle: $('#jiraModeToggle'),
  jiraModeNotice: $('#jiraModeNotice'),
  jiraResult: $('#jiraResult'),
  runGroomingBtn: $('#runGroomingBtn'),
  exportGroomedToJiraBtn: $('#exportGroomedToJiraBtn'),
  previewReplacementBtn: $('#previewReplacementBtn'),
  replaceJiraWithGroomedBtn: $('#replaceJiraWithGroomedBtn'),
  groomingJiraBaseUrl: $('#groomingJiraBaseUrl'),
  groomingProjectKey: $('#groomingProjectKey'),
  groomingJql: $('#groomingJql'),
  groomingApplyUpdates: $('#groomingApplyUpdates'),
  groomingResult: $('#groomingResult'),
  duplicatePlanResult: $('#duplicatePlanResult'),
  replacementPreviewSummary: $('#replacementPreviewSummary'),
  replacementActionRows: $('#replacementActionRows'),
  replacementPreviewResult: $('#replacementPreviewResult'),
  previewDeleteJiraBtn: $('#previewDeleteJiraBtn'),
  deleteJiraIssuesBtn: $('#deleteJiraIssuesBtn'),
  cleanupProjectKey: $('#cleanupProjectKey'),
  cleanupJql: $('#cleanupJql'),
  cleanupResult: $('#cleanupResult'),
  refreshTraceabilityBtn: $('#refreshTraceabilityBtn'),
  traceSearchBtn: $('#traceSearchBtn'),
  traceSearch: $('#traceSearch'),
  traceabilityList: $('#traceabilityList'),
};

function resetUiState() {
  state.execution = null;
  state.executions = [];
  state.summary = null;
  state.backlog = null;
  state.groomedArtifactJson = null;
  state.groomingSummary = null;
  state.replacementPreview = null;
  state.intakeBatch = null;
  setArtifactJson(null);
  refs.generateBacklogBtn.disabled = true;
  refs.exportTraceabilityBtn.disabled = true;
  refs.jiraExportBtn.disabled = true;
  refs.exportGroomedToJiraBtn.disabled = true;
  refs.previewReplacementBtn.disabled = true;
  refs.replaceJiraWithGroomedBtn.disabled = true;
  refs.jiraResult.textContent = 'Jira export result will appear here.';
  refs.groomingResult.textContent = 'Grooming result will appear here.';
  refs.duplicatePlanResult.textContent = 'Duplicate removal plan will appear here after grooming.';
  renderReplacementPreview(null);
  refs.cleanupResult.textContent = 'Jira cleanup preview will appear here.';
  renderSummary();
  renderCandidates();
  renderBacklog();
  renderQuality();
  renderTraceability([]);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value === undefined || value === null || value === '') return [];
  return [value];
}

function pretty(value) {
  return JSON.stringify(value, null, 2);
}

function setArtifactJson(artifactJson) {
  state.artifactJson = artifactJson || null;
  if (!refs.backlogJsonEditor) return;
  if (!state.artifactJson) {
    refs.backlogJsonEditor.value = '';
    refs.backlogJsonEditor.disabled = true;
    refs.validateBacklogEditBtn.disabled = true;
    refs.backlogEditStatus.textContent = 'Waiting for generated backlog.';
    updateLineNumbers();
    return;
  }
  refs.backlogJsonEditor.value = pretty(state.artifactJson);
  refs.backlogJsonEditor.disabled = false;
  refs.validateBacklogEditBtn.disabled = false;
  refs.backlogEditStatus.textContent = 'JSON is ready for manual edits before Jira.';
  updateLineNumbers();
}

function readEditedArtifactJson() {
  if (!refs.backlogJsonEditor || refs.backlogJsonEditor.disabled) return state.artifactJson;
  const parsed = JSON.parse(refs.backlogJsonEditor.value);
  if (!parsed || !Array.isArray(parsed.epics)) {
    throw new Error('artifact_json must contain an epics array.');
  }
  state.artifactJson = parsed;
  return parsed;
}

function updateJiraModeUi() {
  const online = state.jiraMode === 'online';
  refs.jiraModeToggle.textContent = online ? 'Mode: Online' : 'Mode: Dry-run';
  refs.jiraModeToggle.setAttribute('aria-pressed', String(online));
  refs.jiraModeToggle.classList.toggle('online', online);
  refs.jiraModeNotice.className = `notice ${online ? 'danger' : ''}`;
  refs.jiraModeNotice.textContent = online
    ? 'Online mode: Jira issues will be created in the real project. Review the edited backlog before running export.'
    : 'Dry-run mode: Jira issues are not created. Switch to Online mode only when the edited backlog is ready.';
}

function defaultGroomingJql() {
  const projectKey = refs.groomingProjectKey.value.trim() || 'DEMO';
  return `project = ${projectKey} AND issuetype in (Epic, Story) AND statusCategory != Done ORDER BY Rank ASC`;
}

function effectiveGroomingJql() {
  return refs.groomingJql.value.trim() || defaultGroomingJql();
}

function invalidateReplacementPreview() {
  state.replacementPreview = null;
  refs.replaceJiraWithGroomedBtn.disabled = true;
  renderReplacementPreview(null);
}

function prepareBacklogForReplacement(backlog) {
  const clone = JSON.parse(JSON.stringify(backlog || { epics: [] }));
  clone.epics = asArray(clone.epics).map((epic, epicIndex) => {
    const oldEpicKey = epic.jira_key || (/^[A-Z][A-Z0-9]+-\d+$/.test(epic.epic_id || '') ? epic.epic_id : null);
    epic.jira_key = null;
    epic.epic_id = oldEpicKey ? `EP-${String(epicIndex + 1).padStart(2, '0')}` : (epic.epic_id || `EP-${String(epicIndex + 1).padStart(2, '0')}`);
    epic.traceability = Array.from(new Set([...asArray(epic.traceability), oldEpicKey].filter(Boolean)));
    epic.user_stories = asArray(epic.user_stories || epic.stories).map((story, storyIndex) => {
      const oldStoryKey = story.jira_key || (/^[A-Z][A-Z0-9]+-\d+$/.test(story.story_id || '') ? story.story_id : null);
      story.jira_key = null;
      story.story_id = oldStoryKey ? `US-${String(storyIndex + 1).padStart(2, '0')}` : (story.story_id || `US-${String(storyIndex + 1).padStart(2, '0')}`);
      story.traceability = Array.from(new Set([...asArray(story.traceability), oldStoryKey].filter(Boolean))).join(', ');
      return story;
    });
    delete epic.stories;
    return epic;
  });
  return clone;
}

function updateLineNumbers() {
  if (!refs.backlogLineNumbers || !refs.backlogJsonEditor) return;
  const lineCount = Math.max(refs.backlogJsonEditor.value.split('\n').length, 1);
  refs.backlogLineNumbers.textContent = Array.from({ length: lineCount }, (_, index) => index + 1).join('\n');
}

function syncLineNumberScroll() {
  if (!refs.backlogLineNumbers || !refs.backlogJsonEditor) return;
  refs.backlogLineNumbers.scrollTop = refs.backlogJsonEditor.scrollTop;
}

function combineSummaries(results) {
  const summaries = results.map((result) => result.summary).filter(Boolean);
  const sum = (key) => summaries.reduce((total, summary) => total + Number(summary[key] || 0), 0);
  const flat = (key) => summaries.flatMap((summary) => asArray(summary[key]));
  return {
    status: summaries.every((summary) => summary.status === 'SUCCESS') ? 'SUCCESS' : 'PARTIAL',
    document_mode: summaries.length > 1 ? 'multi_document' : (summaries[0]?.document_mode || 'unknown'),
    document_summary: summaries.map((summary) => summary.document_summary).filter(Boolean).join('\n\n'),
    source_document_type_guess: summaries.length > 1 ? `${summaries.length} source documents` : (summaries[0]?.source_document_type_guess || ''),
    explicit_requirements_detected: sum('explicit_requirements_detected'),
    candidates_extracted: sum('candidates_extracted'),
    candidates_high_confidence: sum('candidates_high_confidence'),
    candidates_need_confirmation: sum('candidates_need_confirmation'),
    candidate_issues: flat('candidate_issues'),
    traceability_memory: {
      traceability_memory_status: 'STORED',
      collection: 'thesis_requirement_traceability',
      prepared_documents: flat('traceability_records').length,
      source_documents: summaries.length,
    },
    traceability_records: flat('traceability_records'),
    requirements_received: sum('requirements_received'),
    requirements_normalized: sum('requirements_normalized'),
    requirements_failed: sum('requirements_failed'),
    requirements_skipped: sum('requirements_skipped'),
    qdrant_storage: 'SKIPPED_REQUIREMENTS_ARE_NOT_STORED',
    next_step: 'Use the combined normalized_requirements output as input for Workflow 2.',
    requirement_candidates: flat('requirement_candidates'),
    normalized_requirements: flat('normalized_requirements'),
    failed_details: flat('failed_details'),
  };
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.body instanceof FormData ? {} : { 'content-type': 'application/json' }),
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  let body = text;
  try {
    body = text ? JSON.parse(text) : {};
  } catch (_) {
    body = text;
  }
  if (!response.ok || body?.error) {
    const detail = typeof body === 'string' ? body : (body.detail || body.message || pretty(body));
    throw new Error(detail);
  }
  return body;
}

function setButtonBusy(button, label, busyLabel) {
  if (!button) return () => {};
  const original = button.textContent;
  button.disabled = true;
  button.textContent = busyLabel;
  return () => {
    button.textContent = label || original;
    button.disabled = false;
  };
}

function setProgress(items) {
  refs.progressList.innerHTML = items
    .map((item) => `<div class="progress-item ${item.muted ? 'muted' : ''}">${escapeHtml(item.text || item)}</div>`)
    .join('');
}

function showTab(name) {
  $$('.step').forEach((button) => button.classList.toggle('active', button.dataset.tab === name));
  $$('.panel').forEach((panel) => panel.classList.toggle('active', panel.id === `tab-${name}`));
}

function renderMetric(label, value, hint = '') {
  return `<div class="metric"><strong>${escapeHtml(value)}</strong><span>${escapeHtml(label)}${hint ? `<br>${escapeHtml(hint)}` : ''}</span></div>`;
}

function renderSummary() {
  const summary = state.summary;
  if (!summary) {
    refs.intakeSummary.innerHTML = '';
    return;
  }

  refs.intakeSummary.innerHTML = [
    renderMetric('Document mode', summary.document_mode || 'unknown', summary.source_document_type_guess || ''),
    renderMetric('Documents', state.executions.length || 1),
    renderMetric('Candidates extracted', summary.candidates_extracted ?? 0, `${summary.candidates_high_confidence ?? 0} high confidence`),
    renderMetric('Need confirmation', summary.candidates_need_confirmation ?? 0, 'manual review candidates'),
    renderMetric('Normalized', summary.requirements_normalized ?? 0, `${summary.requirements_failed ?? 0} failed`),
  ].join('');
}

function candidateMatchesFilter(candidate) {
  if (state.filter === 'needs_confirmation') return Boolean(candidate.needs_confirmation);
  if (state.filter === 'low') return candidate.confidence === 'low';
  if (state.filter === 'security') return candidate.requirement_type === 'security';
  return true;
}

function renderCandidates() {
  if (!state.summary) {
    refs.candidateRows.innerHTML = '<tr><td colspan="5" class="empty">Requirement candidates will appear here after intake.</td></tr>';
    return;
  }
  const candidates = state.summary?.requirement_candidates || [];
  const rows = candidates.filter(candidateMatchesFilter);
  if (rows.length === 0) {
    const message = candidates.length === 0
      ? 'The workflow completed, but no candidates were returned to the console. Re-run intake or inspect the execution in n8n.'
      : 'No candidates match the selected filter.';
    refs.candidateRows.innerHTML = `<tr><td colspan="5" class="empty">${escapeHtml(message)}</td></tr>`;
    return;
  }

  refs.candidateRows.innerHTML = rows.map((candidate) => `
    <tr>
      <td><strong>${escapeHtml(candidate.synthetic_req_id || candidate.candidate_id || 'REQ')}</strong></td>
      <td>${escapeHtml(candidate.requirement_type || 'unknown')}</td>
      <td>${escapeHtml(candidate.requirement_text || '')}</td>
      <td>${escapeHtml(candidate.source_evidence || '')}</td>
      <td>
        <span class="pill">${escapeHtml(candidate.confidence || 'unknown')}</span>
        ${candidate.needs_confirmation ? '<p>Needs confirmation</p>' : ''}
      </td>
    </tr>
  `).join('');
}

function backlogCounts(artifactJson) {
  const epics = asArray(artifactJson?.epics);
  const stories = epics.flatMap((epic) => asArray(epic.user_stories || epic.stories));
  const acceptanceCriteria = stories.reduce((sum, story) => sum + asArray(story.acceptance_criteria).length, 0);
  const priorities = stories.reduce((map, story) => {
    const priority = story.priority || 'Unset';
    map[priority] = (map[priority] || 0) + 1;
    return map;
  }, {});
  const openQuestions = stories.reduce((sum, story) => sum + asArray(story.open_questions).length, 0);
  const tracedStories = stories.filter((story) => asArray(story.traceability).length > 0).length;
  return { epics, stories, acceptanceCriteria, priorities, openQuestions, tracedStories };
}

function renderBacklog() {
  const artifactJson = state.artifactJson;
  if (!artifactJson) {
    refs.backlogSummary.innerHTML = '';
    refs.backlogTree.innerHTML = '<div class="empty">Upload source documents and generate a backlog first.</div>';
    return;
  }

  const counts = backlogCounts(artifactJson);
  refs.backlogSummary.innerHTML = [
    renderMetric('Epics', counts.epics.length),
    renderMetric('Stories', counts.stories.length),
    renderMetric('Acceptance criteria', counts.acceptanceCriteria),
    renderMetric('Traceability coverage', `${counts.tracedStories}/${counts.stories.length}`),
  ].join('');

  if (counts.epics.length === 0) {
    refs.backlogTree.innerHTML = '<div class="empty">The workflow returned artifact_json without epics.</div>';
    return;
  }

  refs.backlogTree.innerHTML = counts.epics.map((epic) => {
    const stories = asArray(epic.user_stories || epic.stories);
    return `
      <article class="epic">
        <div class="epic-head">
          <div>
            <h3>${escapeHtml(epic.epic_id || 'EPIC')}: ${escapeHtml(epic.title || 'Untitled epic')}</h3>
            <p>${escapeHtml(epic.description || '')}</p>
          </div>
          <span class="pill">${stories.length} stories</span>
        </div>
        <div class="story-list">
          ${stories.map((story) => `
            <div class="story">
              <div class="story-title">
                <strong>${escapeHtml(story.story_id || 'STORY')}: ${escapeHtml(story.story || story.title || '')}</strong>
                <span class="pill">${escapeHtml(story.priority || 'Unset')}</span>
              </div>
              <p>Traceability: ${escapeHtml(asArray(story.traceability).join(', ') || 'missing')}</p>
              <p>AC: ${asArray(story.acceptance_criteria).length}; Open questions: ${asArray(story.open_questions).length}</p>
              ${asArray(story.open_questions).length > 0 ? `
                <div class="open-questions">
                  <strong>Open questions</strong>
                  <ul>
                    ${asArray(story.open_questions).map((question) => `<li>${escapeHtml(question)}</li>`).join('')}
                  </ul>
                </div>
              ` : ''}
            </div>
          `).join('')}
        </div>
      </article>
    `;
  }).join('');
}

function renderQuality() {
  const artifactJson = state.artifactJson;
  if (!artifactJson) {
    refs.qualityGrid.innerHTML = '<div class="quality-card muted">INVEST and traceability will appear after backlog generation.</div>';
    return;
  }

  const counts = backlogCounts(artifactJson);
  const priorityText = Object.entries(counts.priorities)
    .map(([priority, count]) => `${priority}: ${count}`)
    .join(', ') || 'none';
  const validation = state.backlog?.validation_passed === true ? 'Passed' : (state.backlog?.validation_passed === false ? 'Failed' : 'Unknown');
  const traceabilityCoverage = counts.stories.length === 0 ? '0%' : `${Math.round((counts.tracedStories / counts.stories.length) * 100)}%`;

  refs.qualityGrid.innerHTML = [
    `<div class="quality-card"><strong>${escapeHtml(validation)}</strong><span>INVEST validation status</span></div>`,
    `<div class="quality-card"><strong>${escapeHtml(traceabilityCoverage)}</strong><span>Stories with traceability</span></div>`,
    `<div class="quality-card"><strong>${escapeHtml(counts.openQuestions)}</strong><span>Open questions across stories</span></div>`,
    `<div class="quality-card"><strong>${escapeHtml(Object.keys(counts.priorities).length)}</strong><span>${escapeHtml(priorityText)}</span></div>`,
  ].join('');
}

function renderReplacementPreview(previewResult) {
  if (!refs.replacementPreviewSummary || !refs.replacementActionRows || !refs.replacementPreviewResult) return;
  if (!previewResult) {
    refs.replacementPreviewSummary.innerHTML = '';
    refs.replacementActionRows.innerHTML = '<tr><td colspan="4" class="empty">Replacement actions will appear after preview.</td></tr>';
    refs.replacementPreviewResult.textContent = 'Replacement preview JSON will appear here.';
    return;
  }

  const preview = previewResult.preview || {};
  const validation = previewResult.scope_validation || {};
  const warnings = asArray(validation.warnings);
  const errors = asArray(validation.errors);
  const summary = preview.summary || {};
  refs.replacementPreviewSummary.innerHTML = [
    renderMetric('Current Jira issues', preview.current_issue_count ?? 0, errors.length ? 'scope blocked' : 'in replacement scope'),
    renderMetric('New backlog', `${summary.create_epics || 0} epics`, `${summary.create_stories || 0} stories`),
    renderMetric('Duplicates removed', summary.remove_duplicates || 0, asArray(preview.duplicate_issue_keys).join(', ') || 'none'),
    renderMetric('Open questions', summary.carry_open_questions || 0, warnings[0] || 'review before replace'),
  ].join('');

  const actions = asArray(preview.actions).slice(0, 120);
  if (actions.length === 0) {
    refs.replacementActionRows.innerHTML = '<tr><td colspan="4" class="empty">No replacement actions were returned.</td></tr>';
  } else {
    refs.replacementActionRows.innerHTML = actions.map((action) => `
      <tr>
        <td><span class="pill action-pill">${escapeHtml(action.action || 'review')}</span></td>
        <td>${escapeHtml(action.issue_key || action.source_jira_key || '')}</td>
        <td>${escapeHtml(action.summary || '')}</td>
        <td>${escapeHtml(action.reason || action.confidence || '')}</td>
      </tr>
    `).join('');
  }

  refs.replacementPreviewResult.textContent = pretty({
    can_replace: previewResult.can_replace,
    scope_validation: validation,
    summary: preview.summary,
    duplicate_resolution_plan: preview.duplicate_resolution_plan,
    open_questions: preview.open_questions,
    large_scope_confirmation_value: previewResult.large_scope_confirmation_value,
  });
}

function renderTraceability(records) {
  if (!records || records.length === 0) {
    refs.traceabilityList.innerHTML = '<div class="empty">No traceability records found.</div>';
    return;
  }

  refs.traceabilityList.innerHTML = records.map((record) => `
    <article class="trace-record">
      <strong>${escapeHtml(record.synthetic_req_id || record.normalized_req_id || record.id)}</strong>
      <p>${escapeHtml(record.requirement_text || record.content || '')}</p>
      <p>Evidence: ${escapeHtml(record.source_evidence || 'n/a')}</p>
      <div class="trace-meta">
        <span class="pill">${escapeHtml(record.source_document_name || 'source')}</span>
        <span class="pill">${escapeHtml(record.confidence || 'confidence unknown')}</span>
        <span class="pill">${escapeHtml(record.requirement_type || 'type unknown')}</span>
      </div>
    </article>
  `).join('');
}

async function refreshHealth() {
  try {
    const [health, stats] = await Promise.all([
      api('/api/health'),
      api('/api/qdrant/stats'),
    ]);
    const collections = health.qdrant || [];
    const artifactPoints = stats.thesis_backlog_artifacts?.points_count ?? '?';
    const tracePoints = stats.thesis_requirement_traceability?.points_count ?? '?';
    const ready = !health.n8n?.error && collections.includes('thesis_backlog_artifacts');
    refs.healthStatus.className = `status-strip ${ready ? 'ok' : 'warn'}`;
    refs.healthStatus.innerHTML = `<span class="dot"></span><span>${ready ? 'n8n/Qdrant online' : 'Check n8n/Qdrant'} · artifacts ${escapeHtml(artifactPoints)} · trace ${escapeHtml(tracePoints)}</span>`;
  } catch (error) {
    refs.healthStatus.className = 'status-strip warn';
    refs.healthStatus.innerHTML = `<span class="dot"></span><span>${escapeHtml(error.message)}</span>`;
  }
}

async function uploadIntake(event) {
  event.preventDefault();
  const files = Array.from(refs.sourceFile.files || []);
  if (files.length === 0) return;

  const restore = setButtonBusy(event.submitter, 'Run intake', 'Intake running...');
  refs.generateBacklogBtn.disabled = true;
  refs.exportTraceabilityBtn.disabled = true;
  refs.jiraExportBtn.disabled = true;
  refs.exportGroomedToJiraBtn.disabled = true;
  refs.previewReplacementBtn.disabled = true;
  refs.replaceJiraWithGroomedBtn.disabled = true;
  refs.jiraResult.textContent = 'Jira export result will appear here.';
  state.execution = null;
  state.executions = [];
  state.summary = null;
  state.backlog = null;
  state.groomedArtifactJson = null;
  state.groomingSummary = null;
  state.replacementPreview = null;
  setArtifactJson(null);
  renderReplacementPreview(null);
  renderSummary();
  renderCandidates();
  renderBacklog();
  renderQuality();
  setProgress([
    { text: `Uploading ${files.length} document(s)` },
    { text: 'Workflow 1 will run once per file, in sequence.' },
  ]);

  try {
    const results = [];
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      setProgress([
        { text: `Processing ${index + 1}/${files.length}: ${file.name}` },
        ...results.map((result) => ({
          text: `Done: execution ${result.execution?.id || 'unknown'} · ${result.summary?.requirements_normalized || 0} normalized`,
          muted: true,
        })),
      ]);
      const formData = new FormData();
      formData.append('field-0', file);
      const result = await api('/api/intake/upload', { method: 'POST', body: formData });
      if (!result.summary) {
        throw new Error(`Workflow execution ${result.execution?.id || 'unknown'} completed, but Ingestion Summary was not available yet.`);
      }
      results.push(result);
    }
    state.executions = results.map((result) => result.execution).filter(Boolean);
    state.execution = state.executions[state.executions.length - 1] || null;
    state.summary = combineSummaries(results);
    state.intakeBatch = await api('/api/intake-batches', {
      method: 'POST',
      body: JSON.stringify({
        executions: state.executions,
        summary: state.summary,
      }),
    });
    refs.generateBacklogBtn.disabled = !state.summary?.normalized_requirements?.length;
    refs.exportTraceabilityBtn.disabled = state.executions.length === 0;
    setProgress([
      { text: `Intake complete: ${state.executions.length} execution(s)` },
      { text: `${state.summary?.candidates_extracted || 0} candidates, ${state.summary?.requirements_normalized || 0} normalized requirements` },
      { text: `Saved intake batch ${state.intakeBatch.batch_id} for backlog generation` },
    ]);
    renderSummary();
    renderCandidates();
    showTab('requirements');
    await loadTraceability();
    await refreshHealth();
  } catch (error) {
    setProgress([{ text: `Intake error: ${error.message}` }]);
  } finally {
    restore();
  }
}

async function generateBacklog() {
  const normalized = state.summary?.normalized_requirements || [];
  if (!state.intakeBatch?.batch_id && normalized.length === 0) return;

  const restore = setButtonBusy(refs.generateBacklogBtn, 'Generate backlog', 'Generating...');
  setProgress([{ text: 'Workflow 2 is generating backlog artifacts and storing them in Qdrant.' }]);
  try {
    const result = await api('/api/backlog/generate', {
      method: 'POST',
      body: JSON.stringify(state.intakeBatch?.batch_id
        ? { intake_batch_id: state.intakeBatch.batch_id }
        : { normalized_requirements: normalized }),
    });
    state.backlog = result;
    setArtifactJson(result.artifact_json);
    refs.jiraExportBtn.disabled = !state.artifactJson;
    renderBacklog();
    renderQuality();
    showTab('backlog');
    await refreshHealth();
  } catch (error) {
    refs.backlogTree.innerHTML = `<div class="empty">Backlog generation failed: ${escapeHtml(error.message)}</div>`;
  } finally {
    restore();
  }
}

function validateBacklogEdit() {
  try {
    const artifactJson = readEditedArtifactJson();
    renderBacklog();
    renderQuality();
    refs.backlogEditStatus.textContent = `JSON is valid: ${asArray(artifactJson.epics).length} epics. Jira will use this version.`;
  } catch (error) {
    refs.backlogEditStatus.textContent = `JSON invalid: ${error.message}`;
  }
}

async function runJiraExport() {
  if (!state.artifactJson) return;
  let artifactJson;
  try {
    artifactJson = readEditedArtifactJson();
  } catch (error) {
    refs.jiraResult.textContent = `Jira export stopped: ${error.message}`;
    showTab('backlog');
    return;
  }

  const online = state.jiraMode === 'online';
  if (online && !window.confirm('Online mode will create real Jira issues. Continue?')) return;

  const restore = setButtonBusy(refs.jiraExportBtn, 'Run Jira export', online ? 'Creating Jira issues...' : 'Dry-run...');
  refs.jiraResult.textContent = online ? 'Running Jira online export...' : 'Running Jira dry-run...';
  try {
    const result = await api('/api/jira/export', {
      method: 'POST',
      body: JSON.stringify({
        artifact_json: artifactJson,
        jira_mode: state.jiraMode,
        apply_jira_export: online,
        dry_run: !online,
      }),
    });
    refs.jiraResult.textContent = pretty(result);
  } catch (error) {
    refs.jiraResult.textContent = `Jira export failed:\n${error.message}`;
  } finally {
    restore();
  }
}

async function exportTraceability() {
  const executions = state.executions.length ? state.executions : (state.execution ? [state.execution] : []);
  if (executions.length === 0) return;
  const restore = setButtonBusy(refs.exportTraceabilityBtn, 'Export JSONL', 'Exporting...');
  try {
    const messages = [];
    for (const execution of executions) {
      const result = await api(`/api/traceability/export/${encodeURIComponent(execution.id)}`, { method: 'POST' });
      messages.push(result.message || `Traceability exported for ${execution.id}.`);
    }
    setProgress(messages.map((text) => ({ text })));
  } catch (error) {
    setProgress([{ text: `Traceability export failed: ${error.message}` }]);
  } finally {
    restore();
  }
}

async function runGrooming() {
  const applyUpdates = Boolean(refs.groomingApplyUpdates.checked);
  if (applyUpdates && !window.confirm('Apply Jira text updates is enabled. The workflow may update summary, description, and priority in Jira. Continue?')) {
    return;
  }
  const restore = setButtonBusy(refs.runGroomingBtn, 'Run grooming', 'Grooming...');
  refs.groomingResult.textContent = 'Running Workflow 4 grooming...';
  try {
    const result = await api('/api/grooming/run', {
      method: 'POST',
      body: JSON.stringify({
        jira_base_url: refs.groomingJiraBaseUrl.value,
        jira_project_key: refs.groomingProjectKey.value,
        jql: refs.groomingJql.value.trim(),
        apply_jira_updates: applyUpdates,
      }),
    });
    refs.groomingResult.textContent = pretty(result);
    if (result.summary?.groomed_backlog) {
      state.backlog = { validation_passed: result.summary.status === 'SUCCESS' };
      state.groomingSummary = result.summary;
      state.groomedArtifactJson = result.summary.groomed_backlog;
      state.replacementPreview = null;
      setArtifactJson(result.summary.groomed_backlog);
      refs.jiraExportBtn.disabled = !state.artifactJson;
      refs.exportGroomedToJiraBtn.disabled = !state.groomedArtifactJson;
      refs.previewReplacementBtn.disabled = !state.groomedArtifactJson;
      refs.replaceJiraWithGroomedBtn.disabled = true;
      refs.duplicatePlanResult.textContent = pretty({
        duplicates_detected: result.summary.duplicates_detected || 0,
        duplicate_issue_keys: result.summary.duplicate_issue_keys || [],
        duplicate_resolution_plan: result.summary.duplicate_resolution_plan || [],
        duplicate_candidates: result.summary.duplicate_candidates || [],
      });
      renderReplacementPreview(null);
      renderBacklog();
      renderQuality();
    }
    await refreshHealth();
  } catch (error) {
    refs.groomingResult.textContent = `Grooming failed:\n${error.message}`;
  } finally {
    restore();
  }
}

async function resetDemoState() {
  if (!window.confirm('Reset will clear Qdrant artifact memory, traceability collection, and JSONL audit trail. Jira issues will not be changed. Continue?')) {
    return;
  }
  const restore = setButtonBusy(refs.resetDemoBtn, 'Reset test state', 'Resetting...');
  setProgress([{ text: 'Reset demo state: clearing Qdrant artifacts, traceability and JSONL audit trail.' }]);
  try {
    const result = await api('/api/reset', {
      method: 'POST',
      body: JSON.stringify({
        reset_traceability: true,
        reset_jsonl: true,
      }),
    });
    resetUiState();
    setProgress([{ text: result.message || 'Demo state reset complete.' }]);
    await refreshHealth();
  } catch (error) {
    setProgress([{ text: `Reset failed: ${error.message}` }]);
  } finally {
    restore();
  }
}

async function exportGroomedBacklogToJira() {
  if (!state.groomedArtifactJson) return;
  setArtifactJson(state.groomedArtifactJson);
  renderBacklog();
  renderQuality();
  showTab('jira');
  await runJiraExport();
}

function replacementPayload() {
  const projectKey = refs.groomingProjectKey.value.trim() || refs.cleanupProjectKey.value.trim() || 'DEMO';
  return {
    jira_base_url: refs.groomingJiraBaseUrl.value,
    jira_project_key: projectKey,
    jql: effectiveGroomingJql(),
    artifact_json: state.groomedArtifactJson,
    duplicate_resolution_plan: state.groomingSummary?.duplicate_resolution_plan || [],
    duplicate_candidates: state.groomingSummary?.duplicate_candidates || [],
  };
}

async function previewJiraReplacement() {
  if (!state.groomedArtifactJson) return;
  const restore = setButtonBusy(refs.previewReplacementBtn, 'Preview replacement', 'Previewing...');
  refs.replaceJiraWithGroomedBtn.disabled = true;
  refs.replacementPreviewResult.textContent = 'Building Jira replacement preview...';
  try {
    state.groomedArtifactJson = readEditedArtifactJson();
    const result = await api('/api/jira/replace-preview', {
      method: 'POST',
      body: JSON.stringify(replacementPayload()),
    });
    state.replacementPreview = result;
    renderReplacementPreview(result);
    refs.replaceJiraWithGroomedBtn.disabled = !result.can_replace;
  } catch (error) {
    state.replacementPreview = null;
    refs.replaceJiraWithGroomedBtn.disabled = true;
    refs.replacementPreviewResult.textContent = `Replacement preview failed:\n${error.message}`;
  } finally {
    restore();
  }
}

async function replaceJiraWithGroomedBacklog() {
  if (!state.groomedArtifactJson) return;
  try {
    state.groomedArtifactJson = readEditedArtifactJson();
  } catch (error) {
    refs.replacementPreviewResult.textContent = `Replace stopped: ${error.message}`;
    showTab('backlog');
    return;
  }
  if (!state.replacementPreview?.can_replace) {
    refs.replacementPreviewResult.textContent = 'Run a successful replacement preview before replacing Jira.';
    return;
  }
  const projectKey = refs.groomingProjectKey.value.trim() || refs.cleanupProjectKey.value.trim() || 'DEMO';
  const issueCount = state.replacementPreview.preview?.current_issue_count || 0;
  const duplicateCount = state.replacementPreview.preview?.duplicate_count || 0;
  const confirmation = window.prompt(`This will DELETE Jira Epics and Stories in the grooming scope, then recreate the groomed canonical backlog. Type REPLACE ${projectKey} to continue.`);
  if (confirmation !== `REPLACE ${projectKey}`) return;
  let largeScopeConfirmation = null;
  if (state.replacementPreview.scope_validation?.large_scope_confirmation_required) {
    const expected = state.replacementPreview.scope_validation.large_scope_confirmation_value;
    largeScopeConfirmation = window.prompt(`Large Jira scope detected: ${issueCount} issues. Type ${expected} to continue.`);
    if (largeScopeConfirmation !== expected) return;
  }

  const restore = setButtonBusy(refs.replaceJiraWithGroomedBtn, 'Replace Jira with groomed backlog', 'Replacing...');
  const jql = effectiveGroomingJql();
  const replacementBacklog = prepareBacklogForReplacement(state.groomedArtifactJson);
  refs.groomingResult.textContent = `Deleting ${issueCount} Jira issues from grooming scope (${duplicateCount} duplicates in plan)...`;
  try {
    const deleteResult = await api('/api/jira/delete-all', {
      method: 'POST',
      body: JSON.stringify({
        jira_base_url: refs.groomingJiraBaseUrl.value,
        jira_project_key: projectKey,
        jql,
        confirmation: `DELETE ${projectKey}`,
        large_scope_confirmation: largeScopeConfirmation,
        snapshot_context: {
          operation: 'replace-groomed-backlog',
          replacement_backlog: replacementBacklog,
          duplicate_resolution_plan: state.groomingSummary?.duplicate_resolution_plan || [],
          preview: state.replacementPreview.preview,
        },
      }),
    });

    refs.groomingResult.textContent = 'Creating groomed canonical backlog in Jira...';
    const exportResult = await api('/api/jira/export', {
      method: 'POST',
      body: JSON.stringify({
        artifact_json: replacementBacklog,
        jira_base_url: refs.groomingJiraBaseUrl.value,
        jira_project_key: projectKey,
        jira_mode: 'online',
        apply_jira_export: true,
        dry_run: false,
      }),
    });

    refs.groomingResult.textContent = pretty({
      status: 'REPLACE_COMPLETE',
      deleted: deleteResult,
      created: exportResult,
    });
    await refreshHealth();
  } catch (error) {
    refs.groomingResult.textContent = `Replace failed:\n${error.message}`;
  } finally {
    restore();
  }
}

async function previewJiraDeletePlan() {
  const restore = setButtonBusy(refs.previewDeleteJiraBtn, 'Preview delete plan', 'Checking...');
  refs.cleanupResult.textContent = 'Checking matching Jira issues...';
  try {
    const result = await api('/api/jira/delete-plan', {
      method: 'POST',
      body: JSON.stringify({
        jira_base_url: refs.groomingJiraBaseUrl.value,
        jira_project_key: refs.cleanupProjectKey.value,
        jql: refs.cleanupJql.value.trim(),
      }),
    });
    refs.cleanupResult.textContent = pretty(result);
  } catch (error) {
    refs.cleanupResult.textContent = `Jira cleanup preview failed:\n${error.message}`;
  } finally {
    restore();
  }
}

async function deleteJiraIssues() {
  const projectKey = refs.cleanupProjectKey.value.trim();
  const confirmation = window.prompt(`This will delete matching Jira Epics and Stories in project ${projectKey}. Type DELETE ${projectKey} to continue.`);
  if (confirmation !== `DELETE ${projectKey}`) return;
  const restore = setButtonBusy(refs.deleteJiraIssuesBtn, 'Delete matching issues', 'Deleting...');
  refs.cleanupResult.textContent = 'Checking delete scope before deletion...';
  try {
    const plan = await api('/api/jira/delete-plan', {
      method: 'POST',
      body: JSON.stringify({
        jira_base_url: refs.groomingJiraBaseUrl.value,
        jira_project_key: projectKey,
        jql: refs.cleanupJql.value.trim(),
      }),
    });
    if (!plan.scope_validation?.valid) {
      refs.cleanupResult.textContent = pretty(plan);
      return;
    }
    let largeScopeConfirmation = null;
    if (plan.scope_validation?.large_scope_confirmation_required) {
      const expected = plan.scope_validation.large_scope_confirmation_value;
      largeScopeConfirmation = window.prompt(`Large Jira scope detected: ${plan.issue_count} issues. Type ${expected} to continue.`);
      if (largeScopeConfirmation !== expected) {
        refs.cleanupResult.textContent = pretty({ status: 'CANCELED_LARGE_SCOPE_CONFIRMATION', plan });
        return;
      }
    }
    refs.cleanupResult.textContent = 'Deleting matching Jira issues...';
    const result = await api('/api/jira/delete-all', {
      method: 'POST',
      body: JSON.stringify({
        jira_base_url: refs.groomingJiraBaseUrl.value,
        jira_project_key: projectKey,
        jql: refs.cleanupJql.value.trim(),
        confirmation,
        large_scope_confirmation: largeScopeConfirmation,
      }),
    });
    refs.cleanupResult.textContent = pretty(result);
  } catch (error) {
    refs.cleanupResult.textContent = `Jira cleanup failed:\n${error.message}`;
  } finally {
    restore();
  }
}

async function loadTraceability() {
  try {
    const query = encodeURIComponent(refs.traceSearch.value || '');
    const result = await api(`/api/traceability/search?q=${query}&limit=60`);
    renderTraceability(result.records || []);
  } catch (error) {
    refs.traceabilityList.innerHTML = `<div class="empty">Traceability search failed: ${escapeHtml(error.message)}</div>`;
  }
}

function bindEvents() {
  $$('.step').forEach((button) => button.addEventListener('click', () => showTab(button.dataset.tab)));
  $$('.chip').forEach((button) => {
    button.addEventListener('click', () => {
      $$('.chip').forEach((chip) => chip.classList.remove('active'));
      button.classList.add('active');
      state.filter = button.dataset.filter;
      renderCandidates();
    });
  });
  refs.uploadForm.addEventListener('submit', uploadIntake);
  refs.resetDemoBtn.addEventListener('click', resetDemoState);
  refs.generateBacklogBtn.addEventListener('click', generateBacklog);
  refs.validateBacklogEditBtn.addEventListener('click', validateBacklogEdit);
  refs.backlogJsonEditor.addEventListener('input', () => {
    updateLineNumbers();
    if (state.groomedArtifactJson) invalidateReplacementPreview();
  });
  refs.backlogJsonEditor.addEventListener('scroll', syncLineNumberScroll);
  refs.jiraExportBtn.addEventListener('click', runJiraExport);
  refs.jiraModeToggle.addEventListener('click', () => {
    state.jiraMode = state.jiraMode === 'online' ? 'dry-run' : 'online';
    updateJiraModeUi();
  });
  refs.exportTraceabilityBtn.addEventListener('click', exportTraceability);
  refs.runGroomingBtn.addEventListener('click', runGrooming);
  refs.exportGroomedToJiraBtn.addEventListener('click', exportGroomedBacklogToJira);
  refs.previewReplacementBtn.addEventListener('click', previewJiraReplacement);
  refs.replaceJiraWithGroomedBtn.addEventListener('click', replaceJiraWithGroomedBacklog);
  [refs.groomingJiraBaseUrl, refs.groomingProjectKey, refs.groomingJql].forEach((field) => {
    field.addEventListener('input', () => {
      invalidateReplacementPreview();
    });
  });
  refs.previewDeleteJiraBtn.addEventListener('click', previewJiraDeletePlan);
  refs.deleteJiraIssuesBtn.addEventListener('click', deleteJiraIssues);
  refs.refreshTraceabilityBtn.addEventListener('click', loadTraceability);
  refs.traceSearchBtn.addEventListener('click', loadTraceability);
  refs.traceSearch.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') loadTraceability();
  });
}

bindEvents();
updateJiraModeUi();
refreshHealth();
loadTraceability();
