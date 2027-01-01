import csv
import io
import re
from typing import Dict, Any, List, Optional, Tuple
from ..models.profile import BuildProfile, IPEntry, DomainEntry, MailboxEntry, ServerDefaults, MailPolicySettings, SSHConfig

def normalize_header(header: str) -> str:
    """Normalizes header string to a canonical field key."""
    h = header.strip().lower().replace(" ", "_").replace("-", "_")
    if h in ("textip", "ip", "ip_address", "server_ip", "outbound_ip", "ipv4"):
        return "ip"
    elif h in ("hostname", "helo", "helo_hostname", "rdns", "server_hostname", "fqdn"):
        return "hostname"
    elif h in ("domain", "domain_name", "mail_domain"):
        return "domain"
    elif h in ("email", "mail", "mailbox", "mailbox_user", "username", "user", "account"):
        return "email"
    elif h in ("password", "pass", "mailbox_password", "user_password", "secret"):
        return "password"
    elif h in ("ssh_host", "ssh_ip", "vps_ip", "server_ssh_ip", "ssh_address", "connection_ip"):
        return "ssh_host"
    elif h in ("ssh_username", "ssh_user", "ssh_login", "login"):
        return "ssh_username"
    elif h in ("ssh_password", "ssh_pass", "root_password"):
        return "ssh_password"
    elif h in ("ssh_port", "port"):
        return "ssh_port"
    return h

def detect_delimiter(sample_text: str) -> str:
    """Detects delimiter from common options (comma, semicolon, tab)."""
    first_line = sample_text.strip().split("\n")[0] if sample_text.strip() else ""
    if "\t" in first_line:
        return "\t"
    elif ";" in first_line and first_line.count(";") >= first_line.count(","):
        return ";"
    return ","

def parse_csv_to_profile(csv_text: str, base_profile: Optional[BuildProfile] = None, users_per_domain: int = 1) -> Tuple[BuildProfile, Dict[str, Any]]:
    """
    Parses CSV text into a BuildProfile object.
    
    Supported column names:
      - ip / textip / server_ip
      - hostname / helo / helo_hostname
      - domain / domain_name
      - email / user / username
      - password / pass
    
    Returns (BuildProfile, stats_dict).
    """
    cleaned_text = csv_text.strip()
    if not cleaned_text:
        raise ValueError("CSV content is empty.")

    # Remove UTF-8 BOM if present
    if cleaned_text.startswith("\ufeff"):
        cleaned_text = cleaned_text[1:]

    delimiter = detect_delimiter(cleaned_text)
    reader = csv.reader(io.StringIO(cleaned_text), delimiter=delimiter)
    
    rows = [r for r in reader if r and any(cell.strip() for cell in r) and not r[0].strip().startswith("#")]
    if not rows:
        raise ValueError("No data rows found in CSV.")

    header_row = [c.strip() for c in rows[0]]
    normalized_headers = [normalize_header(h) for h in header_row]

    has_known_headers = any(h in ("ip", "hostname", "domain", "email", "password", "ssh_host", "ssh_username", "ssh_password", "ssh_port") for h in normalized_headers)
    
    data_rows = []
    if has_known_headers:
        header_map = {normalized_headers[i]: i for i in range(len(normalized_headers))}
        for r in rows[1:]:
            if not r or not any(cell.strip() for cell in r):
                continue
            row_dict = {}
            for field in ("ip", "hostname", "domain", "email", "password", "ssh_host", "ssh_username", "ssh_password", "ssh_port"):
                if field in header_map and header_map[field] < len(r):
                    row_dict[field] = r[header_map[field]].strip()
                else:
                    row_dict[field] = ""
            data_rows.append(row_dict)
    else:
        # Positional fallback: ip, hostname, domain, email, password
        for r in rows:
            if not r or not any(cell.strip() for cell in r):
                continue
            row_dict = {
                "ip": r[0].strip() if len(r) > 0 else "",
                "hostname": r[1].strip() if len(r) > 1 else "",
                "domain": r[2].strip() if len(r) > 2 else "",
                "email": r[3].strip() if len(r) > 3 else "",
                "password": r[4].strip() if len(r) > 4 else ""
            }
            data_rows.append(row_dict)

    if not data_rows:
        raise ValueError("No valid rows could be extracted from CSV.")

    # Grouping data structures
    ips_order: List[str] = []
    ip_helos: Dict[str, str] = {}
    
    domains_order: List[str] = []
    domain_to_ip: Dict[str, str] = {}
    domain_to_helo: Dict[str, str] = {}
    domain_mailboxes: Dict[str, List[MailboxEntry]] = {}
    
    total_parsed_rows = len(data_rows)
    total_mailbox_count = 0
    parsed_ssh_host = ""
    parsed_ssh_username = ""
    parsed_ssh_password = ""
    parsed_ssh_port = ""

    for row in data_rows:
        ip = row.get("ip", "").strip()
        helo = row.get("hostname", "").strip()
        dom = row.get("domain", "").strip().lower()
        email_raw = row.get("email", "").strip()
        password = row.get("password", "").strip() or "SuperSecret1!"

        if not parsed_ssh_host and row.get("ssh_host", "").strip():
            parsed_ssh_host = row.get("ssh_host", "").strip()
        if not parsed_ssh_username and row.get("ssh_username", "").strip():
            parsed_ssh_username = row.get("ssh_username", "").strip()
        if not parsed_ssh_password and row.get("ssh_password", "").strip():
            parsed_ssh_password = row.get("ssh_password", "").strip()
        if not parsed_ssh_port and row.get("ssh_port", "").strip():
            parsed_ssh_port = row.get("ssh_port", "").strip()

        # Fallback domain from email if domain was omitted
        if not dom and email_raw and "@" in email_raw:
            dom = email_raw.split("@")[-1].strip().lower()

        # Fallback HELO if omitted
        if not helo and dom:
            helo = f"server.{dom}"

        # Track unique IPs
        if ip:
            if ip not in ips_order:
                ips_order.append(ip)
            if helo and (ip not in ip_helos or not ip_helos[ip]):
                ip_helos[ip] = helo

        # Track unique Domains
        if dom:
            if dom not in domains_order:
                domains_order.append(dom)
            if ip and dom not in domain_to_ip:
                domain_to_ip[dom] = ip
            if helo and dom not in domain_to_helo:
                domain_to_helo[dom] = helo

            # Format mailbox email
            if email_raw:
                full_email = email_raw if "@" in email_raw else f"{email_raw}@{dom}"
            else:
                full_email = f"user1@{dom}"

            if dom not in domain_mailboxes:
                domain_mailboxes[dom] = []

            # Check if email already added to avoid duplicate accounts
            existing_emails = [m.email.lower() for m in domain_mailboxes[dom]]
            if full_email.lower() not in existing_emails:
                domain_mailboxes[dom].append(MailboxEntry(
                    email=full_email,
                    password=password,
                    quota_mb=0,
                    active=True
                ))
                total_mailbox_count += 1

    # Ensure every domain has the requested number of mailboxes
    for dom in domains_order:
        if dom not in domain_mailboxes:
            domain_mailboxes[dom] = []
        
        current_count = len(domain_mailboxes[dom])
        if current_count < users_per_domain:
            existing_emails = [m.email.lower() for m in domain_mailboxes[dom]]
            user_idx = 1
            while len(domain_mailboxes[dom]) < users_per_domain:
                candidate_email = f"user{user_idx}@{dom}"
                if candidate_email.lower() not in existing_emails:
                    domain_mailboxes[dom].append(MailboxEntry(
                        email=candidate_email,
                        password="SuperSecret1!",
                        quota_mb=0,
                        active=True
                    ))
                    existing_emails.append(candidate_email.lower())
                    total_mailbox_count += 1
                user_idx += 1

    # If no IPs were provided but domains exist, use placeholder
    if not ips_order:
        ips_order.append("127.0.0.1")
        ip_helos["127.0.0.1"] = f"server.{domains_order[0]}" if domains_order else "server.localdomain"

    # Build IPEntry list
    ip_entries: List[IPEntry] = []
    for ip in ips_order:
        helo = ip_helos.get(ip) or (f"server.{domains_order[0]}" if domains_order else f"server.{ip}")
        ip_entries.append(IPEntry(
            ip=ip,
            helo_hostname=helo,
            label=f"Outbound IP {len(ip_entries) + 1}"
        ))

    # Build DomainEntry list
    domain_entries: List[DomainEntry] = []
    for dom in domains_order:
        assigned_ip = domain_to_ip.get(dom) or ips_order[0]
        assigned_helo = domain_to_helo.get(dom) or ip_helos.get(assigned_ip) or f"server.{dom}"
        
        domain_entries.append(DomainEntry(
            domain=dom,
            assigned_ip=assigned_ip,
            assigned_helo=assigned_helo,
            mailboxes=domain_mailboxes.get(dom, [])
        ))

    primary_ip = ips_order[0]
    primary_domain = domains_order[0] if domains_order else ""
    primary_helo = ip_helos.get(primary_ip) or (f"server.{primary_domain}" if primary_domain else "server.localdomain")

    # Construct Profile
    if base_profile:
        profile = base_profile.model_copy(deep=True)
    else:
        profile = BuildProfile()

    profile.profile_name = primary_domain or profile.profile_name or "Imported CSV Profile"
    profile.ips = ip_entries
    profile.domains = domain_entries

    if parsed_ssh_host:
        profile.ssh_config.host = parsed_ssh_host
    elif not profile.ssh_config.host or profile.ssh_config.host in ("127.0.0.1", "localhost", ""):
        profile.ssh_config.host = primary_ip

    if parsed_ssh_username:
        profile.ssh_config.username = parsed_ssh_username
    if parsed_ssh_password:
        profile.ssh_config.password = parsed_ssh_password
    if parsed_ssh_port and parsed_ssh_port.isdigit():
        profile.ssh_config.port = int(parsed_ssh_port)

    profile.server_defaults.default_hostname = primary_helo
    profile.server_defaults.webmail_hostname = primary_helo
    profile.server_defaults.default_domain = primary_domain
    if primary_domain:
        profile.server_defaults.certbot_admin_email = f"admin@{primary_domain}"

    stats = {
        "rows_parsed": total_parsed_rows,
        "unique_ips": len(ip_entries),
        "unique_domains": len(domain_entries),
        "total_mailboxes": total_mailbox_count,
        "primary_ip": primary_ip,
        "primary_domain": primary_domain,
        "primary_helo": primary_helo
    }

    return profile, stats


SMTP_SAMPLE_CSV = """ip,hostname,domain,email,password
192.0.2.86,server.example-a.com,example-a.com,user1@example-a.com,MailPass123!
192.0.2.86,server.example-a.com,example-a.com,sales@example-a.com,MailPass456!
192.0.2.86,server.example-a.com,example-a.net,user1@example-a.net,MailPass789!
192.0.2.74,server1.example-b.com,example-b.com,admin@example-b.com,MailPass999!
"""

TESTING_SAMPLE_CSV = """ip,hostname,domain
192.0.2.86,server.testing-a.com,testing-a.com
192.0.2.86,server.testing-a.com,testing-a.net
192.0.2.74,server1.testing-b.com,testing-b.com
"""


def get_sample_csv(build_type: str = "smtp") -> Tuple[str, str]:
    """Return (filename, csv_content) for the requested build type ('smtp' or 'testing')."""
    normalized = (build_type or "smtp").strip().lower()
    if normalized == "testing":
        return "testing_server_sample.csv", TESTING_SAMPLE_CSV
    return "smtp_server_sample.csv", SMTP_SAMPLE_CSV
