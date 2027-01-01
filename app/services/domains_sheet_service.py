import os
import io
import shutil
import datetime
from pathlib import Path
from typing import Dict, Any, List, Optional
import openpyxl
from openpyxl.utils import get_column_letter

# Project root and path definitions
PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
PROJECT_DOMAINS_PATH = PROJECT_ROOT / "Domains_Details_Main_Demo.xlsx"
EXTERNAL_DOMAINS_PATH = Path(r"C:\Demo\New folder\Marketing Stratergy 2026\Domains_Details_Main_Demo.xlsx")
DEFAULT_DOMAINS_PATH = str(PROJECT_DOMAINS_PATH)

STANDARD_DOMAINS_HEADERS = [
    "Website", "email", "username", "password", "domain", "source_domain", "Where used", "Phone No", "price", "Purchase date"
]

def get_resolved_domains_path(custom_path: Optional[str] = None) -> Path:
    """Resolve file path, prioritizing custom path, project copy, or external path."""
    if custom_path and custom_path.strip():
        return Path(custom_path.strip().strip('"').strip("'"))
    
    if PROJECT_DOMAINS_PATH.exists():
        return PROJECT_DOMAINS_PATH
    if EXTERNAL_DOMAINS_PATH.exists():
        return EXTERNAL_DOMAINS_PATH
    return PROJECT_DOMAINS_PATH

def ensure_domains_workbook_exists(path: Path) -> Path:
    """Ensure the target workbook exists on disk, copying from backup if needed."""
    if path.exists():
        return path
    
    if EXTERNAL_DOMAINS_PATH.exists() and path != EXTERNAL_DOMAINS_PATH:
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(EXTERNAL_DOMAINS_PATH, path)
            if path.exists():
                return path
        except Exception:
            pass

    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "Sheet1"
        for c_idx, h in enumerate(STANDARD_DOMAINS_HEADERS, start=1):
            ws.cell(row=1, column=c_idx, value=h)
        wb.save(str(path))
        wb.close()
        return path
    except Exception:
        return path

def serialize_domains_cell_value(val: Any) -> str:
    """Convert openpyxl cell value into clean displayable and editable string."""
    if val is None:
        return ""
    if isinstance(val, (datetime.datetime, datetime.date)):
        return val.strftime("%Y-%m-%d")
    return str(val).strip()

def create_safe_domains_backup(file_path: Path) -> Optional[Path]:
    """Create a .bak copy of the target Excel file before write operations."""
    if not file_path.exists():
        return None
    try:
        backup_dir = file_path.parent / ".backups"
        backup_dir.mkdir(parents=True, exist_ok=True)
        timestamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
        backup_file = backup_dir / f"{file_path.stem}_{timestamp}.xlsx"
        shutil.copy2(file_path, backup_file)
        return backup_file
    except Exception:
        return None

def extract_domain_server_and_provider(lookup_match: Optional[Dict[str, Any]], where_used_excel: Any) -> tuple:
    """
    Returns (server_name, provider, server_used_type, display_where_used)
    server_name: Server name only (e.g., 'Server 1', 'Testing Server 13', 'Google Workspace', 'Zoho')
    provider: Provider only (e.g., 'Bulk Server(OVH)', 'vsys 5', 'OVH', 'Google', 'Zoho')
    """
    import re
    if lookup_match:
        srv = lookup_match.get("raw_server_name") or lookup_match.get("server_name") or ""
        prov = lookup_match.get("provider") or ""
        stype = lookup_match.get("server_type") or "SMTP"
        disp = lookup_match.get("full_server_label") or (f"{srv} ({prov})" if prov else srv)
        return srv, prov, stype, disp

    if not where_used_excel:
        return "", "", "", ""

    wu = str(where_used_excel).strip()
    wu_low = wu.lower()

    if "workspace" in wu_low:
        return "Google Workspace", "Google", "Google Workspace", "Google Workspace"
    elif "zoho" in wu_low:
        return "Zoho", "Zoho", "Zoho", "Zoho"
    elif "microsoft" in wu_low or "365" in wu_low or "m365" in wu_low or "office" in wu_low:
        return "Microsoft 365", "Microsoft", "Microsoft 365", "Microsoft 365"
    elif wu_low == "issue":
        return "Issue", "", "", "Issue"
    elif wu_low.startswith("server "):
        m = re.match(r'^(server\s+\d+)', wu, re.I)
        srv = m.group(1).title() if m else wu
        prov = ""
        if "(" in wu and ")" in wu:
            prov = wu[wu.find("(") + 1 : wu.rfind(")")].strip()
        return srv, prov, "SMTP", wu
    elif wu_low.startswith("testing server"):
        m = re.match(r'^(testing\s+server\s*\d*)', wu, re.I)
        srv = m.group(1).title() if m else wu
        prov = ""
        if "(" in wu and ")" in wu:
            prov = wu[wu.find("(") + 1 : wu.rfind(")")].strip()
        return srv, prov, "Testing", wu
    else:
        # Domain is not attached to any server in Server Sheet and not an external mail service
        return "", "", "", ""

def build_server_sheet_domain_index(server_file_path: Optional[str] = None) -> Dict[str, Dict[str, Any]]:
    """
    Search Server_Details_Main_Demo.xlsx across all sheets (SMTP, Testing, Fetching)
    and index all domains to their assigned server type and formatted server name.
    """
    domain_map: Dict[str, Dict[str, Any]] = {}
    try:
        from app.services.excel_sheet_service import load_excel_workbook_data
        server_data = load_excel_workbook_data(server_file_path)
        all_servers = server_data.get("all_servers", [])

        for s in all_servers:
            s_name = s.get("server_name", "")
            provider = s.get("provider", "")
            full_server_label = f"{s_name} ({provider})" if provider else s_name
            sheet = s.get("sheet_name", "")
            
            server_type = (
                "SMTP" if "smtp" in sheet.lower() else
                "Testing" if "testing" in sheet.lower() else
                "Fetching" if "fetching" in sheet.lower() else
                "SMTP"
            )

            # 1. Primary domain
            p_dom = (s.get("domain") or "").strip().lower()
            if p_dom and p_dom != "—" and p_dom != "-":
                domain_map[p_dom] = {
                    "server_name": s_name,
                    "raw_server_name": s_name,
                    "provider": provider,
                    "full_server_label": full_server_label,
                    "server_type": server_type,
                    "server_id": s.get("server_id"),
                    "ip": s.get("ip") or "",
                    "sheet_name": sheet
                }

            # 2. Domains list
            for d in s.get("domains_list", []):
                d_clean = (d or "").strip().lower()
                if d_clean and d_clean != "—" and d_clean != "-":
                    domain_map[d_clean] = {
                        "server_name": s_name,
                        "raw_server_name": s_name,
                        "provider": provider,
                        "full_server_label": full_server_label,
                        "server_type": server_type,
                        "server_id": s.get("server_id"),
                        "ip": s.get("ip") or "",
                        "sheet_name": sheet
                    }

            # 3. Child records
            for r in s.get("records", []):
                r_dom = (r.get("effective_domain") or r.get("domain") or "").strip().lower()
                if r_dom and r_dom != "—" and r_dom != "-":
                    domain_map[r_dom] = {
                        "server_name": s_name,
                        "raw_server_name": s_name,
                        "provider": provider,
                        "full_server_label": full_server_label,
                        "server_type": server_type,
                        "server_id": s.get("server_id"),
                        "ip": r.get("effective_ip") or s.get("ip") or "",
                        "sheet_name": sheet
                    }
    except Exception as e:
        print(f"Warning: Failed to build server sheet domain index: {e}")

    return domain_map

def get_fallback_domains_workbook_data(path: Path, error_msg: str = "") -> Dict[str, Any]:
    """Fallback interactive data so the Domains Sheet UI never locks up."""
    headers = []
    for c, h_text in enumerate(STANDARD_DOMAINS_HEADERS, start=1):
        col_letter = get_column_letter(c)
        headers.append({
            "col_index": c,
            "col_letter": col_letter,
            "header_name": h_text,
            "key": f"col_{c}"
        })

    return {
        "file_path": str(path),
        "file_name": path.name,
        "last_modified": "Interactive In-Memory Mode",
        "file_size_kb": 0,
        "sheet_names": ["Sheet1"],
        "headers": headers,
        "raw_headers": STANDARD_DOMAINS_HEADERS,
        "accounts": [],
        "all_domains": [],
        "summary": {
            "total_accounts": 0,
            "total_domains": 0,
            "total_assigned_smtp": 0,
            "total_assigned_testing": 0,
            "total_assigned_fetching": 0,
            "total_unassigned": 0,
            "registrars_count": 0,
            "registrars": []
        },
        "is_fallback": True,
        "offline_warning": error_msg or "Domains Excel file not accessible on disk. Running in interactive mode."
    }

def load_domains_workbook_data(custom_path: Optional[str] = None) -> Dict[str, Any]:
    """
    Load Domains_Details_Main_Demo.xlsx from disk, parse account groups and domains,
    and automatically resolve Server Used and Server Name lookups from Server Sheet.
    """
    path = get_resolved_domains_path(custom_path)
    path = ensure_domains_workbook_exists(path)

    if not path.exists():
        return get_fallback_domains_workbook_data(path, f"Excel file not found at: {path}")

    # Build live domain -> server lookup index from Server Sheet
    server_sheet_path = None
    if custom_path:
        p_custom = Path(custom_path)
        for cand in p_custom.parent.glob("Server_Details*.xlsx"):
            server_sheet_path = str(cand)
            break
    server_lookup_index = build_server_sheet_domain_index(server_sheet_path)

    try:
        stat_info = path.stat()
        file_size_kb = round(stat_info.st_size / 1024, 2)
        last_modified = datetime.datetime.fromtimestamp(stat_info.st_mtime).strftime("%Y-%m-%d %H:%M:%S")

        wb = openpyxl.load_workbook(str(path), data_only=True)
        sheet_names = wb.sheetnames or ["Sheet1"]
        sheet_name = sheet_names[0]
        
        accounts_list: List[Dict[str, Any]] = []
        all_domains_list: List[Dict[str, Any]] = []
        all_registrars_set = set()
        sheet_domain_counts: Dict[str, int] = {s: 0 for s in sheet_names}
        sheets_data: Dict[str, Any] = {}

        primary_headers = []
        primary_raw_headers = []

        total_smtp = 0
        total_testing = 0
        total_fetching = 0
        total_unassigned = 0

        for s_idx, s_name in enumerate(sheet_names):
            ws = wb[s_name]
            max_row = ws.max_row or 1
            max_col = max(ws.max_column or 1, len(STANDARD_DOMAINS_HEADERS))

            headers = []
            raw_headers = []
            for c in range(1, max_col + 1):
                h_val = ws.cell(1, c).value
                h_text = str(h_val).strip() if h_val is not None else ""
                if not h_text and c <= len(STANDARD_DOMAINS_HEADERS):
                    h_text = STANDARD_DOMAINS_HEADERS[c - 1]
                col_letter = get_column_letter(c)
                safe_key = h_text.lower().replace(" ", "_").replace(".", "") if h_text else f"col_{c}"
                headers.append({
                    "col_index": c,
                    "col_letter": col_letter,
                    "header_name": h_text if h_text else f"Column {col_letter}",
                    "key": safe_key
                })
                raw_headers.append(h_text)

            if s_idx == 0:
                primary_headers = headers
                primary_raw_headers = raw_headers

            current_account: Optional[Dict[str, Any]] = None
            sheet_domains_list = []

            for r in range(2, max_row + 1):
                cell_vals = [ws.cell(r, c).value for c in range(1, max_col + 1)]
                if not any(v is not None and str(v).strip() != "" for v in cell_vals):
                    continue

                website_val = serialize_domains_cell_value(ws.cell(r, 1).value)
                email_val = serialize_domains_cell_value(ws.cell(r, 2).value)
                username_val = serialize_domains_cell_value(ws.cell(r, 3).value)
                password_val = serialize_domains_cell_value(ws.cell(r, 4).value)
                domain_val = serialize_domains_cell_value(ws.cell(r, 5).value)
                source_domain_val = serialize_domains_cell_value(ws.cell(r, 6).value)
                where_used_excel = serialize_domains_cell_value(ws.cell(r, 7).value)
                phone_val = serialize_domains_cell_value(ws.cell(r, 8).value)
                price_val = serialize_domains_cell_value(ws.cell(r, 9).value)
                purchase_date_val = serialize_domains_cell_value(ws.cell(r, 10).value)

                is_new_account = bool(website_val or (email_val and username_val) or (current_account is None))

                if is_new_account:
                    if current_account is not None:
                        accounts_list.append(current_account)

                    reg_name = website_val or (current_account.get("website") if current_account else "Registrar")
                    if reg_name and reg_name.strip():
                        all_registrars_set.add(reg_name.strip())

                    current_account = {
                        "account_id": f"acc_{len(accounts_list) + 1}",
                        "account_index": len(accounts_list) + 1,
                        "sheet_name": s_name,
                        "start_row": r,
                        "website": website_val or "Registrar",
                        "email": email_val,
                        "username": username_val,
                        "password": password_val,
                        "phone_no": phone_val,
                        "price": price_val,
                        "purchase_date": purchase_date_val,
                        "domains": [],
                        "total_domains": 0,
                        "smtp_count": 0,
                        "testing_count": 0,
                        "fetching_count": 0,
                        "unassigned_count": 0
                    }

                clean_dom = domain_val.strip().lower()
                if clean_dom and clean_dom != "—" and clean_dom != "-":
                    lookup_match = server_lookup_index.get(clean_dom)

                    pure_server, pure_provider, pure_server_type, display_where_used = extract_domain_server_and_provider(
                        lookup_match, where_used_excel
                    )

                    if lookup_match:
                        server_used = lookup_match.get("server_type") or pure_server_type or "SMTP"
                        server_ip = lookup_match.get("ip") or ""
                        server_id = lookup_match.get("server_id")
                        is_assigned = True
                        if server_used == "SMTP":
                            total_smtp += 1
                            if current_account:
                                current_account["smtp_count"] += 1
                        elif server_used == "Testing":
                            total_testing += 1
                            if current_account:
                                current_account["testing_count"] += 1
                        elif server_used == "Fetching":
                            total_fetching += 1
                            if current_account:
                                current_account["fetching_count"] += 1
                    else:
                        server_used = pure_server_type or ""
                        server_ip = ""
                        server_id = None
                        is_assigned = bool(pure_server and pure_server.lower() != "issue")
                        if not is_assigned:
                            total_unassigned += 1
                            if current_account:
                                current_account["unassigned_count"] += 1

                    domain_record = {
                        "row_index": r,
                        "sheet_name": s_name,
                        "website": website_val or (current_account.get("website") if current_account else ""),
                        "email": email_val or (current_account.get("email") if current_account else ""),
                        "username": username_val or (current_account.get("username") if current_account else ""),
                        "password": password_val or (current_account.get("password") if current_account else ""),
                        "domain": domain_val.strip(),
                        "source_domain": source_domain_val.strip(),
                        "server": pure_server,
                        "server_name": pure_server,
                        "provider": pure_provider,
                        "where_used": display_where_used,
                        "where_used_excel": where_used_excel,
                        "server_used": server_used,
                        "server_ip": server_ip,
                        "server_id": server_id,
                        "is_assigned": is_assigned,
                        "phone_no": phone_val or (current_account.get("phone_no") if current_account else ""),
                        "price": price_val or (current_account.get("price") if current_account else ""),
                        "purchase_date": purchase_date_val or (current_account.get("purchase_date") if current_account else ""),
                        "account_website": current_account.get("website") if current_account else "",
                        "account_email": current_account.get("email") if current_account else "",
                        "account_user": current_account.get("username") if current_account else "",
                        "account_pass": current_account.get("password") if current_account else "",
                        "account_row": current_account.get("start_row") if current_account else r
                    }

                    if current_account:
                        current_account["domains"].append(domain_record)
                        current_account["total_domains"] += 1

                    all_domains_list.append(domain_record)
                    sheet_domains_list.append(domain_record)
                    sheet_domain_counts[s_name] = sheet_domain_counts.get(s_name, 0) + 1

            if current_account is not None:
                accounts_list.append(current_account)

            sheets_data[s_name] = {
                "sheet_name": s_name,
                "headers": headers,
                "domains": sheet_domains_list,
                "total_domains": len(sheet_domains_list)
            }

        wb.close()

        total_domains_count = len(all_domains_list)

        if len(sheet_names) > 1:
            # Multi-sheet workbook: Each sheet in the workbook creates a card in Domain Allocation
            groups_list = []
            for s_name in sheet_names:
                cnt = sheet_domain_counts.get(s_name, 0)
                pct = round((cnt / total_domains_count * 100), 1) if total_domains_count > 0 else 0
                groups_list.append({
                    "name": s_name,
                    "count": cnt,
                    "percentage": pct,
                    "key": s_name.lower().replace(" ", "_")
                })
            group_counts = {g["name"]: g["count"] for g in groups_list}
            total_gw = sum(1 for d in all_domains_list if "workspace" in (d.get("where_used") or "").lower() or "workspace" in (d.get("sheet_name") or "").lower())
            total_zoho = sum(1 for d in all_domains_list if "zoho" in (d.get("where_used") or "").lower() or "zoho" in (d.get("sheet_name") or "").lower())
            total_ms365 = sum(1 for d in all_domains_list if "microsoft" in (d.get("where_used") or "").lower() or "365" in (d.get("where_used") or "").lower() or "microsoft" in (d.get("sheet_name") or "").lower())
            total_smtp = sum(1 for d in all_domains_list if (d.get("server_used") == "SMTP" or "smtp" in (d.get("sheet_name") or "").lower()))
            total_testing = sum(1 for d in all_domains_list if (d.get("server_used") == "Testing" or "testing" in (d.get("sheet_name") or "").lower()))
            total_unassigned = sum(1 for d in all_domains_list if not d.get("is_assigned") and not d.get("server_used"))
        else:
            # Single sheet (e.g. Sheet1): categorized dynamically by Where used / Used Server
            group_counts = {}
            for d in all_domains_list:
                wu = (d.get("where_used") or "").strip().lower()
                wue = (d.get("where_used_excel") or "").strip().lower()
                su = (d.get("server_used") or "").strip().lower()
                srv_n = (d.get("server_name") or "").strip().lower()

                if "workspace" in wu or "workspace" in wue or "workspace" in srv_n:
                    grp = "Google Workspace"
                elif "zoho" in wu or "zoho" in wue or "zoho" in srv_n:
                    grp = "Zoho"
                elif "microsoft" in wu or "365" in wu or "m365" in wu or "office" in wu or "microsoft" in wue or "365" in wue or "m365" in wue or "office" in wue or su == "microsoft 365":
                    grp = "Microsoft 365"
                elif su == "testing" or (d.get("is_assigned") and ("testing" in wu or "testing" in wue or "testing" in srv_n)):
                    grp = "Testing"
                elif su == "smtp" or (d.get("is_assigned") and wu != "issue" and srv_n != "issue"):
                    grp = "SMTP"
                elif d.get("is_assigned") and d.get("server_name") and d.get("server_name").strip().lower() != "issue":
                    grp = d.get("server_name").strip()
                else:
                    grp = "Unassigned"

                d["group_name"] = grp
                group_counts[grp] = group_counts.get(grp, 0) + 1

            total_gw = group_counts.get("Google Workspace", 0)
            total_zoho = group_counts.get("Zoho", 0)
            total_ms365 = group_counts.get("Microsoft 365", 0)
            total_smtp = group_counts.get("SMTP", 0)
            total_testing = group_counts.get("Testing", 0)
            total_unassigned = group_counts.get("Unassigned", 0)

            # Dynamic groups list preserves standard order first, then custom groups, with Unassigned at the end
            ordered_keys = ["Google Workspace", "SMTP", "Testing", "Zoho", "Microsoft 365"]
            groups_list = []
            for k in ordered_keys:
                if k in group_counts:
                    cnt = group_counts[k]
                    pct = round((cnt / total_domains_count * 100), 1) if total_domains_count > 0 else 0
                    groups_list.append({
                        "name": k,
                        "count": cnt,
                        "percentage": pct,
                        "key": k.lower().replace(" ", "_")
                    })
            for k, cnt in group_counts.items():
                if k not in ordered_keys and k != "Unassigned":
                    pct = round((cnt / total_domains_count * 100), 1) if total_domains_count > 0 else 0
                    groups_list.append({
                        "name": k,
                        "count": cnt,
                        "percentage": pct,
                        "key": k.lower().replace(" ", "_")
                    })
            if "Unassigned" in group_counts:
                cnt = group_counts["Unassigned"]
                pct = round((cnt / total_domains_count * 100), 1) if total_domains_count > 0 else 0
                groups_list.append({
                    "name": "Unassigned",
                    "count": cnt,
                    "percentage": pct,
                    "key": "unassigned"
                })

        return {
            "file_path": str(path),
            "file_name": path.name,
            "last_modified": last_modified,
            "file_size_kb": file_size_kb,
            "sheet_names": sheet_names,
            "sheet_name": sheet_names[0] if sheet_names else "Sheet1",
            "sheets": sheets_data,
            "max_row": max_row,
            "max_col": max_col,
            "headers": primary_headers,
            "raw_headers": primary_raw_headers,
            "accounts": accounts_list,
            "all_domains": all_domains_list,
            "groups_list": groups_list,
            "groups_dict": group_counts,
            "summary": {
                "total_accounts": len(accounts_list),
                "total_domains": len(all_domains_list),
                "google_workspace_domains": total_gw,
                "zoho_domains": total_zoho,
                "microsoft_365_domains": total_ms365,
                "total_assigned_smtp": total_smtp,
                "smtp_domains": total_smtp,
                "total_assigned_testing": total_testing,
                "testing_domains": total_testing,
                "total_assigned_fetching": total_fetching,
                "total_unassigned": total_unassigned,
                "unassigned_domains": total_unassigned,
                "total_assigned": total_smtp + total_testing + total_fetching + total_gw + total_zoho + total_ms365,
                "registrars_count": len(all_registrars_set),
                "registrars": sorted(list(all_registrars_set)),
                "groups_list": groups_list,
                "groups_dict": group_counts
            },
            "is_fallback": False
        }

    except Exception as e:
        return get_fallback_domains_workbook_data(path, f"Error reading Domains workbook: {str(e)}")

def update_domains_cell(sheet_name: str, row: int, col: int, value: Any, custom_path: Optional[str] = None) -> Dict[str, Any]:
    """Update a single cell in Domains_Details_Main_Demo.xlsx directly on disk."""
    path = get_resolved_domains_path(custom_path)
    path = ensure_domains_workbook_exists(path)

    if not path.exists():
        raise FileNotFoundError(f"Domains Excel file not found at: {path}")

    backup_file = create_safe_domains_backup(path)

    try:
        wb = openpyxl.load_workbook(str(path))
    except PermissionError:
        raise PermissionError(f"File '{path.name}' is locked. Please close Excel and retry.")

    target_sheet = sheet_name if sheet_name in wb.sheetnames else wb.sheetnames[0]
    ws = wb[target_sheet]

    clean_val = None if value is None or str(value).strip() == "" else str(value).strip()
    cell = ws.cell(row=row, column=col)
    old_val = serialize_domains_cell_value(cell.value)
    cell.value = clean_val

    try:
        wb.save(str(path))
        try:
            if EXTERNAL_DOMAINS_PATH.exists() and path.resolve() != EXTERNAL_DOMAINS_PATH.resolve():
                shutil.copy2(str(path), str(EXTERNAL_DOMAINS_PATH))
            elif PROJECT_DOMAINS_PATH.exists() and path.resolve() != PROJECT_DOMAINS_PATH.resolve():
                shutil.copy2(str(path), str(PROJECT_DOMAINS_PATH))
        except Exception:
            pass
    except PermissionError:
        wb.close()
        raise PermissionError(f"Permission denied saving '{path.name}'. Please close Excel and retry.")
    wb.close()

    return {
        "status": "success",
        "sheet_name": target_sheet,
        "row": row,
        "col": col,
        "old_value": old_val,
        "new_value": clean_val or "",
        "backup_created": str(backup_file) if backup_file else None
    }

def update_domains_batch(edits: List[Dict[str, Any]], custom_path: Optional[str] = None) -> Dict[str, Any]:
    """Save a batch of modified cells back to Domains_Details_Main_Demo.xlsx on disk."""
    if not edits:
        return {"status": "success", "updated_count": 0}

    path = get_resolved_domains_path(custom_path)
    path = ensure_domains_workbook_exists(path)

    if not path.exists():
        raise FileNotFoundError(f"Domains Excel file not found at: {path}")

    backup_file = create_safe_domains_backup(path)

    try:
        wb = openpyxl.load_workbook(str(path))
    except PermissionError:
        raise PermissionError(f"File '{path.name}' is locked. Please close Excel and retry.")

    updated_count = 0
    for edit in edits:
        s_name = edit.get("sheet_name") or wb.sheetnames[0]
        if s_name not in wb.sheetnames:
            s_name = wb.sheetnames[0]
        ws = wb[s_name]

        r = int(edit["row"])
        c = int(edit["col"])
        val = edit.get("value")
        clean_val = None if val is None or str(val).strip() == "" else str(val).strip()

        cell = ws.cell(row=r, column=c)
        cell.value = clean_val
        updated_count += 1

    try:
        wb.save(str(path))
        try:
            if EXTERNAL_DOMAINS_PATH.exists() and path.resolve() != EXTERNAL_DOMAINS_PATH.resolve():
                shutil.copy2(str(path), str(EXTERNAL_DOMAINS_PATH))
            elif PROJECT_DOMAINS_PATH.exists() and path.resolve() != PROJECT_DOMAINS_PATH.resolve():
                shutil.copy2(str(path), str(PROJECT_DOMAINS_PATH))
        except Exception:
            pass
    except PermissionError:
        wb.close()
        raise PermissionError(f"Permission denied saving '{path.name}'. Please close Excel and retry.")
    wb.close()

    return {
        "status": "success",
        "updated_count": updated_count,
        "backup_created": str(backup_file) if backup_file else None
    }

def delete_domains_row(sheet_name: str, row_index: int, custom_path: Optional[str] = None) -> Dict[str, Any]:
    """Delete a row from Domains_Details_Main_Demo.xlsx on disk."""
    path = get_resolved_domains_path(custom_path)
    path = ensure_domains_workbook_exists(path)

    if not path.exists():
        raise FileNotFoundError(f"Domains Excel file not found at: {path}")

    backup_file = create_safe_domains_backup(path)

    try:
        wb = openpyxl.load_workbook(str(path))
    except PermissionError:
        raise PermissionError(f"File '{path.name}' is locked. Please close Excel and retry.")

    target_sheet = sheet_name if sheet_name in wb.sheetnames else wb.sheetnames[0]
    ws = wb[target_sheet]

    if 1 <= row_index <= ws.max_row:
        ws.delete_rows(row_index, 1)

    try:
        wb.save(str(path))
    except PermissionError:
        wb.close()
        raise PermissionError(f"Permission denied saving '{path.name}'. Please close Excel and retry.")
    wb.close()

    return {
        "status": "success",
        "sheet_name": target_sheet,
        "deleted_row_index": row_index,
        "backup_created": str(backup_file) if backup_file else None
    }
