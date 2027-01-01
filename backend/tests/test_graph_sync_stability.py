from sqlalchemy import event


OWNER = {"X-Workspace-Session": "graph-sync-review"}


def line(key, text, depth=0):
    return {"id": key, "text": text, "depth": depth, "collapsed": False, "style": "text"}


def test_unrelated_note_edits_keep_arrow_ids_and_do_not_rewrite_edges(client, db_session):
    note = client.post('/notes', json={"name": "Processes"}).json()
    blocks = [line('chart', 'flowchart:: Process'), line('a', 'Read', 1), line('b', 'Check', 1), line('c', 'Finish', 1)]
    assert client.patch(f"/notes/{note['id']}", json={"blocks": blocks}, headers=OWNER).status_code == 200
    chart = next(item for item in client.get('/flowcharts').json() if item['note_id'] == note['id'])
    before = client.get(f"/flowcharts/{chart['id']}").json()
    # Other graph rows make SQLite ID reuse unable to conceal delete-and-recreate behavior.
    other = client.post('/flowcharts', json={"name": "Other"}).json()
    nodes = [client.post(f"/flowcharts/{other['id']}/nodes", json={"label": name}).json() for name in ['X', 'Y']]
    client.post(f"/flowcharts/{other['id']}/edges", json={"source_node_id": nodes[0]['id'], "target_node_id": nodes[1]['id']})

    statements = []
    def capture(_connection, _cursor, statement, _parameters, _context, _many):
        statements.append(statement.upper())
    engine = db_session.get_bind()
    event.listen(engine, 'before_cursor_execute', capture)
    try:
        response = client.patch(f"/notes/{note['id']}", json={"blocks": blocks + [line('comment', 'A note outside the graph')]}, headers=OWNER)
    finally:
        event.remove(engine, 'before_cursor_execute', capture)
    assert response.status_code == 200
    after = client.get(f"/flowcharts/{chart['id']}").json()
    assert after['edges'] == before['edges']
    assert [node['id'] for node in after['nodes']] == [node['id'] for node in before['nodes']]
    assert not any('FLOW_EDGES' in sql and sql.lstrip().startswith(('INSERT', 'DELETE', 'UPDATE')) for sql in statements)


def test_changed_arrows_are_reconciled_and_undo_redo_remain_valid(client):
    note = client.post('/notes', json={"name": "Process"}).json()
    blocks = [line('chart', 'flowchart:: Process'), line('a', 'A', 1), line('b', 'B', 1), line('c', 'C', 1)]
    client.patch(f"/notes/{note['id']}", json={"blocks": blocks}, headers=OWNER)
    chart = next(item for item in client.get('/flowcharts').json() if item['note_id'] == note['id'])
    before = client.get(f"/flowcharts/{chart['id']}").json()
    # Inserting one step changes one connection and leaves the earlier A -> B connection intact.
    response = client.patch(f"/notes/{note['id']}", json={"blocks": blocks[:3] + [line('d', 'D', 1)] + blocks[3:]}, headers=OWNER)
    assert response.status_code == 200
    after = client.get(f"/flowcharts/{chart['id']}").json()
    assert len(after['edges']) == 3
    assert before['edges'][0] in after['edges']
    action = response.headers['X-Workspace-Action']
    assert client.post(f'/workspace/history/{action}/undo', headers=OWNER).status_code == 200
    assert client.get(f"/flowcharts/{chart['id']}").json()['edges'] == before['edges']
    assert client.post(f'/workspace/history/{action}/redo', headers=OWNER).status_code == 200
    assert client.get(f"/flowcharts/{chart['id']}").json()['edges'] == after['edges']
    # Removing a step removes its incident arrows, without stale references or duplicate deletes.
    response = client.patch(f"/notes/{note['id']}", json={"blocks": blocks[:2] + blocks[3:]}, headers=OWNER)
    assert response.status_code == 200
    final = client.get(f"/flowcharts/{chart['id']}").json()
    assert len(final['nodes']) == 2 and len(final['edges']) == 1
    ids = {node['id'] for node in final['nodes']}
    assert all(edge['source_node_id'] in ids and edge['target_node_id'] in ids for edge in final['edges'])
