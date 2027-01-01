import os
import re
from typing import Dict, Any, List, Optional
import dns.resolver
import dns.exception
import dns.reversename
from ..models.profile import BuildProfile, DomainEntry, IPEntry

def create_resolver(timeout: float = 3.0) -> dns.resolver.Resolver:
    resolver = dns.resolver.Resolver()
    resolver.timeout = timeout
    resolver.lifetime = timeout
    resolver.nameservers = ["1.1.1.1", "8.8.8.8", "9.9.9.9"]
    return resolver

def clean_txt_value(rdata) -> str:
    parts = []
    for string_bytes in rdata.strings:
        parts.append(string_bytes.decode("utf-8", errors="replace"))
    return "".join(parts).strip()

def normalize_key(key: Optional[str]) -> str:
    if not key:
        return ""
    return re.sub(r"\s+", "", key).strip()

def validate_domain_dns(
    domain_entry: DomainEntry,
    expected_ip: str,
    helo_hostname: str,
    selector: str = "s2025",
    expected_dkim_key: Optional[str] = None,
    resolver: Optional[dns.resolver.Resolver] = None
) -> Dict[str, Any]:
    if resolver is None:
        resolver = create_resolver()

    domain = domain_entry.domain.strip()
    helo = helo_hostname.strip() if helo_hostname else f"server.{domain}"
    sel = selector.strip() if selector else "s2025"
    expected_key_clean = normalize_key(expected_dkim_key or domain_entry.dkim_public_key)

    records: List[Dict[str, Any]] = []

    # 1. A Record (Domain)
    try:
        answers = resolver.resolve(domain, "A")
        found_ips = [str(r.address) for r in answers]
        if expected_ip and expected_ip in found_ips:
            records.append({
                "type": "A",
                "host": domain,
                "name": f"A ({domain})",
                "status": "valid",
                "expected": expected_ip,
                "actual": ", ".join(found_ips),
                "detail": f"Domain resolves to server IP {expected_ip}"
            })
        else:
            act_str = ", ".join(found_ips) if found_ips else "Not Found"
            det_str = f"Resolves to {act_str} (Expected {expected_ip})" if found_ips else "No A record found"
            records.append({
                "type": "A",
                "host": domain,
                "name": f"A ({domain})",
                "status": "mismatch" if found_ips else "missing",
                "expected": expected_ip,
                "actual": act_str,
                "detail": det_str
            })
    except Exception:
        records.append({
            "type": "A",
            "host": domain,
            "name": f"A ({domain})",
            "status": "missing",
            "expected": expected_ip,
            "actual": "NXDOMAIN / Pending",
            "detail": "A record is not yet published in DNS"
        })

    # 2. A Record (HELO Hostname)
    if helo and helo != domain:
        try:
            answers = resolver.resolve(helo, "A")
            found_ips = [str(r.address) for r in answers]
            if expected_ip and expected_ip in found_ips:
                records.append({
                    "type": "A",
                    "host": helo,
                    "name": f"A ({helo})",
                    "status": "valid",
                    "expected": expected_ip,
                    "actual": ", ".join(found_ips),
                    "detail": f"HELO hostname resolves to server IP {expected_ip}"
                })
            else:
                act_str = ", ".join(found_ips) if found_ips else "Not Found"
                det_str = f"Resolves to {act_str} (Expected {expected_ip})" if found_ips else "HELO A record not published"
                records.append({
                    "type": "A",
                    "host": helo,
                    "name": f"A ({helo})",
                    "status": "mismatch" if found_ips else "missing",
                    "expected": expected_ip,
                    "actual": act_str,
                    "detail": det_str
                })
        except Exception:
            records.append({
                "type": "A",
                "host": helo,
                "name": f"A ({helo})",
                "status": "missing",
                "expected": expected_ip,
                "actual": "NXDOMAIN / Pending",
                "detail": f"HELO hostname {helo} A record not found"
            })

    # 3. MX Record
    try:
        answers = resolver.resolve(domain, "MX")
        mx_entries = [f"{r.preference} {str(r.exchange).rstrip('.')}" for r in answers]
        mx_hosts = [str(r.exchange).rstrip('.') for r in answers]
        
        is_match = (helo in mx_hosts) or (domain in mx_hosts)
        records.append({
            "type": "MX",
            "host": domain,
            "name": f"MX ({domain})",
            "status": "valid" if is_match else ("mismatch" if mx_entries else "missing"),
            "expected": f"10 {helo}",
            "actual": ", ".join(mx_entries) if mx_entries else "Not Found",
            "detail": f"MX points to {', '.join(mx_hosts)}" if is_match else ("MX points to another server" if mx_entries else "No MX record found")
        })
    except Exception:
        records.append({
            "type": "MX",
            "host": domain,
            "name": f"MX ({domain})",
            "status": "missing",
            "expected": f"10 {helo}",
            "actual": "NXDOMAIN / Pending",
            "detail": "No MX record published for domain"
        })

    # 4. SPF Record (TXT)
    try:
        answers = resolver.resolve(domain, "TXT")
        spf_found = None
        for rdata in answers:
            txt = clean_txt_value(rdata)
            if txt.startswith("v=spf1"):
                spf_found = txt
                break
        
        if spf_found:
            has_ip = bool(expected_ip and (f"ip4:{expected_ip}" in spf_found or f"ip4:{expected_ip}/" in spf_found))
            records.append({
                "type": "TXT",
                "host": domain,
                "name": f"SPF ({domain})",
                "status": "valid" if has_ip else "mismatch",
                "expected": f"v=spf1 ip4:{expected_ip} -all" if expected_ip else "v=spf1 ... -all",
                "actual": spf_found,
                "detail": "SPF record includes outbound server IP" if has_ip else f"SPF found but missing ip4:{expected_ip}"
            })
        else:
            records.append({
                "type": "TXT",
                "host": domain,
                "name": f"SPF ({domain})",
                "status": "missing",
                "expected": f"v=spf1 ip4:{expected_ip} -all" if expected_ip else "v=spf1 ... -all",
                "actual": "Not Found",
                "detail": "No SPF (v=spf1) TXT record found"
            })
    except Exception:
        records.append({
            "type": "TXT",
            "host": domain,
            "name": f"SPF ({domain})",
            "status": "missing",
            "expected": f"v=spf1 ip4:{expected_ip} -all" if expected_ip else "v=spf1 ... -all",
            "actual": "NXDOMAIN / Pending",
            "detail": "No TXT records published for domain"
        })

    # 5. DKIM Record (TXT)
    dkim_host = f"{sel}._domainkey.{domain}"
    try:
        answers = resolver.resolve(dkim_host, "TXT")
        dkim_found = None
        for rdata in answers:
            txt = clean_txt_value(rdata)
            if "v=DKIM1" in txt or "p=" in txt:
                dkim_found = txt
                break
        
        if dkim_found:
            m = re.search(r"p=([A-Za-z0-9+/=]+)", dkim_found)
            published_p = m.group(1) if m else ""
            
            if expected_key_clean and published_p:
                key_matches = (normalize_key(published_p) == expected_key_clean)
                records.append({
                    "type": "TXT",
                    "host": dkim_host,
                    "name": f"DKIM ({sel}._domainkey)",
                    "status": "valid" if key_matches else "mismatch",
                    "expected": f"v=DKIM1; k=rsa; p={expected_key_clean[:24]}...",
                    "actual": f"v=DKIM1; k=rsa; p={published_p[:24]}...",
                    "detail": "2048-bit DKIM key matches server generated key" if key_matches else "DKIM key in DNS differs from server key"
                })
            else:
                records.append({
                    "type": "TXT",
                    "host": dkim_host,
                    "name": f"DKIM ({sel}._domainkey)",
                    "status": "valid",
                    "expected": "v=DKIM1; k=rsa; p=...",
                    "actual": dkim_found[:50] + "...",
                    "detail": "DKIM TXT record found and active"
                })
        else:
            records.append({
                "type": "TXT",
                "host": dkim_host,
                "name": f"DKIM ({sel}._domainkey)",
                "status": "missing",
                "expected": "v=DKIM1; k=rsa; p=...",
                "actual": "Not Found",
                "detail": f"No TXT record found at {dkim_host}"
            })
    except Exception:
        records.append({
            "type": "TXT",
            "host": dkim_host,
            "name": f"DKIM ({sel}._domainkey)",
            "status": "missing",
            "expected": "v=DKIM1; k=rsa; p=...",
            "actual": "NXDOMAIN / Pending",
            "detail": f"DKIM selector record {dkim_host} not yet propagated"
        })

    # 6. DMARC Record (TXT)
    dmarc_host = f"_dmarc.{domain}"
    try:
        answers = resolver.resolve(dmarc_host, "TXT")
        dmarc_found = None
        for rdata in answers:
            txt = clean_txt_value(rdata)
            if txt.startswith("v=DMARC1") or "v=DMARC1" in txt:
                dmarc_found = txt
                break
        
        if dmarc_found:
            records.append({
                "type": "TXT",
                "host": dmarc_host,
                "name": f"DMARC (_dmarc.{domain})",
                "status": "valid",
                "expected": "v=DMARC1; p=reject; pct=100",
                "actual": dmarc_found,
                "detail": f"DMARC policy active: {dmarc_found}"
            })
        else:
            records.append({
                "type": "TXT",
                "host": dmarc_host,
                "name": f"DMARC (_dmarc.{domain})",
                "status": "missing",
                "expected": "v=DMARC1; p=reject; pct=100",
                "actual": "Not Found",
                "detail": "No _dmarc TXT record found"
            })
    except Exception:
        records.append({
            "type": "TXT",
            "host": dmarc_host,
            "name": f"DMARC (_dmarc.{domain})",
            "status": "missing",
            "expected": "v=DMARC1; p=reject; pct=100",
            "actual": "NXDOMAIN / Pending",
            "detail": f"DMARC record {dmarc_host} not found in DNS"
        })

    # Summary calculations
    valid_count = sum(1 for r in records if r["status"] == "valid")
    total_count = len(records)
    
    if valid_count == total_count:
        overall = "ready"
        overall_badge = "All DNS Records Valid & Active [OK]"
    elif valid_count > 0:
        overall = "in_progress"
        overall_badge = f"{valid_count}/{total_count} Records Valid (Propagation In Progress)"
    else:
        overall = "missing"
        overall_badge = "0 Records Detected (DNS Setup Needed)"

    return {
        "domain": domain,
        "overall_status": overall,
        "overall_badge": overall_badge,
        "valid_count": valid_count,
        "total_count": total_count,
        "records": records
    }

def validate_all_dns(profile: BuildProfile) -> Dict[str, Any]:
    resolver = create_resolver()
    domains_result = []
    
    total_records = 0
    total_valid = 0

    for idx, dom in enumerate(profile.domains):
        matched_ip = None
        matched_helo = None
        if idx < len(profile.ips):
            matched_ip = profile.ips[idx].ip
            matched_helo = profile.ips[idx].helo_hostname
        elif profile.ips:
            matched_ip = profile.ips[0].ip
            matched_helo = profile.ips[0].helo_hostname
        elif profile.ssh_config.host:
            matched_ip = profile.ssh_config.host
            matched_helo = f"server.{dom.domain}"

        sel = getattr(dom, "dkim_selector", None) or getattr(profile.policy, "dkim_selector", "s2025") or getattr(profile.server_defaults, "dkim_selector", "s2025") or "s2025"

        res = validate_domain_dns(
            domain_entry=dom,
            expected_ip=matched_ip or "",
            helo_hostname=matched_helo or f"server.{dom.domain}",
            selector=sel,
            expected_dkim_key=dom.dkim_public_key,
            resolver=resolver
        )
        total_records += res["total_count"]
        total_valid += res["valid_count"]
        domains_result.append(res)

    all_ready = (total_valid == total_records and total_records > 0)

    return {
        "total_domains": len(domains_result),
        "total_records": total_records,
        "total_valid": total_valid,
        "all_ready": all_ready,
        "domains": domains_result
    }
