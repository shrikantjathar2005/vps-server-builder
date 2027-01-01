import pytest
from unittest.mock import MagicMock, patch
from fastapi.testclient import TestClient
from app.main import app
from app.models.profile import BuildProfile, SSHConfig, IPEntry, DomainEntry, ServerDefaults
from app.services.ssh_runner import send_test_email_over_ssh

client = TestClient(app)

SAMPLE_TIMEOUT_LOG = """
=== ROUTING_DIAGNOSTICS_START ===
DOMAIN:example.org
TRANSPORT:smtp-ip1
BIND_IP:192.0.2.248
HELO_NAME:server.example.org
PORT25_STATUS:PORT25_BLOCKED:Connection timed out
QUEUE_COUNT:1
=== ROUTING_DIAGNOSTICS_END ===

=== CURRENT POSTFIX QUEUE (mailq) ===
-Queue ID-  --Size-- ----Arrival Time---- -Sender/Recipient-------
6F69B118035B      402 Sun Oct 13 07:48:59  root@example.org
(connect to aspmx.l.google.com[64.233.180.26]:25: Connection timed out)
                                         makarand@example.org

-- 1 Kbytes in 1 Request.

=== RECENT /var/log/mail.log ENTRIES ===
2026-10-13T07:48:59.485143+00:00 server opendkim[108342]: 6F69B118035B: DKIM-Signature field added (s=s2025, d=example.org)
2026-10-13T07:48:59.534769+00:00 server postfix/qmgr[108809]: 6F69B118035B: from=<root@example.org>, size=402, nrcpt=1 (queue active)
2026-10-13T07:49:29.585492+00:00 server postfix/smtp-ip1/smtp[108953]: connect to aspmx.l.google.com[64.233.180.26]:25: Connection timed out
"""

SAMPLE_SUCCESS_LOG = """
=== ROUTING_DIAGNOSTICS_START ===
DOMAIN:example.org
TRANSPORT:smtp-ip1
BIND_IP:192.0.2.248
HELO_NAME:server.example.org
PORT25_STATUS:PORT25_OK:aspmx.l.google.com
QUEUE_COUNT:0
=== ROUTING_DIAGNOSTICS_END ===

=== CURRENT POSTFIX QUEUE (mailq) ===
Mail queue is empty

=== RECENT /var/log/mail.log ENTRIES ===
2026-10-13T07:55:01.000000+00:00 server postfix/smtp-ip1/smtp[109000]: 7A11B223344: to=<makarand@example.org>, relay=aspmx.l.google.com[64.233.180.26]:25, delay=2.1, delays=0.1/0.01/1.5/0.49, dsn=2.0.0, status=sent (250 2.0.0 OK 123456789 - gsmtp)
"""

def create_mock_profile():
    return BuildProfile(
        id="test-dkim-server",
        profile_name="example.org",
        ssh_config=SSHConfig(host="192.0.2.248", username="root", password="pwd"),
        server_defaults=ServerDefaults(
            default_hostname="server.example.org",
            default_domain="example.org"
        ),
        ips=[IPEntry(ip="192.0.2.248", helo_hostname="server.example.org")],
        domains=[DomainEntry(domain="example.org", assigned_ip="192.0.2.248", assigned_helo="server.example.org")]
    )

def test_send_test_email_port25_timeout_marked_as_failed():
    profile = create_mock_profile()

    mock_client = MagicMock()
    mock_sftp = MagicMock()
    mock_client.open_sftp.return_value = mock_sftp
    mock_channel = MagicMock()
    mock_channel.read.return_value = SAMPLE_TIMEOUT_LOG.encode("utf-8")
    mock_client.exec_command.return_value = (MagicMock(), mock_channel, MagicMock())

    with patch("app.services.ssh_runner.create_ssh_client", return_value=mock_client):
        res = send_test_email_over_ssh(profile, "makarand@example.org")
        
        # Must NOT be marked Success when port 25 times out!
        assert res["success"] is False
        assert res["port_25_blocked"] is True
        assert res["bind_ip"] == "192.0.2.248"
        assert res["helo_hostname"] == "server.example.org"
        assert res["queue_count"] == 1
        assert "OUTBOUND PORT 25 BLOCKED" in res["output"]
        assert "192.0.2.248" in res["output"]
        assert "server.example.org" in res["output"]
        assert "connect to aspmx.l.google.com[64.233.180.26]:25: Connection timed out" in res["output"]

def test_send_test_email_retry_still_blocked():
    profile = create_mock_profile()

    mock_client = MagicMock()
    mock_sftp = MagicMock()
    mock_client.open_sftp.return_value = mock_sftp
    mock_channel = MagicMock()
    mock_channel.read.return_value = SAMPLE_TIMEOUT_LOG.encode("utf-8")
    mock_client.exec_command.return_value = (MagicMock(), mock_channel, MagicMock())

    with patch("app.services.ssh_runner.create_ssh_client", return_value=mock_client):
        res = send_test_email_over_ssh(profile, "makarand@example.org", is_retry=True)
        
        assert res["success"] is False
        assert res["port_25_blocked"] is True
        assert "RETRY FAILED" in res["output"]
        assert "STILL BLOCKED" in res["output"]

def test_send_test_email_success_when_port25_reaches_gmail():
    profile = create_mock_profile()

    mock_client = MagicMock()
    mock_sftp = MagicMock()
    mock_client.open_sftp.return_value = mock_sftp
    mock_channel = MagicMock()
    mock_channel.read.return_value = SAMPLE_SUCCESS_LOG.encode("utf-8")
    mock_client.exec_command.return_value = (MagicMock(), mock_channel, MagicMock())

    with patch("app.services.ssh_runner.create_ssh_client", return_value=mock_client):
        res = send_test_email_over_ssh(profile, "makarand@example.org")
        
        assert res["success"] is True
        assert res["port_25_blocked"] is False
        assert "SUCCESS" in res["output"]
        assert res["bind_ip"] == "192.0.2.248"
        assert res["helo_hostname"] == "server.example.org"

def test_send_test_mail_endpoint_api():
    profile = create_mock_profile()

    mock_client = MagicMock()
    mock_sftp = MagicMock()
    mock_client.open_sftp.return_value = mock_sftp
    mock_channel = MagicMock()
    mock_channel.read.return_value = SAMPLE_TIMEOUT_LOG.encode("utf-8")
    mock_client.exec_command.return_value = (MagicMock(), mock_channel, MagicMock())

    with patch("app.services.ssh_runner.create_ssh_client", return_value=mock_client):
        response = client.post("/api/ssh/send-test-mail", json={
            "profile": profile.model_dump(),
            "recipient": "makarand@example.org",
            "is_retry": False
        })
        assert response.status_code == 200
        data = response.json()
        assert data["success"] is False
        assert data["port_25_blocked"] is True
        assert data["bind_ip"] == "192.0.2.248"
        assert data["helo_hostname"] == "server.example.org"
