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
PROJECT_EXCEL_PATH = PROJECT_ROOT / "Server_Details_Main_Demo.xlsx"
EXTERNAL_EXCEL_PATH = Path(r"C:\Demo\New folder\Marketing Stratergy 2026\Server_Details_Main_Demo.xlsx")
DEFAULT_EXCEL_PATH = str(PROJECT_EXCEL_PATH)

# Standard sheet headers
STANDARD_HEADERS: Dict[str, List[str]] = {
    "SMTP Servers": [
        "Sr. No.", "Server Provider", "Sign in Email", "Password", "IP",
        "Login", "Password", "Hostname", "Domains", "Email_id",
        "User Name", "Password", "Server Hostname", "Purchase date", "Remark"
    ],
    "Testing Server": [
        "Sr. No.", "Server Provider", "Sign in Email", "Password", "IP",
        "Login", "Password", "Hostname", "Domain", "Server Hostname", "Purchase date", "Remark"
    ],
    "Fetching Server": [
        "Sr. No.", "Server Provider", "Sign in Email", "Password", "IP",
        "Login", "Password", "Hostname", "Domain", "Server Hostname", "Purchase date", "Remark"
    ]
}

def get_resolved_path(custom_path: Optional[str] = None) -> Path:
    """Resolve file path, prioritizing custom path, project copy, or external path."""
    if custom_path and custom_path.strip():
        return Path(custom_path.strip().strip('"').strip("'"))
    
    if PROJECT_EXCEL_PATH.exists():
        return PROJECT_EXCEL_PATH
    if EXTERNAL_EXCEL_PATH.exists():
        return EXTERNAL_EXCEL_PATH
    return PROJECT_EXCEL_PATH

def create_empty_workbook(path: Path) -> Path:
    """Create a new empty Excel workbook with standard sheets and headers."""
    path.parent.mkdir(parents=True, exist_ok=True)
    wb = openpyxl.Workbook()
    
    for idx, (sheet_name, headers) in enumerate(STANDARD_HEADERS.items()):
        ws = wb.create_sheet(title=sheet_name, index=idx)
        for c_idx, h in enumerate(headers, start=1):
            ws.cell(row=1, column=c_idx, value=h)
            
    if "Sheet" in wb.sheetnames:
        wb.remove(wb["Sheet"])
        
    wb.save(str(path))
    wb.close()
    return path

def ensure_workbook_exists(path: Path) -> Path:
    """Ensure the target workbook exists on disk, copying from backup or creating a clean one if needed."""
    if path.exists():
        return path
    
    if EXTERNAL_EXCEL_PATH.exists() and path != EXTERNAL_EXCEL_PATH:
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(EXTERNAL_EXCEL_PATH, path)
            if path.exists():
                return path
        except Exception:
            pass

    try:
        return create_empty_workbook(path)
    except Exception:
        return path

def get_fallback_workbook_data(path: Path, error_msg: str = "") -> Dict[str, Any]:
    """Generate clean structured fallback data with standard sheets and headers so UI never locks up."""
    sheets_data: Dict[str, Any] = {}
    for sheet_name, raw_headers in STANDARD_HEADERS.items():
        headers = []
        for c, h_text in enumerate(raw_headers, start=1):
            col_letter = get_column_letter(c)
            safe_name = h_text.lower().replace(' ', '_').replace('.', '').replace('/', '_') if h_text else ''
            headers.append({
                "col_index": c,
                "col_letter": col_letter,
                "header_name": h_text,
                "key": f"col_{c}_{safe_name}" if safe_name else f"col_{c}"
            })
        
        is_smtp = "smtp" in sheet_name.lower()
        is_testing = "testing" in sheet_name.lower()
        is_fetching = "fetching" in sheet_name.lower()
        default_type = "SMTP Server" if is_smtp else ("Testing Server" if is_testing else ("Fetching Server" if is_fetching else sheet_name))

        sheets_data[sheet_name] = {
            "sheet_name": sheet_name,
            "server_type": default_type,
            "max_row": 1,
            "max_col": len(raw_headers),
            "headers": headers,
            "raw_headers": raw_headers,
            "server_count": 0,
            "servers": [],
            "rows": []
        }

    return {
        "file_path": str(path),
        "file_name": path.name,
        "last_modified": "Interactive In-Memory Mode",
        "file_size_kb": 0,
        "sheet_names": list(STANDARD_HEADERS.keys()),
        "sheets": sheets_data,
        "all_servers": [],
        "summary": {
            "total_servers": 0,
            "total_unique_ips": 0,
            "total_unique_domains": 0,
            "total_users": 0,
            "sheet_count": len(STANDARD_HEADERS)
        },
        "is_fallback": True,
        "offline_warning": error_msg or "Excel file not accessible on disk. Running in interactive mode. Newly added or edited servers will save to Excel when saved."
    }

def serialize_cell_value(val: Any) -> str:
    """Convert openpyxl cell value into clean displayable and editable string."""
    if val is None:
        return ""
    if isinstance(val, (datetime.datetime, datetime.date)):
        return val.strftime("%Y-%m-%d")
    return str(val).strip()

def create_safe_backup(file_path: Path) -> Optional[Path]:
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
        try:
            fallback = file_path.with_suffix(".xlsx.bak")
            shutil.copy2(file_path, fallback)
            return fallback
        except Exception:
            return None

def load_excel_workbook_data(custom_path: Optional[str] = None) -> Dict[str, Any]:
    """
    Load workbook and return structured data for all sheets preserving exact cell values,
    hierarchical per-server grouping with child domain/mailbox records, and KPI statistics.
    Never locks the UI if the file is missing or corrupted.
    """
    path = get_resolved_path(custom_path)
    path = ensure_workbook_exists(path)

    if not path.exists():
        return get_fallback_workbook_data(path, f"Excel file not found at: '{path}'")

    # Read bytes into memory to prevent Windows file locking conflicts
    try:
        with open(str(path), "rb") as f:
            file_bytes = f.read()
        wb = openpyxl.load_workbook(io.BytesIO(file_bytes), data_only=True)
    except Exception as e:
        try:
            wb = openpyxl.load_workbook(str(path), data_only=True)
        except Exception as e2:
            return get_fallback_workbook_data(path, f"Could not open Excel workbook '{path.name}': {str(e2)}")

    file_stat = path.stat()
    last_modified = datetime.datetime.fromtimestamp(file_stat.st_mtime).strftime("%Y-%m-%d %H:%M:%S")

    sheets_data: Dict[str, Any] = {}
    all_servers_list: List[Dict[str, Any]] = []
    all_unique_ips = set()
    all_unique_domains = set()
    total_users_count = 0

    try:
        from .mongo_progress import get_all_servers_progress_summary
        prog_summary = get_all_servers_progress_summary()
    except Exception:
        prog_summary = {}

    excel_disk_modified = False

    for sheet_name in wb.sheetnames:
        ws = wb[sheet_name]
        max_row = ws.max_row
        max_col = ws.max_column

        headers: List[Dict[str, Any]] = []
        raw_headers = []
        for c in range(1, max_col + 1):
            raw_val = ws.cell(1, c).value
            h_text = serialize_cell_value(raw_val)
            col_letter = get_column_letter(c)
            safe_name = h_text.lower().replace(' ', '_').replace('.', '').replace('/', '_') if h_text else ''
            col_key = f"col_{c}_{safe_name}" if safe_name else f"col_{c}"
            headers.append({
                "col_index": c,
                "col_letter": col_letter,
                "header_name": h_text if h_text else f"Column {col_letter}",
                "key": col_key
            })
            raw_headers.append(h_text)

        is_smtp_sheet = "smtp" in sheet_name.lower()
        is_testing_sheet = "testing" in sheet_name.lower()
        is_fetching_sheet = "fetching" in sheet_name.lower()

        default_server_type = (
            "SMTP Server" if is_smtp_sheet else
            "Testing Server" if is_testing_sheet else
            "Fetching Server" if is_fetching_sheet else
            sheet_name
        )

        sheet_servers: List[Dict[str, Any]] = []
        current_server: Optional[Dict[str, Any]] = None
        current_active_ip = ""
        current_active_domain = ""
        current_active_host = ""

        for r in range(2, max_row + 1):
            cell_vals = [ws.cell(r, c).value for c in range(1, max_col + 1)]
            if not any(v is not None and str(v).strip() != "" for v in cell_vals):
                continue

            sr_no_val = serialize_cell_value(ws.cell(r, 1).value)
            provider_val = serialize_cell_value(ws.cell(r, 2).value)
            signin_email_val = serialize_cell_value(ws.cell(r, 3).value)
            signin_pwd_val = serialize_cell_value(ws.cell(r, 4).value)
            ip_val = serialize_cell_value(ws.cell(r, 5).value)
            ssh_login_val = serialize_cell_value(ws.cell(r, 6).value)
            ssh_pwd_val = serialize_cell_value(ws.cell(r, 7).value)
            hostname_val = serialize_cell_value(ws.cell(r, 8).value)

            if is_smtp_sheet:
                domain_val = serialize_cell_value(ws.cell(r, 9).value)
                email_val = serialize_cell_value(ws.cell(r, 10).value)
                user_name_val = serialize_cell_value(ws.cell(r, 11).value)
                email_pwd_val = serialize_cell_value(ws.cell(r, 12).value)
                server_host_val = serialize_cell_value(ws.cell(r, 13).value)
                purchase_date_val = serialize_cell_value(ws.cell(r, 14).value)
                raw_remark = serialize_cell_value(ws.cell(r, 15).value)
            else:
                domain_val = serialize_cell_value(ws.cell(r, 9).value)
                server_host_val = serialize_cell_value(ws.cell(r, 10).value)
                purchase_date_val = serialize_cell_value(ws.cell(r, 11).value)
                raw_remark = serialize_cell_value(ws.cell(r, 12).value) if ws.max_column >= 12 else ""
                email_val = f"admin@{domain_val}" if domain_val else ""
                user_name_val = "admin"
                email_pwd_val = ""

            # Strictly normalize status to "Done" or "Remaining"
            norm_r = raw_remark.strip().lower()
            if norm_r in ["done", "completed", "success", "finished"]:
                remark_val = "Done"
            else:
                remark_val = "Remaining"

            # Enforce completion percentage rule:
            # If the completion is 100%, set Remark to Done. If it is not 100%, keep it Remaining.
            # Do not mark a 100% server as Remaining.
            ip_check_val = (ip_val or "").strip()
            if ip_check_val and ip_check_val in prog_summary:
                p_info = prog_summary[ip_check_val]
                p_pct = p_info.get("completion_percentage")
                p_stat = str(p_info.get("status") or "").lower()
                if p_pct == 100 or p_stat == "completed":
                    remark_val = "Done"
                elif p_pct is not None and p_pct < 100 and p_stat != "completed":
                    remark_val = "Remaining"

            # Check if this row starts a new server
            if sr_no_val or current_server is None:
                # Sync Remark cell on disk if it differs from the enforced status
                target_remark_col = 15 if is_smtp_sheet else 12
                raw_cell_val = str(ws.cell(r, target_remark_col).value or "").strip().lower()
                cell_norm = "Done" if raw_cell_val in ["done", "completed", "success", "finished"] else "Remaining"
                if cell_norm != remark_val:
                    ws.cell(r, target_remark_col).value = remark_val
                    excel_disk_modified = True

                if current_server:
                    sheet_servers.append(current_server)
                    all_servers_list.append(current_server)

                current_active_ip = ip_val
                current_active_domain = domain_val
                current_active_host = hostname_val or server_host_val

                current_server = {
                    "server_id": f"server_{sheet_name}_{len(sheet_servers) + 1}",
                    "server_name": sr_no_val or f"Server {len(sheet_servers) + 1}",
                    "sheet_name": sheet_name,
                    "server_type": default_server_type,
                    "start_row": r,
                    "provider": provider_val or "OVH",
                    "signin_email": signin_email_val,
                    "signin_password": signin_pwd_val,
                    "ip": ip_val,
                    "ssh_login": ssh_login_val or "ubuntu",
                    "ssh_password": ssh_pwd_val,
                    "hostname": hostname_val,
                    "domain": domain_val,
                    "server_hostname": server_host_val or hostname_val,
                    "purchase_date": purchase_date_val,
                    "remark": remark_val,
                    "ports": "25, 587, 465, 993, 22" if (is_smtp_sheet or is_testing_sheet) else "22, 80, 443",
                    "ips_list": [],
                    "domains_list": [],
                    "total_mailboxes": 0,
                    "records": []
                }

            if ip_val:
                current_active_ip = ip_val
                if ip_val not in current_server["ips_list"]:
                    current_server["ips_list"].append(ip_val)
                all_unique_ips.add(ip_val)

            if domain_val:
                current_active_domain = domain_val
                if domain_val not in current_server["domains_list"]:
                    current_server["domains_list"].append(domain_val)
                all_unique_domains.add(domain_val)

            if hostname_val:
                current_active_host = hostname_val

            if email_val:
                current_server["total_mailboxes"] += 1
                total_users_count += 1

            raw_cells_map: Dict[str, str] = {}
            raw_cells_list: List[str] = []
            for c_idx, h_info in enumerate(headers, start=1):
                c_val = serialize_cell_value(ws.cell(r, c_idx).value)
                raw_cells_map[h_info["key"]] = c_val
                raw_cells_list.append(c_val)

            record_obj = {
                "row_index": r,
                "sheet_name": sheet_name,
                "is_server_start": bool(sr_no_val),
                "is_ip_start": bool(ip_val),
                "is_domain_start": bool(domain_val),
                "sr_no": sr_no_val,
                "provider": provider_val,
                "signin_email": signin_email_val,
                "signin_password": signin_pwd_val,
                "ip": ip_val,
                "effective_ip": current_active_ip,
                "ssh_login": ssh_login_val,
                "ssh_password": ssh_pwd_val,
                "hostname": hostname_val,
                "effective_hostname": current_active_host,
                "domain": domain_val,
                "effective_domain": current_active_domain,
                "email_id": email_val,
                "user_name": user_name_val,
                "email_password": email_pwd_val,
                "server_hostname": server_host_val,
                "purchase_date": purchase_date_val,
                "remark": remark_val if (sr_no_val or raw_remark.strip()) else (current_server["remark"] if current_server else remark_val),
                "raw_cells": raw_cells_list,
                "raw_cells_map": raw_cells_map
            }
            current_server["records"].append(record_obj)

        if current_server:
            sheet_servers.append(current_server)
            all_servers_list.append(current_server)

        # Build flat list of all rows for backwards compatibility and raw grid view
        flat_rows = []
        for s in sheet_servers:
            flat_rows.extend(s["records"])

        sheets_data[sheet_name] = {
            "sheet_name": sheet_name,
            "server_type": default_server_type,
            "max_row": max_row,
            "max_col": max_col,
            "headers": headers,
            "raw_headers": raw_headers,
            "server_count": len(sheet_servers),
            "servers": sheet_servers,
            "rows": flat_rows
        }

    if excel_disk_modified:
        try:
            wb.save(str(path))
        except Exception:
            pass

    wb.close()

    return {
        "file_path": str(path),
        "file_name": path.name,
        "last_modified": last_modified,
        "file_size_kb": round(file_stat.st_size / 1024, 2),
        "sheet_names": wb.sheetnames,
        "sheets": sheets_data,
        "all_servers": all_servers_list,
        "summary": {
            "total_servers": len(all_servers_list),
            "total_unique_ips": len(all_unique_ips),
            "total_unique_domains": len(all_unique_domains),
            "total_users": total_users_count,
            "sheet_count": len(wb.sheetnames)
        }
    }

def update_excel_cell(sheet_name: str, row: int, col: int, value: Any, custom_path: Optional[str] = None) -> Dict[str, Any]:
    """Update a single cell in the Excel workbook on disk safely."""
    path = get_resolved_path(custom_path)
    path = ensure_workbook_exists(path)
    if not path.exists():
        raise FileNotFoundError(f"Excel file not found at: {path}")

    backup_file = create_safe_backup(path)

    try:
        wb = openpyxl.load_workbook(str(path))
    except PermissionError:
        raise PermissionError(f"File '{path.name}' is currently locked by Excel. Please close Excel and try again.")

    if sheet_name not in wb.sheetnames:
        wb.close()
        raise ValueError(f"Sheet '{sheet_name}' not found in workbook")

    ws = wb[sheet_name]
    cell = ws.cell(row=row, column=col)
    
    clean_val = value
    if isinstance(value, str) and len(value) == 10 and value.count("-") == 2:
        try:
            clean_val = datetime.datetime.strptime(value, "%Y-%m-%d")
        except Exception:
            clean_val = value

    cell.value = clean_val
    try:
        wb.save(str(path))
        try:
            if EXTERNAL_EXCEL_PATH.exists() and path.resolve() != EXTERNAL_EXCEL_PATH.resolve():
                shutil.copy2(str(path), str(EXTERNAL_EXCEL_PATH))
            elif PROJECT_EXCEL_PATH.exists() and path.resolve() != PROJECT_EXCEL_PATH.resolve():
                shutil.copy2(str(path), str(PROJECT_EXCEL_PATH))
        except Exception:
            pass
    except PermissionError:
        wb.close()
        raise PermissionError(f"Permission denied saving '{path.name}'. The file may be open in Microsoft Excel. Please close it and retry.")
    wb.close()

    return {
        "status": "success",
        "sheet_name": sheet_name,
        "row": row,
        "col": col,
        "value": serialize_cell_value(clean_val),
        "backup_created": str(backup_file) if backup_file else None
    }

def update_excel_batch(edits: List[Dict[str, Any]], custom_path: Optional[str] = None) -> Dict[str, Any]:
    """
    Update multiple cells in the Excel workbook on disk in a single atomic transaction.
    edits is a list of { sheet_name, row, col, value }
    """
    if not edits:
        return {"status": "no_changes", "updated_count": 0}

    path = get_resolved_path(custom_path)
    path = ensure_workbook_exists(path)
    if not path.exists():
        raise FileNotFoundError(f"Excel file not found at: {path}")

    backup_file = create_safe_backup(path)

    try:
        wb = openpyxl.load_workbook(str(path))
    except PermissionError:
        raise PermissionError(f"File '{path.name}' is currently locked by Excel. Please close Excel and try again.")

    updated_count = 0

    for edit in edits:
        sname = edit.get("sheet_name")
        r = int(edit.get("row", 0))
        c = int(edit.get("col", 0))
        v = edit.get("value")

        if not sname or sname not in wb.sheetnames or r < 1 or c < 1:
            continue

        ws = wb[sname]
        cell = ws.cell(row=r, column=c)

        clean_val = v
        if isinstance(v, str) and len(v) == 10 and v.count("-") == 2:
            try:
                clean_val = datetime.datetime.strptime(v, "%Y-%m-%d")
            except Exception:
                clean_val = v

        cell.value = clean_val
        updated_count += 1

    try:
        wb.save(str(path))
        try:
            if EXTERNAL_EXCEL_PATH.exists() and path.resolve() != EXTERNAL_EXCEL_PATH.resolve():
                shutil.copy2(str(path), str(EXTERNAL_EXCEL_PATH))
            elif PROJECT_EXCEL_PATH.exists() and path.resolve() != PROJECT_EXCEL_PATH.resolve():
                shutil.copy2(str(path), str(PROJECT_EXCEL_PATH))
        except Exception:
            pass
    except PermissionError:
        wb.close()
        raise PermissionError(f"Permission denied saving '{path.name}'. The file may be open in Microsoft Excel. Please close it and retry.")
    wb.close()

    return {
        "status": "success",
        "updated_count": updated_count,
        "backup_created": str(backup_file) if backup_file else None
    }

def append_excel_row(sheet_name: str, row_values: List[Any], custom_path: Optional[str] = None) -> Dict[str, Any]:
    """Append a new row to a specific sheet in the workbook."""
    path = get_resolved_path(custom_path)
    path = ensure_workbook_exists(path)
    if not path.exists():
        raise FileNotFoundError(f"Excel file not found at: {path}")

    backup_file = create_safe_backup(path)

    try:
        wb = openpyxl.load_workbook(str(path))
    except PermissionError:
        raise PermissionError(f"File '{path.name}' is locked by Excel. Please close Excel and retry.")

    if sheet_name not in wb.sheetnames:
        wb.close()
        raise ValueError(f"Sheet '{sheet_name}' not found")

    ws = wb[sheet_name]
    new_row_idx = ws.max_row + 1

    for c_idx, val in enumerate(row_values, start=1):
        cell = ws.cell(row=new_row_idx, column=c_idx)
        cell.value = val

    try:
        wb.save(str(path))
    except PermissionError:
        wb.close()
        raise PermissionError(f"Permission denied saving '{path.name}'. Please close Excel and retry.")
    wb.close()

    return {
        "status": "success",
        "sheet_name": sheet_name,
        "new_row_index": new_row_idx,
        "backup_created": str(backup_file) if backup_file else None
    }

def delete_excel_row(sheet_name: str, row_index: int, custom_path: Optional[str] = None) -> Dict[str, Any]:
    """Delete a row from a specific sheet in the workbook."""
    path = get_resolved_path(custom_path)
    path = ensure_workbook_exists(path)
    if not path.exists():
        raise FileNotFoundError(f"Excel file not found at: {path}")

    backup_file = create_safe_backup(path)

    try:
        wb = openpyxl.load_workbook(str(path))
    except PermissionError:
        raise PermissionError(f"File '{path.name}' is locked by Excel. Please close Excel and retry.")

    if sheet_name not in wb.sheetnames:
        wb.close()
        raise ValueError(f"Sheet '{sheet_name}' not found")

    ws = wb[sheet_name]
    if row_index < 2 or row_index > ws.max_row:
        wb.close()
        raise ValueError(f"Invalid row index {row_index} for deletion")

    ws.delete_rows(row_index, 1)
    try:
        wb.save(str(path))
    except PermissionError:
        wb.close()
        raise PermissionError(f"Permission denied saving '{path.name}'. Please close Excel and retry.")
    wb.close()

    return {
        "status": "success",
        "sheet_name": sheet_name,
        "deleted_row_index": row_index,
        "backup_created": str(backup_file) if backup_file else None
    }

def add_excel_server(sheet_name: str, server_data: Dict[str, Any], custom_path: Optional[str] = None) -> Dict[str, Any]:
    """
    Append a new server with one or more domain/mailbox child records into the Excel workbook on disk safely.
    Handles both SMTP (15-col) and Testing/Fetching (12-col) sheet schemas with exact multi-row layout.
    """
    path = get_resolved_path(custom_path)
    path = ensure_workbook_exists(path)
    if not path.exists():
        raise FileNotFoundError(f"Excel file not found at: {path}")

    backup_file = create_safe_backup(path)

    try:
        wb = openpyxl.load_workbook(str(path))
    except PermissionError:
        raise PermissionError(f"File '{path.name}' is locked by Excel. Please close Excel and retry.")

    if sheet_name not in wb.sheetnames:
        wb.close()
        raise ValueError(f"Sheet '{sheet_name}' not found in workbook")

    ws = wb[sheet_name]
    is_smtp_sheet = "smtp" in sheet_name.lower()

    server_name = server_data.get("server_name", "").strip()
    provider = server_data.get("provider", "OVH").strip()
    signin_email = server_data.get("signin_email", "").strip()
    signin_pwd = server_data.get("signin_password", "").strip()
    primary_ip = server_data.get("ip", "").strip()
    ssh_login = server_data.get("ssh_login", "ubuntu").strip()
    ssh_pwd = server_data.get("ssh_password", "").strip()
    primary_host = server_data.get("hostname", "").strip()
    primary_domain = server_data.get("domain", "").strip()
    server_hostname = server_data.get("server_hostname", primary_host).strip()
    purchase_date_str = server_data.get("purchase_date", "").strip()
    raw_remark = server_data.get("remark", "Remaining").strip()
    remark = "Done" if raw_remark.lower() == "done" else "Remaining"

    purchase_date_val: Any = purchase_date_str
    if purchase_date_str and len(purchase_date_str) == 10 and purchase_date_str.count("-") == 2:
        try:
            purchase_date_val = datetime.datetime.strptime(purchase_date_str, "%Y-%m-%d")
        except Exception:
            purchase_date_val = purchase_date_str

    records = server_data.get("records", [])
    if not records:
        # Fallback single record from top-level fields
        records = [{
            "ip": primary_ip,
            "hostname": primary_host,
            "domain": primary_domain,
            "email_id": server_data.get("email_id", f"admin@{primary_domain}" if primary_domain else ""),
            "user_name": server_data.get("user_name", "admin"),
            "email_password": server_data.get("email_password", ""),
            "server_hostname": server_hostname
        }]

    start_new_row = ws.max_row + 1
    added_rows_count = 0

    for idx, rec in enumerate(records):
        cur_row = start_new_row + idx
        is_first = (idx == 0)

        rec_ip = rec.get("ip", primary_ip if is_first else "")
        rec_host = rec.get("hostname", primary_host if is_first else "")
        rec_domain = rec.get("domain", primary_domain if is_first else "")
        rec_email = rec.get("email_id", "")
        rec_user = rec.get("user_name", "admin" if rec_email else "")
        rec_email_pwd = rec.get("email_password", "")
        rec_srv_host = rec.get("server_hostname", server_hostname if is_first else "")

        if is_smtp_sheet:
            row_cells = [
                server_name if is_first else "",
                provider if is_first else "",
                signin_email if is_first else "",
                signin_pwd if is_first else "",
                rec_ip,
                ssh_login if is_first else "",
                ssh_pwd if is_first else "",
                rec_host,
                rec_domain,
                rec_email,
                rec_user,
                rec_email_pwd,
                rec_srv_host if is_first else "",
                purchase_date_val if is_first else "",
                remark if is_first else ""
            ]
        else:
            if not ws.cell(1, 12).value:
                ws.cell(1, 12).value = "Remark"
            row_cells = [
                server_name if is_first else "",
                provider if is_first else "",
                signin_email if is_first else "",
                signin_pwd if is_first else "",
                rec_ip,
                ssh_login if is_first else "",
                ssh_pwd if is_first else "",
                rec_host,
                rec_domain,
                rec_srv_host if is_first else "",
                purchase_date_val if is_first else "",
                remark if is_first else ""
            ]

        for c_idx, val in enumerate(row_cells, start=1):
            cell = ws.cell(row=cur_row, column=c_idx)
            cell.value = val

        added_rows_count += 1

    try:
        wb.save(str(path))
    except PermissionError:
        wb.close()
        raise PermissionError(f"Permission denied saving '{path.name}'. Please close Excel and retry.")
    wb.close()

    return {
        "status": "success",
        "sheet_name": sheet_name,
        "server_name": server_name,
        "start_row": start_new_row,
        "rows_added": added_rows_count,
        "backup_created": str(backup_file) if backup_file else None
    }

def update_server_status(
    sheet_name: Optional[str] = None,
    row: Optional[int] = None,
    status: str = "Done",
    ip: Optional[str] = None,
    server_name: Optional[str] = None,
    custom_path: Optional[str] = None
) -> Dict[str, Any]:
    """
    Update a server's status (Remark) strictly to 'Done' or 'Remaining' on disk in the Excel workbook.
    Resilient fallback: if the Excel file is missing/locked, it returns a graceful in-memory status.
    """
    norm_status = "Done" if (status or "").strip().lower() == "done" else "Remaining"
    path = get_resolved_path(custom_path)
    path = ensure_workbook_exists(path)

    if not path.exists():
        return {
            "status": "in_memory_only",
            "new_status": norm_status,
            "sheet_name": sheet_name,
            "row": row,
            "warning": f"Excel file not found at {path}. Status updated in UI state."
        }

    backup_file = create_safe_backup(path)

    try:
        wb = openpyxl.load_workbook(str(path))
    except Exception as e:
        return {
            "status": "in_memory_only",
            "new_status": norm_status,
            "sheet_name": sheet_name,
            "row": row,
            "warning": f"Could not open Excel file ({str(e)}). Status updated in UI state."
        }

    updated = False
    target_sheet = sheet_name if (sheet_name and sheet_name in wb.sheetnames) else None
    target_row = int(row) if (row and int(row) > 1) else None

    # If sheet or row not specified, locate server by IP or server_name across all sheets
    if not target_sheet or not target_row:
        for sname in wb.sheetnames:
            ws = wb[sname]
            for r in range(2, ws.max_row + 1):
                sr_no_val = serialize_cell_value(ws.cell(r, 1).value)
                ip_val = serialize_cell_value(ws.cell(r, 5).value)
                if (ip and ip_val == ip) or (server_name and sr_no_val == server_name):
                    target_sheet = sname
                    target_row = r
                    break
            if target_sheet and target_row:
                break

    if target_sheet and target_row:
        ws = wb[target_sheet]
        is_smtp = "smtp" in target_sheet.lower()
        col_idx = 15 if is_smtp else 12

        if not is_smtp and not ws.cell(1, 12).value:
            ws.cell(1, 12).value = "Remark"

        ws.cell(target_row, col_idx).value = norm_status
        updated = True

        try:
            wb.save(str(path))
        except Exception as e:
            wb.close()
            return {
                "status": "in_memory_only",
                "new_status": norm_status,
                "sheet_name": target_sheet,
                "row": target_row,
                "warning": f"Could not save Excel file ({str(e)}). Status updated in UI state."
            }

    wb.close()

    return {
        "status": "success" if updated else "not_found",
        "sheet_name": target_sheet,
        "row": target_row,
        "new_status": norm_status,
        "backup_created": str(backup_file) if backup_file else None
    }


def sync_servers_completion_status(
    custom_path: Optional[str] = None,
    progress_summary: Optional[Dict[str, Any]] = None
) -> Dict[str, Any]:
    """
    Synchronizes server remarks based on build completion percentage:
    - If completion is 100%, set Remark to 'Done'.
    - If completion is not 100% (e.g. 0%, in-progress, or failed in progress summary), keep/set it to 'Remaining'.
    - Updates both in-memory and Excel file on disk.
    """
    path = get_resolved_path(custom_path)
    if not path.exists():
        return {"status": "not_found", "changes": 0, "servers": []}

    if progress_summary is None:
        try:
            from .mongo_progress import get_all_servers_progress_summary
            progress_summary = get_all_servers_progress_summary()
        except Exception:
            progress_summary = {}

    changes = []
    try:
        wb = openpyxl.load_workbook(str(path))
        for sheet_name in ["SMTP Servers", "Testing Server", "Fetching Server"]:
            if sheet_name not in wb.sheetnames:
                continue
            ws = wb[sheet_name]
            is_smtp = "smtp" in sheet_name.lower()
            remark_col = 15 if is_smtp else 12

            for r in range(2, ws.max_row + 1):
                sr = serialize_cell_value(ws.cell(r, 1).value)
                ip = serialize_cell_value(ws.cell(r, 5).value)
                if not sr and not ip:
                    continue
                ip_str = ip.strip()
                if not ip_str or ip_str not in progress_summary:
                    continue

                info = progress_summary[ip_str]
                pct = info.get("completion_percentage")
                stat = str(info.get("status") or "").lower()
                is_100 = (pct == 100 or stat == "completed")

                raw_curr = str(ws.cell(r, remark_col).value or "").strip().lower()
                curr_norm = "Done" if raw_curr in ["done", "completed", "success", "finished"] else "Remaining"

                if is_100 and curr_norm != "Done":
                    ws.cell(r, remark_col).value = "Done"
                    changes.append({"sheet": sheet_name, "row": r, "server_name": sr, "ip": ip_str, "from": curr_norm, "to": "Done", "pct": pct})
                elif (not is_100) and pct is not None and pct < 100 and stat != "completed" and curr_norm == "Done":
                    ws.cell(r, remark_col).value = "Remaining"
                    changes.append({"sheet": sheet_name, "row": r, "server_name": sr, "ip": ip_str, "from": curr_norm, "to": "Remaining", "pct": pct})

        if changes:
            wb.save(str(path))
        wb.close()
    except Exception as e:
        return {"status": "error", "error": str(e), "changes": len(changes), "servers": changes}

    return {"status": "success", "changes": len(changes), "servers": changes}


