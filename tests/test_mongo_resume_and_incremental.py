import pytest
from fastapi.testclient import TestClient
from app.main import app
from app.services.mongo_progress import (
    save_server_build,
    get_server_progress_by_ip,
    get_all_servers_progress_summary,
    list_all_server_builds,
    calculate_completion_percentage,
    get_profile_progress,
    reset_profile_progress,
    SMTP_PHASE_ORDER,
    TESTING_PHASE_ORDER,
)
from app.services.template_engine import render_incremental_addition_script

client = TestClient(app)

def test_completion_percentage_calculation():
    # SMTP: 10 phases [0..9]
    assert calculate_completion_percentage("smtp", [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], "completed") == 100
    assert calculate_completion_percentage("smtp", [0, 1, 2, 3, 4], "in_progress") == 50
    assert calculate_completion_percentage("smtp", [0], "in_progress") == 10
    assert calculate_completion_percentage("smtp", [], "in_progress") == 0

    # Testing: 7 phases [20, 21, 22, 23, 12, 10, 11]
    assert calculate_completion_percentage("testing", [20, 21, 22, 23, 12, 10, 11], "completed") == 100
    assert calculate_completion_percentage("testing", [20, 21, 22], "in_progress") == 43
    assert calculate_completion_percentage("testing", [], "in_progress") == 0

def test_save_and_retrieve_smtp_server_build_progress():
    server_ip = "192.168.1.100"
    profile_data = {
        "id": "prof-test-smtp-1",
        "profile_name": "Test Server 1",
        "ssh_config": {"host": server_ip, "username": "ubuntu", "password": "TestPassword123!"},
        "server_defaults": {"default_hostname": "mail.example.com", "db_password": "DbPass123!"},
        "domains": [{"domain": "example.com", "assigned_ip": server_ip}]
    }

    # Save partially completed build (Phases 0, 1, 2)
    saved = save_server_build(
        profile_data=profile_data,
        build_type="smtp",
        status="in_progress",
        last_step="Phase 2 (Postfix Base)",
        last_phase=2,
        completed_phases=[0, 1, 2],
        completion_percentage=30
    )

    assert saved["server_ip"] == server_ip
    assert saved["completion_percentage"] == 30

    # Retrieve by IP
    retrieved = get_server_progress_by_ip(server_ip)
    assert retrieved is not None
    assert retrieved["server_ip"] == server_ip
    assert retrieved["completion_percentage"] == 30
    assert retrieved["profile_data"]["profile_name"] == "Test Server 1"

    # Verify endpoint GET /api/progress/ip/{server_ip}
    res = client.get(f"/api/progress/ip/{server_ip}")
    assert res.status_code == 200
    data = res.json()
    assert data["server_ip"] == server_ip
    assert data["completion_percentage"] == 30
    assert data["can_resume"] is True
    assert data["next_phase_to_run"] == 3

def test_save_and_retrieve_testing_server_build_progress():
    server_ip = "192.168.1.200"
    profile_data = {
        "id": "prof-test-testing-1",
        "profile_name": "Testing Server 1",
        "ssh_config": {"host": server_ip, "username": "ubuntu", "password": "TestPassword123!"},
        "server_defaults": {"default_hostname": "testmail.example.com", "mongo_admin_password": "MongoPass123!"},
        "domains": [{"domain": "testdomain.com", "assigned_ip": server_ip}]
    }

    # Save partially completed testing build
    saved = save_server_build(
        profile_data=profile_data,
        build_type="testing",
        status="in_progress",
        last_step="Phase 22 (Postfix Transports)",
        last_phase=22,
        completed_phases=[20, 21, 22],
        completion_percentage=43
    )

    assert saved["server_ip"] == server_ip
    assert saved["completion_percentage"] == 43

    # Verify endpoint GET /api/servers/builds/{server_ip}
    res = client.get(f"/api/servers/builds/{server_ip}")
    assert res.status_code == 200
    data = res.json()
    assert data["server_ip"] == server_ip
    assert data["completion_percentage"] == 43
    assert data["profile_data"]["server_defaults"]["mongo_admin_password"] == "MongoPass123!"

def test_edit_server_build_profile_data():
    server_ip = "192.168.1.150"
    
    # Save initial build
    save_server_build(
        profile_data={"id": "prof-edit-1", "profile_name": "Initial Profile", "ssh_config": {"host": server_ip}, "domains": [{"domain": "old.com"}]},
        build_type="smtp",
        status="completed",
        last_step="Phase 9 (Restarts & Verify)",
        last_phase=9,
        completion_percentage=100
    )

    # Edit and save new profile data via POST /api/servers/builds/save
    update_payload = {
        "server_ip": server_ip,
        "build_type": "smtp",
        "status": "completed",
        "last_step": "Phase 9 (Restarts & Verify)",
        "last_phase": 9,
        "completion_percentage": 100,
        "profile_data": {
            "id": "prof-edit-1",
            "profile_name": "Edited Profile",
            "ssh_config": {"host": server_ip},
            "domains": [{"domain": "new1.com"}, {"domain": "new2.com"}],
            "server_defaults": {"db_password": "NewSecretPassword!"}
        }
    }

    res = client.post("/api/servers/builds/save", json=update_payload)
    assert res.status_code == 200
    res_data = res.json()
    assert res_data.get("status") == "saved" or res_data.get("server_ip") == server_ip

    # Check updated record
    check_res = client.get(f"/api/servers/builds/{server_ip}")
    assert check_res.status_code == 200
    check_data = check_res.json()
    assert check_data["profile_data"]["profile_name"] == "Edited Profile"
    assert len(check_data["profile_data"]["domains"]) == 2

def test_incremental_addition_script_template():
    context = {
        "new_domain": {
            "domain": "brandnewdomain.com",
            "assigned_ip": "192.0.2.86",
            "assigned_helo": "mail.brandnewdomain.com",
            "mailbox_username": "admin",
            "mailbox_password": "DemoOnlyChangeMe",
            "mailboxes": [
                {"email": "admin@brandnewdomain.com", "password": "DemoOnlyChangeMe"},
                {"email": "support@brandnewdomain.com", "password": "DemoOnlyChangeMe"}
            ]
        },
        "server_defaults": {
            "default_hostname": "mail.brandnewdomain.com",
            "db_password": "MasterDbPassword123!"
        },
        "dkim_selector": "s2025"
    }

    rendered_script = render_incremental_addition_script(context)
    assert "brandnewdomain.com" in rendered_script
    assert "opendkim-genkey" in rendered_script
    assert 'SELECTOR="s2025"' in rendered_script
    assert "${SELECTOR}.private" in rendered_script
    assert "admin@brandnewdomain.com" in rendered_script
    assert "support@brandnewdomain.com" in rendered_script
    assert "systemctl reload postfix" in rendered_script
    assert "systemctl reload dovecot" in rendered_script

def test_excel_sheet_data_includes_progress_summary():
    res = client.get("/api/excel-sheet/data")
    assert res.status_code == 200
    data = res.json()
    assert "progress_summary" in data
    assert isinstance(data["progress_summary"], dict)

def test_progress_summary_endpoint():
    res = client.get("/api/servers/progress-summary")
    assert res.status_code == 200
    data = res.json()
    assert isinstance(data, dict)

def test_domains_assign_to_server_endpoint(temp_domains_file=None):
    import tempfile
    import shutil
    from pathlib import Path
    from app.services.domains_sheet_service import DEFAULT_DOMAINS_PATH, load_domains_workbook_data

    with tempfile.NamedTemporaryFile(suffix=".xlsx", delete=False) as tmp:
        tmp_path = tmp.name
    shutil.copy2(DEFAULT_DOMAINS_PATH, tmp_path)

    try:
        data = load_domains_workbook_data(tmp_path)
        first_dom = data["all_domains"][0]
        d_name = first_dom["domain"]
        r_idx = first_dom["row_index"]

        res = client.post("/api/domains-sheet/assign-server", json={
            "sheet_name": "Sheet1",
            "row_index": r_idx,
            "domain": d_name,
            "server_name": "Server 5 (OVH)",
            "file_path": tmp_path
        })

        assert res.status_code == 200
        result = res.json()
        assert result["status"] == "success"
        assert result["server_name"] == "Server 5 (OVH)"

        # Verify change persisted
        updated_data = load_domains_workbook_data(tmp_path)
        updated_dom = next((d for d in updated_data["all_domains"] if d["row_index"] == r_idx), None)
        assert updated_dom is not None
        assert updated_dom["where_used_excel"] == "Server 5 (OVH)"
    finally:
        try:
            Path(tmp_path).unlink(missing_ok=True)
        except Exception:
            pass
