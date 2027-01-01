import pytest
from app.models.profile import BuildProfile, IPEntry, DomainEntry, ServerDefaults, MailPolicySettings
from app.services.template_engine import render_all_configs, render_full_runbook
from app.services.dns_generator import generate_all_dns
from app.services.validator import validate_profile
from app.services.build_exporter import export_build_folder

def test_acceptance_multi_ip_multi_domain_spec():
    # Build Profile matching user's exact acceptance test specifications
    profile = BuildProfile(
        id="acceptance-test-build",
        profile_name="Acceptance Test Spec (2 IPs, 3 Domains)",
        server_defaults=ServerDefaults(
            default_hostname="server.example-a.com",
            default_domain="example-a.com",
            db_name="mailserver",
            db_user="mailadmin",
            db_password="CustomDbPass123!",
            certbot_admin_email="admin@example-a.com"
        ),
        policy=MailPolicySettings(
            dkim_selector="s2025",
            spf_policy="-all",
            dmarc_policy="reject",
            server_a_record_mode="helo_only"
        ),
        ips=[
            IPEntry(ip="192.0.2.74", helo_hostname="server.example-a.com"),
            IPEntry(ip="192.0.2.83", helo_hostname="server1.example-b.com")
        ],
        domains=[
            DomainEntry(domain="example-a.com", assigned_ip="192.0.2.74"),
            DomainEntry(domain="example-a.net", assigned_ip="192.0.2.74"),
            DomainEntry(domain="example-b.com", assigned_ip="192.0.2.83")
        ]
    )

    # 1. Validation check
    val = validate_profile(profile)
    assert val.valid is True
    assert val.stats["total_ips"] == 2
    assert val.stats["total_domains"] == 3
    assert val.stats["total_transports"] == 2

    # 2. Render all configs
    configs = render_all_configs(profile)

    # Prove requirement 1: 2 smtp-ip transports in master.cf
    master_cf = configs["/etc/postfix/master.cf"]
    assert "smtp-ip1 unix - - - - - smtp" in master_cf
    assert "-o smtp_bind_address=192.0.2.74" in master_cf
    assert "-o smtp_helo_name=server.example-a.com" in master_cf
    assert "smtp-ip2 unix - - - - - smtp" in master_cf
    assert "-o smtp_bind_address=192.0.2.83" in master_cf
    assert "-o smtp_helo_name=server1.example-b.com" in master_cf
    assert "smtp-ip3" not in master_cf # Exactly 2 transports

    # Prove requirement 2: 3 SigningTable lines
    signing_table = configs["/etc/opendkim/SigningTable"].strip().splitlines()
    assert len(signing_table) == 3
    assert "*@example-a.com s2025._domainkey.example-a.com" in signing_table
    assert "*@example-a.net s2025._domainkey.example-a.net" in signing_table
    assert "*@example-b.com s2025._domainkey.example-b.com" in signing_table

    # Prove requirement 5: postmap-ready sender_transport
    st = configs["/etc/postfix/sender_transport"]
    assert "@example-a.com smtp-ip1:" in st
    assert "@example-a.net smtp-ip1:" in st
    assert "@example-b.com smtp-ip2:" in st

    # Prove requirement 3 & 4: 3 DNS blocks with correct A IPs and server A only on HELO base domains
    dns_res = generate_all_dns(profile)
    domains_dns = dns_res["domains_dns"]
    assert len(domains_dns) == 3

    # Domain 1: example-a.com on 192.0.2.74 (HELO base domain for server.example-a.com)
    d1 = next(d for d in domains_dns if d["domain"] == "example-a.com")
    assert d1["assigned_ip"] == "192.0.2.74"
    d1_a_rec = next(r for r in d1["records"] if r["type"] == "A" and r["name"] == "@")
    assert d1_a_rec["value"] == "192.0.2.74"
    d1_server_rec = next((r for r in d1["records"] if r["type"] == "A" and r["name"] == "server"), None)
    assert d1_server_rec is not None # Must have server A record
    assert d1_server_rec["value"] == "192.0.2.74"

    # Domain 2: example-a.net on 192.0.2.74 (NOT a HELO base domain)
    d2 = next(d for d in domains_dns if d["domain"] == "example-a.net")
    assert d2["assigned_ip"] == "192.0.2.74"
    d2_a_rec = next(r for r in d2["records"] if r["type"] == "A" and r["name"] == "@")
    assert d2_a_rec["value"] == "192.0.2.74"
    d2_server_rec = next((r for r in d2["records"] if r["type"] == "A" and r["name"] == "server"), None)
    assert d2_server_rec is None # Must NOT have server A record

    # Domain 3: example-b.com on 192.0.2.83 (HELO base domain for server1.example-b.com)
    d3 = next(d for d in domains_dns if d["domain"] == "example-b.com")
    assert d3["assigned_ip"] == "192.0.2.83"
    d3_a_rec = next(r for r in d3["records"] if r["type"] == "A" and r["name"] == "@")
    assert d3_a_rec["value"] == "192.0.2.83"
    d3_server1_rec = next((r for r in d3["records"] if r["type"] == "A" and r["name"] == "server1"), None)
    assert d3_server1_rec is not None # Must have server1 A record
    assert d3_server1_rec["value"] == "192.0.2.83"

    # Prove requirement 6: 99-all.sh has zero leftovers from cloudsnetwork notes
    runbook = render_full_runbook(profile)
    assert "server.example-a.com" in runbook
    assert "example-a.com" in runbook
    assert "example-b.com" in runbook
    assert "192.0.2.74" in runbook
    assert "192.0.2.83" in runbook
    assert "example.org" not in runbook
    assert "cloudnodes.info" not in runbook

    # Prove PTR table
    ptr_text = dns_res["ptr_list_text"]
    assert "192.0.2.74" in ptr_text
    assert "server.example-a.com" in ptr_text
    assert "192.0.2.83" in ptr_text
    assert "server1.example-b.com" in ptr_text

    # Test export build folder
    build_dir = export_build_folder(profile)
    assert (build_dir / "inventory.json").exists()
    assert (build_dir / "domains.txt").exists()
    assert (build_dir / "README-CHECKLIST.md").exists()
    assert (build_dir / "dns" / "ALL-ZONES.txt").exists()
    assert (build_dir / "scripts" / "99-all.sh").exists()
