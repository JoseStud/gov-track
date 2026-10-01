#!/usr/bin/env python3
"""Pause and replace existing Congreso workflows; never creates new schedules.

Requires N8N_BASE_URL and N8N_API_KEY. No archive deletion is performed here.
Run make test first, then follow wiki/Preproduction-Reset.md.
"""
import json
import os
from pathlib import Path
import time
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent
BASE = os.environ['N8N_BASE_URL'].rstrip('/') + '/api/v1'
KEY = os.environ['N8N_API_KEY']


def api(method, route, payload=None):
    request = Request(BASE + route, method=method,
                      headers={'X-N8N-API-KEY': KEY, 'Content-Type': 'application/json'},
                      data=json.dumps(payload).encode() if payload is not None else None)
    with urlopen(request, timeout=30) as response:
        return json.load(response)


def pages(route):
    result = []
    cursor = None
    while True:
        page = api('GET', route + ('&cursor=' + cursor if cursor else ''))
        result.extend(page['data'])
        cursor = page.get('nextCursor')
        if not cursor:
            return result


exports = [json.loads(p.read_text()) for p in sorted((ROOT / 'n8n/workflows').glob('*.json'))]
assert len(exports) == 7
existing = pages('/workflows?limit=100')
pairs = []
for export in exports:
    matches = [w for w in existing if w['name'] == export['name']]
    if len(matches) != 1:
        raise SystemExit(f"Expected one existing workflow: {export['name']}; found {len(matches)}. Nothing changed.")
    current = api('GET', '/workflows/' + matches[0]['id'])
    # Preserve deployed credentials by node identity, rather than exporting secrets.
    # Postgres nodes added since the deployed import share the workflow's one credential.
    shared = next((n['credentials'] for n in current['nodes']
                   if n['type'] == 'n8n-nodes-base.postgres' and n.get('credentials', {}).get('postgres')), None)
    for node in export['nodes']:
        original = next((n for n in current['nodes'] if n['id'] == node['id']), {})
        if node['type'] == 'n8n-nodes-base.postgres' and not original.get('credentials', {}).get('postgres') and shared:
            original = {'credentials': shared}
        if node['type'] == 'n8n-nodes-base.postgres' and not original.get('credentials', {}).get('postgres'):
            raise SystemExit(f"Missing deployed Postgres credential: {export['name']} / {node['name']}. Nothing changed.")
        if original.get('credentials'):
            node['credentials'] = original['credentials']
    pairs.append((export, current))

# Preflight finishes for every workflow before changing any of them.
for export, current in pairs:
    if current['active']:
        api('POST', '/workflows/' + current['id'] + '/deactivate')
ids = {current['id'] for _, current in pairs}
deadline = time.monotonic() + 1800
while True:
    active = [e for e in pages('/executions?status=running&limit=100') if e.get('workflowId') in ids]
    waiting = [e for e in pages('/executions?status=waiting&limit=100') if e.get('workflowId') in ids]
    if waiting:
        raise SystemExit('Waiting Congreso executions remain. Workflows are paused; finish those executions before replacement.')
    if not active:
        break
    if time.monotonic() > deadline:
        raise SystemExit('Executions have not finished. Workflows remain paused; archive untouched.')
    print(f'Waiting for {len(active)} active Congreso executions...', flush=True)
    time.sleep(10)
for export, current in pairs:
    # Retain deployed timezone/settings and replace the workflow graph under its existing UUID.
    payload = {key: export[key] for key in ['name', 'nodes', 'connections']}
    payload['settings'] = {**current.get('settings', {}), **export.get('settings', {})}
    api('PUT', '/workflows/' + current['id'], payload)
    print(f"Replaced and left paused: {export['name']} ({current['id']})")
print('All seven corrected workflows are installed and paused. Continue with the documented migration/reset sequence.')
