import re
import ipaddress
from typing import List, Dict, Any, Set
from ..models.profile import BuildProfile, ValidationResult, ValidationErrorItem, IPEntry, DomainEntry

FQDN_PATTERN = re.compile(
    r"^(?=.{1,253}$)(?!-)[A-Za-z0-9-]{1,63}(?<!-)(\.[A-Za-z0-9-]{1,63}(?<!-))*\.[A-Za-z]{2,63}$"
)

EMAIL_PATTERN = re.compile(
    r"^[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+$"
)

def is_valid_ipv4(ip_str: str) -> bool:
    try:
        ip = ipaddress.IPv4Address(ip_str.strip())
        return not ip.is_unspecified
    except (ipaddress.AddressValueError, ValueError):
        return False

def is_valid_fqdn(fqdn_str: str) -> bool:
    if not fqdn_str or not isinstance(fqdn_str, str):
        return False
    val = fqdn_str.strip()
    if val in ("localhost", "localhost.localdomain"):
        return True
    return bool(FQDN_PATTERN.match(val))

def is_valid_email(email_str: str) -> bool:
    if not email_str or not isinstance(email_str, str):
        return False
    return bool(EMAIL_PATTERN.match(email_str.strip()))

def validate_profile(profile: BuildProfile) -> ValidationResult:
    errors: List[ValidationErrorItem] = []
    warnings: List[ValidationErrorItem] = []
    
    # Auto-derive default hostname and domain if provided in IPs/domains
    if not profile.server_defaults.default_hostname and profile.ips and profile.ips[0].helo_hostname:
        profile.server_defaults.default_hostname = profile.ips[0].helo_hostname.strip()
    if not profile.server_defaults.default_domain and profile.domains and profile.domains[0].domain:
        profile.server_defaults.default_domain = profile.domains[0].domain.strip()

    # Check default hostname & domain
    if not profile.server_defaults.default_hostname:
        errors.append(ValidationErrorItem(
            field="server_defaults.default_hostname",
            message="Default server hostname is required.",
            item_type="general"
        ))
    elif not is_valid_fqdn(profile.server_defaults.default_hostname):
        errors.append(ValidationErrorItem(
            field="server_defaults.default_hostname",
            message=f"Default hostname '{profile.server_defaults.default_hostname}' is not a valid FQDN.",
            item_type="general"
        ))

    if not profile.server_defaults.default_domain:
        errors.append(ValidationErrorItem(
            field="server_defaults.default_domain",
            message="Default domain is required.",
            item_type="general"
        ))
    elif not is_valid_fqdn(profile.server_defaults.default_domain):
        errors.append(ValidationErrorItem(
            field="server_defaults.default_domain",
            message=f"Default domain '{profile.server_defaults.default_domain}' is not a valid FQDN.",
            item_type="general"
        ))

    # Validate IP table
    if not profile.ips:
        errors.append(ValidationErrorItem(
            field="ips",
            message="At least one outbound IP address must be defined in the IP table.",
            item_type="ip"
        ))
    
    seen_ips: Set[str] = set()
    seen_helos: Set[str] = set()
    ip_to_helo: Dict[str, str] = {}

    for idx, ip_entry in enumerate(profile.ips):
        raw_ip = ip_entry.ip.strip() if ip_entry.ip else ""
        raw_helo = ip_entry.helo_hostname.strip() if ip_entry.helo_hostname else ""

        if not raw_ip:
            errors.append(ValidationErrorItem(
                field=f"ips[{idx}].ip",
                message=f"IP row #{idx + 1} has an empty IP address.",
                item_type="ip",
                index=idx
            ))
        elif not is_valid_ipv4(raw_ip):
            errors.append(ValidationErrorItem(
                field=f"ips[{idx}].ip",
                message=f"IP row #{idx + 1}: '{raw_ip}' is not a valid IPv4 address.",
                item_type="ip",
                index=idx
            ))
        elif raw_ip in seen_ips:
            errors.append(ValidationErrorItem(
                field=f"ips[{idx}].ip",
                message=f"IP row #{idx + 1}: Duplicate IP address '{raw_ip}'. Each IP in the table must be unique.",
                item_type="ip",
                index=idx
            ))
        else:
            seen_ips.add(raw_ip)

        if not raw_helo:
            errors.append(ValidationErrorItem(
                field=f"ips[{idx}].helo_hostname",
                message=f"IP row #{idx + 1} ({raw_ip or 'unnamed'}): HELO / rDNS hostname is required.",
                item_type="ip",
                index=idx
            ))
        elif not is_valid_fqdn(raw_helo):
            errors.append(ValidationErrorItem(
                field=f"ips[{idx}].helo_hostname",
                message=f"IP row #{idx + 1}: HELO hostname '{raw_helo}' is not a valid FQDN.",
                item_type="ip",
                index=idx
            ))
        elif raw_helo in seen_helos:
            warnings.append(ValidationErrorItem(
                field=f"ips[{idx}].helo_hostname",
                message=f"HELO hostname '{raw_helo}' is shared by multiple IPs. Recommended: unique rDNS HELO per IP.",
                item_type="ip",
                index=idx
            ))
        else:
            seen_helos.add(raw_helo)

        if raw_ip and raw_helo:
            ip_to_helo[raw_ip] = raw_helo

    # Validate Domain table
    if not profile.domains:
        errors.append(ValidationErrorItem(
            field="domains",
            message="At least one domain must be defined in the Domain table.",
            item_type="domain"
        ))

    seen_domains: Set[str] = set()
    assigned_ips_count: Dict[str, int] = {ip: 0 for ip in seen_ips}

    for idx, dom_entry in enumerate(profile.domains):
        raw_dom = dom_entry.domain.strip() if dom_entry.domain else ""
        raw_assigned_ip = dom_entry.assigned_ip.strip() if dom_entry.assigned_ip else ""

        if not raw_dom:
            errors.append(ValidationErrorItem(
                field=f"domains[{idx}].domain",
                message=f"Domain row #{idx + 1} has an empty domain name.",
                item_type="domain",
                index=idx
            ))
        elif not is_valid_fqdn(raw_dom):
            errors.append(ValidationErrorItem(
                field=f"domains[{idx}].domain",
                message=f"Domain row #{idx + 1}: '{raw_dom}' is not a valid domain name.",
                item_type="domain",
                index=idx
            ))
        elif raw_dom in seen_domains:
            errors.append(ValidationErrorItem(
                field=f"domains[{idx}].domain",
                message=f"Domain row #{idx + 1}: Duplicate domain '{raw_dom}'.",
                item_type="domain",
                index=idx
            ))
        else:
            seen_domains.add(raw_dom)

        if not raw_assigned_ip:
            errors.append(ValidationErrorItem(
                field=f"domains[{idx}].assigned_ip",
                message=f"Domain '{raw_dom or f'#{idx+1}'}' has no assigned IP address.",
                item_type="domain",
                index=idx
            ))
        elif raw_assigned_ip not in seen_ips:
            errors.append(ValidationErrorItem(
                field=f"domains[{idx}].assigned_ip",
                message=f"Domain '{raw_dom}' is mapped to IP '{raw_assigned_ip}', which does not exist in the IP table.",
                item_type="domain",
                index=idx
            ))
        else:
            assigned_ips_count[raw_assigned_ip] = assigned_ips_count.get(raw_assigned_ip, 0) + 1

        # Check mailboxes
        for mb_idx, mb in enumerate(dom_entry.mailboxes):
            if not is_valid_email(mb.email):
                errors.append(ValidationErrorItem(
                    field=f"domains[{idx}].mailboxes[{mb_idx}].email",
                    message=f"Domain '{raw_dom}': Mailbox '{mb.email}' is not a valid email address.",
                    item_type="domain",
                    index=idx
                ))
            elif not mb.email.endswith(f"@{raw_dom}"):
                warnings.append(ValidationErrorItem(
                    field=f"domains[{idx}].mailboxes[{mb_idx}].email",
                    message=f"Mailbox '{mb.email}' does not match domain '@{raw_dom}'.",
                    item_type="domain",
                    index=idx
                ))

        # Check aliases
        for al_idx, al in enumerate(dom_entry.aliases):
            if not is_valid_email(al.source) or not is_valid_email(al.destination):
                errors.append(ValidationErrorItem(
                    field=f"domains[{idx}].aliases[{al_idx}]",
                    message=f"Domain '{raw_dom}': Alias '{al.source} -> {al.destination}' contains invalid email(s).",
                    item_type="domain",
                    index=idx
                ))

    # Check unassigned IPs
    for ip, count in assigned_ips_count.items():
        if count == 0:
            warnings.append(ValidationErrorItem(
                field="ips",
                message=f"IP address '{ip}' has 0 domains mapped to it.",
                item_type="ip"
            ))

    stats = {
        "total_ips": len(seen_ips),
        "total_domains": len(seen_domains),
        "total_transports": len(seen_ips),
        "domains_per_ip": assigned_ips_count
    }

    return ValidationResult(
        valid=len(errors) == 0,
        errors=errors,
        warnings=warnings,
        stats=stats
    )
