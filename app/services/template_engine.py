import os
from pathlib import Path
from typing import Dict, Any, List, Optional
from jinja2 import Environment, FileSystemLoader, select_autoescape
from ..models.profile import BuildProfile

TEMPLATES_DIR = Path(__file__).parent.parent / "templates"

jinja_env = Environment(
    loader=FileSystemLoader(str(TEMPLATES_DIR)),
    autoescape=select_autoescape(enabled_extensions=(), default_for_string=False),
    trim_blocks=True,
    lstrip_blocks=True
)

def build_template_context(profile: BuildProfile) -> Dict[str, Any]:
    # Group domains by assigned IP & map IP to HELO hostname
    ip_to_domains: Dict[str, List[str]] = {ip.ip.strip(): [] for ip in profile.ips}
    ip_to_helo: Dict[str, str] = {ip.ip.strip(): ip.helo_hostname.strip() for ip in profile.ips}
    for dom in profile.domains:
        assigned_ip = dom.assigned_ip.strip()
        if assigned_ip in ip_to_domains:
            ip_to_domains[assigned_ip].append(dom.domain.strip())
        if not dom.assigned_helo and assigned_ip in ip_to_helo:
            dom.assigned_helo = ip_to_helo[assigned_ip]
        elif not dom.assigned_helo and profile.ips:
            dom.assigned_helo = profile.ips[0].helo_hostname.strip()

    # Build ordered list of IP transports (smtp-ip1, smtp-ip2, ...)
    ip_transports = []
    for idx, ip_entry in enumerate(profile.ips):
        raw_ip = ip_entry.ip.strip()
        helo = ip_entry.helo_hostname.strip()
        transport_name = f"smtp-ip{idx + 1}"
        assigned_doms = ip_to_domains.get(raw_ip, [])
        ip_transports.append({
            "transport_name": transport_name,
            "ip": raw_ip,
            "helo": helo,
            "domains": assigned_doms
        })

    # Ensure defaults have non-empty db_password and hostnames
    server_defaults = profile.server_defaults.model_copy()
    if not server_defaults.db_password:
        server_defaults.db_password = "DemoOnlyChangeMe"
    if not server_defaults.db_root_password:
        server_defaults.db_root_password = server_defaults.db_password
    if not server_defaults.webmail_admin_password:
        server_defaults.webmail_admin_password = server_defaults.db_password
    if not server_defaults.default_hostname and profile.ips:
        server_defaults.default_hostname = profile.ips[0].helo_hostname
    if not server_defaults.default_domain and profile.domains:
        server_defaults.default_domain = profile.domains[0].domain
    if not server_defaults.certbot_admin_email and server_defaults.default_domain:
        server_defaults.certbot_admin_email = f"admin@{server_defaults.default_domain}"

    mongo_user = getattr(server_defaults, "mongo_admin_user", "DemoAdmin") or "DemoAdmin"
    mongo_pass = getattr(server_defaults, "mongo_admin_password", "") or ""
    server_ip = profile.ips[0].ip if profile.ips else (profile.ssh_config.host or "127.0.0.1")
    mongo_compass_url = f"mongodb://{mongo_user}:{mongo_pass}@{server_ip}:27017/admin?authSource=admin&readPreference=primary&appname=MongoDB%20Compass&directConnection=true&ssl=false"

    return {
        "profile": profile,
        "server_defaults": server_defaults,
        "policy": profile.policy,
        "ips": profile.ips,
        "domains": profile.domains,
        "ip_transports": ip_transports,
        "ip_to_helo": ip_to_helo,
        "mongo_compass_url": mongo_compass_url
    }

def render_config_file(template_rel_path: str, profile: BuildProfile) -> str:
    template = jinja_env.get_template(f"configs/{template_rel_path}")
    ctx = build_template_context(profile)
    return template.render(ctx)

def render_all_configs(profile: BuildProfile) -> Dict[str, str]:
    ctx = build_template_context(profile)
    
    file_mapping = {
        "/etc/hosts": "hosts.j2",
        "/etc/opendkim.conf": "opendkim.conf.j2",
        "/etc/opendkim/KeyTable": "opendkim_KeyTable.j2",
        "/etc/opendkim/SigningTable": "opendkim_SigningTable.j2",
        "/etc/opendkim/TrustedHosts": "opendkim_TrustedHosts.j2",
        "/etc/postfix/main.cf": "postfix_main.cf.j2",
        "/etc/postfix/master.cf": "postfix_master.cf.j2",
        "/etc/postfix/sender_transport": "postfix_sender_transport.j2",
        "/etc/postfix/sql/virtual_domains.cf": "postfix_sql_domains.cf.j2",
        "/etc/postfix/sql/virtual_mailboxes.cf": "postfix_sql_mailboxes.cf.j2",
        "/etc/postfix/sql/virtual_aliases.cf": "postfix_sql_aliases.cf.j2",
        "/etc/postfix/tls_server_sni.map": "postfix_tls_server_sni.map.j2",
        "/root/mariadb_init.sql": "mariadb_init.sql.j2",
        "/etc/dovecot/conf.d/10-mail.conf": "dovecot_10_mail.conf.j2",
        "/etc/dovecot/conf.d/10-auth.conf": "dovecot_10_auth.conf.j2",
        "/etc/dovecot/conf.d/auth-sql.conf.ext": "dovecot_auth_sql.conf.ext.j2",
        "/etc/dovecot/conf.d/10-master.conf": "dovecot_10_master.conf.j2",
        "/etc/dovecot/conf.d/10-ssl.conf": "dovecot_10_ssl.conf.j2",
        "/etc/dovecot/dovecot-sql.conf.ext": "dovecot_sql.conf.ext.j2",
        "/etc/dovecot/conf.d/99-localname-ssl.conf": "dovecot_99_localname_ssl.conf.j2",
        "/etc/letsencrypt/renewal-hooks/deploy/10-postfix-dovecot-perms": "certbot_postfix_dovecot_perms.sh.j2",
        "/etc/letsencrypt/renewal-hooks/deploy/20-postfix-sni-pems": "certbot_postfix_sni_pems.sh.j2",
    }

    rendered_files = {}
    for dest_path, tpl_name in file_mapping.items():
        template = jinja_env.get_template(f"configs/{tpl_name}")
        rendered_files[dest_path] = template.render(ctx)

    return rendered_files

def render_phase_script(phase_id: int, profile: BuildProfile) -> str:
    phase_templates = {
        0: "phase_0_bootstrap.sh.j2",
        1: "phase_1_opendkim.sh.j2",
        2: "phase_2_postfix_base.sh.j2",
        3: "phase_3_transports.sh.j2",
        4: "phase_4_mariadb.sh.j2",
        5: "phase_5_dovecot.sh.j2",
        6: "phase_6_postfix_sql.sh.j2",
        7: "phase_7_rainloop.sh.j2",
        8: "phase_8_certbot_sni.sh.j2",
        9: "phase_9_verify.sh.j2",
        10: "testing_phase_1_mongodb.sh.j2",
        11: "testing_phase_2_python_env.sh.j2",
        12: "testing_phase_ssl.sh.j2",
        20: "testing_phase_0_bootstrap.sh.j2",
        21: "testing_phase_1_opendkim.sh.j2",
        22: "testing_phase_2_postfix.sh.j2",
        23: "testing_phase_3_transports.sh.j2",
    }
    tpl_name = phase_templates.get(phase_id)
    if not tpl_name:
        raise ValueError(f"Unknown phase_id: {phase_id}")

    template = jinja_env.get_template(f"scripts/{tpl_name}")
    ctx = build_template_context(profile)
    return template.render(ctx)

def render_full_runbook(profile: BuildProfile) -> str:
    phase_codes = {}
    for p in range(10):
        phase_codes[f"phase_{p}_code"] = render_phase_script(p, profile)

    template = jinja_env.get_template("scripts/full_install.sh.j2")
    ctx = build_template_context(profile)
    ctx.update(phase_codes)
    return template.render(ctx)

def render_incremental_addition_script(profile_or_ctx: Any, new_domains: Optional[List[Any]] = None) -> str:
    template = jinja_env.get_template("scripts/incremental_add_domain_users.sh.j2")
    if isinstance(profile_or_ctx, dict) and not hasattr(profile_or_ctx, "domains"):
        ctx = dict(profile_or_ctx)
        if "new_domains" not in ctx:
            if "new_domain" in ctx:
                ctx["new_domains"] = [ctx["new_domain"]]
            elif new_domains is not None:
                ctx["new_domains"] = new_domains
            else:
                ctx["new_domains"] = []
    else:
        profile = profile_or_ctx
        ctx = build_template_context(profile)
        ctx["new_domains"] = new_domains or []
    return template.render(ctx)

def render_domain_removal_script(
    removed_domains: List[Dict[str, Any]],
    db_user: str = "mailadmin",
    db_name: str = "mailserver",
    db_password: str = "DemoOnlyChangeMe"
) -> str:
    """Render the bash script to remove moved domains and users from an old server."""
    template = jinja_env.get_template("scripts/remove_moved_domains.sh.j2")
    normalized_domains = []
    for item in (removed_domains or []):
        if isinstance(item, str):
            normalized_domains.append({
                "domain": item.strip().lower(),
                "users": [],
                "old_helo": ""
            })
        elif isinstance(item, dict):
            normalized_domains.append({
                "domain": (item.get("domain") or "").strip().lower(),
                "users": item.get("users") or [],
                "old_helo": (item.get("old_helo") or "").strip()
            })
    ctx = {
        "removed_domains": [d for d in normalized_domains if d.get("domain")],
        "db_user": db_user or "mailadmin",
        "db_name": db_name or "mailserver",
        "db_password": db_password or "DemoOnlyChangeMe"
    }
    return template.render(ctx)


