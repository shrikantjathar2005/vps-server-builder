import pytest
from app.models.profile import BuildProfile, IPEntry, DomainEntry, SSHConfig, ServerDefaults
from app.services.validator import validate_profile, is_valid_ipv4, is_valid_fqdn, is_valid_email

def test_ip_and_fqdn_helpers():
    assert is_valid_ipv4("192.168.1.1") is True
    assert is_valid_ipv4("192.0.2.74") is True
    assert is_valid_ipv4("999.999.999.999") is False
    assert is_valid_ipv4("not-an-ip") is False
    assert is_valid_ipv4("0.0.0.0") is False

    assert is_valid_fqdn("server.example.org") is True
    assert is_valid_fqdn("example.org") is True
    assert is_valid_fqdn("invalid_domain!") is False
    assert is_valid_fqdn("") is False

    assert is_valid_email("user1@example.org") is True
    assert is_valid_email("invalid-email") is False

def test_valid_profile():
    profile = BuildProfile(
        id="test-valid",
        profile_name="Valid Profile",
        ips=[
            IPEntry(ip="192.0.2.74", helo_hostname="server.example.org"),
            IPEntry(ip="192.0.2.83", helo_hostname="server1.example.org")
        ],
        domains=[
            DomainEntry(domain="example.org", assigned_ip="192.0.2.74"),
            DomainEntry(domain="example.org", assigned_ip="192.0.2.83")
        ]
    )
    result = validate_profile(profile)
    assert result.valid is True
    assert len(result.errors) == 0
    assert result.stats["total_ips"] == 2
    assert result.stats["total_domains"] == 2

def test_orphan_domain_error():
    profile = BuildProfile(
        id="test-orphan",
        profile_name="Orphan Domain Test",
        ips=[
            IPEntry(ip="192.0.2.74", helo_hostname="server.example.org")
        ],
        domains=[
            DomainEntry(domain="example.org", assigned_ip="10.0.0.99") # IP does not exist in IP table
        ]
    )
    result = validate_profile(profile)
    assert result.valid is False
    assert any("does not exist in the IP table" in err.message for err in result.errors)

def test_duplicate_ip_and_empty_helo():
    profile = BuildProfile(
        id="test-dup-ip",
        profile_name="Duplicate IP Test",
        ips=[
            IPEntry(ip="192.0.2.74", helo_hostname="server.example.org"),
            IPEntry(ip="192.0.2.74", helo_hostname="")
        ],
        domains=[
            DomainEntry(domain="example.org", assigned_ip="192.0.2.74")
        ]
    )
    result = validate_profile(profile)
    assert result.valid is False
    assert any("Duplicate IP" in err.message for err in result.errors)
    assert any("HELO / rDNS hostname is required" in err.message for err in result.errors)
