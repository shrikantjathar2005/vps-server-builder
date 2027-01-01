import pytest
from app.models.profile import BuildProfile, DomainEntry, MailboxEntry, IPEntry, SSHConfig, ServerDefaults, MailPolicySettings
from app.services.template_engine import render_phase_script, render_all_configs
from app.services.excel_sheet_service import load_excel_workbook_data

def test_rainloop_domain_ini_rendered_with_helo_hostname_and_ssl_settings():
    """Verify that Rainloop domain ini files use the assigned HELO hostname and correct SSL/TLS settings."""
    profile = BuildProfile(
        id="prof-rainloop-test",
        profile_name="RainLoop Test Profile",
        server_defaults=ServerDefaults(
            default_hostname="server.example.com",
            default_domain="example.org",
            enable_rainloop=True
        ),
        ips=[
            IPEntry(ip="192.0.2.1", helo_hostname="server.example.com"),
            IPEntry(ip="192.0.2.2", helo_hostname="server2.example.com")
        ],
        domains=[
            DomainEntry(domain="example.org", assigned_ip="192.0.2.1"),
            DomainEntry(domain="secondary.biz", assigned_ip="192.0.2.2")
        ]
    )

    phase_7_sh = render_phase_script(7, profile)

    # 1. Verify example.org ini configuration
    assert 'cat > "/var/www/html/webmail/data/_data_/_default_/domains/example.org.ini"' in phase_7_sh
    assert 'imap_host = "server.example.com"' in phase_7_sh
    assert 'smtp_host = "server.example.com"' in phase_7_sh

    # 2. Verify secondary.biz ini configuration gets server2.example.com
    assert 'cat > "/var/www/html/webmail/data/_data_/_default_/domains/secondary.biz.ini"' in phase_7_sh
    assert 'imap_host = "server2.example.com"' in phase_7_sh
    assert 'smtp_host = "server2.example.com"' in phase_7_sh

    # 3. Verify exact port and security values
    assert 'imap_port = 993' in phase_7_sh
    assert 'imap_secure = "SSL"' in phase_7_sh
    assert 'imap_short_login = Off' in phase_7_sh
    assert 'smtp_port = 587' in phase_7_sh
    assert 'smtp_secure = "TLS"' in phase_7_sh
    assert 'smtp_short_login = Off' in phase_7_sh
    assert 'smtp_auth = On' in phase_7_sh

    # 4. Verify default.ini configuration
    assert 'cat > "/var/www/html/webmail/data/_data_/_default_/domains/default.ini"' in phase_7_sh

    # 5. Ensure 127.0.0.1 is NEVER used as imap_host or smtp_host
    assert 'imap_host = "127.0.0.1"' not in phase_7_sh
    assert 'smtp_host = "127.0.0.1"' not in phase_7_sh

def test_load_into_smtp_build_renders_webmail_with_server_helo():
    """Verify that when server is loaded from Excel, phase 7 renders webmail configs using server HELO."""
    data = load_excel_workbook_data()
    s1 = data["sheets"]["SMTP Servers"]["servers"][0]

    helo = s1.get("hostname") or "server.example.org"
    primary_ip = s1["ip"]

    domains_list = []
    for r in s1["records"]:
        r_dom = (r.get("effective_domain") or r.get("domain") or "").lower().strip()
        r_ip = r.get("effective_ip") or r.get("ip") or primary_ip
        r_helo = r.get("effective_hostname") or r.get("hostname") or helo
        if r_dom and not any(d.domain == r_dom for d in domains_list):
            domains_list.append(DomainEntry(
                domain=r_dom,
                assigned_ip=r_ip,
                assigned_helo=r_helo
            ))

    profile = BuildProfile(
        id="prof-load-test-webmail",
        profile_name=s1["server_name"],
        server_defaults=ServerDefaults(
            default_hostname=helo,
            default_domain=domains_list[0].domain if domains_list else "example.com",
            enable_rainloop=True
        ),
        ips=[IPEntry(ip=primary_ip, helo_hostname=helo)],
        domains=domains_list
    )

    phase_7_sh = render_phase_script(7, profile)

    for d in domains_list:
        assert f'cat > "/var/www/html/webmail/data/_data_/_default_/domains/{d.domain}.ini"' in phase_7_sh

    assert f'imap_host = "{helo}"' in phase_7_sh
    assert f'smtp_host = "{helo}"' in phase_7_sh
    assert 'imap_port = 993' in phase_7_sh
    assert 'imap_secure = "SSL"' in phase_7_sh
    assert 'smtp_port = 587' in phase_7_sh
    assert 'smtp_secure = "TLS"' in phase_7_sh
    assert 'smtp_auth = On' in phase_7_sh
    assert 'imap_short_login = Off' in phase_7_sh
    assert 'smtp_short_login = Off' in phase_7_sh
    assert 'imap_host = "127.0.0.1"' not in phase_7_sh
    assert 'smtp_host = "127.0.0.1"' not in phase_7_sh

