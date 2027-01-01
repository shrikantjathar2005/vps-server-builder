from typing import List, Dict, Any, Optional
from ..models.profile import BuildProfile, DomainEntry, MailPolicySettings

DEFAULT_DKIM_PLACEHOLDER = "PLACEHOLDER_UNTIL_KEYGEN"

class DNSRecord:
    def __init__(self, record_type: str, name: str, value: str, ttl: int = 3600, comment: str = ""):
        self.record_type = record_type
        self.name = name
        self.value = value
        self.ttl = ttl
        self.comment = comment

    def to_dict(self) -> Dict[str, Any]:
        return {
            "type": self.record_type,
            "name": self.name,
            "value": self.value,
            "ttl": self.ttl,
            "comment": self.comment,
        }

    def to_bind_line(self, domain: str) -> str:
        name_display = self.name if self.name != "@" else "@"
        if self.record_type == "TXT" and "(" in self.value:
            return f"{name_display:<20} IN  {self.record_type:<6} {self.value}"
        elif self.record_type == "TXT":
            return f"{name_display:<20} IN  {self.record_type:<6} \"{self.value}\""
        elif self.record_type == "MX":
            return f"{name_display:<20} IN  {self.record_type:<6} {self.value}"
        else:
            return f"{name_display:<20} IN  {self.record_type:<6} {self.value}"

    def to_flattened_string(self) -> str:
        val = self.value.replace("(", "").replace(")", "")
        val = " ".join(val.split())
        return val

class DomainDNSBlock:
    def __init__(
        self,
        domain: str,
        assigned_ip: str,
        assigned_helo: str,
        variant_number: int,
        records: List[DNSRecord],
        has_real_dkim: bool
    ):
        self.domain = domain
        self.assigned_ip = assigned_ip
        self.assigned_helo = assigned_helo
        self.variant_number = variant_number
        self.records = records
        self.has_real_dkim = has_real_dkim

    def to_bind_format(self) -> str:
        status_str = "[REAL DKIM KEY]" if self.has_real_dkim else "[PLACEHOLDER DKIM KEY - INCOMPLETE]"
        lines = [
            f"; =====================================================================",
            f"; === {self.domain} ===",
            f"; Assigned Outbound IP: {self.assigned_ip} | HELO: {self.assigned_helo}",
            f"; Status: {status_str}",
            f"; =====================================================================",
            f"$ORIGIN {self.domain}.",
            f"$TTL 3600",
            ""
        ]
        for r in self.records:
            lines.append(r.to_bind_line(self.domain))
        lines.append("")
        return "\n".join(lines)

    def to_flattened_panel_format(self) -> str:
        lines = [
            f"# DNS Records for: {self.domain} (Registrar Control Panel format)",
            f"# Type | Host / Name | Value / Destination | TTL"
        ]
        for r in self.records:
            name_str = r.name if r.name == "@" else f"{r.name}.{self.domain}"
            lines.append(f"{r.record_type:<6} | {name_str:<30} | {r.to_flattened_string()} | {r.ttl}")
        lines.append("")
        return "\n".join(lines)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "domain": self.domain,
            "assigned_ip": self.assigned_ip,
            "assigned_helo": self.assigned_helo,
            "variant_number": self.variant_number,
            "has_real_dkim": self.has_real_dkim,
            "bind_text": self.to_bind_format(),
            "flattened_text": self.to_flattened_panel_format(),
            "records": [r.to_dict() for r in self.records]
        }

def is_domain_helo_base(domain: str, helo_hostname: str) -> bool:
    if not helo_hostname:
        return False
    clean_dom = domain.strip().lower()
    clean_helo = helo_hostname.strip().lower()
    return clean_helo == f"server.{clean_dom}" or clean_helo.endswith(f".{clean_dom}")

def generate_dns_for_domain(
    domain_entry: DomainEntry,
    domain_index: int = 0,
    policy: Optional[MailPolicySettings] = None,
    all_ips: Optional[List[str]] = None,
    ip_to_helo: Optional[Dict[str, str]] = None,
    selector: Optional[str] = None
) -> DomainDNSBlock:
    if policy is None:
        policy = MailPolicySettings()
    if selector:
        policy.dkim_selector = selector

    domain = domain_entry.domain.strip()
    ip = domain_entry.assigned_ip.strip() if domain_entry.assigned_ip else "127.0.0.1"
    
    if ip_to_helo and ip in ip_to_helo:
        helo = ip_to_helo[ip]
    elif domain_entry.assigned_helo:
        helo = domain_entry.assigned_helo
    else:
        helo = f"server.{domain}"

    variant_num = (domain_index % 5) + 1

    # Determine MX Priority
    if domain_entry.mx_priority is not None:
        mx_prio = domain_entry.mx_priority
    elif policy.stagger_mx_priority:
        mx_prio = 10 + (domain_index * 5)
    else:
        mx_prio = policy.default_mx_priority

    # Determine MX Target
    if domain_entry.mx_target:
        mx_target = domain_entry.mx_target
    elif policy.mx_target_type == "helo":
        mx_target = f"{helo}."
    else:
        mx_target = f"{domain}."

    # Determine SPF record
    spf_policy = policy.spf_policy or "-all"
    if policy.include_all_server_ips_in_spf and all_ips and len(all_ips) > 1:
        ip_parts = " ".join(f"ip4:{i}" for i in all_ips)
        spf_value = f"v=spf1 {ip_parts} a mx {spf_policy}"
    else:
        spf_value = f"v=spf1 ip4:{ip} a mx {spf_policy}"

    # Determine DMARC record
    dmarc_pol = domain_entry.dmarc_policy or policy.dmarc_policy or "reject"
    rua_part = f" rua=mailto:dmarc@{domain};" if policy.dmarc_rua_enabled else ""
    ruf_part = f" ruf=mailto:postmaster@{domain};" if policy.dmarc_ruf_enabled else ""
    dmarc_value = f"v=DMARC1; p={dmarc_pol};{rua_part}{ruf_part} pct={policy.dmarc_pct}; aspf={policy.dmarc_aspf}; adkim={policy.dmarc_adkim}; fo=1"

    # Determine DKIM record
    has_real_key = bool(
        domain_entry.dkim_public_key and
        domain_entry.dkim_public_key.strip() and
        domain_entry.dkim_public_key.strip() not in (DEFAULT_DKIM_PLACEHOLDER, "REPLACE_AFTER_KEYGEN")
    )
    key_val = domain_entry.dkim_public_key.strip() if has_real_key else DEFAULT_DKIM_PLACEHOLDER
    
    sel = selector or policy.dkim_selector or "s2025"
    if len(key_val) > 180:
        chunk1 = key_val[:150]
        chunk2 = key_val[150:]
        dkim_txt_val = f'( "v=DKIM1; h=sha256; k=rsa; "\n\t  "p={chunk1}"\n\t  "{chunk2}" )  ; ----- DKIM key {sel} for {domain}'
    else:
        dkim_txt_val = f'( "v=DKIM1; h=sha256; k=rsa; p={key_val}" )  ; ----- DKIM key {sel} for {domain}'

    records: List[DNSRecord] = []

    # 1. Apex A record
    records.append(DNSRecord("A", "@", ip, 3600, "Apex domain outbound IP"))

    # 2. Server Hostname A record (if configured)
    is_helo_base = is_domain_helo_base(domain, helo)
    if policy.server_a_record_mode == "all" or (policy.server_a_record_mode == "helo_only" and is_helo_base):
        helo_prefix = helo.split(".")[0] if "." in helo else "server"
        records.append(DNSRecord("A", helo_prefix, ip, 3600, f"HELO server record ({helo})"))

    # 3. MX record
    records.append(DNSRecord("MX", "@", f"{mx_prio} {mx_target}", 3600, f"Mail Exchanger (Prio {mx_prio})"))

    # 4. SPF TXT record
    records.append(DNSRecord("TXT", "@", spf_value, 3600, "SPF Sender Policy"))

    # 5. DMARC TXT record
    records.append(DNSRecord("TXT", "_dmarc", dmarc_value, 3600, "DMARC Alignment Policy"))

    # 6. OpenDKIM TXT record
    records.append(DNSRecord("TXT", f"{sel}._domainkey", dkim_txt_val, 3600, f"OpenDKIM Key ({sel})"))

    return DomainDNSBlock(
        domain=domain,
        assigned_ip=ip,
        assigned_helo=helo,
        variant_number=variant_num,
        records=records,
        has_real_dkim=has_real_key
    )

def generate_ptr_request_list(profile: BuildProfile) -> str:
    lines = [
        "==================================================================",
        "          REVERSE DNS (rDNS / PTR) CONFIGURATION REQUEST          ",
        "==================================================================",
        "Set these PTR records at your hosting provider / VPS control panel",
        "(e.g. Hetzner, OVH, Linode, AWS, DigitalOcean, Vultr):",
        "",
        f"{'IP Address':<20} | {'Expected rDNS (PTR) Hostname':<35} | Status",
        "-" * 70
    ]
    for ip_entry in profile.ips:
        lines.append(f"{ip_entry.ip:<20} | {ip_entry.helo_hostname:<35} | Required for 10/10 Inboxing")
    lines.append("-" * 70)
    lines.append("Note: Inbound mail servers verify PTR matches HELO name.")
    lines.append("")
    return "\n".join(lines)

def generate_all_dns(profile: BuildProfile) -> Dict[str, Any]:
    policy = profile.policy
    all_ips = [ip.ip.strip() for ip in profile.ips]
    ip_to_helo = {ip.ip.strip(): ip.helo_hostname.strip() for ip in profile.ips}

    blocks: List[DomainDNSBlock] = []
    for idx, dom_entry in enumerate(profile.domains):
        block = generate_dns_for_domain(dom_entry, idx, policy, all_ips, ip_to_helo)
        blocks.append(block)

    full_bind_text = "\n".join(b.to_bind_format() for b in blocks)
    full_flattened_text = "\n".join(b.to_flattened_panel_format() for b in blocks)
    ptr_list_text = generate_ptr_request_list(profile)

    missing_real_keys = any(not b.has_real_dkim for b in blocks)

    return {
        "selector": policy.dkim_selector or "s2025",
        "missing_real_keys": missing_real_keys,
        "full_bind_text": full_bind_text,
        "full_flattened_text": full_flattened_text,
        "ptr_list_text": ptr_list_text,
        "domains_dns": [b.to_dict() for b in blocks]
    }
