import openpyxl
from pathlib import Path
from unittest.mock import patch
import pytest

from app.services.excel_sheet_service import (
    load_excel_workbook_data,
    sync_servers_completion_status,
    PROJECT_EXCEL_PATH
)
from app.services.mongo_progress import get_all_servers_progress_summary


def test_server_100pct_sync_to_done(tmp_path: Path):
    """If completion is 100%, set Remark to Done. Do not mark a 100% server as Remaining."""
    test_excel = tmp_path / "Test_Server_Details.xlsx"
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "SMTP Servers"
    ws.append([
        "Sr. No.", "Provider", "Sign in Email", "Password", "IP", "Login",
        "SSH Password", "Hostname", "Domains", "Email_id", "User Name",
        "Password (Email)", "Server Hostname", "Purchase date", "Remark"
    ])
    # Server with 100% completion but Remark = Remaining
    ws.append([
        "Server 1", "OVH", "test@test.com", "pass", "10.0.0.1", "ubuntu",
        "pass", "host.com", "dom1.com", "admin@dom1.com", "admin",
        "pass", "host.com", "2026-01-01", "Remaining"
    ])
    # Server with 0% completion and Remark = Remaining
    ws.append([
        "Server 2", "OVH", "test@test.com", "pass", "10.0.0.2", "ubuntu",
        "pass", "host.com", "dom2.com", "admin@dom2.com", "admin",
        "pass", "host.com", "2026-01-01", "Remaining"
    ])
    wb.save(test_excel)
    wb.close()

    mock_prog = {
        "10.0.0.1": {
            "completion_percentage": 100,
            "status": "completed",
            "last_step": "Step 8: Verification & Restarts"
        },
        "10.0.0.2": {
            "completion_percentage": 0,
            "status": "idle",
            "last_step": "Not Started"
        }
    }

    with patch("app.services.mongo_progress.get_all_servers_progress_summary", return_value=mock_prog):
        data = load_excel_workbook_data(str(test_excel))

    servers = {s["server_name"]: s for s in data["all_servers"]}
    assert servers["Server 1"]["remark"] == "Done"
    assert servers["Server 2"]["remark"] == "Remaining"

    # Verify saved directly to Excel file on disk
    wb_disk = openpyxl.load_workbook(str(test_excel), data_only=True)
    ws_disk = wb_disk["SMTP Servers"]
    assert ws_disk.cell(2, 15).value == "Done"
    assert ws_disk.cell(3, 15).value == "Remaining"
    wb_disk.close()


def test_server_non_100pct_corrected_to_remaining(tmp_path: Path):
    """If the completion is not 100%, keep it Remaining."""
    test_excel = tmp_path / "Test_Server_Details_Non100.xlsx"
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Testing Server"
    ws.append([
        "Sr. No.", "Provider", "Sign in Email", "Password", "IP", "Login",
        "SSH Password", "Hostname", "Domain", "Server Hostname", "Purchase date", "Remark"
    ])
    # Server with 50% completion mistakenly marked Done
    ws.append([
        "Testing Server 1", "OVH", "test@test.com", "pass", "10.0.0.3", "ubuntu",
        "pass", "host.com", "dom3.com", "host.com", "2026-01-01", "Done"
    ])
    wb.save(test_excel)
    wb.close()

    mock_prog = {
        "10.0.0.3": {
            "completion_percentage": 50,
            "status": "in_progress",
            "last_step": "Step 3: Postfix Mail"
        }
    }

    with patch("app.services.mongo_progress.get_all_servers_progress_summary", return_value=mock_prog):
        data = load_excel_workbook_data(str(test_excel))

    servers = {s["server_name"]: s for s in data["all_servers"]}
    assert servers["Testing Server 1"]["remark"] == "Remaining"

    # Verify persisted to Excel on disk
    wb_disk = openpyxl.load_workbook(str(test_excel), data_only=True)
    ws_disk = wb_disk["Testing Server"]
    assert ws_disk.cell(2, 12).value == "Remaining"
    wb_disk.close()


def test_sync_servers_completion_status_function(tmp_path: Path):
    """Test sync_servers_completion_status standalone utility."""
    test_excel = tmp_path / "Test_Sync_Standalone.xlsx"
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "SMTP Servers"
    ws.append([
        "Sr. No.", "Provider", "Sign in Email", "Password", "IP", "Login",
        "SSH Password", "Hostname", "Domains", "Email_id", "User Name",
        "Password (Email)", "Server Hostname", "Purchase date", "Remark"
    ])
    ws.append([
        "Server 100", "OVH", "test@test.com", "pass", "10.10.10.10", "ubuntu",
        "pass", "host.com", "dom.com", "admin@dom.com", "admin",
        "pass", "host.com", "2026-01-01", "Remaining"
    ])
    wb.save(test_excel)
    wb.close()

    mock_prog = {
        "10.10.10.10": {
            "completion_percentage": 100,
            "status": "completed",
            "last_step": "Step 8: Verification & Restarts"
        }
    }

    result = sync_servers_completion_status(str(test_excel), progress_summary=mock_prog)
    assert result["status"] == "success"
    assert result["changes"] == 1
    assert result["servers"][0]["to"] == "Done"

    # Check cell on disk
    wb_check = openpyxl.load_workbook(str(test_excel), data_only=True)
    assert wb_check["SMTP Servers"].cell(2, 15).value == "Done"
    wb_check.close()


def test_real_workbook_servers_19_to_25():
    """Verify that in the real project workbook, Servers 19-23, 25 are Done and Server 24 is Remaining."""
    assert PROJECT_EXCEL_PATH.exists()
    data = load_excel_workbook_data(str(PROJECT_EXCEL_PATH))
    prog = get_all_servers_progress_summary()

    servers = {s["server_name"]: s for s in data["all_servers"]}

    # Servers 19, 20, 21, 22, 23, 25 have 100% completion in prog, so must be Done
    for s_num in [19, 20, 21, 22, 23, 25]:
        s_name = f"Server {s_num}"
        assert s_name in servers, f"{s_name} not found in workbook"
        srv = servers[s_name]
        ip = srv.get("ip")
        if ip in prog and (prog[ip].get("completion_percentage") == 100 or prog[ip].get("status") == "completed"):
            assert srv["remark"] == "Done", f"{s_name} ({ip}) with 100% completion is marked as {srv['remark']}"

    # Verify Server 24 remark matches its progress status
    assert "Server 24" in servers
    s24 = servers["Server 24"]
    ip24 = s24.get("ip")
    if ip24 in prog and (prog[ip24].get("completion_percentage") == 100 or prog[ip24].get("status") == "completed"):
        assert s24["remark"] == "Done"
    else:
        assert s24["remark"] == "Remaining"
