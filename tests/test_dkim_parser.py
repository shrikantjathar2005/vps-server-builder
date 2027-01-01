import pytest
from app.services.dkim_parser import parse_dkim_txt_content, parse_multiple_dkim_keys

def test_parse_multiline_opendkim_txt():
    raw_sample = '''s2025._domainkey	IN	TXT	( "v=DKIM1; h=sha256; k=rsa; "
	  "p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAy1z7642vFz+l1fXW0hG6a1J9kQY2D0L/7U"
	  "9T6h+v2s1o8E4Y2qX8d/H3aF1aBcE/9r+w3G==" )  ; ----- DKIM key s2025 for example.org'''
    
    parsed = parse_dkim_txt_content(raw_sample)
    expected_prefix = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAy1z7642vFz+l1fXW0hG6a1J9kQY2D0L/7U"
    assert parsed is not None
    assert parsed.startswith(expected_prefix)
    assert parsed.endswith("==")
    assert " " not in parsed
    assert "\n" not in parsed

def test_parse_single_line_dkim():
    raw_sample = 's2025._domainkey IN TXT "v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA0123456789ABCDEF=="'
    parsed = parse_dkim_txt_content(raw_sample)
    assert parsed == "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA0123456789ABCDEF=="

def test_parse_empty_or_invalid():
    assert parse_dkim_txt_content("") is None
    assert parse_dkim_txt_content(None) is None
    assert parse_dkim_txt_content("Just some random text without key") is None

def test_parse_multiple_keys():
    samples = {
        "dom1.com": 's2025._domainkey IN TXT "v=DKIM1; k=rsa; p=KEYONE1234567890ABCDEF1234567890ABCDEF1234567890ABCDEF=="',
        "dom2.com": 's2025._domainkey IN TXT "v=DKIM1; k=rsa; p=KEYTWO1234567890ABCDEF1234567890ABCDEF1234567890ABCDEF=="',
        "dom3.com": "no key here"
    }
    res = parse_multiple_dkim_keys(samples)
    assert res["dom1.com"] == "KEYONE1234567890ABCDEF1234567890ABCDEF1234567890ABCDEF=="
    assert res["dom2.com"] == "KEYTWO1234567890ABCDEF1234567890ABCDEF1234567890ABCDEF=="
    assert res["dom3.com"] is None
