import pytest
import tempfile
import shutil
from pathlib import Path
from fastapi.testclient import TestClient
from app.main import app
from app.services.excel_sheet_service import (
    load_excel_workbook_data,
    update_excel_cell,
    update_excel_batch,
    append_excel_row,
    delete_excel_row,
    DEFAULT_EXCEL_PATH
)

client = TestClient(app)

@pytest.fixture
def temp_excel_copy():
    """Create a temporary copy of the main Excel file for safe mutation tests."""
    with tempfile.NamedTemporaryFile(suffix=".xlsx", delete=False) as tmp:
        tmp_path = tmp.name
    shutil.copy2(DEFAULT_EXCEL_PATH, tmp_path)
    yield tmp_path
    try:
        Path(tmp_path).unlink(missing_ok=True)
    except Exception:
        pass

def test_load_excel_data_default():
    data = load_excel_workbook_data()
    assert "file_name" in data
    assert "Server_Details_Main_Demo.xlsx" in data["file_name"]
    assert "sheets" in data
    assert "SMTP Servers" in data["sheets"]
    assert "Testing Server" in data["sheets"]
    assert "Fetching Server" in data["sheets"]
    assert data["summary"]["total_servers"] > 0
    assert len(data["sheets"]["SMTP Servers"]["rows"]) > 0

def test_excel_api_get_data():
    resp = client.get("/api/excel-sheet/data")
    assert resp.status_code == 200
    res_json = resp.json()
    assert "summary" in res_json
    assert res_json["summary"]["sheet_count"] >= 3
    assert len(res_json["sheets"]["SMTP Servers"]["rows"]) > 0

def test_excel_api_save_cell(temp_excel_copy):
    resp = client.post("/api/excel-sheet/save-cell", json={
        "sheet_name": "Testing Server",
        "row": 2,
        "col": 8,
        "value": "server.modified-test.shop",
        "file_path": temp_excel_copy
    })
    assert resp.status_code == 200
    res_json = resp.json()
    assert res_json["status"] == "success"

    # Verify change is reflected on reload
    data = load_excel_workbook_data(temp_excel_copy)
    assert data["sheets"]["Testing Server"]["rows"][0]["hostname"] == "server.modified-test.shop"

def test_excel_api_save_batch(temp_excel_copy):
    edits = [
        {"sheet_name": "Testing Server", "row": 2, "col": 5, "value": "192.168.1.100"},
        {"sheet_name": "Testing Server", "row": 2, "col": 9, "value": "customdomain.shop"}
    ]
    resp = client.post("/api/excel-sheet/save-batch", json={
        "edits": edits,
        "file_path": temp_excel_copy
    })
    assert resp.status_code == 200
    assert resp.json()["updated_count"] == 2

    data = load_excel_workbook_data(temp_excel_copy)
    assert data["sheets"]["Testing Server"]["rows"][0]["ip"] == "192.168.1.100"
    assert data["sheets"]["Testing Server"]["rows"][0]["domain"] == "customdomain.shop"

def test_excel_api_reload_endpoint(temp_excel_copy):
    resp = client.post("/api/excel-sheet/reload", json={
        "file_path": temp_excel_copy
    })
    assert resp.status_code == 200
    assert resp.json()["status"] == "reloaded"

def test_excel_api_add_server_smtp(temp_excel_copy):
    server_data = {
        "server_name": "Server Test 99",
        "provider": "OVH",
        "ip": "192.0.2.99",
        "ssh_login": "ubuntu",
        "ssh_password": "TestPassword123!",
        "hostname": "mail.testdomain.com",
        "domain": "testdomain.com",
        "purchase_date": "2026-09-22",
        "remark": "Done",
        "records": [
            {
                "ip": "192.0.2.99",
                "hostname": "mail.testdomain.com",
                "domain": "testdomain.com",
                "email_id": "admin@testdomain.com",
                "user_name": "admin",
                "email_password": "EmailPass123!"
            },
            {
                "ip": "192.0.2.99",
                "hostname": "mail.testdomain.com",
                "domain": "testdomain.com",
                "email_id": "sales@testdomain.com",
                "user_name": "sales",
                "email_password": "EmailPass456!"
            }
        ]
    }
    resp = client.post("/api/excel-sheet/add-server", json={
        "sheet_name": "SMTP Servers",
        "server_data": server_data,
        "file_path": temp_excel_copy
    })
    assert resp.status_code == 200
    assert resp.json()["rows_added"] == 2

    # Verify server is in loaded data
    data = load_excel_workbook_data(temp_excel_copy)
    smtp_servers = data["sheets"]["SMTP Servers"]["servers"]
    added_server = next((s for s in smtp_servers if s["server_name"] == "Server Test 99"), None)
    assert added_server is not None
    assert added_server["ip"] == "192.0.2.99"
    assert len(added_server["records"]) == 2
    assert added_server["records"][0]["email_id"] == "admin@testdomain.com"
    assert added_server["records"][1]["email_id"] == "sales@testdomain.com"

def test_excel_api_add_server_testing(temp_excel_copy):
    server_data = {
        "server_name": "Testing Server Test 99",
        "provider": "OVH",
        "ip": "192.0.2.150",
        "ssh_login": "ubuntu",
        "ssh_password": "TestPassword789!",
        "hostname": "test1.testingdomain.shop",
        "domain": "testingdomain.shop",
        "server_hostname": "server.testingdomain.shop",
        "purchase_date": "2026-09-22"
    }
    resp = client.post("/api/excel-sheet/add-server", json={
        "sheet_name": "Testing Server",
        "server_data": server_data,
        "file_path": temp_excel_copy
    })
    assert resp.status_code == 200
    assert resp.json()["rows_added"] == 1

    data = load_excel_workbook_data(temp_excel_copy)
    testing_servers = data["sheets"]["Testing Server"]["servers"]
    added = next((s for s in testing_servers if s["server_name"] == "Testing Server Test 99"), None)
    assert added is not None
    assert added["ip"] == "192.0.2.150"
    assert added["domain"] == "testingdomain.shop"
    assert added["remark"] == "Remaining"

def test_status_normalization_strictly_done_and_remaining(temp_excel_copy):
    """Verify that all servers strictly have remark of 'Done' or 'Remaining' - no 'Ready'."""
    data = load_excel_workbook_data(temp_excel_copy)
    for s in data["all_servers"]:
        assert s["remark"] in ["Done", "Remaining"], f"Invalid remark '{s['remark']}' on server {s['server_name']}"

def test_excel_api_update_server_status(temp_excel_copy):
    """Test updating server status to Done and Remaining via the API endpoint."""
    # 1. Update Server 10 (which starts as Remaining) to Done
    resp = client.post("/api/excel-sheet/update-server-status", json={
        "sheet_name": "SMTP Servers",
        "row": 445,
        "status": "Done",
        "file_path": temp_excel_copy
    })
    assert resp.status_code == 200
    assert resp.json()["status"] == "success"
    assert resp.json()["new_status"] == "Done"

    data = load_excel_workbook_data(temp_excel_copy)
    s10 = next((s for s in data["all_servers"] if s["server_name"] == "Server 10"), None)
    assert s10 is not None
    assert s10["remark"] == "Done"

    # 2. Update Server 10 back to Remaining by IP lookup
    resp2 = client.post("/api/excel-sheet/update-server-status", json={
        "ip": s10["ip"],
        "status": "Remaining",
        "file_path": temp_excel_copy
    })
    assert resp2.status_code == 200
    assert resp2.json()["new_status"] == "Remaining"

    data2 = load_excel_workbook_data(temp_excel_copy)
    s10_updated = next((s for s in data2["all_servers"] if s["server_name"] == "Server 10"), None)
    assert s10_updated is not None
    assert s10_updated["remark"] == "Remaining"


def test_all_15_fields_present_in_excel_and_records():
    """Verify that all 15 Excel fields exist in server objects and child records."""
    data = load_excel_workbook_data()
    smtp_servers = data["sheets"]["SMTP Servers"]["servers"]
    assert len(smtp_servers) > 0

    first_server = smtp_servers[0]
    expected_server_keys = [
        "server_name", "provider", "signin_email", "signin_password", "ip",
        "ssh_login", "ssh_password", "hostname", "domain", "server_hostname",
        "purchase_date", "remark", "records"
    ]
    for k in expected_server_keys:
        assert k in first_server, f"Missing key '{k}' in server summary object"

    assert len(first_server["records"]) > 0
    expected_record_keys = [
        "ip", "hostname", "domain", "email_id", "user_name", "email_password", "server_hostname"
    ]
    first_record = first_server["records"][0]
    for rk in expected_record_keys:
        assert rk in first_record, f"Missing key '{rk}' in child record object"


