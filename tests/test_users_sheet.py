import pytest
import tempfile
import shutil
from pathlib import Path
from fastapi.testclient import TestClient
from app.main import app
from app.services.users_sheet_service import (
    load_users_workbook_data,
    save_users_sheet_cell,
    save_users_batch_cells,
    add_users_sheet_row,
    edit_users_sheet_row,
    delete_users_sheet_row,
    DEFAULT_USERS_PATH,
    PROJECT_USERS_PATH
)

client = TestClient(app)

@pytest.fixture
def temp_users_copy():
    """Create a temporary copy of the Users Excel file for safe mutation tests."""
    with tempfile.NamedTemporaryFile(suffix=".xlsx", delete=False) as tmp:
        tmp_path = tmp.name
    if PROJECT_USERS_PATH.exists():
        shutil.copy2(PROJECT_USERS_PATH, tmp_path)
    yield tmp_path
    try:
        Path(tmp_path).unlink(missing_ok=True)
        # Also clean up backups created for temp file
        backup_dir = Path(tmp_path).parent / ".backups"
        if backup_dir.exists():
            for f in backup_dir.glob(f"{Path(tmp_path).stem}_*"):
                try:
                    f.unlink()
                except Exception:
                    pass
    except Exception:
        pass

def test_load_users_workbook_data():
    """Verify workbook loader parses all sheets, columns, and rows."""
    data = load_users_workbook_data()
    assert data["file_exists"] is True
    assert "sheets" in data
    assert "summary" in data
    assert "sheet_names" in data

    sheet_names = data["sheet_names"]
    assert "SMTP Users" in sheet_names
    assert "Google Workspace Users" in sheet_names
    assert "Microsoft 365" in sheet_names
    assert "Zoho Users" in sheet_names

    smtp_sheet = data["sheets"]["SMTP Users"]
    assert "Users" in smtp_sheet["columns"]
    assert "Password" in smtp_sheet["columns"]
    assert "Account Type" in smtp_sheet["columns"]
    assert len(smtp_sheet["rows"]) > 0

    gw_sheet = data["sheets"]["Google Workspace Users"]
    assert "Users" in gw_sheet["columns"]
    assert "Password" in gw_sheet["columns"]
    assert "App password" in gw_sheet["columns"]
    assert len(gw_sheet["rows"]) > 0

    zoho_sheet = data["sheets"]["Zoho Users"]
    assert "Users" in zoho_sheet["columns"]
    assert len(zoho_sheet["rows"]) > 0

    ms365_sheet = data["sheets"]["Microsoft 365"]
    assert "Users" in ms365_sheet["columns"]
    assert len(ms365_sheet["rows"]) > 0

def test_users_sheet_kpi_counts():
    """Verify summary counts match sheet row totals."""
    data = load_users_workbook_data()
    summary = data.get("summary", {})
    total = summary.get("total_users", 0)
    smtp = summary.get("smtp_users", 0)
    gw = summary.get("google_workspace_users", 0)
    zoho = summary.get("zoho_users", 0)
    ms365 = summary.get("microsoft_365_users", 0)
    unassigned = summary.get("unassigned_users", 0)

    assert total > 600
    assert smtp >= 500
    assert gw >= 100
    assert ms365 >= 2
    assert zoho >= 4
    assert smtp + gw + zoho + ms365 + unassigned == total

def test_all_users_unified_sheet_structure():
    """Verify All Users unified sheet contains all 636 rows and unified columns."""
    data = load_users_workbook_data()
    assert "All Users" in data["sheets"]
    all_users_sheet = data["sheets"]["All Users"]
    
    assert all_users_sheet["sheet_name"] == "All Users"
    assert "Users" in all_users_sheet["columns"]
    assert "Password" in all_users_sheet["columns"]
    assert "App password" in all_users_sheet["columns"]
    assert "Account Type" in all_users_sheet["columns"]
    assert "Full Name" in all_users_sheet["columns"]
    assert "Sr. No." in all_users_sheet["columns"]
    assert "Server Provider" in all_users_sheet["columns"]
    
    total_count = data["summary"]["total_users"]
    assert all_users_sheet["total_rows"] == total_count
    assert len(all_users_sheet["rows"]) == total_count
    assert total_count in (636, 643, 645)
    
    # Check that individual groups sum up exactly to total
    smtp_count = data["summary"]["smtp_users"]
    gw_count = data["summary"]["google_workspace_users"]
    zoho_count = data["summary"]["zoho_users"]
    ms365_count = data["summary"]["microsoft_365_users"]
    unassigned_count = data["summary"]["unassigned_users"]
    assert smtp_count in (520, 522)
    assert gw_count in (110, 117)
    assert ms365_count == 2
    assert zoho_count == 4
    assert unassigned_count == 0
    assert smtp_count + gw_count + zoho_count + ms365_count + unassigned_count == total_count

    # Check that each row has sheet_name and cells
    for r in all_users_sheet["rows"]:
        assert "sheet_name" in r
        assert r["sheet_name"] in ["SMTP Users", "Google Workspace Users", "Microsoft 365", "Zoho Users"]
        assert "user" in r
        assert "cells" in r
        for col in all_users_sheet["columns"]:
            assert col in r["cells"]

def test_api_get_users_sheet_data():
    """Verify GET /api/users-sheet/data API endpoint."""
    response = client.get("/api/users-sheet/data")
    assert response.status_code == 200
    data = response.json()
    assert "sheets" in data
    assert "summary" in data
    assert data["summary"]["total_users"] > 0

def test_users_sheet_cell_edit_and_backup(temp_users_copy):
    """Verify saving a single cell directly and via API on a temp workbook."""
    # Direct service call
    res = save_users_sheet_cell("SMTP Users", 2, 1, "test_modified_user@example.com", custom_path=temp_users_copy)
    assert res["status"] == "success"
    assert res["new_value"] == "test_modified_user@example.com"

    # Verify via API endpoint with custom path query parameter
    api_payload = {
        "sheet_name": "SMTP Users",
        "row": 2,
        "col": 2,
        "value": "NewSecretPass123"
    }
    response = client.post(f"/api/users-sheet/save-cell?custom_path={temp_users_copy}", json=api_payload)
    assert response.status_code == 200
    res_json = response.json()
    assert res_json.get("status") == "success"

    # Reload from temp file and check
    reloaded = load_users_workbook_data(custom_path=temp_users_copy)
    row_2_cells = reloaded["sheets"]["SMTP Users"]["rows"][0]["cells"]
    assert row_2_cells["Users"]["value"] == "test_modified_user@example.com"
    assert row_2_cells["Password"]["value"] == "NewSecretPass123"

def test_users_sheet_batch_edit(temp_users_copy):
    """Verify batch cell editing via /api/users-sheet/save-batch."""
    batch_edits = [
        {"sheet_name": "Zoho Users", "row": 2, "col": 1, "value": "zoho_batch_1@domain.com"},
        {"sheet_name": "Zoho Users", "row": 2, "col": 2, "value": "zoho_batch_pass1"}
    ]
    response = client.post(f"/api/users-sheet/save-batch?custom_path={temp_users_copy}", json={"edits": batch_edits})
    assert response.status_code == 200
    res_json = response.json()
    assert res_json.get("status") == "success"
    assert res_json.get("updated_cells") == 2

    # Reload and check
    reloaded = load_users_workbook_data(custom_path=temp_users_copy)
    zoho_row_2 = reloaded["sheets"]["Zoho Users"]["rows"][0]["cells"]
    assert zoho_row_2["Users"]["value"] == "zoho_batch_1@domain.com"
    assert zoho_row_2["Password"]["value"] == "zoho_batch_pass1"

def test_users_sheet_add_row(temp_users_copy):
    """Verify adding a new user row via /api/users-sheet/add-row."""
    new_user = {
        "Users": "new_created_user@example.org",
        "Password": "InitialPass456!",
        "Account Type": "Catchall",
        "Server Provider": "vsys 12",
        "Sr. No.": "Server 12"
    }
    response = client.post(
        f"/api/users-sheet/add-row?custom_path={temp_users_copy}",
        json={"sheet_name": "SMTP Users", "row_data": new_user}
    )
    assert response.status_code == 200
    res_json = response.json()
    assert res_json.get("status") == "success"

    # Reload and confirm count increased
    reloaded = load_users_workbook_data(custom_path=temp_users_copy)
    smtp_rows = reloaded["sheets"]["SMTP Users"]["rows"]
    last_row = smtp_rows[-1]
    assert last_row["user"] == "new_created_user@example.org"
    assert last_row["password"] == "InitialPass456!"

def test_users_sheet_edit_row(temp_users_copy):
    """Verify editing a full user row via /api/users-sheet/edit-row."""
    updated_fields = {
        "Users": "updated_user_email@test.com",
        "Password": "UpdatedPassword999",
        "Account Type": "Individual"
    }
    response = client.post(
        f"/api/users-sheet/edit-row?custom_path={temp_users_copy}",
        json={"sheet_name": "SMTP Users", "row_index": 2, "updated_fields": updated_fields}
    )
    assert response.status_code == 200
    res_json = response.json()
    assert res_json.get("status") == "success"

    reloaded = load_users_workbook_data(custom_path=temp_users_copy)
    row_2 = reloaded["sheets"]["SMTP Users"]["rows"][0]
    assert row_2["user"] == "updated_user_email@test.com"
    assert row_2["password"] == "UpdatedPassword999"
    assert row_2["account_type"] == "Individual"

def test_users_sheet_delete_row(temp_users_copy):
    """Verify deleting a user row via /api/users-sheet/delete-row."""
    initial_data = load_users_workbook_data(custom_path=temp_users_copy)
    initial_count = len(initial_data["sheets"]["Zoho Users"]["rows"])

    response = client.post(
        f"/api/users-sheet/delete-row?custom_path={temp_users_copy}",
        json={"sheet_name": "Zoho Users", "row_index": 2}
    )
    assert response.status_code == 200
    res_json = response.json()
    assert res_json.get("status") == "success"

    reloaded = load_users_workbook_data(custom_path=temp_users_copy)
    new_count = len(reloaded["sheets"]["Zoho Users"]["rows"])
    assert new_count == initial_count - 1

def test_users_sheet_missing_file_fallback():
    """Verify system creates a valid fallback template when non-existent path is requested."""
    with tempfile.TemporaryDirectory() as tmpdir:
        non_existent_path = Path(tmpdir) / "subfolder" / "missing_users.xlsx"
        data = load_users_workbook_data(custom_path=str(non_existent_path))
        assert data["file_exists"] is True
        assert len(data["sheet_names"]) >= 3
        assert "SMTP Users" in data["sheets"]

def test_users_sheet_export():
    """Verify GET /api/users-sheet/export returns a valid downloadable file."""
    response = client.get("/api/users-sheet/export")
    assert response.status_code == 200
    assert "spreadsheetml" in response.headers.get("content-type", "")
    assert len(response.content) > 1000
