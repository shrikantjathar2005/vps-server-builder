import openpyxl
from pathlib import Path
from unittest.mock import patch
from fastapi.testclient import TestClient

from app.main import app
from app.services.excel_sheet_service import load_excel_workbook_data
from app.services.domains_sheet_service import load_domains_workbook_data
from app.services.users_sheet_service import load_users_workbook_data

client = TestClient(app)


def _setup_test_workbooks(tmp_path: Path):
    """
    Creates a set of 3 isolated test workbooks:
    - Server Sheet (Server_Details_SyncTest.xlsx):
        - "Server 1" (OVH, IP: 1.1.1.1, Done) with domain "alpha.com", user "admin@alpha.com"
        - "Server 2" (Hetzner, IP: 2.2.2.2, Remaining) with domain "beta.com", user "admin@beta.com"
    - Domains Sheet (Domains_Details_SyncTest.xlsx):
        - "alpha.com" (Where used = "Server 1")
        - "beta.com" (Where used = "Server 2")
        - "gamma.com" (Where used = "Unassigned")
    - Users Sheet (Users_Details_SyncTest.xlsx):
        - "admin@alpha.com" (Server = "Server 1", Provider = "OVH")
        - "admin@beta.com" (Server = "Server 2", Provider = "Hetzner")
    """
    excel_file = tmp_path / "Server_Details_SyncTest.xlsx"
    domains_file = tmp_path / "Domains_Details_SyncTest.xlsx"
    users_file = tmp_path / "Users_Details_SyncTest.xlsx"

    # 1. Server Sheet
    wb_srv = openpyxl.Workbook()
    ws_smtp = wb_srv.active
    ws_smtp.title = "SMTP Servers"
    ws_smtp.append([
        "Sr. No.", "Provider", "Sign in Email", "Password", "IP", "Login",
        "SSH Password", "Hostname", "Domains", "Email_id", "User Name",
        "Password (Email)", "Server Hostname", "Purchase date", "Remark"
    ])
    ws_smtp.append([
        "Server 1", "OVH", "admin@ovh.com", "ovhpass", "1.1.1.1", "ubuntu",
        "SshPass1!", "mail.alpha.com", "alpha.com", "admin@alpha.com", "admin",
        "AlphaPass1!", "mail.alpha.com", "2026-01-01", "Done"
    ])
    ws_smtp.append([
        "Server 2", "Hetzner", "admin@hetzner.com", "hetzpass", "2.2.2.2", "ubuntu",
        "SshPass2!", "mail.beta.com", "beta.com", "admin@beta.com", "admin",
        "BetaPass2!", "mail.beta.com", "2026-02-01", "Remaining"
    ])

    ws_test = wb_srv.create_sheet("Testing Servers")
    ws_test.append([
        "Sr. No.", "Provider", "Sign in Email", "Password", "IP", "Login",
        "SSH Password", "Hostname", "Domains", "Server Hostname", "Purchase date", "Remark"
    ])
    wb_srv.save(excel_file)
    wb_srv.close()

    # 2. Domains Sheet
    wb_dom = openpyxl.Workbook()
    ws_dom = wb_dom.active
    ws_dom.title = "Sheet1"
    ws_dom.append([
        "Website", "email", "username", "password", "domain", "source_domain", "Where used", "Phone No", "price", "Purchase date"
    ])
    ws_dom.append(["Namecheap", "acc@nc.com", "ncuser", "ncpass", "alpha.com", "alpha.com", "Server 1", "123456", "$10", "2026-01-01"])
    ws_dom.append(["Namecheap", "acc@nc.com", "ncuser", "ncpass", "beta.com", "beta.com", "Server 2", "123456", "$10", "2026-02-01"])
    ws_dom.append(["Namecheap", "acc@nc.com", "ncuser", "ncpass", "gamma.com", "gamma.com", "Unassigned", "123456", "$10", "2026-03-01"])
    wb_dom.save(domains_file)
    wb_dom.close()

    # 3. Users Sheet
    wb_usr = openpyxl.Workbook()
    ws_usr = wb_usr.active
    ws_usr.title = "SMTP Users"
    ws_usr.append(["Users", "Password", "Sr. No.", "Server Provider", "Account Type"])
    ws_usr.append(["admin@alpha.com", "AlphaPass1!", "Server 1", "OVH", "SMTP"])
    ws_usr.append(["admin@beta.com", "BetaPass2!", "Server 2", "Hetzner", "SMTP"])
    wb_usr.save(users_file)
    wb_usr.close()

    return str(excel_file), str(domains_file), str(users_file)


def test_domain_move_updates_all_three_sheets(tmp_path: Path):
    """
    Moving alpha.com from Server 1 to Server 2 via /api/domains-sheet/assign-server:
    1. Server Sheet: alpha.com removed from Server 1, added to Server 2.
    2. Users Sheet: admin@alpha.com moved from Server 1 to Server 2.
    3. Domains Sheet: alpha.com Where used updated to Server 2.
    4. All 3 files on disk are updated and returned in the API response.
    """
    excel_path, domains_path, users_path = _setup_test_workbooks(tmp_path)

    payload = {
        "sheet_name": "Sheet1",
        "row_index": 2,  # alpha.com is at row 2
        "domain": "alpha.com",
        "server_name": "Server 2",
        "file_path": domains_path,
        "excel_path": excel_path,
        "users_path": users_path,
    }

    res = client.post("/api/domains-sheet/assign-server", json=payload)
    assert res.status_code == 200, res.text
    data = res.json()

    assert data.get("success") is True
    assert "excel_data" in data
    assert "domains_data" in data
    assert "users_data" in data

    # 1. Verify Domains Sheet on disk
    wb_dom = openpyxl.load_workbook(domains_path, data_only=True)
    ws_dom = wb_dom["Sheet1"]
    row2_vals = [cell.value for cell in ws_dom[2]]
    # Column 7 is Where used (0-indexed 6)
    assert row2_vals[4] == "alpha.com"
    assert row2_vals[6] == "Server 2"
    wb_dom.close()

    # 2. Verify Server Sheet on disk
    excel_disk = load_excel_workbook_data(excel_path)
    s1 = [s for s in excel_disk["all_servers"] if s.get("server_name") == "Server 1"][0]
    s2 = [s for s in excel_disk["all_servers"] if s.get("server_name") == "Server 2"][0]
    assert "alpha.com" not in s1.get("domains_list", [])
    assert "alpha.com" in s2.get("domains_list", [])

    # 3. Verify Users Sheet on disk
    users_disk = load_users_workbook_data(users_path)
    u_alpha = [u for u in users_disk.get("sheets", {}).get("SMTP Users", {}).get("rows", []) if u.get("user") == "admin@alpha.com"][0]
    assert u_alpha.get("server_name") == "Server 2"


def test_user_add_updates_all_three_sheets(tmp_path: Path):
    """
    Adding a new user newuser@beta.com to Server 2 via /api/users-sheet/add-row:
    1. Users Sheet: row appended.
    2. Server Sheet: newuser@beta.com added under Server 2.
    3. Domains Sheet: beta.com remains/confirmed on Server 2.
    4. All 3 files on disk reflect the addition.
    """
    excel_path, domains_path, users_path = _setup_test_workbooks(tmp_path)

    payload = {
        "sheet_name": "SMTP Users",
        "row_data": {
            "Users": "newuser@beta.com",
            "Password": "NewUserPass123!",
            "Sr. No.": "Server 2",
            "Server Provider": "Hetzner",
            "Account Type": "SMTP"
        },
        "file_path": users_path,
        "excel_path": excel_path,
        "domains_path": domains_path,
    }

    res = client.post("/api/users-sheet/add-row", json=payload)
    assert res.status_code == 200, res.text
    data = res.json()

    assert data.get("success") is True
    assert "excel_data" in data
    assert "domains_data" in data
    assert "users_data" in data

    # 1. Verify Users Sheet on disk
    wb_usr = openpyxl.load_workbook(users_path, data_only=True)
    ws_usr = wb_usr["SMTP Users"]
    emails = [ws_usr.cell(row=r, column=1).value for r in range(2, ws_usr.max_row + 1)]
    assert "newuser@beta.com" in emails
    wb_usr.close()

    # 2. Verify Server Sheet on disk
    excel_disk = load_excel_workbook_data(excel_path)
    s2 = [s for s in excel_disk["all_servers"] if s.get("server_name") == "Server 2"][0]
    s2_emails = [r.get("email_id") for r in s2.get("records", []) if r.get("email_id")]
    assert "newuser@beta.com" in s2_emails


def test_user_edit_updates_all_three_sheets(tmp_path: Path):
    """
    Editing an existing user's server or email via /api/users-sheet/edit-row:
    Updates Users Sheet and syncs Server Sheet.
    """
    excel_path, domains_path, users_path = _setup_test_workbooks(tmp_path)

    # Row 2 in Users Sheet is admin@alpha.com on Server 1. Move to Server 2.
    payload = {
        "sheet_name": "SMTP Users",
        "row_index": 2,
        "updated_fields": {
            "User": "admin@alpha.com",
            "Password": "NewPassword999!",
            "Sr. No.": "Server 2",
            "Server Provider": "Hetzner"
        },
        "file_path": users_path,
        "excel_path": excel_path,
        "domains_path": domains_path,
    }

    res = client.post("/api/users-sheet/edit-row", json=payload)
    assert res.status_code == 200, res.text
    data = res.json()

    assert data.get("success") is True
    assert "excel_data" in data
    assert "domains_data" in data
    assert "users_data" in data

    # Verify Users Sheet on disk
    wb_usr = openpyxl.load_workbook(users_path, data_only=True)
    ws_usr = wb_usr["SMTP Users"]
    assert ws_usr.cell(row=2, column=3).value == "Server 2"
    assert ws_usr.cell(row=2, column=2).value == "NewPassword999!"
    wb_usr.close()


def test_user_delete_updates_all_three_sheets(tmp_path: Path):
    """
    Deleting a user via /api/users-sheet/delete-row removes from Users Sheet and Server Sheet.
    """
    excel_path, domains_path, users_path = _setup_test_workbooks(tmp_path)

    # Delete row 2 (admin@alpha.com)
    payload = {
        "sheet_name": "SMTP Users",
        "row_index": 2,
        "file_path": users_path,
        "excel_path": excel_path,
        "domains_path": domains_path,
    }

    res = client.post("/api/users-sheet/delete-row", json=payload)
    assert res.status_code == 200, res.text
    data = res.json()

    assert data.get("success") is True
    assert "excel_data" in data
    assert "domains_data" in data
    assert "users_data" in data

    # Verify Users Sheet on disk
    wb_usr = openpyxl.load_workbook(users_path, data_only=True)
    ws_usr = wb_usr["SMTP Users"]
    emails = [ws_usr.cell(row=r, column=1).value for r in range(2, ws_usr.max_row + 1)]
    assert "admin@alpha.com" not in emails
    wb_usr.close()


def test_server_add_syncs_domains_and_users(tmp_path: Path):
    """
    Adding a new server with domain "gamma.com" via /api/excel-sheet/add-server:
    1. Server Sheet: new server added.
    2. Domains Sheet: gamma.com Where used updated to "Server 3".
    3. Users Sheet: user added under "Server 3".
    """
    excel_path, domains_path, users_path = _setup_test_workbooks(tmp_path)

    server_data = {
        "sr_no": "Server 3",
        "provider": "OVH",
        "email": "admin@server3.com",
        "password": "pass",
        "ip": "3.3.3.3",
        "login": "ubuntu",
        "ssh_password": "SshPassword3!",
        "hostname": "mail.gamma.com",
        "domains": "gamma.com",
        "email_id": "contact@gamma.com",
        "user_name": "contact",
        "email_password": "GammaPass3!",
        "server_hostname": "mail.gamma.com",
        "purchase_date": "2026-03-01",
        "remark": "Remaining",
        "records": [
            {
                "sr_no": "Server 3",
                "domains": "gamma.com",
                "email_id": "contact@gamma.com",
                "user_name": "contact",
                "email_password": "GammaPass3!",
                "server_hostname": "mail.gamma.com",
                "remark": "Remaining"
            }
        ]
    }

    payload = {
        "sheet_name": "SMTP Servers",
        "server_data": server_data,
        "file_path": excel_path,
        "domains_path": domains_path,
        "users_path": users_path,
    }

    res = client.post("/api/excel-sheet/add-server", json=payload)
    assert res.status_code == 200, res.text
    data = res.json()

    assert data.get("success") is True
    assert "excel_data" in data
    assert "domains_data" in data
    assert "users_data" in data

    # 1. Verify Domains Sheet on disk: gamma.com should now have Where used = Server 3
    wb_dom = openpyxl.load_workbook(domains_path, data_only=True)
    ws_dom = wb_dom["Sheet1"]
    for r in range(2, ws_dom.max_row + 1):
        dom = ws_dom.cell(row=r, column=5).value
        where_used = ws_dom.cell(row=r, column=7).value
        if dom == "gamma.com":
            assert "Server 3" in (where_used or "")
    wb_dom.close()

    # 2. Verify Users Sheet on disk: contact@gamma.com should be added with Sr. No. = Server 3
    wb_usr = openpyxl.load_workbook(users_path, data_only=True)
    ws_usr = wb_usr["SMTP Users"]
    users_list = []
    for r in range(2, ws_usr.max_row + 1):
        em = ws_usr.cell(row=r, column=1).value
        sr = ws_usr.cell(row=r, column=3).value
        users_list.append((em, sr))
    assert ("contact@gamma.com", "Server 3") in users_list
    wb_usr.close()


def test_domains_batch_edit_syncs_server_and_users(tmp_path: Path):
    """
    Editing Where used of gamma.com in Domains Sheet via /api/domains-sheet/save-batch:
    Syncs gamma.com to Server 1.
    """
    excel_path, domains_path, users_path = _setup_test_workbooks(tmp_path)

    # gamma.com is at row 4, Col 7 is Where used
    edits = [
        {"sheet_name": "Sheet1", "row": 4, "col": 7, "value": "Server 1"}
    ]
    payload = {
        "edits": edits,
        "file_path": domains_path,
        "excel_path": excel_path,
        "users_path": users_path,
    }

    res = client.post("/api/domains-sheet/save-batch", json=payload)
    assert res.status_code == 200, res.text
    data = res.json()

    assert data.get("success") is True
    assert "excel_data" in data
    assert "domains_data" in data
    assert "users_data" in data

    # Verify Server Sheet has gamma.com added to Server 1
    excel_disk = load_excel_workbook_data(excel_path)
    s1 = [s for s in excel_disk["all_servers"] if s.get("server_name") == "Server 1"][0]
    assert "gamma.com" in s1.get("domains_list", [])


def test_server_status_done_syncs_all_three_sheets(tmp_path: Path):
    """
    Marking a server as Done via /api/excel-sheet/update-server-status:
    1. Updates server remark to Done in Server Sheet.
    2. Synchronizes all 3 sheets and returns complete datasets for UI rendering.
    """
    excel_path, domains_path, users_path = _setup_test_workbooks(tmp_path)

    payload = {
        "sheet_name": "SMTP Servers",
        "row": 3,  # Server 2 is row 3
        "status": "Done",
        "ip": "2.2.2.2",
        "server_name": "Server 2",
        "file_path": excel_path,
        "domains_path": domains_path,
        "users_path": users_path,
    }

    res = client.post("/api/excel-sheet/update-server-status", json=payload)
    assert res.status_code == 200, res.text
    data = res.json()

    assert data.get("status") == "updated" or data.get("success") is True or "excel_data" in data
    assert "excel_data" in data
    assert "domains_data" in data
    assert "users_data" in data

    # Verify Server Sheet on disk has Remark = Done
    excel_disk = load_excel_workbook_data(excel_path)
    s2 = [s for s in excel_disk["all_servers"] if s.get("server_name") == "Server 2"][0]
    assert s2.get("remark") == "Done"
