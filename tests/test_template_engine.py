import pytest
from app.models.profile import BuildProfile, IPEntry, DomainEntry, ServerDefaults
from app.services.template_engine import render_all_configs, render_phase_script, render_full_runbook

def test_render_multi_ip_sender_transport_and_master():
    profile = BuildProfile(
        id="test-templates",
        server_defaults=ServerDefaults(
            default_hostname="server.example.org",
            default_domain="example.org",
            dkim_selector="s2025"
        ),
        ips=[
            IPEntry(ip="192.0.2.74", helo_hostname="server.example.org"),
            IPEntry(ip="192.0.2.83", helo_hostname="server1.example.org")
        ],
        domains=[
            DomainEntry(domain="example.org", assigned_ip="192.0.2.74"),
            DomainEntry(domain="cloudnodes.info", assigned_ip="192.0.2.74"),
            DomainEntry(domain="example.org", assigned_ip="192.0.2.83")
        ]
    )
    configs = render_all_configs(profile)

    # 1. sender_transport
    st_content = configs["/etc/postfix/sender_transport"]
    assert "@example.org smtp-ip1:" in st_content
    assert "@cloudnodes.info smtp-ip1:" in st_content
    assert "@example.org smtp-ip2:" in st_content

    # 2. master.cf
    master_content = configs["/etc/postfix/master.cf"]
    assert "smtp-ip1 unix" in master_content
    assert "-o smtp_bind_address=192.0.2.74" in master_content
    assert "-o smtp_helo_name=server.example.org" in master_content
    assert "smtp-ip2 unix" in master_content
    assert "-o smtp_bind_address=192.0.2.83" in master_content
    assert "-o smtp_helo_name=server1.example.org" in master_content

    # 3. TrustedHosts
    th_content = configs["/etc/opendkim/TrustedHosts"]
    assert "127.0.0.1" in th_content
    assert "192.0.2.74" in th_content
    assert "192.0.2.83" in th_content
    assert "example.org" in th_content

    # 4. SNI map
    sni_content = configs["/etc/postfix/tls_server_sni.map"]
    assert "server.example.org /etc/letsencrypt/live/server.example.org/postfix.pem" in sni_content
    assert "server1.example.org /etc/letsencrypt/live/server1.example.org/postfix.pem" in sni_content

def test_render_all_phases_and_full_runbook():
    profile = BuildProfile(
        id="test-runbook",
        ips=[IPEntry(ip="192.0.2.74", helo_hostname="server.example.org")],
        domains=[DomainEntry(domain="example.org", assigned_ip="192.0.2.74")]
    )
    for p in range(10):
        script = render_phase_script(p, profile)
        assert len(script) > 50
        assert f"Phase {p}" in script or f"phase_{p}" in script or f"Phase {p}:" in script

    master = render_full_runbook(profile)
    assert "STARTING FULL MAIL SERVER INSTALLATION" in master
    assert "Phase 0" in master
    assert "Phase 9" in master

def test_phase_4_mariadb_password_with_dollar_sign_quoting():
    profile = BuildProfile(
        id="test-phase4-quote",
        server_defaults=ServerDefaults(
            db_user="mailadmin",
            db_name="mailserver",
            db_password="$p97eZYf",
            default_hostname="server.example.com",
            default_domain="example.com"
        ),
        ips=[IPEntry(ip="192.0.2.248", helo_hostname="server.example.com")],
        domains=[DomainEntry(domain="example.com", assigned_ip="192.0.2.248")]
    )
    script = render_phase_script(4, profile)
    assert '[ -n "$p97eZYf" ]' not in script
    assert "DB_PASS='$p97eZYf'" in script
    assert 'if [ -n "$DB_PASS" ]; then' in script
    assert 'mariadb -u "$DB_USER" --password="$DB_PASS"' in script

