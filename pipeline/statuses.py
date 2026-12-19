"""Single source of truth for project, job and clip statuses.

Mirrors lib/statuses.mjs. The pipeline runs as a single copied file inside the
sandbox, so pipeline.py inlines the same constants in its status section; a
test keeps all three lists in sync.
"""

PROJECT_STATUSES = (
    'queued', 'fetching', 'fetched', 'downloading', 'transcribing', 'analyzing',
    'rendering', 'scripting', 'imaging', 'voicing', 'storyboard_ready', 'voiced',
    'done', 'failed',
)

JOB_STATUSES = ('queued', 'running', 'done', 'failed')

CLIP_STATUSES = ('pending', 'queued', 'rendering', 'ready', 'failed', 'upload_failed')

PROJECT_ACTIVE_STATUSES = (
    'queued', 'fetching', 'downloading', 'transcribing', 'analyzing', 'rendering',
    'scripting', 'imaging', 'voicing',
)

PROJECT_TERMINAL_STATUSES = ('done', 'failed', 'fetched', 'storyboard_ready', 'voiced')

SOURCE_TYPES = ('youtube', 'upload', 'url', 'idea')


def is_project_status(value):
    return str(value or '') in PROJECT_STATUSES


def is_job_status(value):
    return str(value or '') in JOB_STATUSES


def is_clip_status(value):
    return str(value or '') in CLIP_STATUSES


def assert_project_status(value):
    if not is_project_status(value):
        raise ValueError('Unknown project status: %s' % value)
    return value


def assert_job_status(value):
    if not is_job_status(value):
        raise ValueError('Unknown job status: %s' % value)
    return value


def assert_clip_status(value):
    if not is_clip_status(value):
        raise ValueError('Unknown clip status: %s' % value)
    return value
