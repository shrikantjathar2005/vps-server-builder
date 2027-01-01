import pytest
from app.services.excel_sheet_service import load_excel_workbook_data
from app.models.profile import BuildProfile, DomainEntry, MailboxEntry, IPEntry, SSHConfig, ServerDefaults, MailPolicySettings
from app.services.template_engine import render_all_configs, render_phase_script

def test_excel_server_data_has_exact_emails_and_passwords():
    """Verify that Server 1 from Excel has exact email IDs, user names, and passwords (DemoOnlyChangeMe)."""
    data = load_excel_workbook_data()
    smtp_servers = data["sheets"]["SMTP Servers"]["servers"]
    assert len(smtp_servers) > 0

    s1 = smtp_servers[0]
    assert s1["ip"] == "192.0.2.46"
    assert len(s1["records"]) > 0

    first_rec = s1["records"][0]
    assert first_rec["email_id"] == "aiden@example.org"
    assert first_rec["user_name"] == "Aiden"
    assert first_rec["email_password"] == "DemoOnlyChangeMe"

def test_build_profile_generation_with_loaded_server_data():
    """Simulate 'Load into SMTP Build' flow and verify rendered MariaDB SQL and script."""
    data = load_excel_workbook_data()
    s1 = data["sheets"]["SMTP Servers"]["servers"][0]

    # Group records into domains with exact mailboxes
    domains_map = {}
    for r in s1["records"]:
        r_dom = (r.get("effective_domain") or r.get("domain") or "").lower().strip()
        r_ip = r.get("effective_ip") or r.get("ip") or s1["ip"]
        r_email = (r.get("email_id") or "").strip()
        r_user = (r.get("user_name") or "").strip()
        r_pass = (r.get("email_password") or "DemoOnlyChangeMe").strip()

        if r_dom:
            if r_dom not in domains_map:
                domains_map[r_dom] = {
                    "domain": r_dom,
                    "assigned_ip": r_ip,
                    "mailbox_username": r_user or (r_email.split("@")[0] if "@" in r_email else "admin"),
                    "mailbox_password": r_pass,
                    "mailboxes": []
                }
            if r_email:
                domains_map[r_dom]["mailboxes"].append(
                    MailboxEntry(
                        email=r_email if "@" in r_email else f"{r_email}@{r_dom}",
                        password=r_pass,
                        quota_mb=0,
                        active=True
                    )
                )

    domains_list = [
        DomainEntry(
            domain=d["domain"],
            assigned_ip=d["assigned_ip"],
            mailbox_username=d["mailbox_username"],
            mailbox_password=d["mailbox_password"],
            mailboxes=d["mailboxes"]
        )
        for d in domains_map.values()
    ]

    ips_list = [IPEntry(ip=s1["ip"], helo_hostname=s1["hostname"] or "server.example.org")]

    profile = BuildProfile(
        id="prof-test-load-smtp",
        profile_name=s1["server_name"],
        ssh_config=SSHConfig(
            host=s1["ip"],
            port=22,
            username=s1["ssh_login"],
            password=s1["ssh_password"],
            auth_type="password"
        ),
        server_defaults=ServerDefaults(
            default_hostname=s1["hostname"],
            default_domain=domains_list[0].domain,
            db_user="mailadmin",
            db_password="DemoOnlyChangeMe",
            db_root_password="DemoOnlyChangeMe",
            webmail_admin_password="DemoOnlyChangeMe"
        ),
        policy=MailPolicySettings(
            dkim_selector="s2025",
            spf_policy="-all",
            dmarc_policy="reject"
        ),
        ips=ips_list,
        domains=domains_list
    )

    # Render configs and phase 4 script
    configs = render_all_configs(profile)
    phase_4_sh = render_phase_script(4, profile)

    mariadb_sql = configs.get("/root/mariadb_init.sql", "")

    # Assert exact email and password presence
    assert "aiden@example.org" in mariadb_sql
    assert "DemoOnlyChangeMe" in mariadb_sql
    assert "aiden@example.org" in phase_4_sh
    assert "DemoOnlyChangeMe" in phase_4_sh

    # Assert that default user1@ and SuperSecret1! are NOT present
    assert "user1@" not in mariadb_sql
    assert "SuperSecret1!" not in mariadb_sql
    assert "user1@" not in phase_4_sh
    assert "SuperSecret1!" not in phase_4_sh

def test_fallback_when_mailboxes_empty_uses_domain_metadata_not_invented_user():
    """Verify that when a domain has no mailbox entries, fallback uses mailbox_username/mailbox_password or admin and DemoOnlyChangeMe."""
    profile = BuildProfile(
        id="prof-test-fallback",
        profile_name="Fallback Test",
        ssh_config=SSHConfig(host="1.2.3.4", port=22, username="root", password="rootpassword", auth_type="password"),
        server_defaults=ServerDefaults(
            default_hostname="mail.custom.com",
            default_domain="custom.com",
            db_password="DemoOnlyChangeMe"
        ),
        ips=[IPEntry(ip="1.2.3.4", helo_hostname="mail.custom.com")],
        domains=[
            DomainEntry(
                domain="custom.com",
                assigned_ip="1.2.3.4",
                mailbox_username="customuser",
                mailbox_password="DemoOnlyChangeMe",
                mailboxes=[]
            )
        ]
    )

    configs = render_all_configs(profile)
    phase_4_sh = render_phase_script(4, profile)
    mariadb_sql = configs.get("/root/mariadb_init.sql", "")

    assert "customuser@custom.com" in mariadb_sql
    assert "DemoOnlyChangeMe" in mariadb_sql
    assert "customuser@custom.com" in phase_4_sh
    assert "DemoOnlyChangeMe" in phase_4_sh
    assert "user1@" not in mariadb_sql
    assert "SuperSecret1!" not in mariadb_sql


def test_users_per_domain_rebuilds_mailbox_list_and_respects_count(tmp_path):
    """Verify that changing Users per domain rebuilds the mailbox list to the exact entered count and does not retain old counts."""
    from pathlib import Path
    from app.services.domain_migration_service import enrich_profile_with_sheet_users
    from tests.test_domain_migration import _create_mock_three_workbooks

    app_js = Path("app/static/js/app.js").read_text(encoding="utf-8")

    # 1. Verify renderDynamicCapacityFields does not clamp mailboxCount upward with Math.max(..., currentDomObj.mailboxes.length)
    assert "const mailboxCount = usersPerDomain;" in app_js
    assert "mailboxCount = Math.max(mailboxCount, currentDomObj.mailboxes.length)" not in app_js
    assert "if (existingDomUsers[d] && existingDomUsers[d].length > mailboxCount)" not in app_js
    assert "currentDomObj._allKnownMailboxes" in app_js
    assert "currentDomObj.mailboxes = rebuiltMailboxes;" in app_js

    # 2. Verify enrich_profile_with_sheet_users respects explicit mailbox count when user sets Users per domain (e.g. 2 instead of 3)
    excel_path, domains_path, users_path = _create_mock_three_workbooks(tmp_path)
    profile = BuildProfile(
        profile_name="Server 25",
        ssh_config=SSHConfig(host="203.0.113.25", port=22, username="ubuntu", password="NewSshPass!25"),
        ips=[IPEntry(ip="203.0.113.25", helo_hostname="mail.move-me.com")],
        domains=[
            DomainEntry(
                domain="move-me.com",
                assigned_ip="203.0.113.25",
                assigned_helo="mail.move-me.com",
                mailboxes=[
                    MailboxEntry(email="alice@move-me.com", password="DemoOnlyChangeMe"),
                    MailboxEntry(email="bob@move-me.com", password="DemoOnlyChangeMe"),
                ],
            )
        ],
    )
    enrich_profile_with_sheet_users(
        profile,
        excel_path=excel_path,
        domains_path=domains_path,
        users_path=users_path,
    )
    assert [m.email for m in profile.domains[0].mailboxes] == [
        "alice@move-me.com",
        "bob@move-me.com",
    ]

