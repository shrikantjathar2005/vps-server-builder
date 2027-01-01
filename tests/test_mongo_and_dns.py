import pytest
from fastapi.testclient import TestClient
from app.main import app
from app.models.profile import BuildProfile, SSHConfig, IPEntry, DomainEntry
import app.services.mongo_progress as mp
import app.services.dns_validator as dv

client = TestClient(app)

def test_mongo_progress_service():
    prof_id = "test-mongo-pytest-prof"
    # 1. Reset progress
    mp.reset_profile_progress(prof_id)
    prog = mp.get_profile_progress(prof_id)
    assert prog["can_resume"] is False
    assert len(prog["completed_phases"]) == 0

    # 2. Save Phase 0 success
    mp.save_phase_progress(prof_id, 0, "Preflight", 1, "success", 0)
    prog = mp.get_profile_progress(prof_id)
    assert 0 in prog["completed_phases"]
    assert prog["can_resume"] is True
    assert prog["next_phase_to_run"] == 1

    # 3. Save Phase 1 failure
    mp.save_phase_progress(
        prof_id, 1, "OpenDKIM", 2, "failed", 1,
        error_message="Key generation timed out",
        error_file="/tmp/mailserver_phase_1.sh",
        log_snippet="Error log sample"
    )
    prog = mp.get_profile_progress(prof_id)
    assert prog["failed_phase"] == 1
    assert prog["can_resume"] is True
    assert prog["last_error"]["error_file"] == "/tmp/mailserver_phase_1.sh"
    assert prog["next_phase_to_run"] == 1

    # 4. Cleanup
    mp.reset_profile_progress(prof_id)
    prog_after = mp.get_profile_progress(prof_id)
    assert prog_after["has_progress"] is False

def test_api_progress_endpoints():
    prof_id = "test-api-pytest-prof"
    mp.reset_profile_progress(prof_id)

    # 1. GET initial progress
    res = client.get(f"/api/progress/{prof_id}")
    assert res.status_code == 200
    data = res.json()
    assert data["can_resume"] is False

    # 2. Save some progress directly
    mp.save_phase_progress(prof_id, 0, "Preflight", 1, "success", 0)
    res2 = client.get(f"/api/progress/{prof_id}")
    assert res2.status_code == 200
    assert 0 in res2.json()["completed_phases"]

    # 3. Reset progress via API
    res3 = client.post(f"/api/progress/reset/{prof_id}")
    assert res3.status_code == 200
    assert res3.json()["status"] == "reset"

def test_api_dns_validate_endpoint():
    profile_payload = {
        "id": "test-dns-prof",
        "profile_name": "DNS Test Profile",
        "ssh_config": {
            "host": "192.0.2.86",
            "port": 22,
            "username": "ubuntu",
            "auth_type": "password",
            "password": "secret"
        },
        "server_defaults": {
            "default_hostname": "server.example.org",
            "default_domain": "example.org",
            "dkim_selector": "s2025"
        },
        "ips": [
            {
                "ip": "192.0.2.86",
                "helo_hostname": "server.example.org"
            }
        ],
        "domains": [
            {
                "domain": "example.org",
                "assigned_ip": "192.0.2.86",
                "assigned_helo": "server.example.org"
            }
        ]
    }

    res = client.post("/api/dns/validate", json=profile_payload)
    assert res.status_code == 200
    data = res.json()
    assert data["total_domains"] == 1
    assert data["total_records"] >= 5
    assert len(data["domains"]) == 1
    dom = data["domains"][0]
    assert dom["domain"] == "example.org"
    # Check that record types include A, MX, SPF, DKIM, DMARC
    rec_types = [r["type"] for r in dom["records"]]
    assert "A" in rec_types
    assert "MX" in rec_types
    assert "TXT" in rec_types
