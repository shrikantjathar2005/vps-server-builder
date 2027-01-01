import pytest
from fastapi.testclient import TestClient
from app.main import app
from app.services.domains_sheet_service import load_domains_workbook_data

client = TestClient(app)

def test_load_domains_workbook_data():
    data = load_domains_workbook_data()
    assert 'summary' in data
    assert 'accounts' in data
    assert 'all_domains' in data
    assert data['summary']['total_domains'] > 0
    assert data['summary']['total_accounts'] > 0

def test_get_domains_sheet_data_api():
    response = client.get('/api/domains-sheet/data')
    assert response.status_code == 200
    json_data = response.json()
    assert 'accounts' in json_data
    assert 'all_domains' in json_data
    assert 'summary' in json_data
    assert json_data['summary']['total_domains'] > 0

def test_watch_online_movies_domain_exists_and_searchable():
    data = load_domains_workbook_data()
    all_domains = data.get('all_domains', [])
    
    # Check that example.org is present
    matches = [d for d in all_domains if 'example.org' in (d.get('domain') or '').lower()]
    assert len(matches) == 1
    w_dom = matches[0]
    assert w_dom['domain'] == 'example.org'
    assert 'Server' in w_dom['where_used'] or 'OVH' in w_dom['where_used'] or w_dom['is_assigned']
    assert w_dom['website'] != ''

def test_domains_count_cards():
    data = load_domains_workbook_data()
    summary = data.get('summary', {})
    total = summary.get('total_domains', 0)
    gw = summary.get('google_workspace_domains', 0)
    zoho = summary.get('zoho_domains', 0)
    ms365 = summary.get('microsoft_365_domains', 0)
    smtp = summary.get('smtp_domains', 0)
    testing = summary.get('testing_domains', 0)
    unassigned = summary.get('unassigned_domains', 0)

    assert total >= 390
    assert gw >= 100
    assert zoho >= 3
    assert ms365 >= 2
    assert smtp >= 250
    assert testing >= 10
    assert unassigned >= 0
    assert gw + zoho + ms365 + smtp + testing + unassigned == total

def test_server_and_provider_split_columns():
    data = load_domains_workbook_data()
    all_domains = data.get('all_domains', [])

    # Check example.org (Server 11, vsys 5)
    ca = next((d for d in all_domains if d.get('domain') == 'example.org'), None)
    assert ca is not None
    assert ca['server_name'] in ('Server 11', 'Server 5')
    assert ca['provider'] in ('vsys 5', 'OVH', 'OVH 1')

    # Check example.org (Server 1, Bulk Server(OVH))
    cao = next((d for d in all_domains if d.get('domain') == 'example.org'), None)
    assert cao is not None
    assert cao['server_name'] == 'Server 1'
    assert cao['provider'] == 'Bulk Server(OVH)'

    # Check Google Workspace domain
    gw = next((d for d in all_domains if d.get('domain') == 'example.org'), None)
    assert gw is not None
    assert gw['server_name'] == 'Google Workspace'
    assert gw['provider'] == 'Google'

    # Check Zoho domain
    zh = next((d for d in all_domains if d.get('domain') == 'example.org'), None)
    assert zh is not None
    assert zh['server_name'] == 'Zoho'
    assert zh['provider'] == 'Zoho'

@pytest.fixture
def temp_domains_copy():
    """Create a temporary copy of the Domains Excel file for safe mutation tests."""
    import tempfile
    import shutil
    from pathlib import Path
    from app.services.domains_sheet_service import DEFAULT_DOMAINS_PATH
    with tempfile.NamedTemporaryFile(suffix=".xlsx", delete=False) as tmp:
        tmp_path = tmp.name
    shutil.copy2(DEFAULT_DOMAINS_PATH, tmp_path)
    yield tmp_path
    try:
        Path(tmp_path).unlink(missing_ok=True)
    except Exception:
        pass

def test_domains_api_save_batch(temp_domains_copy):
    edits = [
        {"sheet_name": "Sheet1", "row": 2, "col": 1, "value": "Namecheap_Updated"},
        {"sheet_name": "Sheet1", "row": 2, "col": 5, "value": "updated-domain.shop"},
        {"sheet_name": "Sheet1", "row": 2, "col": 9, "value": "$9.99"}
    ]
    resp = client.post("/api/domains-sheet/save-batch", json={
        "edits": edits,
        "file_path": temp_domains_copy
    })
    assert resp.status_code == 200
    assert resp.json()["updated_count"] == 3

    data = load_domains_workbook_data(temp_domains_copy)
    first_dom = data["all_domains"][0]
    assert first_dom["website"] == "Namecheap_Updated"
    assert first_dom["domain"] == "updated-domain.shop"
    assert first_dom["price"] == "$9.99"





