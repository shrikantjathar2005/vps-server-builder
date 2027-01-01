import openpyxl
from pathlib import Path
from unittest.mock import MagicMock, patch
from fastapi.testclient import TestClient

from app.main import app
from app.models.profile import BuildProfile, SSHConfig, DomainConfig, IPConfig, MailboxConfig
from app.services.template_engine import render_domain_removal_script, render_phase_script
from app.services.domain_migration_service import (
    resolve_users_and_old_servers_for_domains,
    enrich_profile_with_sheet_users,
    update_all_sheets_after_domain_move,
)
from app.services.ssh_runner import (
    remove_domains_from_old_server_sync,
    execute_phase_stream,
)
from app.services.excel_sheet_service import load_excel_workbook_data
from app.services.domains_sheet_service import load_domains_workbook_data
from app.services.users_sheet_service import load_users_workbook_data

client = TestClient(app)


def _create_mock_three_workbooks(tmp_path: Path):
    """
    Create temporary copies of Server Sheet, Domains Sheet, and Users Sheet
    where:
    - Old Server 10 (IP 198.51.100.10, Done) has two domains:
      1) move-me.com (with users alice@move-me.com, bob@move-me.com)
      2) keep-me.com (with user stay@keep-me.com)
    - New Server 25 (IP 203.0.113.25, Remaining) is configured in Server Sheet with:
      1) move-me.com (re-using domain from Old Server 10)
    - Users Sheet has alice@move-me.com, bob@move-me.com, and sales@move-me.com on Server 10
    - Domains Sheet has move-me.com with Where used = Server 10
    """
    excel_file = tmp_path / "Server_Details_Test.xlsx"
    domains_file = tmp_path / "Domains_Details_Test.xlsx"
    users_file = tmp_path / "Users_Details_Test.xlsx"

    # 1. Server Sheet
    wb_srv = openpyxl.Workbook()
    ws_smtp = wb_srv.active
    ws_smtp.title = "SMTP Servers"
    ws_smtp.append([
        "Sr. No.", "Provider", "Sign in Email", "Password", "IP", "Login",
        "SSH Password", "Hostname", "Domains", "Email_id", "User Name",
        "Password (Email)", "Server Hostname", "Purchase date", "Remark"
    ])
    # Old Server 10 (rows 2, 3, 4)
    ws_smtp.append([
        "Server 10", "OVH", "admin@ovh.com", "ovhpass", "198.51.100.10", "ubuntu",
        "OldSshPass!10", "mail.move-me.com", "move-me.com", "alice@move-me.com", "alice",
        "AlicePass1!", "mail.move-me.com", "2026-01-10", "Done"
    ])
    ws_smtp.append([
        None, None, None, None, None, None,
        None, "mail.move-me.com", "move-me.com", "bob@move-me.com", "bob",
        "BobPass2!", None, None, None
    ])
    ws_smtp.append([
        None, None, None, None, None, None,
        None, "mail.keep-me.com", "keep-me.com", "stay@keep-me.com", "stay",
        "StayPass3!", None, None, None
    ])
    # New Remaining Server 25 (row 5) using move-me.com from Old Server 10
    ws_smtp.append([
        "Server 25", "Hetzner", "admin@hetzner.com", "hetzpass", "203.0.113.25", "ubuntu",
        "NewSshPass!25", "mail.move-me.com", "move-me.com", None, None,
        None, "mail.move-me.com", "2026-03-15", "Remaining"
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
    ws_dom.append(["Namecheap", "acc@nc.com", "ncuser", "ncpass", "move-me.com", "move-me.com", "Server 10", "123456", "$10", "2026-01-01"])
    ws_dom.append(["Namecheap", "acc@nc.com", "ncuser", "ncpass", "keep-me.com", "keep-me.com", "Server 10", "123456", "$10", "2026-01-01"])
    wb_dom.save(domains_file)
    wb_dom.close()

    # 3. Users Sheet
    wb_usr = openpyxl.Workbook()
    ws_usr = wb_usr.active
    ws_usr.title = "SMTP Users"
    ws_usr.append(["User", "Password", "Sr. No.", "Server Provider"])
    ws_usr.append(["alice@move-me.com", "AlicePass1!", "Server 10", "OVH"])
    ws_usr.append(["bob@move-me.com", "BobPass2!", "Server 10", "OVH"])
    ws_usr.append(["sales@move-me.com", "SalesPass9!", "Server 10", "OVH"])
    ws_usr.append(["stay@keep-me.com", "StayPass3!", "Server 10", "OVH"])
    wb_usr.save(users_file)
    wb_usr.close()

    return str(excel_file), str(domains_file), str(users_file)


def test_render_domain_removal_script_includes_postfix_dovecot_mariadb_opendkim_dns():
    script = render_domain_removal_script(
        removed_domains=[
            {
                "domain": "move-me.com",
                "users": ["alice@move-me.com", "bob@move-me.com", "sales@move-me.com"],
                "old_helo": "mail.move-me.com",
            }
        ],
        db_user="mailuser",
        db_name="mailserver",
        db_password="OldSshPass!10",
    )
    # Postfix cleanup
    assert "/etc/postfix/sender_transport" in script
    assert "/etc/postfix/tls_server_sni.map" in script
    assert "postmap /etc/postfix/sender_transport" in script
    assert "systemctl reload postfix" in script
    # MariaDB cleanup
    assert "DELETE FROM `aliases`" in script
    assert "DELETE FROM `users`" in script
    assert "DELETE FROM `domains` WHERE `name` = 'move-me.com'" in script
    # Dovecot & Webmail cleanup
    assert "doveadm kick" in script
    assert "rm -rf \"/var/vmail/move-me.com\"" in script
    assert "/var/www/html/webmail/data/_data_/_default_/domains/move-me.com.ini" in script
    # OpenDKIM & DNS cleanup
    assert "rm -rf \"/etc/opendkim/keys/move-me.com\"" in script
    assert "/etc/opendkim/KeyTable" in script
    assert "/etc/opendkim/SigningTable" in script
    assert "/etc/opendkim/TrustedHosts" in script
    assert "/etc/hosts" in script
    assert "/etc/bind" in script
    assert "certbot delete --cert-name" in script


def test_resolve_and_enrich_profile_with_moved_domain_and_users(tmp_path: Path):
    excel_path, domains_path, users_path = _create_mock_three_workbooks(tmp_path)

    plan = resolve_users_and_old_servers_for_domains(
        domains=["move-me.com"],
        new_server_ip="203.0.113.25",
        new_server_name="Server 25",
        excel_path=excel_path,
        domains_path=domains_path,
        users_path=users_path,
    )

    assert plan["has_migration"] is True
    assert plan["target_domains"] == ["move-me.com"]

    # Should resolve all 3 users from Users Sheet / Old Server (alice, bob, sales)
    resolved_users = plan["domain_users_map"]["move-me.com"]
    resolved_emails = [u["email"] for u in resolved_users]
    assert "alice@move-me.com" in resolved_emails
    assert "bob@move-me.com" in resolved_emails
    assert "sales@move-me.com" in resolved_emails

    # Should identify Old Server 10 (198.51.100.10) for SSH removal
    old_servers = plan["old_servers_to_clean"]
    assert len(old_servers) == 1
    assert old_servers[0]["server_name"] == "Server 10"
    assert old_servers[0]["ip"] == "198.51.100.10"
    assert old_servers[0]["domains_to_remove"][0]["domain"] == "move-me.com"
    assert set(old_servers[0]["domains_to_remove"][0]["users"]) == {
        "alice@move-me.com", "bob@move-me.com", "sales@move-me.com"
    }

    # Enriching a BuildProfile for New Server 25 should attach all 3 users to move-me.com
    profile = BuildProfile(
        profile_name="Server 25",
        ssh_config=SSHConfig(host="203.0.113.25", port=22, username="ubuntu", password="NewSshPass!25"),
        ips=[IPConfig(ip="203.0.113.25", helo_hostname="mail.move-me.com")],
        domains=[
            DomainConfig(
                domain="move-me.com",
                assigned_ip="203.0.113.25",
                assigned_helo="mail.move-me.com",
                mailboxes=[MailboxConfig(email="admin@move-me.com", password="NewSshPass!25")],
            )
        ],
    )
    enrich_profile_with_sheet_users(
        profile,
        excel_path=excel_path,
        domains_path=domains_path,
        users_path=users_path,
    )
    mb_emails = [m.email for m in profile.domains[0].mailboxes]
    assert mb_emails == ["alice@move-me.com", "bob@move-me.com", "sales@move-me.com"]

    # Phase 4 MariaDB script rendered for New Server 25 must include all moved users
    phase4_script = render_phase_script(4, profile)
    assert "alice@move-me.com" in phase4_script
    assert "bob@move-me.com" in phase4_script
    assert "sales@move-me.com" in phase4_script


def test_update_all_sheets_after_domain_move_updates_server_domains_and_users_sheets(tmp_path: Path):
    excel_path, domains_path, users_path = _create_mock_three_workbooks(tmp_path)

    profile = BuildProfile(
        profile_name="Server 25",
        ssh_config=SSHConfig(host="203.0.113.25", port=22, username="ubuntu", password="NewSshPass!25"),
        ips=[IPConfig(ip="203.0.113.25", helo_hostname="mail.move-me.com")],
        domains=[
            DomainConfig(
                domain="move-me.com",
                assigned_ip="203.0.113.25",
                assigned_helo="mail.move-me.com",
            )
        ],
    )

    res = update_all_sheets_after_domain_move(
        profile=profile,
        status="Done",
        excel_path=excel_path,
        domains_path=domains_path,
        users_path=users_path,
    )

    assert res["status"] == "success"
    assert res["moved_domains"] == ["move-me.com"]
    assert res["old_servers_cleaned"] == ["Server 10"]

    # Verify Server Sheet:
    # - Old Server 10 no longer has move-me.com or alice/bob, but still has keep-me.com & stay@keep-me.com
    # - New Server 25 is marked Done and has move-me.com with alice@move-me.com, bob@move-me.com, sales@move-me.com
    excel_data = load_excel_workbook_data(excel_path)
    srv_by_name = {s["server_name"]: s for s in excel_data["all_servers"]}

    srv10 = srv_by_name["Server 10"]
    assert "move-me.com" not in srv10["domains_list"]
    assert srv10["domains_list"] == ["keep-me.com"]
    srv10_emails = [r["email_id"] for r in srv10["records"] if r.get("email_id")]
    assert srv10_emails == ["stay@keep-me.com"]

    srv25 = srv_by_name["Server 25"]
    assert srv25["remark"] == "Done"
    assert srv25["domains_list"] == ["move-me.com"]
    srv25_emails = [r["email_id"] for r in srv25["records"] if r.get("email_id")]
    assert set(srv25_emails) == {"alice@move-me.com", "bob@move-me.com", "sales@move-me.com"}

    # Verify Domains Sheet:
    # - move-me.com Where used is updated to Server 25
    # - keep-me.com Where used remains Server 10
    dom_data = load_domains_workbook_data(domains_path)
    dom_by_name = {d["domain"]: d for d in dom_data["all_domains"]}
    assert dom_by_name["move-me.com"]["where_used_excel"] == "Server 25"
    assert dom_by_name["move-me.com"]["server_name"] == "Server 25"
    assert dom_by_name["keep-me.com"]["where_used_excel"] == "Server 10"

    # Verify Users Sheet:
    # - alice@move-me.com, bob@move-me.com, sales@move-me.com now point to Server 25 (Hetzner)
    # - stay@keep-me.com remains on Server 10 (OVH)
    usr_data = load_users_workbook_data(users_path)
    smtp_rows = usr_data["sheets"]["SMTP Users"]["rows"]
    usr_by_email = {r["user"]: r for r in smtp_rows}
    for moved_em in ("alice@move-me.com", "bob@move-me.com", "sales@move-me.com"):
        assert usr_by_email[moved_em]["server_name"] == "Server 25"
        assert usr_by_email[moved_em]["server_provider"] == "Hetzner"
    assert usr_by_email["stay@keep-me.com"]["server_name"] == "Server 10"
    assert usr_by_email["stay@keep-me.com"]["server_provider"] == "OVH"


def test_remove_domains_from_old_server_sync_executes_ssh_cleanup():
    mock_client = MagicMock()
    mock_sftp = MagicMock()
    mock_file = MagicMock()
    mock_sftp.file.return_value.__enter__.return_value = mock_file
    mock_client.open_sftp.return_value = mock_sftp

    mock_stdin = MagicMock()
    mock_stdout = MagicMock()
    mock_stdout.read.return_value = b"=== Old Server Domain & User Removal Completed Successfully ===\n"
    mock_stdout.channel.recv_exit_status.return_value = 0
    mock_stderr = MagicMock()
    mock_client.exec_command.return_value = (mock_stdin, mock_stdout, mock_stderr)

    old_srv_info = {
        "server_name": "Server 10",
        "ip": "198.51.100.10",
        "ssh_login": "ubuntu",
        "ssh_password": "OldSshPass!10",
        "domains_to_remove": [
            {
                "domain": "move-me.com",
                "users": ["alice@move-me.com", "bob@move-me.com"],
                "old_helo": "mail.move-me.com",
            }
        ],
    }

    with patch("app.services.ssh_runner.create_ssh_client", return_value=mock_client):
        result = remove_domains_from_old_server_sync(old_srv_info)

    assert result["success"] is True
    assert result["server_name"] == "Server 10"
    assert result["ip"] == "198.51.100.10"
    written_script = mock_file.write.call_args[0][0]
    assert "move-me.com" in written_script
    assert "DELETE FROM `domains` WHERE `name` = 'move-me.com'" in written_script


def test_api_endpoints_resolve_and_migrate_domains(tmp_path: Path):
    excel_path, domains_path, users_path = _create_mock_three_workbooks(tmp_path)

    # 1. Resolve endpoint
    resp = client.post(
        "/api/servers/resolve-moved-domains",
        json={
            "domains": ["move-me.com"],
            "ip": "203.0.113.25",
            "server_name": "Server 25",
            "excel_path": excel_path,
            "domains_path": domains_path,
            "users_path": users_path,
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["has_migration"] is True
    assert len(data["old_servers_to_clean"]) == 1
    assert len(data["domain_users_map"]["move-me.com"]) == 3

    # 2. Update server status endpoint with Done triggers old server SSH cleanup + 3-sheet migration
    with patch("app.main.remove_domains_from_old_server_sync") as mock_ssh_clean:
        mock_ssh_clean.return_value = {"success": True, "server_name": "Server 10", "ip": "198.51.100.10"}
        resp_done = client.post(
            "/api/excel-sheet/update-server-status",
            json={
                "sheet_name": "SMTP Servers",
                "row": 5,
                "status": "Done",
                "ip": "203.0.113.25",
                "server_name": "Server 25",
                "file_path": excel_path,
                "domains_path": domains_path,
                "users_path": users_path,
            },
        )
        assert resp_done.status_code == 200
        res_json = resp_done.json()
        assert "migration" in res_json
        assert res_json["migration"]["moved_domains"] == ["move-me.com"]
        assert res_json["migration"]["old_servers_cleaned"] == ["Server 10"]
        assert mock_ssh_clean.called
