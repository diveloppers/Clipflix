// One place that decides a project's primary action and its one-line
// explanation. Home cards, the library and the project page all use it so an
// Animation Studio project never shows "Generate clips".

export function outputTypeOf(project) {
  const options = (project && project.options && typeof project.options === 'object') ? project.options : {};
  const explicit = String(options.outputType || '').trim();
  if (explicit) return explicit;
  if (project && project.source_type === 'idea') return 'story';
  return 'shorts';
}

export function latestJob(project) {
  const jobs = Array.isArray(project?.jobs) ? [...project.jobs] : [];
  return jobs.sort((a, b) => String(a?.created_at || '').localeCompare(String(b?.created_at || ''))).pop() || null;
}

export function oneLine(value, max = 160) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

export function isActiveJob(job) {
  return !!job && (String(job.status || '') === 'queued' || String(job.status || '') === 'running');
}

function scenesOf(project) {
  return Array.isArray(project?.storyboard?.scenes) ? project.storyboard.scenes : [];
}

function hasSource(project) {
  return Array.isArray(project?.source_parts) && project.source_parts.length > 0;
}

function projectHref(project, tab) {
  const id = String(project?.id || '');
  return '/project/' + id + (tab ? '?tab=' + tab : '');
}

// Returns {kind,label,explanation,href,tone,canRetry,canCancel,stage}.
export function resolveProjectAction(project) {
  if (!project) {
    return {kind: 'none', label: '', explanation: 'No project data.', href: '/', tone: 'muted', canRetry: false, canCancel: false, stage: ''};
  }
  const status = String(project.status || 'queued');
  const outputType = outputTypeOf(project);
  const job = latestJob(project);
  const scenes = scenesOf(project);
  const href = projectHref(project);
  const lastError = oneLine(project.error || job?.error || '');

  if (isActiveJob(job)) {
    const runUrl = job?.timings?.githubRunUrl ? String(job.timings.githubRunUrl) : '';
    return {
      kind: 'view_progress',
      label: 'View progress',
      explanation: oneLine(job.stage || 'A job is running for this project.') + (runUrl ? ' · GitHub run available in Activity.' : ''),
      href,
      tone: 'run',
      canRetry: false,
      canCancel: true,
      stage: String(job.stage || ''),
    };
  }

  if (status === 'failed') {
    return {
      kind: 'retry',
      label: 'Retry',
      explanation: lastError || 'The last run failed. Retry when you are ready.',
      href,
      tone: 'err',
      canRetry: true,
      canCancel: false,
      stage: String(job?.stage || ''),
    };
  }

  if (outputType === 'animation') {
    if (scenes.length) {
      if (status === 'voiced') {
        return {kind: 'render_animation', label: 'Render animation', explanation: 'Voice is ready. Render the animated video.', href, tone: 'ok', canRetry: false, canCancel: false, stage: ''};
      }
      return {kind: 'open_storyboard', label: 'Open storyboard', explanation: 'Review the drawn scenes, then voice and render.', href, tone: 'ok', canRetry: false, canCancel: false, stage: ''};
    }
    return {kind: 'generate_storyboard', label: 'Generate storyboard', explanation: 'Write the animation storyboard first. No clips are generated for Animation Studio.', href, tone: 'ok', canRetry: false, canCancel: false, stage: ''};
  }

  if (outputType === 'story') {
    if (scenes.length) {
      if (status === 'voiced') return {kind: 'render_story', label: 'Render story', explanation: 'Voice is ready. Render the story video.', href, tone: 'ok', canRetry: false, canCancel: false, stage: ''};
      return {kind: 'open_storyboard', label: 'Open storyboard', explanation: 'Review the scenes, then continue images, voice or render.', href, tone: 'ok', canRetry: false, canCancel: false, stage: ''};
    }
    return {kind: 'generate_storyboard', label: 'Generate storyboard', explanation: 'Write the story script and storyboard first.', href, tone: 'ok', canRetry: false, canCancel: false, stage: ''};
  }

  if (outputType === 'dub') {
    return {kind: 'open_dub', label: 'Open dub studio', explanation: 'Choose target languages and dub the full video.', href, tone: 'ok', canRetry: false, canCancel: false, stage: ''};
  }

  if (outputType === 'long_cut') {
    if (!hasSource(project) && project.source_type !== 'idea') return {kind: 'add_source', label: 'Add source', explanation: 'Upload or fetch the video before making a long cut.', href, tone: 'muted', canRetry: false, canCancel: false, stage: ''};
    return {kind: 'generate_long_cut', label: 'Generate long cut', explanation: 'Pick options and render one long video.', href, tone: 'ok', canRetry: false, canCancel: false, stage: ''};
  }

  // Shorts / clips (the default).
  if (status === 'done') {
    return {kind: 'open_clips', label: 'Open clips', explanation: 'Clips are ready to review, edit and share.', href, tone: 'ok', canRetry: false, canCancel: false, stage: ''};
  }
  if (status === 'fetched') {
    if (!hasSource(project) && project.source_type !== 'idea') {
      return {kind: 'fetch_source', label: 'Fetch source', explanation: 'The source video is not stored yet.', href, tone: 'muted', canRetry: false, canCancel: false, stage: ''};
    }
    return {kind: 'generate_clips', label: 'Generate clips', explanation: 'Source is ready. Pick options and generate clips.', href, tone: 'ok', canRetry: false, canCancel: false, stage: ''};
  }
  return {
    kind: 'view_progress',
    label: 'View progress',
    explanation: lastError || ('Status: ' + status.replace(/_/g, ' ') + '. Open the project for details.'),
    href,
    tone: 'run',
    canRetry: false,
    canCancel: false,
    stage: String(job?.stage || ''),
  };
}
