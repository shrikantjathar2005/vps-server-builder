import datetime
import re
from pathlib import Path
from typing import Dict, Any, List, Optional, Set, Tuple
import openpyxl

from ..models.profile import BuildProfile, MailboxConfig
from .excel_sheet_service import (
    load_excel_workbook_data,
    get_resolved_path,
    ensure_workbook_exists,
    create_safe_backup,
    serialize_cell_value,
)
from .domains_sheet_service import (
    load_domains_workbook_data,
    get_resolved_domains_path,
    ensure_domains_workbook_exists,
    create_safe_domains_backup,
    serialize_domains_cell_value,
)
from .users_sheet_service import (
    load_users_workbook_data,
    get_resolved_users_path,
    ensure_users_workbook_exists,
    create_safe_users_backup,
    serialize_users_cell_value,
    DEFAULT_SHEET_HEADERS,
)


def _norm(val: Any) -> str:
    if val is None:
        return ""
    return str(val).strip()


def _norm_lower(val: Any) -> str:
    return _norm(val).lower()


def _normalize_server_label(val: Any) -> str:
    s = _norm_lower(val)
    while "(" in s and ")" in s:
        s = re.sub(r"\([^()]*\)", "", s).strip()
    return s.replace("_", " ").strip()


def _is_same_server(
    srv: Dict[str, Any],
    new_server_id: str = "",
    new_server_ip: str = "",
    new_server_name: str = "",
    new_sheet_name: str = "",
    new_start_row: Optional[int] = None,
) -> bool:
    if new_server_id and _norm(srv.get("server_id")) == _norm(new_server_id):
        return True
    if (
        new_sheet_name
        and new_start_row
        and _norm_lower(srv.get("sheet_name")) == _norm_lower(new_sheet_name)
        and int(srv.get("start_row") or 0) == int(new_start_row)
    ):
        return True
    if new_server_ip and _norm(srv.get("ip")) == _norm(new_server_ip):
        return True
    if new_server_name:
        s_name = _norm_lower(srv.get("server_name"))
        s_prov = _norm_lower(srv.get("provider"))
        n_name = _norm_lower(new_server_name)
        if s_name and (s_name == n_name or f"{s_name} ({s_prov})" == n_name):
            return True
        norm_s = _normalize_server_label(s_name)
        norm_n = _normalize_server_label(n_name)
        if norm_s and norm_s == norm_n:
            return True
    return False


def resolve_users_and_old_servers_for_domains(
    domains: Optional[List[str]] = None,
    new_server_ip: str = "",
    new_server_id: str = "",
    new_server_name: str = "",
    new_sheet_name: str = "",
    new_start_row: Optional[int] = None,
    excel_path: Optional[str] = None,
    domains_path: Optional[str] = None,
    users_path: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Use Server Sheet (and Users Sheet / Domains Sheet) to resolve:
    1. All mailbox users belonging to the target domains on the new server.
    2. All old servers from which those domains (and their users) are moving.
    """
    excel_data = load_excel_workbook_data(excel_path)
    all_servers = excel_data.get("all_servers", [])

    try:
        users_data = load_users_workbook_data(users_path)
    except Exception:
        users_data = {"sheets": {}}

    try:
        domains_data = load_domains_workbook_data(domains_path)
    except Exception:
        domains_data = {"all_domains": []}

    # Locate the target (new) server in Server Sheet if present
    new_server_obj: Optional[Dict[str, Any]] = None
    for s in all_servers:
        if _is_same_server(
            s,
            new_server_id=new_server_id,
            new_server_ip=new_server_ip,
            new_server_name=new_server_name,
            new_sheet_name=new_sheet_name,
            new_start_row=new_start_row,
        ):
            new_server_obj = s
            break

    if new_server_obj:
        new_server_id = new_server_id or _norm(new_server_obj.get("server_id"))
        new_server_ip = new_server_ip or _norm(new_server_obj.get("ip"))
        new_server_name = new_server_name or _norm(new_server_obj.get("server_name"))
        new_sheet_name = new_sheet_name or _norm(new_server_obj.get("sheet_name"))
        if new_start_row is None:
            new_start_row = new_server_obj.get("start_row")

    # Determine target domains list
    raw_domains: List[str] = list(domains or [])
    if not raw_domains and new_server_obj:
        if new_server_obj.get("domain"):
            raw_domains.append(new_server_obj["domain"])
        for d in new_server_obj.get("domains_list", []):
            if d not in raw_domains:
                raw_domains.append(d)
        for r in new_server_obj.get("records", []):
            r_dom = r.get("effective_domain") or r.get("domain") or ""
            if r_dom and r_dom not in raw_domains:
                raw_domains.append(r_dom)

    target_domains: List[str] = []
    seen_doms: Set[str] = set()
    for d in raw_domains:
        d_clean = _norm_lower(d)
        if d_clean and d_clean not in ("—", "-") and d_clean not in seen_doms:
            seen_doms.add(d_clean)
            target_domains.append(d_clean)

    target_domains_set = set(target_domains)
    default_fallback_pwd = (
        (new_server_obj.get("ssh_password") if new_server_obj else "") or "DemoOnlyChangeMe"
    )

    # Index all users from Users Sheet by domain
    users_sheet_by_domain: Dict[str, List[Dict[str, Any]]] = {d: [] for d in target_domains}
    users_sheet_old_server_names: Dict[str, Set[str]] = {d: set() for d in target_domains}

    all_users_rows = (
        users_data.get("sheets", {}).get("SMTP Users", {}).get("rows", [])
        or users_data.get("sheets", {}).get("All Users", {}).get("rows", [])
    )
    for u_row in all_users_rows:
        u_email = _norm(u_row.get("user"))
        if not u_email or "@" not in u_email:
            continue
        u_dom = u_email.split("@", 1)[1].strip().lower()
        if u_dom in target_domains_set:
            u_pwd = _norm(u_row.get("password")) or default_fallback_pwd
            u_srv = _norm(u_row.get("server_name"))
            users_sheet_by_domain[u_dom].append({
                "email": u_email,
                "username": u_email.split("@", 1)[0].strip(),
                "password": u_pwd,
                "server_name": u_srv,
                "server_provider": _norm(u_row.get("server_provider")),
                "row_index": u_row.get("row_index"),
            })
            if u_srv:
                is_target = bool(new_server_name and _is_same_server({"server_name": u_srv}, new_server_name=new_server_name, new_server_ip=new_server_ip, new_server_id=new_server_id))
                if not is_target:
                    users_sheet_old_server_names[u_dom].add(u_srv.lower())

    # Also check Domains Sheet Where Used for any reference to an old server
    domains_sheet_old_server_names: Dict[str, Set[str]] = {d: set() for d in target_domains}
    for d_row in domains_data.get("all_domains", []):
        d_val = _norm_lower(d_row.get("domain"))
        if d_val in target_domains_set:
            for candidate_srv in (d_row.get("server_name"), d_row.get("where_used_excel"), d_row.get("where_used")):
                c_str = _norm(candidate_srv)
                if c_str:
                    is_target = bool(new_server_name and _is_same_server({"server_name": c_str}, new_server_name=new_server_name, new_server_ip=new_server_ip, new_server_id=new_server_id))
                    if not is_target:
                        domains_sheet_old_server_names[d_val].add(c_str.lower())

    # Identify old servers in Server Sheet and collect users from Server Sheet
    old_servers_map: Dict[str, Dict[str, Any]] = {}
    old_server_users_by_domain: Dict[str, List[Dict[str, Any]]] = {d: [] for d in target_domains}
    new_server_users_by_domain: Dict[str, List[Dict[str, Any]]] = {d: [] for d in target_domains}

    # 1. Users explicitly on new_server in Server Sheet
    if new_server_obj:
        is_new_smtp = "smtp" in _norm_lower(new_server_obj.get("sheet_name") or new_server_obj.get("server_type"))
        if is_new_smtp:
            for r in new_server_obj.get("records", []):
                r_dom = _norm_lower(r.get("effective_domain") or r.get("domain"))
                r_email = _norm(r.get("email_id"))
                if r_dom in target_domains_set and r_email:
                    full_email = r_email if "@" in r_email else f"{r_email}@{r_dom}"
                    r_pwd = _norm(r.get("email_password")) or default_fallback_pwd
                    new_server_users_by_domain[r_dom].append({
                        "email": full_email,
                        "username": _norm(r.get("user_name")) or full_email.split("@", 1)[0],
                        "password": r_pwd,
                    })

    # 2. Scan all other servers in Server Sheet
    for s in all_servers:
        if _is_same_server(
            s,
            new_server_id=new_server_id,
            new_server_ip=new_server_ip,
            new_server_name=new_server_name,
            new_sheet_name=new_sheet_name,
            new_start_row=new_start_row,
        ):
            continue

        s_id = _norm(s.get("server_id")) or f"{s.get('sheet_name')}_{s.get('start_row')}"
        s_name_low = _norm_lower(s.get("server_name"))
        s_full_label_low = f"{s_name_low} ({_norm_lower(s.get('provider'))})".strip()

        s_doms: Set[str] = set()
        if s.get("domain"):
            s_doms.add(_norm_lower(s["domain"]))
        for d_item in s.get("domains_list", []):
            if d_item:
                s_doms.add(_norm_lower(d_item))
        for r in s.get("records", []):
            r_dom = _norm_lower(r.get("effective_domain") or r.get("domain"))
            if r_dom:
                s_doms.add(r_dom)

        # Check which target_domains are on this old server `s`
        moved_from_this_s: List[str] = []
        norm_s = _normalize_server_label(s_name_low)
        for d in target_domains:
            in_server_sheet = d in s_doms
            u_old_names = users_sheet_old_server_names.get(d, set())
            in_users_ref = bool(
                s_name_low
                and (
                    s_name_low in u_old_names
                    or s_full_label_low in u_old_names
                    or (norm_s and any(_normalize_server_label(x) == norm_s for x in u_old_names))
                )
            )
            d_old_names = domains_sheet_old_server_names.get(d, set())
            in_domains_ref = bool(
                s_name_low
                and (
                    s_name_low in d_old_names
                    or s_full_label_low in d_old_names
                    or (norm_s and any(_normalize_server_label(x) == norm_s for x in d_old_names))
                )
            )
            if in_server_sheet or in_users_ref or in_domains_ref:
                moved_from_this_s.append(d)

        if not moved_from_this_s:
            continue

        # Collect users and HELOs from old server `s`
        remaining_helo_set: Set[str] = set()
        moved_helo_by_dom: Dict[str, str] = {}
        is_old_smtp = "smtp" in _norm_lower(s.get("sheet_name") or s.get("server_type"))

        for r in s.get("records", []):
            r_dom = _norm_lower(r.get("effective_domain") or r.get("domain"))
            r_helo = _norm(r.get("effective_hostname") or r.get("hostname"))
            r_email = _norm(r.get("email_id"))

            if r_dom in target_domains_set:
                if r_helo and r_dom not in moved_helo_by_dom:
                    moved_helo_by_dom[r_dom] = r_helo
                if is_old_smtp and r_email:
                    full_email = r_email if "@" in r_email else f"{r_email}@{r_dom}"
                    r_pwd = _norm(r.get("email_password")) or _norm(s.get("ssh_password")) or default_fallback_pwd
                    old_server_users_by_domain[r_dom].append({
                        "email": full_email,
                        "username": _norm(r.get("user_name")) or full_email.split("@", 1)[0],
                        "password": r_pwd,
                    })
            else:
                if r_helo:
                    remaining_helo_set.add(r_helo.lower())

        old_servers_map[s_id] = {
            "server_id": s_id,
            "server_name": _norm(s.get("server_name")),
            "provider": _norm(s.get("provider")),
            "sheet_name": _norm(s.get("sheet_name")),
            "start_row": s.get("start_row"),
            "ip": _norm(s.get("ip")),
            "ssh_login": _norm(s.get("ssh_login")) or "ubuntu",
            "ssh_password": _norm(s.get("ssh_password")),
            "moved_domains_list": moved_from_this_s,
            "moved_helo_by_dom": moved_helo_by_dom,
            "remaining_helo_set": remaining_helo_set,
        }

    # Merge users per domain (New Server explicit -> Users Sheet -> Old Server Sheet)
    domain_users_map: Dict[str, List[Dict[str, Any]]] = {}
    for d in target_domains:
        merged_users: List[Dict[str, Any]] = []
        seen_emails: Set[str] = set()

        new_srv_users = new_server_users_by_domain.get(d, [])
        u_sheet_users = users_sheet_by_domain.get(d, [])
        old_srv_users = old_server_users_by_domain.get(d, [])

        # If new server only had an auto-generated default 'admin@domain' while Users Sheet or Old Server has real users,
        # check if 'admin@domain' also exists in Users Sheet or Old Server
        real_external_emails = {
            u["email"].lower() for u in (u_sheet_users + old_srv_users)
        }
        if (
            len(new_srv_users) == 1
            and new_srv_users[0]["email"].lower() == f"admin@{d}"
            and real_external_emails
            and f"admin@{d}" not in real_external_emails
        ):
            candidate_lists = [u_sheet_users, old_srv_users]
        else:
            candidate_lists = [new_srv_users, u_sheet_users, old_srv_users]

        for source_list in candidate_lists:
            for u in source_list:
                em_low = u["email"].strip().lower()
                if em_low and em_low not in seen_emails:
                    seen_emails.add(em_low)
                    merged_users.append({
                        "email": u["email"].strip(),
                        "username": u.get("username") or u["email"].split("@", 1)[0].strip(),
                        "password": u.get("password") or default_fallback_pwd,
                        "quota_mb": 0,
                        "active": True,
                    })

        domain_users_map[d] = merged_users

    # Finalize old_servers_to_clean with resolved users per domain
    old_servers_to_clean: List[Dict[str, Any]] = []
    for s_id, s_info in old_servers_map.items():
        domains_to_remove = []
        rem_helos = s_info["remaining_helo_set"]
        for d in s_info["moved_domains_list"]:
            cand_helo = s_info["moved_helo_by_dom"].get(d, "")
            exclusive_helo = cand_helo if (cand_helo and cand_helo.lower() not in rem_helos) else ""
            u_emails = [u["email"] for u in domain_users_map.get(d, [])]
            domains_to_remove.append({
                "domain": d,
                "users": u_emails,
                "old_helo": exclusive_helo,
            })
        old_servers_to_clean.append({
            "server_id": s_info["server_id"],
            "server_name": s_info["server_name"],
            "provider": s_info["provider"],
            "sheet_name": s_info["sheet_name"],
            "start_row": s_info["start_row"],
            "ip": s_info["ip"],
            "ssh_login": s_info["ssh_login"],
            "ssh_password": s_info["ssh_password"],
            "domains_to_remove": domains_to_remove,
        })

    has_sheet_updates = bool(
        len(old_servers_to_clean) > 0
        or (
            new_server_obj is not None
            and (
                any(bool(s) for s in users_sheet_old_server_names.values())
                or any(bool(s) for s in domains_sheet_old_server_names.values())
                or any(bool(users_sheet_by_domain.get(d)) for d in target_domains)
            )
        )
    )

    return {
        "new_server": {
            "server_id": new_server_id,
            "server_name": new_server_name,
            "provider": _norm(new_server_obj.get("provider")) if new_server_obj else "OVH",
            "sheet_name": new_sheet_name,
            "start_row": new_start_row,
            "ip": new_server_ip,
        } if (new_server_obj or new_server_ip or new_server_name) else None,
        "target_domains": target_domains,
        "domain_users_map": domain_users_map,
        "old_servers_to_clean": old_servers_to_clean,
        "has_migration": len(old_servers_to_clean) > 0,
        "has_sheet_updates": has_sheet_updates,
    }


def enrich_profile_with_sheet_users(
    profile: BuildProfile,
    excel_path: Optional[str] = None,
    domains_path: Optional[str] = None,
    users_path: Optional[str] = None,
) -> Tuple[BuildProfile, Dict[str, Any]]:
    """
    Attach all users from Users Sheet and Server Sheet for the domains on `profile`
    so the new server build provisions all moved users automatically.
    """
    dom_names = [d.domain for d in (profile.domains or []) if d.domain]
    plan = resolve_users_and_old_servers_for_domains(
        domains=dom_names,
        new_server_ip=profile.ssh_config.host if profile.ssh_config else "",
        new_server_name=profile.profile_name or "",
        excel_path=excel_path,
        domains_path=domains_path,
        users_path=users_path,
    )
    domain_users_map = plan.get("domain_users_map", {})

    for dom_cfg in (profile.domains or []):
        d_clean = _norm_lower(dom_cfg.domain)
        sheet_users = domain_users_map.get(d_clean, [])
        if not sheet_users:
            continue

        existing_mbs = list(dom_cfg.mailboxes or [])
        sheet_email_set = {u["email"].lower() for u in sheet_users}

        # Check if existing_mbs is empty or just a single default admin@domain placeholder not in sheet_users
        if (
            len(existing_mbs) == 0
            or (
                len(existing_mbs) == 1
                and existing_mbs[0].email.strip().lower() == f"admin@{d_clean}"
                and f"admin@{d_clean}" not in sheet_email_set
            )
        ):
            new_mbs = [
                MailboxConfig(
                    email=u["email"],
                    password=u["password"] or "DemoOnlyChangeMe",
                    quota_mb=0,
                    active=True,
                )
                for u in sheet_users
            ]
        else:
            # Keep exact explicit mailboxes configured for this domain, only enriching default/blank passwords
            new_mbs = []
            seen_em: Set[str] = set()
            sheet_pwd_map = {u["email"].lower(): u["password"] for u in sheet_users if u.get("password")}

            for mb in existing_mbs:
                em_l = mb.email.strip().lower()
                if em_l not in seen_em:
                    seen_em.add(em_l)
                    pwd = mb.password
                    if (not pwd or pwd == "DemoOnlyChangeMe" or pwd == "Password123!") and em_l in sheet_pwd_map:
                        pwd = sheet_pwd_map[em_l]
                    new_mbs.append(
                        MailboxConfig(
                            email=mb.email.strip(),
                            password=pwd or "DemoOnlyChangeMe",
                            quota_mb=mb.quota_mb or 0,
                            active=mb.active,
                        )
                    )

        if new_mbs:
            dom_cfg.mailboxes = new_mbs
            first_mb = new_mbs[0]
            dom_cfg.mailbox_username = (
                first_mb.email.split("@", 1)[0] if "@" in first_mb.email else first_mb.email
            )
            dom_cfg.mailbox_password = first_mb.password

    return profile, plan


def _write_server_records_to_worksheet(
    ws: Any,
    is_smtp_sheet: bool,
    server_meta: Dict[str, Any],
    records_to_write: List[Dict[str, Any]],
    original_row_indices: List[int],
    remark_override: Optional[str] = None,
) -> None:
    """
    Safely rewrite a single server's block of rows in an openpyxl worksheet `ws`.
    Preserves all server-level metadata on the first row of the server block,
    inserting or deleting rows at the bottom of the server block as needed.
    """
    if not original_row_indices:
        return

    start_row = min(original_row_indices)
    end_row = max(original_row_indices)
    old_span_count = end_row - start_row + 1

    # Preserve original purchase_date object (e.g. datetime) from start_row in ws
    date_col = 14 if is_smtp_sheet else 11
    orig_purchase_date = ws.cell(start_row, date_col).value
    if orig_purchase_date is None:
        orig_purchase_date = server_meta.get("purchase_date") or None

    server_name = _norm(server_meta.get("server_name"))
    provider = _norm(server_meta.get("provider"))
    signin_email = _norm(server_meta.get("signin_email"))
    signin_pwd = _norm(server_meta.get("signin_password"))
    ssh_login = _norm(server_meta.get("ssh_login")) or "ubuntu"
    ssh_pwd = _norm(server_meta.get("ssh_password"))
    server_hostname = _norm(server_meta.get("server_hostname") or server_meta.get("hostname"))
    final_remark = remark_override or _norm(server_meta.get("remark")) or "Remaining"

    # If all domain records were removed from an old server, keep 1 server row with empty domain/user cells
    if not records_to_write:
        records_to_write = [{
            "ip": _norm(server_meta.get("ip")),
            "hostname": _norm(server_meta.get("hostname")),
            "domain": "",
            "email_id": "",
            "user_name": "",
            "email_password": "",
        }]

    new_span_count = len(records_to_write)

    if new_span_count > old_span_count:
        ws.insert_rows(end_row + 1, new_span_count - old_span_count)
    elif new_span_count < old_span_count:
        ws.delete_rows(start_row + new_span_count, old_span_count - new_span_count)

    prev_ip = None
    prev_dom = None
    prev_host = None

    for idx, rec in enumerate(records_to_write):
        cur_row = start_row + idx
        is_first = idx == 0

        eff_ip = _norm(rec.get("effective_ip") or rec.get("ip"))
        eff_host = _norm(rec.get("effective_hostname") or rec.get("hostname"))
        eff_dom = _norm(rec.get("effective_domain") or rec.get("domain"))

        # Write IP/Hostname/Domain on first row or whenever it changes
        write_ip = eff_ip if (is_first or eff_ip != prev_ip or rec.get("ip")) else ""
        write_host = eff_host if (is_first or eff_host != prev_host or eff_dom != prev_dom or rec.get("hostname")) else ""
        write_dom = eff_dom if (is_first or eff_dom != prev_dom or rec.get("domain")) else ""

        if eff_ip:
            prev_ip = eff_ip
        if eff_host:
            prev_host = eff_host
        if eff_dom:
            prev_dom = eff_dom

        rec_email = _norm(rec.get("email_id"))
        rec_user = _norm(rec.get("user_name"))
        rec_pwd = _norm(rec.get("email_password"))

        if is_smtp_sheet:
            row_values = [
                server_name if is_first else None,
                provider if is_first else None,
                signin_email if is_first else None,
                signin_pwd if is_first else None,
                write_ip or None,
                ssh_login if is_first else None,
                ssh_pwd if is_first else None,
                write_host or None,
                write_dom or None,
                rec_email or None,
                rec_user or None,
                rec_pwd or None,
                server_hostname if is_first else None,
                orig_purchase_date if is_first else None,
                final_remark if is_first else None,
            ]
        else:
            if not ws.cell(1, 12).value:
                ws.cell(1, 12).value = "Remark"
            row_values = [
                server_name if is_first else None,
                provider if is_first else None,
                signin_email if is_first else None,
                signin_pwd if is_first else None,
                write_ip or None,
                ssh_login if is_first else None,
                ssh_pwd if is_first else None,
                write_host or None,
                write_dom or None,
                server_hostname if is_first else None,
                orig_purchase_date if is_first else None,
                final_remark if is_first else None,
            ]

        for c_idx, val in enumerate(row_values, start=1):
            ws.cell(row=cur_row, column=c_idx).value = val


def update_all_sheets_after_domain_move(
    profile: Optional[BuildProfile] = None,
    domains: Optional[List[str]] = None,
    new_server_ip: str = "",
    new_server_id: str = "",
    new_server_name: str = "",
    new_sheet_name: str = "",
    new_start_row: Optional[int] = None,
    status: str = "Done",
    excel_path: Optional[str] = None,
    domains_path: Optional[str] = None,
    users_path: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Update Server Sheet, Domains Sheet, and Users Sheet after domains and users
    are built/moved onto the new server so they show on the new server only.
    """
    if profile and profile.ssh_config and profile.ssh_config.host:
        new_server_ip = new_server_ip or profile.ssh_config.host.strip()
    if profile and profile.profile_name and not new_server_name:
        new_server_name = profile.profile_name.strip()

    excel_data = load_excel_workbook_data(excel_path)
    all_servers = excel_data.get("all_servers", [])

    # Locate target (new) server in Server Sheet
    new_srv: Optional[Dict[str, Any]] = None
    for s in all_servers:
        if _is_same_server(
            s,
            new_server_id=new_server_id,
            new_server_ip=new_server_ip,
            new_server_name=new_server_name,
            new_sheet_name=new_sheet_name,
            new_start_row=new_start_row,
        ):
            new_srv = s
            break

    # Collect domains and users attached to the new server
    raw_domains_param: List[str] = []
    if domains:
        raw_domains_param = [d for d in domains if d and _norm_lower(d) not in ("—", "-")]
    elif profile and profile.domains:
        raw_domains_param = [d.domain for d in profile.domains if d.domain and _norm_lower(d.domain) not in ("—", "-")]

    if profile and profile.domains:
        profile, plan = enrich_profile_with_sheet_users(
            profile,
            excel_path=excel_path,
            domains_path=domains_path,
            users_path=users_path,
        )
        moved_domains_list = [
            _norm_lower(d.domain)
            for d in profile.domains
            if d.domain and _norm_lower(d.domain) not in ("—", "-")
        ]
    else:
        plan = resolve_users_and_old_servers_for_domains(
            domains=raw_domains_param if raw_domains_param else None,
            new_server_ip=new_server_ip,
            new_server_id=new_server_id,
            new_server_name=new_server_name,
            new_sheet_name=new_sheet_name,
            new_start_row=new_start_row,
            excel_path=excel_path,
            domains_path=domains_path,
            users_path=users_path,
        )
        if raw_domains_param:
            moved_domains_list = [_norm_lower(d) for d in raw_domains_param]
        else:
            moved_domains_list = plan.get("target_domains", [])

    moved_domains_set = set(moved_domains_list)
    domain_users_map = plan.get("domain_users_map", {})

    # Guarantee each moved domain has at least an admin user in domain_users_map
    fallback_pwd = (_norm(new_srv.get("ssh_password")) if new_srv else "") or "DemoOnlyChangeMe"
    for d_c in moved_domains_list:
        if not domain_users_map.get(d_c):
            domain_users_map[d_c] = [{
                "email": f"admin@{d_c}",
                "username": "admin",
                "password": fallback_pwd,
                "quota_mb": 0,
                "active": True,
            }]

    # Overlay any mailboxes from `profile.domains` into `domain_users_map`
    if profile and profile.domains:
        for d_cfg in profile.domains:
            d_clean = _norm_lower(d_cfg.domain)
            if not d_clean:
                continue
            mbs = []
            seen_e: Set[str] = set()
            for mb in (d_cfg.mailboxes or []):
                em = _norm(mb.email)
                if em and em.lower() not in seen_e:
                    seen_e.add(em.lower())
                    mbs.append({
                        "email": em,
                        "username": em.split("@", 1)[0] if "@" in em else em,
                        "password": _norm(mb.password) or "DemoOnlyChangeMe",
                    })
            if mbs:
                domain_users_map[d_clean] = mbs

    target_server_name = (
        _norm(new_srv.get("server_name")) if new_srv else (_norm(new_server_name) or "Server")
    )
    target_provider = (
        _norm(new_srv.get("provider")) if new_srv else "OVH"
    )
    is_target_smtp = True
    if new_srv:
        is_target_smtp = "smtp" in _norm_lower(new_srv.get("sheet_name") or new_srv.get("server_type"))
    elif new_sheet_name:
        is_target_smtp = "smtp" in _norm_lower(new_sheet_name)

    norm_status = "Done" if _norm_lower(status) == "done" else "Remaining"

    # ==========================================================================
    # 1. Update Server Sheet (Server_Details_Main_Demo.xlsx)
    # ==========================================================================
    server_sheet_path = ensure_workbook_exists(get_resolved_path(excel_path))
    removed_from_old_servers: List[str] = []
    server_sheet_updated = False

    if server_sheet_path.exists():
        create_safe_backup(server_sheet_path)
        wb_srv = openpyxl.load_workbook(str(server_sheet_path))

        # Group server modifications by worksheet name so we can apply bottom-to-top
        ops_by_sheet: Dict[str, List[Tuple[int, str, Dict[str, Any]]]] = {}

        for s in all_servers:
            s_sheet = _norm(s.get("sheet_name"))
            if s_sheet not in wb_srv.sheetnames:
                continue
            s_start = int(s.get("start_row") or 0)
            if s_start < 2:
                continue

            if new_srv and s.get("server_id") == new_srv.get("server_id"):
                ops_by_sheet.setdefault(s_sheet, []).append((s_start, "new", s))
            elif moved_domains_set:
                # Check if this old server has any of the moved domains
                s_has_moved = False
                for r in s.get("records", []):
                    r_dom = _norm_lower(r.get("effective_domain") or r.get("domain"))
                    if r_dom in moved_domains_set:
                        s_has_moved = True
                        break
                if not s_has_moved and _norm_lower(s.get("domain")) in moved_domains_set:
                    s_has_moved = True
                if s_has_moved:
                    ops_by_sheet.setdefault(s_sheet, []).append((s_start, "old", s))

        for s_sheet, ops in ops_by_sheet.items():
            ws = wb_srv[s_sheet]
            is_smtp = "smtp" in s_sheet.lower()
            # Sort descending by start_row so row insertions/deletions never shift upper servers
            ops.sort(key=lambda item: item[0], reverse=True)

            for s_start, role, s_obj in ops:
                orig_indices = [int(r["row_index"]) for r in s_obj.get("records", []) if r.get("row_index")]
                if not orig_indices:
                    orig_indices = [s_start]

                if role == "old":
                    remaining_recs = []
                    for r in s_obj.get("records", []):
                        r_dom = _norm_lower(r.get("effective_domain") or r.get("domain"))
                        if r_dom not in moved_domains_set:
                            remaining_recs.append(r)

                    _write_server_records_to_worksheet(
                        ws=ws,
                        is_smtp_sheet=is_smtp,
                        server_meta=s_obj,
                        records_to_write=remaining_recs,
                        original_row_indices=orig_indices,
                        remark_override=_norm(s_obj.get("remark")) or "Done",
                    )
                    removed_from_old_servers.append(_norm(s_obj.get("server_name")))
                    server_sheet_updated = True

                elif role == "new":
                    # Build updated records for new server including all moved users
                    new_records: List[Dict[str, Any]] = []
                    ip_to_helo: Dict[str, str] = {}
                    dom_to_ip_helo: Dict[str, Tuple[str, str]] = {}

                    for r in s_obj.get("records", []):
                        r_ip = _norm(r.get("effective_ip") or r.get("ip") or s_obj.get("ip"))
                        r_host = _norm(r.get("effective_hostname") or r.get("hostname") or s_obj.get("hostname"))
                        r_dom = _norm_lower(r.get("effective_domain") or r.get("domain"))
                        if r_ip and r_host and r_ip not in ip_to_helo:
                            ip_to_helo[r_ip] = r_host
                        if r_dom and r_dom not in dom_to_ip_helo:
                            dom_to_ip_helo[r_dom] = (r_ip, r_host)

                    if profile:
                        for ip_cfg in (profile.ips or []):
                            if ip_cfg.ip and ip_cfg.helo_hostname:
                                ip_to_helo[ip_cfg.ip.strip()] = ip_cfg.helo_hostname.strip()
                        for d_cfg in (profile.domains or []):
                            d_c = _norm_lower(d_cfg.domain)
                            d_ip = _norm(d_cfg.assigned_ip) or _norm(s_obj.get("ip"))
                            d_helo = _norm(d_cfg.assigned_helo) or ip_to_helo.get(d_ip, "") or _norm(s_obj.get("hostname"))
                            if d_c:
                                dom_to_ip_helo[d_c] = (d_ip, d_helo)

                    # Collect ordered list of domains on the new server
                    ordered_new_doms: List[str] = []
                    for r in s_obj.get("records", []):
                        r_dom = _norm_lower(r.get("effective_domain") or r.get("domain"))
                        if r_dom and r_dom not in ordered_new_doms:
                            ordered_new_doms.append(r_dom)
                    for d_c in moved_domains_list:
                        if d_c and d_c not in ordered_new_doms:
                            ordered_new_doms.append(d_c)

                    if is_smtp and ordered_new_doms:
                        for d_c in ordered_new_doms:
                            d_ip, d_helo = dom_to_ip_helo.get(
                                d_c,
                                (_norm(s_obj.get("ip")), _norm(s_obj.get("hostname"))),
                            )
                            d_users = domain_users_map.get(d_c, [])
                            if d_users:
                                for u_idx, u_item in enumerate(d_users):
                                    new_records.append({
                                        "ip": d_ip if u_idx == 0 else "",
                                        "effective_ip": d_ip,
                                        "hostname": d_helo if u_idx == 0 else "",
                                        "effective_hostname": d_helo,
                                        "domain": d_c if u_idx == 0 else "",
                                        "effective_domain": d_c,
                                        "email_id": u_item["email"],
                                        "user_name": u_item.get("username") or u_item["email"].split("@", 1)[0],
                                        "email_password": u_item.get("password") or "DemoOnlyChangeMe",
                                    })
                            else:
                                # Preserve existing records for this domain
                                dom_recs = [
                                    r for r in s_obj.get("records", [])
                                    if _norm_lower(r.get("effective_domain") or r.get("domain")) == d_c
                                ]
                                if dom_recs:
                                    new_records.extend(dom_recs)
                                else:
                                    new_records.append({
                                        "ip": d_ip,
                                        "effective_ip": d_ip,
                                        "hostname": d_helo,
                                        "effective_hostname": d_helo,
                                        "domain": d_c,
                                        "effective_domain": d_c,
                                        "email_id": f"admin@{d_c}",
                                        "user_name": "admin",
                                        "email_password": _norm(s_obj.get("ssh_password")) or "DemoOnlyChangeMe",
                                    })
                    else:
                        new_records = list(s_obj.get("records", []))

                    _write_server_records_to_worksheet(
                        ws=ws,
                        is_smtp_sheet=is_smtp,
                        server_meta=s_obj,
                        records_to_write=new_records,
                        original_row_indices=orig_indices,
                        remark_override=norm_status,
                    )
                    server_sheet_updated = True

        if server_sheet_updated:
            wb_srv.save(str(server_sheet_path))
        wb_srv.close()

    # ==========================================================================
    # 2. Update Domains Sheet (Domains_Details_Main_Demo.xlsx)
    # ==========================================================================
    domains_updated_count = 0
    if moved_domains_set and target_server_name:
        dom_sheet_path = ensure_domains_workbook_exists(get_resolved_domains_path(domains_path))
        if dom_sheet_path.exists():
            create_safe_domains_backup(dom_sheet_path)
            wb_dom = openpyxl.load_workbook(str(dom_sheet_path))
            where_used_label = (
                new_server_name
                if (new_server_name and "(" in new_server_name and ")" in new_server_name)
                else target_server_name
            )
            for s_name in wb_dom.sheetnames:
                ws_d = wb_dom[s_name]
                for r_idx in range(2, (ws_d.max_row or 1) + 1):
                    d_val = _norm_lower(serialize_domains_cell_value(ws_d.cell(r_idx, 5).value))
                    if d_val in moved_domains_set:
                        ws_d.cell(r_idx, 7).value = where_used_label
                        domains_updated_count += 1
            if domains_updated_count > 0:
                wb_dom.save(str(dom_sheet_path))
            wb_dom.close()

    # ==========================================================================
    # 3. Update Users Sheet (Server_Users_Details_Main_Demo.xlsx)
    # ==========================================================================
    users_updated_count = 0
    users_added_count = 0
    if moved_domains_set and target_server_name:
        usr_sheet_path = ensure_users_workbook_exists(get_resolved_users_path(users_path))
        if usr_sheet_path.exists():
            create_safe_users_backup(usr_sheet_path)
            wb_usr = openpyxl.load_workbook(str(usr_sheet_path))
            smtp_sheet_name = "SMTP Users"
            if smtp_sheet_name not in wb_usr.sheetnames:
                ws_u = wb_usr.create_sheet(title=smtp_sheet_name)
                for c_idx, h_val in enumerate(DEFAULT_SHEET_HEADERS[smtp_sheet_name], start=1):
                    ws_u.cell(row=1, column=c_idx, value=h_val)
            else:
                ws_u = wb_usr[smtp_sheet_name]

            # Build expected user map for moved domains
            expected_users_by_email: Dict[str, Dict[str, str]] = {}
            for d_c in moved_domains_list:
                for u_item in domain_users_map.get(d_c, []):
                    em_str = _norm(u_item.get("email"))
                    if em_str:
                        expected_users_by_email[em_str.lower()] = {
                            "email": em_str,
                            "password": _norm(u_item.get("password")) or "DemoOnlyChangeMe",
                        }

            seen_emails_in_sheet: Set[str] = set()
            duplicate_rows_to_delete: List[int] = []

            for r_idx in range(2, (ws_u.max_row or 1) + 1):
                u_val = _norm(serialize_users_cell_value(ws_u.cell(r_idx, 1).value))
                if not u_val or "@" not in u_val:
                    continue
                u_low = u_val.lower()
                u_dom = u_low.split("@", 1)[1].strip()
                if u_dom in moved_domains_set:
                    if u_low in seen_emails_in_sheet:
                        duplicate_rows_to_delete.append(r_idx)
                    else:
                        seen_emails_in_sheet.add(u_low)
                        # Update Sr. No. (col 3), Server Provider (col 4), Account Type (col 5)
                        ws_u.cell(r_idx, 3).value = target_server_name
                        ws_u.cell(r_idx, 4).value = target_provider
                        if not _norm(ws_u.cell(r_idx, 5).value):
                            ws_u.cell(r_idx, 5).value = "SMTP"
                        if u_low in expected_users_by_email:
                            cur_pwd = _norm(serialize_users_cell_value(ws_u.cell(r_idx, 2).value))
                            new_pwd = expected_users_by_email[u_low]["password"]
                            if new_pwd and (not cur_pwd or cur_pwd != new_pwd):
                                ws_u.cell(r_idx, 2).value = new_pwd
                        users_updated_count += 1

            # Delete any duplicate rows for moved domains in reverse order
            for del_r in sorted(duplicate_rows_to_delete, reverse=True):
                ws_u.delete_rows(del_r, 1)

            # Append any new users from the new SMTP server for moved domains that weren't in SMTP Users yet
            if is_target_smtp:
                for em_low, u_info in expected_users_by_email.items():
                    if em_low not in seen_emails_in_sheet:
                        next_r = (ws_u.max_row or 1) + 1
                        ws_u.cell(next_r, 1).value = u_info["email"]
                        ws_u.cell(next_r, 2).value = u_info["password"]
                        ws_u.cell(next_r, 3).value = target_server_name
                        ws_u.cell(next_r, 4).value = target_provider
                        ws_u.cell(next_r, 5).value = "SMTP"
                        seen_emails_in_sheet.add(em_low)
                        users_added_count += 1

            if users_updated_count > 0 or users_added_count > 0 or duplicate_rows_to_delete:
                wb_usr.save(str(usr_sheet_path))
            wb_usr.close()

    reloaded_excel = load_excel_workbook_data(excel_path)
    reloaded_domains = load_domains_workbook_data(domains_path)
    reloaded_users = load_users_workbook_data(users_path)

    return {
        "status": "success",
        "target_server_name": target_server_name,
        "target_provider": target_provider,
        "new_status": norm_status,
        "moved_domains": moved_domains_list,
        "removed_from_old_servers": removed_from_old_servers,
        "old_servers_cleaned": removed_from_old_servers,
        "server_sheet_updated": server_sheet_updated,
        "domains_updated_count": domains_updated_count,
        "users_updated_count": users_updated_count,
        "users_added_count": users_added_count,
        "excel_data": reloaded_excel,
        "domains_data": reloaded_domains,
        "users_data": reloaded_users,
    }


def sync_all_sheets_after_user_add(
    sheet_name: str,
    row_data: Dict[str, Any],
    excel_path: Optional[str] = None,
    domains_path: Optional[str] = None,
    users_path: Optional[str] = None,
) -> Dict[str, Any]:
    """
    When a user is added to Users Sheet, sync to Server Sheet and Domains Sheet:
    1. If a server is specified, add user under that domain in Server Sheet.
    2. In Domains Sheet, ensure 'Where used' is set to that server if not already set.
    """
    email = _norm(row_data.get("Users"))
    password = _norm(row_data.get("Password")) or "DemoOnlyChangeMe"
    server_name = _norm(row_data.get("Sr. No."))
    provider = _norm(row_data.get("Server Provider"))

    if email and "@" in email and server_name:
        username, domain = email.split("@", 1)
        domain = domain.strip().lower()
        username = username.strip()

        # 1. Update Server Sheet
        srv_file = ensure_workbook_exists(get_resolved_path(excel_path))
        if srv_file.exists():
            create_safe_backup(srv_file)
            wb_srv = openpyxl.load_workbook(str(srv_file))
            excel_data = load_excel_workbook_data(excel_path)
            target_srv = None
            for s in excel_data.get("all_servers", []):
                if _is_same_server(s, new_server_name=server_name):
                    target_srv = s
                    break

            if target_srv:
                ws_name = target_srv.get("sheet_name")
                if ws_name in wb_srv.sheetnames:
                    ws = wb_srv[ws_name]
                    is_smtp = "smtp" in ws_name.lower()
                    existing_recs = list(target_srv.get("records", []))
                    already_exists = any(
                        _norm_lower(r.get("email_id")) == email.lower()
                        for r in existing_recs
                    )
                    if not already_exists:
                        s_ip = _norm(target_srv.get("ip"))
                        s_host = _norm(target_srv.get("hostname") or f"mail.{domain}")
                        orig_indices = [
                            int(r["row_index"]) for r in existing_recs if r.get("row_index")
                        ]
                        if not orig_indices:
                            orig_indices = [int(target_srv.get("start_row") or 2)]

                        # If the server only had empty/placeholder records, replace it
                        if len(existing_recs) == 1 and not existing_recs[0].get("email_id") and not existing_recs[0].get("domain"):
                            existing_recs = []

                        existing_recs.append({
                            "ip": s_ip,
                            "effective_ip": s_ip,
                            "hostname": s_host,
                            "effective_hostname": s_host,
                            "domain": domain,
                            "effective_domain": domain,
                            "email_id": email,
                            "user_name": username,
                            "email_password": password,
                        })

                        _write_server_records_to_worksheet(
                            ws=ws,
                            is_smtp_sheet=is_smtp,
                            server_meta=target_srv,
                            records_to_write=existing_recs,
                            original_row_indices=orig_indices,
                            remark_override=_norm(target_srv.get("remark")) or "Done",
                        )
                        wb_srv.save(str(srv_file))
            wb_srv.close()

        # 2. Update Domains Sheet Where Used if needed
        dom_file = ensure_domains_workbook_exists(get_resolved_domains_path(domains_path))
        if dom_file.exists():
            create_safe_domains_backup(dom_file)
            wb_dom = openpyxl.load_workbook(str(dom_file))
            dom_updated = False
            where_used_val = f"{server_name} ({provider})" if provider and provider.lower() not in server_name.lower() else server_name
            for s_name in wb_dom.sheetnames:
                ws_d = wb_dom[s_name]
                for r_idx in range(2, (ws_d.max_row or 1) + 1):
                    d_val = _norm_lower(serialize_domains_cell_value(ws_d.cell(r_idx, 5).value))
                    if d_val == domain:
                        cur_used = _norm(serialize_domains_cell_value(ws_d.cell(r_idx, 7).value))
                        if not cur_used or cur_used in ("—", "-"):
                            ws_d.cell(r_idx, 7).value = where_used_val
                            dom_updated = True
            if dom_updated:
                wb_dom.save(str(dom_file))
            wb_dom.close()

    return {
        "excel_data": load_excel_workbook_data(excel_path),
        "domains_data": load_domains_workbook_data(domains_path),
        "users_data": load_users_workbook_data(users_path),
    }


def sync_all_sheets_after_user_edit(
    sheet_name: str,
    row_index: int,
    old_row_data: Dict[str, Any],
    updated_fields: Dict[str, Any],
    excel_path: Optional[str] = None,
    domains_path: Optional[str] = None,
    users_path: Optional[str] = None,
) -> Dict[str, Any]:
    """
    When a user row is edited in Users Sheet, sync changes to Server Sheet and Domains Sheet.
    Handles server transfers, password updates, and email changes.
    """
    old_email = _norm(old_row_data.get("user") or old_row_data.get("Users"))
    new_email = _norm(updated_fields.get("Users") or old_email)
    old_server = _norm(old_row_data.get("server_name") or old_row_data.get("Sr. No."))
    new_server = _norm(updated_fields.get("Sr. No.") or old_server)
    old_pwd = _norm(old_row_data.get("password") or old_row_data.get("Password"))
    new_pwd = _norm(updated_fields.get("Password") or old_pwd)
    provider = _norm(updated_fields.get("Server Provider") or old_row_data.get("server_provider"))

    server_changed = bool(old_server and new_server and not _is_same_server({"server_name": old_server}, new_server_name=new_server))
    email_changed = bool(old_email and new_email and old_email.lower() != new_email.lower())
    pwd_changed = bool(old_pwd and new_pwd and old_pwd != new_pwd)

    if server_changed or email_changed or pwd_changed:
        srv_file = ensure_workbook_exists(get_resolved_path(excel_path))
        if srv_file.exists():
            create_safe_backup(srv_file)
            wb_srv = openpyxl.load_workbook(str(srv_file))
            excel_data = load_excel_workbook_data(excel_path)
            all_servers = excel_data.get("all_servers", [])

            # Handle server move
            if server_changed:
                # 1. Remove user from old server in Server Sheet
                for s in all_servers:
                    if _is_same_server(s, new_server_name=old_server):
                        ws_name = s.get("sheet_name")
                        if ws_name in wb_srv.sheetnames:
                            ws = wb_srv[ws_name]
                            is_smtp = "smtp" in ws_name.lower()
                            recs = [r for r in s.get("records", []) if _norm_lower(r.get("email_id")) != old_email.lower()]
                            orig_indices = [int(r["row_index"]) for r in s.get("records", []) if r.get("row_index")]
                            if not orig_indices:
                                orig_indices = [int(s.get("start_row") or 2)]
                            _write_server_records_to_worksheet(
                                ws=ws,
                                is_smtp_sheet=is_smtp,
                                server_meta=s,
                                records_to_write=recs,
                                original_row_indices=orig_indices,
                                remark_override=_norm(s.get("remark")) or "Done",
                            )

                # 2. Add user to new server in Server Sheet
                for s in all_servers:
                    if _is_same_server(s, new_server_name=new_server):
                        ws_name = s.get("sheet_name")
                        if ws_name in wb_srv.sheetnames:
                            ws = wb_srv[ws_name]
                            is_smtp = "smtp" in ws_name.lower()
                            recs = list(s.get("records", []))
                            domain = new_email.split("@", 1)[1].strip().lower() if "@" in new_email else ""
                            username = new_email.split("@", 1)[0].strip() if "@" in new_email else "admin"
                            orig_indices = [int(r["row_index"]) for r in recs if r.get("row_index")]
                            if not orig_indices:
                                orig_indices = [int(s.get("start_row") or 2)]
                            s_ip = _norm(s.get("ip"))
                            s_host = _norm(s.get("hostname") or f"mail.{domain}")

                            if len(recs) == 1 and not recs[0].get("email_id") and not recs[0].get("domain"):
                                recs = []

                            recs.append({
                                "ip": s_ip,
                                "effective_ip": s_ip,
                                "hostname": s_host,
                                "effective_hostname": s_host,
                                "domain": domain,
                                "effective_domain": domain,
                                "email_id": new_email,
                                "user_name": username,
                                "email_password": new_pwd,
                            })
                            _write_server_records_to_worksheet(
                                ws=ws,
                                is_smtp_sheet=is_smtp,
                                server_meta=s,
                                records_to_write=recs,
                                original_row_indices=orig_indices,
                                remark_override=_norm(s.get("remark")) or "Done",
                            )

            elif email_changed or pwd_changed:
                target_server = new_server or old_server
                for s in all_servers:
                    if not target_server or _is_same_server(s, new_server_name=target_server):
                        ws_name = s.get("sheet_name")
                        if ws_name in wb_srv.sheetnames:
                            ws = wb_srv[ws_name]
                            is_smtp = "smtp" in ws_name.lower()
                            recs = list(s.get("records", []))
                            matched = False
                            for r in recs:
                                if _norm_lower(r.get("email_id")) == old_email.lower():
                                    if email_changed:
                                        r["email_id"] = new_email
                                        r["user_name"] = new_email.split("@", 1)[0] if "@" in new_email else r.get("user_name")
                                    if pwd_changed:
                                        r["email_password"] = new_pwd
                                    matched = True
                            if matched:
                                orig_indices = [int(r["row_index"]) for r in s.get("records", []) if r.get("row_index")]
                                if not orig_indices:
                                    orig_indices = [int(s.get("start_row") or 2)]
                                _write_server_records_to_worksheet(
                                    ws=ws,
                                    is_smtp_sheet=is_smtp,
                                    server_meta=s,
                                    records_to_write=recs,
                                    original_row_indices=orig_indices,
                                    remark_override=_norm(s.get("remark")) or "Done",
                                )

            wb_srv.save(str(srv_file))
            wb_srv.close()

    return {
        "excel_data": load_excel_workbook_data(excel_path),
        "domains_data": load_domains_workbook_data(domains_path),
        "users_data": load_users_workbook_data(users_path),
    }


def sync_all_sheets_after_user_delete(
    sheet_name: str,
    deleted_email: str,
    server_name: str = "",
    excel_path: Optional[str] = None,
    domains_path: Optional[str] = None,
    users_path: Optional[str] = None,
) -> Dict[str, Any]:
    """When a user is deleted from Users Sheet, remove from Server Sheet as well."""
    if deleted_email:
        srv_file = ensure_workbook_exists(get_resolved_path(excel_path))
        if srv_file.exists():
            create_safe_backup(srv_file)
            wb_srv = openpyxl.load_workbook(str(srv_file))
            excel_data = load_excel_workbook_data(excel_path)
            for s in excel_data.get("all_servers", []):
                if not server_name or _is_same_server(s, new_server_name=server_name):
                    recs = [r for r in s.get("records", []) if _norm_lower(r.get("email_id")) == deleted_email.lower()]
                    if recs:
                        ws_name = s.get("sheet_name")
                        if ws_name in wb_srv.sheetnames:
                            ws = wb_srv[ws_name]
                            is_smtp = "smtp" in ws_name.lower()
                            remaining_recs = [r for r in s.get("records", []) if _norm_lower(r.get("email_id")) != deleted_email.lower()]
                            orig_indices = [int(r["row_index"]) for r in s.get("records", []) if r.get("row_index")]
                            if not orig_indices:
                                orig_indices = [int(s.get("start_row") or 2)]
                            _write_server_records_to_worksheet(
                                ws=ws,
                                is_smtp_sheet=is_smtp,
                                server_meta=s,
                                records_to_write=remaining_recs,
                                original_row_indices=orig_indices,
                                remark_override=_norm(s.get("remark")) or "Done",
                            )
            wb_srv.save(str(srv_file))
            wb_srv.close()

    return {
        "excel_data": load_excel_workbook_data(excel_path),
        "domains_data": load_domains_workbook_data(domains_path),
        "users_data": load_users_workbook_data(users_path),
    }


def sync_all_sheets_after_add_server(
    sheet_name: str,
    server_data: Dict[str, Any],
    excel_path: Optional[str] = None,
    domains_path: Optional[str] = None,
    users_path: Optional[str] = None,
) -> Dict[str, Any]:
    """
    When a server is added to Server Sheet, sync its domains to Domains Sheet (Where used)
    and sync its users to Users Sheet (SMTP Users).
    """
    server_name = _norm(server_data.get("server_name") or server_data.get("sr_no"))
    provider = _norm(server_data.get("provider") or server_data.get("server_provider"))
    domains_list = list(server_data.get("domains_list") or [])
    for d_key in ("domain", "domains"):
        val_d = server_data.get(d_key)
        if val_d and val_d not in domains_list:
            domains_list.append(val_d)
    domain_rows = list(server_data.get("domain_rows") or server_data.get("records") or [])
    for r in domain_rows:
        r_dom = r.get("domains") or r.get("domain")
        if r_dom and r_dom not in domains_list:
            domains_list.append(r_dom)
    if not domain_rows and server_data.get("email_id"):
        domain_rows = [{
            "email_id": server_data.get("email_id"),
            "email_password": server_data.get("email_password") or server_data.get("password") or "DemoOnlyChangeMe"
        }]

    # 1. Update Domains Sheet
    if domains_list and server_name:
        dom_file = ensure_domains_workbook_exists(get_resolved_domains_path(domains_path))
        if dom_file.exists():
            create_safe_domains_backup(dom_file)
            wb_dom = openpyxl.load_workbook(str(dom_file))
            dom_updated = False
            where_used_val = f"{server_name} ({provider})" if provider and provider.lower() not in server_name.lower() else server_name
            dom_set = {_norm_lower(d) for d in domains_list if d and _norm_lower(d) not in ("—", "-")}
            for s_name in wb_dom.sheetnames:
                ws_d = wb_dom[s_name]
                for r_idx in range(2, (ws_d.max_row or 1) + 1):
                    d_val = _norm_lower(serialize_domains_cell_value(ws_d.cell(r_idx, 5).value))
                    if d_val in dom_set:
                        ws_d.cell(r_idx, 7).value = where_used_val
                        dom_updated = True
            if dom_updated:
                wb_dom.save(str(dom_file))
            wb_dom.close()

    # 2. Update Users Sheet
    if domain_rows and server_name:
        usr_file = ensure_users_workbook_exists(get_resolved_users_path(users_path))
        if usr_file.exists():
            create_safe_users_backup(usr_file)
            wb_usr = openpyxl.load_workbook(str(usr_file))
            smtp_sheet = "SMTP Users"
            if smtp_sheet not in wb_usr.sheetnames:
                ws_u = wb_usr.create_sheet(title=smtp_sheet)
                for c_idx, h in enumerate(DEFAULT_SHEET_HEADERS[smtp_sheet], start=1):
                    ws_u.cell(row=1, column=c_idx, value=h)
            else:
                ws_u = wb_usr[smtp_sheet]

            existing_emails = set()
            for r_idx in range(2, (ws_u.max_row or 1) + 1):
                em = _norm_lower(serialize_users_cell_value(ws_u.cell(r_idx, 1).value))
                if em:
                    existing_emails.add(em)

            usr_added = False
            for r in domain_rows:
                email = _norm(r.get("email_id"))
                pwd = _norm(r.get("email_password")) or "DemoOnlyChangeMe"
                if email and "@" in email and email.lower() not in existing_emails:
                    next_r = (ws_u.max_row or 1) + 1
                    ws_u.cell(next_r, 1).value = email
                    ws_u.cell(next_r, 2).value = pwd
                    ws_u.cell(next_r, 3).value = server_name
                    ws_u.cell(next_r, 4).value = provider
                    ws_u.cell(next_r, 5).value = "SMTP"
                    existing_emails.add(email.lower())
                    usr_added = True

            if usr_added:
                wb_usr.save(str(usr_file))
            wb_usr.close()

    return {
        "excel_data": load_excel_workbook_data(excel_path),
        "domains_data": load_domains_workbook_data(domains_path),
        "users_data": load_users_workbook_data(users_path),
    }


def sync_domains_batch_edits(
    edits: List[Dict[str, Any]],
    excel_path: Optional[str] = None,
    domains_path: Optional[str] = None,
    users_path: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Inspect batch edits saved to Domains Sheet. If 'Where used' (col 7) changed,
    trigger domain migration across Server Sheet and Users Sheet.
    """
    dom_data = load_domains_workbook_data(domains_path)
    domains_by_row: Dict[int, str] = {}
    for d in dom_data.get("all_domains", []):
        r_idx = d.get("row_index")
        if r_idx and d.get("domain"):
            domains_by_row[int(r_idx)] = d["domain"]

    for edit in edits:
        c = int(edit.get("col") or 0)
        r = int(edit.get("row") or 0)
        val = _norm(edit.get("value"))
        if c == 7 and r in domains_by_row:
            domain_name = domains_by_row[r]
            if val and val not in ("—", "-"):
                update_all_sheets_after_domain_move(
                    domains=[domain_name],
                    new_server_name=val,
                    excel_path=excel_path,
                    domains_path=domains_path,
                    users_path=users_path,
                )

    return {
        "excel_data": load_excel_workbook_data(excel_path),
        "domains_data": load_domains_workbook_data(domains_path),
        "users_data": load_users_workbook_data(users_path),
    }


def sync_users_batch_edits(
    edits: List[Dict[str, Any]],
    excel_path: Optional[str] = None,
    domains_path: Optional[str] = None,
    users_path: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Inspect batch edits saved to Users Sheet. If Server Name (col 3), Password (col 2),
    or Email (col 1) changed, sync to Server Sheet.
    """
    users_data = load_users_workbook_data(users_path)
    smtp_rows = users_data.get("sheets", {}).get("SMTP Users", {}).get("rows", [])
    row_map: Dict[int, Dict[str, Any]] = {int(r["row_index"]): r for r in smtp_rows if r.get("row_index")}

    for edit in edits:
        c = int(edit.get("col") or 0)
        r = int(edit.get("row") or 0)
        val = _norm(edit.get("value"))
        s_name = edit.get("sheet_name", "SMTP Users")

        if "smtp" in s_name.lower() and r in row_map:
            u_obj = row_map[r]
            u_email = _norm(u_obj.get("user"))
            # Col 3 is Sr. No. (server name)
            if c == 3 and val:
                sync_all_sheets_after_user_edit(
                    sheet_name=s_name,
                    row_index=r,
                    old_row_data=u_obj,
                    updated_fields={"Sr. No.": val, "Users": u_email},
                    excel_path=excel_path,
                    domains_path=domains_path,
                    users_path=users_path,
                )
            # Col 2 is Password
            elif c == 2 and val:
                sync_all_sheets_after_user_edit(
                    sheet_name=s_name,
                    row_index=r,
                    old_row_data=u_obj,
                    updated_fields={"Password": val, "Users": u_email},
                    excel_path=excel_path,
                    domains_path=domains_path,
                    users_path=users_path,
                )

    return {
        "excel_data": load_excel_workbook_data(excel_path),
        "domains_data": load_domains_workbook_data(domains_path),
        "users_data": load_users_workbook_data(users_path),
    }


def sync_excel_batch_edits(
    edits: List[Dict[str, Any]],
    excel_path: Optional[str] = None,
    domains_path: Optional[str] = None,
    users_path: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Inspect batch edits saved to Server Sheet. If domain (col 9), email (col 10),
    or password (col 12) changed in SMTP Servers, sync to Domains Sheet and Users Sheet.
    """
    excel_data = load_excel_workbook_data(excel_path)
    server_by_row: Dict[int, Dict[str, Any]] = {}
    for s in excel_data.get("all_servers", []):
        for rec in s.get("records", []):
            if rec.get("row_index"):
                server_by_row[int(rec["row_index"])] = s

    for edit in edits:
        c = int(edit.get("col") or 0)
        r = int(edit.get("row") or 0)
        val = _norm(edit.get("value"))
        s_obj = server_by_row.get(r)
        if s_obj:
            s_name = _norm(s_obj.get("server_name"))
            s_prov = _norm(s_obj.get("provider"))
            # Col 9 is domain
            if c == 9 and val:
                # Update Domains Sheet Where used
                dom_file = ensure_domains_workbook_exists(get_resolved_domains_path(domains_path))
                if dom_file.exists():
                    create_safe_domains_backup(dom_file)
                    wb_dom = openpyxl.load_workbook(str(dom_file))
                    where_val = f"{s_name} ({s_prov})" if s_prov and s_prov.lower() not in s_name.lower() else s_name
                    dom_up = False
                    for sheet in wb_dom.sheetnames:
                        ws_d = wb_dom[sheet]
                        for r_idx in range(2, (ws_d.max_row or 1) + 1):
                            d_val = _norm_lower(serialize_domains_cell_value(ws_d.cell(r_idx, 5).value))
                            if d_val == val.lower():
                                ws_d.cell(r_idx, 7).value = where_val
                                dom_up = True
                    if dom_up:
                        wb_dom.save(str(dom_file))
                    wb_dom.close()

    return {
        "excel_data": load_excel_workbook_data(excel_path),
        "domains_data": load_domains_workbook_data(domains_path),
        "users_data": load_users_workbook_data(users_path),
    }
