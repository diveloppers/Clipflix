// Pure credit helpers shared by the Add voice sheet, the Account page and tests.

export function fmtCreditDate(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString(undefined, {day: 'numeric', month: 'short', year: 'numeric'});
  } catch { return ''; }
}

export function creditSentence(credit, estimate) {
  if (!credit) return '';
  if (credit.available === false) return credit.error || 'Could not check your ElevenLabs credits.';
  const used = Number(credit.used) || 0;
  const limit = Number(credit.limit) || 0;
  const left = Math.max(0, Number(credit.remaining ?? (limit - used)));
  const est = Math.max(0, Number(estimate) || 0);
  const reset = fmtCreditDate(credit.resetAt);
  let s = `${left.toLocaleString()} of ${limit.toLocaleString()} characters left`;
  if (reset) s += ` · resets ${reset}`;
  if (est > 0) s += ` · this voice needs about ${est.toLocaleString()}`;
  return s;
}

export function voiceDoesNotFit(credit, estimate) {
  if (!credit || credit.available === false) return false;
  const left = Math.max(0, Number(credit.remaining ?? ((Number(credit.limit) || 0) - (Number(credit.used) || 0))));
  return Math.max(0, Number(estimate) || 0) > left;
}

export function voiceErrorMessage(credit, estimate) {
  if (!voiceDoesNotFit(credit, estimate)) return '';
  const left = Math.max(0, Number(credit.remaining) || 0);
  const est = Math.max(0, Number(estimate) || 0);
  return `This voice needs about ${est.toLocaleString()} characters but only ${left.toLocaleString()} are left. It will not fit. You can render without voice, add voice later, or shorten the narration.`;
}

// The error banner never blames the user or the project. Keep it a plain
// sentence and always mention that the work is safe.
export function friendlyVoiceError(msg) {
  const s = String(msg || '');
  const low = s.toLowerCase();
  if (/quota|credit|character limit|exceeded/.test(low)) {
    const m = s.match(/(\d[\d,]*)\s*(?:of|\/)\s*(\d[\d,]*)/);
    const left = m ? m[1] : '';
    const limit = m ? m[2] : '';
    return 'your ElevenLabs credits are used up' + (limit ? ` (${left} of ${limit} left)` : '');
  }
  if (/401|invalid api key|unauthorized/.test(low)) return 'the ElevenLabs API key is invalid';
  if (/permission|403|forbidden/.test(low)) return 'the ElevenLabs key does not have permission to use this voice';
  if (/blocked|not available on your plan|paid_plan|can_not_use_voice/.test(low)) return 'this voice is blocked on your ElevenLabs plan';
  if (/network|timeout|timed out|fetch failed|econn/.test(low)) return 'the voice service could not be reached';
  return s.replace(/^Voiceover failed[^:]*:\s*/i, '').slice(0, 180) || 'the voice could not be added';
}

export function voiceStatus(voiceover, hasAudio = false) {
  const vo = voiceover && typeof voiceover === 'object' ? voiceover : {};
  if (vo.lastError) return 'failed';
  if (vo.enabled && (hasAudio || vo.selectedVoiceName || vo.voiceName || Number(vo.lastCharsUsed) > 0)) return 'voiced';
  return 'none';
}

// A failed project with a saved storyboard and a stored voice error can always
// continue without voice. The storyboard is never thrown away.
export function recoveryStatus(project) {
  if (!project || project.status !== 'failed') return null;
  const scenes = project.storyboard && Array.isArray(project.storyboard.scenes) ? project.storyboard.scenes : [];
  const lastError = project.options && project.options.voiceover && project.options.voiceover.lastError;
  if (!scenes.length || !lastError) return null;
  const hasFinished = (Array.isArray(project.clips) && project.clips.some((c) => c && (c.status === 'ready' || c.output_path))) || false;
  return project?.options?.outputType === 'animation' ? 'storyboard_ready' : (hasFinished ? 'done' : 'storyboard_ready');
}

export function canRecover(project) {
  return !!recoveryStatus(project);
}
