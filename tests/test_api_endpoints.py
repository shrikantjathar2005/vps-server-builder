import pytest
import io
import zipfile
from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)

def test_health_and_root():
    response = client.get("/")
    assert response.status_code == 200
    assert "VPS Server Builder" in response.text

def test_api_profiles_crud():
    # 1. List profiles
    res = client.get("/api/profiles")
    assert res.status_code == 200
    profiles = res.json()["profiles"]
    assert len(profiles) > 0

    # 2. Get first profile
    first_id = profiles[0]["id"]
    res_get = client.get(f"/api/profiles/{first_id}")
    assert res_get.status_code == 200
    p_data = res_get.json()
    assert p_data["id"] == first_id

    # 3. Create / Upsert profile
    new_profile = {
        "id": "test-crud-profile",
        "profile_name": "API Test Profile",
        "ssh_config": {
            "host": "10.0.0.1",
            "port": 22,
            "username": "root",
            "auth_type": "password",
            "password": "secret"
        },
        "server_defaults": {
            "default_hostname": "mail.example.org",
            "default_domain": "example.org",
            "dkim_selector": "s2025",
            "db_name": "mailserver",
            "db_user": "mailadmin",
            "db_password": "Pass",
            "db_root_password": "Pass",
            "certbot_admin_email": "admin@example.org"
        },
        "ips": [
            {"ip": "1.2.3.4", "helo_hostname": "mail.example.org"}
        ],
        "domains": [
            {"domain": "example.org", "assigned_ip": "1.2.3.4"}
        ]
    }
    res_post = client.post("/api/profiles", json=new_profile)
    assert res_post.status_code == 200

    # 4. Verify fetch
    res_fetch = client.get("/api/profiles/test-crud-profile")
    assert res_fetch.status_code == 200
    assert res_fetch.json()["profile_name"] == "API Test Profile"

    # 5. Delete profile
    res_del = client.delete("/api/profiles/test-crud-profile")
    assert res_del.status_code == 200
    assert client.get("/api/profiles/test-crud-profile").status_code == 404

def test_api_generate_dns():
    payload = {
        "id": "test-gen-dns",
        "profile_name": "DNS Gen Test",
        "server_defaults": {
            "default_hostname": "server.example.org",
            "default_domain": "example.org",
            "dkim_selector": "s2025"
        },
        "ips": [
            {"ip": "192.0.2.74", "helo_hostname": "server.example.org"}
        ],
        "domains": [
            {"domain": "example.org", "assigned_ip": "192.0.2.74"}
        ]
    }
    res = client.post("/api/generate/dns", json=payload)
    assert res.status_code == 200
    data = res.json()
    assert data["valid"] is True
    assert "example.org" in data["dns"]["full_bind_text"]
    assert len(data["dns"]["domains_dns"]) == 1

def test_api_generate_configs():
    payload = {
        "id": "test-gen-configs",
        "profile_name": "Config Gen Test",
        "server_defaults": {
            "default_hostname": "server.example.org",
            "default_domain": "example.org",
            "dkim_selector": "s2025"
        },
        "ips": [
            {"ip": "192.0.2.74", "helo_hostname": "server.example.org"}
        ],
        "domains": [
            {"domain": "example.org", "assigned_ip": "192.0.2.74"}
        ]
    }
    res = client.post("/api/generate/configs", json=payload)
    assert res.status_code == 200
    data = res.json()
    assert data["count"] > 15
    assert "/etc/postfix/main.cf" in data["configs"]
    assert "/etc/postfix/master.cf" in data["configs"]
    assert "/etc/postfix/sender_transport" in data["configs"]

def test_api_export_zip():
    payload = {
        "id": "test-zip-export",
        "profile_name": "ZIP Test Profile",
        "server_defaults": {
            "default_hostname": "server.example.org",
            "default_domain": "example.org",
            "dkim_selector": "s2025"
        },
        "ips": [
            {"ip": "192.0.2.74", "helo_hostname": "server.example.org"}
        ],
        "domains": [
            {"domain": "example.org", "assigned_ip": "192.0.2.74"}
        ]
    }
    res = client.post("/api/export/zip", json=payload)
    assert res.status_code == 200
    assert res.headers["content-type"] == "application/zip"
    
    # Verify valid zip
    zf = zipfile.ZipFile(io.BytesIO(res.content))
    namelist = zf.namelist()
    assert "install.sh" in namelist
    assert "scripts/phase_0.sh" in namelist
    assert "scripts/phase_9.sh" in namelist
    assert "configs/etc/postfix/main.cf" in namelist
    assert "dns/dns-all.txt" in namelist

def test_dashboard_stats_endpoint():
    res = client.get("/api/dashboard/stats")
    assert res.status_code == 200
    data = res.json()
    assert "totals" in data
    assert "domain_split" in data
    assert "servers" in data

    totals = data["totals"]
    assert totals["server_count"] > 0
    assert totals["ip_count"] > 0
    assert totals["domain_count"] > 0
    assert totals["done_count"] + totals["remaining_count"] == totals["server_count"]

    split = data["domain_split"]
    assert split["google_workspace"] > 0
    assert split["smtp"] > 0
    assert split["testing"] > 0
    assert split["zoho"] > 0
    assert split["google_workspace"] + split["smtp"] + split["testing"] + split["zoho"] + split["unassigned"] == split["total"]

    # Verify server records
    servers = data["servers"]
    assert len(servers) == totals["server_count"]
    first_srv = servers[0]
    assert "server_type" in first_srv
    assert "server_ip" in first_srv
    assert "hostname" in first_srv
    assert "remark" in first_srv
    assert "purchase_date" in first_srv


def test_api_ssh_check_port25_open(monkeypatch):
    class FakeChannel:
        def recv_exit_status(self):
            return 0

    class FakeStream:
        def __init__(self, content):
            self._content = content
            self.channel = FakeChannel()

        def read(self):
            return self._content.encode("utf-8")

    class FakeClient:
        def exec_command(self, cmd):
            stdout = FakeStream("Connection to smtp.gmail.com 25 port [tcp/smtp] succeeded!")
            stderr = FakeStream("")
            return None, stdout, stderr

        def close(self):
            pass

    monkeypatch.setattr("app.services.ssh_runner.create_ssh_client", lambda cfg, timeout=10: FakeClient())

    payload = {
        "host": "192.168.1.100",
        "port": 22,
        "username": "root",
        "auth_type": "password",
        "password": "testpassword"
    }
    res = client.post("/api/ssh/check-port25", json=payload)
    assert res.status_code == 200
    data = res.json()
    assert data["success"] is True
    assert data["is_open"] is True
    assert data["port_status"] == "Port 25 is open"
    assert "succeeded" in data["output"]


def test_api_ssh_check_port25_closed(monkeypatch):
    class FakeChannel:
        def recv_exit_status(self):
            return 1

    class FakeStream:
        def __init__(self, content):
            self._content = content
            self.channel = FakeChannel()

        def read(self):
            return self._content.encode("utf-8")

    class FakeClient:
        def exec_command(self, cmd):
            stdout = FakeStream("")
            stderr = FakeStream("nc: connect to smtp.gmail.com port 25 (tcp) failed: Connection timed out")
            return None, stdout, stderr

        def close(self):
            pass

    monkeypatch.setattr("app.services.ssh_runner.create_ssh_client", lambda cfg, timeout=10: FakeClient())

    payload = {
        "host": "192.168.1.100",
        "port": 22,
        "username": "root",
        "auth_type": "password",
        "password": "testpassword"
    }
    res = client.post("/api/ssh/check-port25", json=payload)
    assert res.status_code == 200
    data = res.json()
    assert data["success"] is True
    assert data["is_open"] is False
    assert data["port_status"] == "Port 25 is not open"
    assert "timed out" in data["output"]


def test_api_ssh_check_port25_ssh_error(monkeypatch):
    def fake_fail(cfg, timeout=10):
        raise ConnectionRefusedError("Authentication failed")

    monkeypatch.setattr("app.services.ssh_runner.create_ssh_client", fake_fail)

    payload = {
        "host": "192.168.1.100",
        "port": 22,
        "username": "root",
        "auth_type": "password",
        "password": "wrong"
    }
    res = client.post("/api/ssh/check-port25", json=payload)
    assert res.status_code == 200
    data = res.json()
    assert data["success"] is False
    assert data["is_open"] is False
    assert data["port_status"] == "Port 25 is not open"
    assert "Authentication failed" in data["output"]


def test_dashboard_stats_endpoint():
    res = client.get("/api/dashboard/stats")
    assert res.status_code == 200
    data = res.json()
    assert "totals" in data
    assert "domain_split" in data
    assert "user_split" in data
    assert "servers" in data

    totals = data["totals"]
    assert totals["server_count"] >= 0
    assert totals["domain_count"] >= 0
    assert totals["user_count"] >= 0

    user_split = data["user_split"]
    assert "smtp" in user_split
    assert "google_workspace" in user_split
    assert "zoho" in user_split
    assert "microsoft_365" in user_split
    assert "unassigned" in user_split
    assert user_split["total"] == totals["user_count"]
    assert user_split["total"] == user_split["smtp"] + user_split["google_workspace"] + user_split["zoho"] + user_split["microsoft_365"] + user_split["unassigned"]




