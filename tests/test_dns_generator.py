import pytest
from app.models.profile import BuildProfile, IPEntry, DomainEntry, MailPolicySettings
from app.services.dns_generator import generate_all_dns, generate_dns_for_domain

def test_dns_single_ip_single_domain_variant1():
    profile = BuildProfile(
        id="test-1ip-1dom",
        ips=[IPEntry(ip="192.0.2.74", helo_hostname="server.example.org")],
        domains=[DomainEntry(domain="example.org", assigned_ip="192.0.2.74")]
    )
    result = generate_all_dns(profile)
    assert len(result["domains_dns"]) == 1
    d_block = result["domains_dns"][0]
    
    assert d_block["domain"] == "example.org"
    assert d_block["variant_number"] == 1
    assert d_block["has_real_dkim"] is False
    
    record_names = [r["name"] for r in d_block["records"]]
    assert "server" in record_names

    mx_rec = next(r for r in d_block["records"] if r["type"] == "MX")
    assert "10 example.org." in mx_rec["value"]

    spf_rec = next(r for r in d_block["records"] if r["type"] == "TXT" and "v=spf1" in r["value"])
    assert "ip4:192.0.2.74 a mx -all" in spf_rec["value"]

    dmarc_rec = next(r for r in d_block["records"] if r["type"] == "TXT" and "_dmarc" in r["name"])
    assert "p=reject;" in dmarc_rec["value"]

    dkim_rec = next(r for r in d_block["records"] if "s2025._domainkey" in r["name"])
    assert "p=PLACEHOLDER_UNTIL_KEYGEN" in dkim_rec["value"]

def test_dns_5_variant_rotation():
    profile = BuildProfile(
        id="test-5doms",
        ips=[IPEntry(ip="192.0.2.74", helo_hostname="server.example.org")],
        domains=[
            DomainEntry(domain="dom1.com", assigned_ip="192.0.2.74"),
            DomainEntry(domain="dom2.com", assigned_ip="192.0.2.74"),
            DomainEntry(domain="dom3.com", assigned_ip="192.0.2.74"),
            DomainEntry(domain="dom4.com", assigned_ip="192.0.2.74"),
            DomainEntry(domain="dom5.com", assigned_ip="192.0.2.74"),
        ]
    )
    result = generate_all_dns(profile)
    variants = [d["variant_number"] for d in result["domains_dns"]]
    assert variants == [1, 2, 3, 4, 5]

def test_dns_7_domains_rotation_wrap_around():
    profile = BuildProfile(
        id="test-7doms",
        ips=[
            IPEntry(ip="192.0.2.74", helo_hostname="server.example.org"),
            IPEntry(ip="192.0.2.83", helo_hostname="server1.example.org"),
        ],
        domains=[
            DomainEntry(domain=f"domain{i}.com", assigned_ip="192.0.2.74" if i <= 4 else "192.0.2.83")
            for i in range(1, 8)
        ]
    )
    result = generate_all_dns(profile)
    variants = [d["variant_number"] for d in result["domains_dns"]]
    assert variants == [1, 2, 3, 4, 5, 1, 2]

def test_real_dkim_key_injection():
    sample_b64_key = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAy..."
    domain = DomainEntry(
        domain="example.org",
        assigned_ip="192.0.2.74",
        dkim_public_key=sample_b64_key
    )
    block = generate_dns_for_domain(domain, 0, selector="s2025")
    assert block.has_real_dkim is True
    dkim_rec = next(r for r in block.records if "s2025._domainkey" in r.name)
    assert sample_b64_key in dkim_rec.value
