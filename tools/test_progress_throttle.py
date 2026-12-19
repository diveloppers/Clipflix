#!/usr/bin/env python3
"""Mocks-only test for the 3 second job progress throttle."""
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = open(os.path.join(ROOT, 'pipeline', 'pipeline.py'), 'r', encoding='utf-8').read()

state_line = re.search(r'^_STEP_STATE = .*$', SRC, re.M).group(0)
step_fn = re.search(r'^def step\(.*?\n(?=def |\Z)', SRC, re.M | re.S).group(0)
step_fn = step_fn.split('\nTIMINGS = {}')[0]

clock = {'t': 100.0}
patches = []


def fake_patch(table, filt, body):
    patches.append({'table': table, 'filter': filt, 'body': dict(body)})


class FakeTime:
    @staticmethod
    def time():
        return clock['t']


ns = {
    'time': FakeTime,
    'patch': fake_patch,
    'log': lambda *_: None,
    'safe_msg': lambda e: str(e),
    'cfg': {'jobId': 'j1', 'projectId': 'p1'},
}
exec(state_line, ns)
exec(step_fn, ns)
step = ns['step']

step(10, 'Start', 'downloading')
step(11, 'Next', 'downloading')          # within 3s and 10 -> 11 changed: still throttled
clock['t'] = 103.5
step(11, 'Next again', 'downloading')    # >3s: stage/value catch-up is written
clock['t'] = 107.0
step(20, 'Middle', 'analyzing')          # changed and >3s: written
clock['t'] = 107.1
step(100, 'Done', 'done')                # 100 always writes

job_patches = [p for p in patches if p['table'] == 'jobs']
project_patches = [p for p in patches if p['table'] == 'projects']
assert [p['body'].get('progress') for p in job_patches] == [10, 11, 20, 100], job_patches
assert [p['body']['status'] for p in project_patches] == ['downloading', 'analyzing', 'done'], project_patches
print('progress throttle test passed (%d job writes, %d project writes)' % (len(job_patches), len(project_patches)))
