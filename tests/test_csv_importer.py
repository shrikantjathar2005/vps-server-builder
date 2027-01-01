import pytest
from fastapi.testclient import TestClient
from app.main import app
from app.services.csv_importer import parse_csv_to_profile, normalize_header, detect_delimiter
from app.services.validator import validate_profile
from app.services.template_engine import render_all_configs

client = TestClient(app)

SAMPLE_USER_CSV = """textip,hostname,domain,email,password
192.0.2.86,server.example.org,example.org,user1@example.org,SuperSecret1!
192.0.2.86,server.example.org,example.org,sales@example.org,SalesPass!23
192.0.2.74,server2.other.com,other.com,info@other.com,OtherPass!45
"""

def test_user_suggested_csv_parsing():
    profile, stats = parse_csv_to_profile(SAMPLE_USER_CSV)
    
    assert stats["rows_parsed"] == 3
    assert stats["unique_ips"] == 2
    assert stats["unique_domains"] == 2
    assert stats["total_mailboxes"] == 3

    # Check IPs
    assert len(profile.ips) == 2
    assert profile.ips[0].ip == "192.0.2.86"
    assert profile.ips[0].helo_hostname == "server.example.org"
    assert profile.ips[1].ip == "192.0.2.74"
    assert profile.ips[1].helo_hostname == "server2.other.com"

    # Check Domains
    assert len(profile.domains) == 2
    dom1 = profile.domains[0]
    assert dom1.domain == "example.org"
    assert dom1.assigned_ip == "192.0.2.86"
    assert dom1.assigned_helo == "server.example.org"
    assert len(dom1.mailboxes) == 2
    assert dom1.mailboxes[0].email == "user1@example.org"
    assert dom1.mailboxes[0].password == "SuperSecret1!"
    assert dom1.mailboxes[1].email == "sales@example.org"
    assert dom1.mailboxes[1].password == "SalesPass!23"

    dom2 = profile.domains[1]
    assert dom2.domain == "other.com"
    assert dom2.assigned_ip == "192.0.2.74"
    assert dom2.assigned_helo == "server2.other.com"
    assert len(dom2.mailboxes) == 1
    assert dom2.mailboxes[0].email == "info@other.com"
    assert dom2.mailboxes[0].password == "OtherPass!45"

    # Check server defaults
    assert profile.server_defaults.default_hostname == "server.example.org"
    assert profile.server_defaults.default_domain == "example.org"
    assert profile.server_defaults.webmail_hostname == "server.example.org"
    assert profile.ssh_config.host == "192.0.2.86"

    # Validate profile passes all business rules
    validation = validate_profile(profile)
    assert validation.valid is True
    assert len(validation.errors) == 0

def test_single_ip_single_domain_csv():
    single_csv = """ip,hostname,domain,email,password
192.168.1.10,mail.example.org,example.org,admin@example.org,AdminSecret!
"""
    profile, stats = parse_csv_to_profile(single_csv)
    assert stats["unique_ips"] == 1
    assert stats["unique_domains"] == 1
    assert stats["total_mailboxes"] == 1
    assert profile.ips[0].ip == "192.168.1.10"
    assert profile.ips[0].helo_hostname == "mail.example.org"
    assert profile.domains[0].domain == "example.org"
    assert profile.domains[0].assigned_ip == "192.168.1.10"

    validation = validate_profile(profile)
    assert validation.valid is True

def test_alternative_headers_and_delimiters():
    # Semicolon delimited with alternative header names
    semi_csv = "server_ip;helo;domain_name;user;pass\n10.0.0.1;helo1.domain.com;domain.com;contact;Pass123\n"
    profile, stats = parse_csv_to_profile(semi_csv)
    assert stats["unique_ips"] == 1
    assert stats["unique_domains"] == 1
    assert profile.ips[0].ip == "10.0.0.1"
    assert profile.ips[0].helo_hostname == "helo1.domain.com"
    assert profile.domains[0].domain == "domain.com"
    assert profile.domains[0].mailboxes[0].email == "contact@domain.com"
    assert profile.domains[0].mailboxes[0].password == "Pass123"

def test_utf8_bom_handling():
    bom_csv = "\ufefftextip,hostname,domain,email,password\n51.178.138.86,server.test.com,test.com,user1@test.com,pass1\n"
    profile, stats = parse_csv_to_profile(bom_csv)
    assert stats["unique_ips"] == 1
    assert profile.domains[0].domain == "test.com"

def test_template_rendering_with_imported_csv():
    profile, _ = parse_csv_to_profile(SAMPLE_USER_CSV)
    configs = render_all_configs(profile)
    
    # Check mariadb_init.sql contains all mailboxes
    sql = configs["/root/mariadb_init.sql"]
    assert "user1@example.org" in sql
    assert "sales@example.org" in sql
    assert "info@other.com" in sql

    # Check postfix transports contain both IPs and domains
    transports = configs["/etc/postfix/sender_transport"]
    assert "example.org" in transports
    assert "other.com" in transports

def test_api_import_csv_endpoint():
    response = client.post("/api/import/csv", json={"csv_text": SAMPLE_USER_CSV})
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "success"
    assert data["stats"]["unique_ips"] == 2
    assert data["stats"]["unique_domains"] == 2
    assert data["stats"]["total_mailboxes"] == 3
    assert len(data["profile"]["ips"]) == 2
    assert len(data["profile"]["domains"]) == 2

def test_api_import_csv_empty_error():
    response = client.post("/api/import/csv", json={"csv_text": ""})
    assert response.status_code == 400

def test_username_without_at_symbol():
    csv_data = """ip,hostname,domain,email,password
192.0.2.86,server.example.org,example.org,sales,SalesPass!23
"""
    profile, stats = parse_csv_to_profile(csv_data)
    assert len(profile.domains[0].mailboxes) == 1
    assert profile.domains[0].mailboxes[0].email == "sales@example.org"
    assert profile.domains[0].mailboxes[0].password == "SalesPass!23"

def test_interwoven_multi_ip_multi_domain_csv():
    csv_data = """textip,hostname,domain,email,password
1.1.1.1,mail1.dom1.com,dom1.com,u1@dom1.com,p1
2.2.2.2,mail2.dom2.com,dom2.com,u2@dom2.com,p2
1.1.1.1,mail1.dom1.com,dom1.com,u3@dom1.com,p3
2.2.2.2,mail2.dom2.com,dom2.com,u4@dom2.com,p4
3.3.3.3,mail3.dom3.com,dom3.com,u5@dom3.com,p5
"""
    profile, stats = parse_csv_to_profile(csv_data)
    assert stats["unique_ips"] == 3
    assert stats["unique_domains"] == 3
    assert stats["total_mailboxes"] == 5

    # Check dom1 has 2 mailboxes
    dom1 = next(d for d in profile.domains if d.domain == "dom1.com")
    assert dom1.assigned_ip == "1.1.1.1"
    assert len(dom1.mailboxes) == 2
    assert [m.email for m in dom1.mailboxes] == ["u1@dom1.com", "u3@dom1.com"]

    # Check dom2 has 2 mailboxes
    dom2 = next(d for d in profile.domains if d.domain == "dom2.com")
    assert dom2.assigned_ip == "2.2.2.2"
    assert len(dom2.mailboxes) == 2
    assert [m.email for m in dom2.mailboxes] == ["u2@dom2.com", "u4@dom2.com"]

    # Check dom3 has 1 mailbox
    dom3 = next(d for d in profile.domains if d.domain == "dom3.com")
    assert dom3.assigned_ip == "3.3.3.3"
    assert len(dom3.mailboxes) == 1
    assert dom3.mailboxes[0].email == "u5@dom3.com"


def test_sample_csv_download_and_roundtrip_both_builds():
    from pathlib import Path
    from app.services.csv_importer import get_sample_csv

    # 1. SMTP sample CSV endpoint + roundtrip
    smtp_resp = client.get("/api/import/csv/sample?build_type=smtp")
    assert smtp_resp.status_code == 200
    assert 'filename="smtp_server_sample.csv"' in smtp_resp.headers.get("content-disposition", "")
    smtp_name, smtp_text = get_sample_csv("smtp")
    assert smtp_name == "smtp_server_sample.csv"
    assert smtp_resp.text == smtp_text
    assert smtp_text.splitlines()[0] == "ip,hostname,domain,email,password"

    smtp_prof, smtp_stats = parse_csv_to_profile(smtp_text)
    assert smtp_stats["unique_ips"] >= 2
    assert smtp_stats["unique_domains"] >= 3
    assert smtp_stats["total_mailboxes"] >= 4
    assert all(m.email and m.password for d in smtp_prof.domains for m in d.mailboxes)
    assert validate_profile(smtp_prof).valid is True

    # 2. Testing sample CSV endpoint + roundtrip
    test_resp = client.get("/api/import/csv/sample?build_type=testing")
    assert test_resp.status_code == 200
    assert 'filename="testing_server_sample.csv"' in test_resp.headers.get("content-disposition", "")
    test_name, test_text = get_sample_csv("testing")
    assert test_name == "testing_server_sample.csv"
    assert test_resp.text == test_text
    assert test_text.splitlines()[0] == "ip,hostname,domain"

    test_prof, test_stats = parse_csv_to_profile(test_text)
    assert test_stats["unique_ips"] >= 2
    assert test_stats["unique_domains"] >= 3
    assert validate_profile(test_prof).valid is True

    # 3. Verify two-option Import CSV menus on both SMTP & Testing Server Build in UI
    root = Path(__file__).resolve().parent.parent
    html = (root / "app" / "static" / "index.html").read_text(encoding="utf-8")
    js = (root / "app" / "static" / "js" / "app.js").read_text(encoding="utf-8")

    for elem_id in [
        "btnImportCsvStep1",
        "smtpImportCsvDropdown",
        "btnSmtpDownloadSampleCsv",
        "btnSmtpImportCsvFile",
        "btnTestingImportCsv",
        "testingImportCsvDropdown",
        "btnTestingDownloadSampleCsv",
        "btnTestingImportCsvFile",
    ]:
        assert f'id="{elem_id}"' in html

    assert "Download sample file" in html
    assert "Import CSV file" in html
    assert "function toggleImportCsvMenu(" in js
    assert "function downloadSampleCsvFile(" in js
    assert "function triggerImportCsvPicker(" in js


def test_csv_import_ssh_fields_and_testing_listener_guard():
    """CSV import extracts optional SSH columns and Testing listener init is guarded."""
    from pathlib import Path
    from fastapi.testclient import TestClient
    from app.main import app

    csv_with_ssh = "\n".join([
        "ip,hostname,domain,ssh_host,ssh_username,ssh_password,ssh_port",
        "198.51.100.10,mail1.alpha.test,alpha.test,203.0.113.5,ubuntu,SecretPass!23,2222",
        "198.51.100.11,mail2.beta.test,beta.test,,,,",
    ])

    prof, stats = parse_csv_to_profile(csv_with_ssh)
    assert stats["unique_ips"] == 2
    assert stats["unique_domains"] == 2
    assert prof.ssh_config.host == "203.0.113.5"
    assert prof.ssh_config.username == "ubuntu"
    assert prof.ssh_config.password == "SecretPass!23"
    assert prof.ssh_config.port == 2222

    client = TestClient(app)
    resp = client.post(
        "/api/import/csv",
        json={
            "csv_text": csv_with_ssh,
            "profile": {
                "ssh_config": {"host": "", "port": 22, "username": "root", "auth_type": "password", "password": ""}
            },
        },
    )
    assert resp.status_code == 200
    payload = resp.json()
    assert payload["profile"]["ssh_config"]["host"] == "203.0.113.5"
    assert payload["profile"]["ssh_config"]["username"] == "ubuntu"
    assert payload["profile"]["ssh_config"]["password"] == "SecretPass!23"
    assert payload["profile"]["ssh_config"]["port"] == 2222

    # Without SSH columns, existing base_profile SSH credentials stay intact
    csv_without_ssh = "ip,hostname,domain\n198.51.100.20,mail1.gamma.test,gamma.test\n"
    resp_no_ssh = client.post(
        "/api/import/csv",
        json={
            "csv_text": csv_without_ssh,
            "profile": {
                "ssh_config": {"host": "10.0.0.99", "port": 2200, "username": "admin", "auth_type": "password", "password": "ExistingPassword"}
            },
        },
    )
    assert resp_no_ssh.status_code == 200
    no_ssh_prof = resp_no_ssh.json()["profile"]
    assert no_ssh_prof["ssh_config"]["host"] == "10.0.0.99"
    assert no_ssh_prof["ssh_config"]["username"] == "admin"
    assert no_ssh_prof["ssh_config"]["password"] == "ExistingPassword"
    assert no_ssh_prof["ssh_config"]["port"] == 2200

    # Ensure Testing Server Build listener initializer guards against double-binding
    # and initSidebarNav declares sidebar/backdrop before calling switchView()
    js = (Path(__file__).resolve().parent.parent / "app" / "static" / "js" / "app.js").read_text(encoding="utf-8")
    assert "let testingListenersInitialized = false;" in js
    assert "if (testingListenersInitialized) return;" in js
    assert js.index('const sidebar = document.getElementById("appSidebar");') < js.index("switchView(initialView, false);")
