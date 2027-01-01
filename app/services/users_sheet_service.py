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
PROJECT_USERS_PATH = PROJECT_ROOT / "Server_Users_Details_Main_Demo.xlsx"
DEFAULT_USERS_PATH = str(PROJECT_USERS_PATH)

DEFAULT_SHEET_HEADERS = {
    "SMTP Users": ["Users", "Password", "Sr. No.", "Server Provider", "Account Type"],
    "Google Workspace Users": ["Users", "Password", "App password", "Account Type", "Full Name"],
    "Microsoft 365": ["Users", "Password", "App password", "Account Type", "Full Name"],
    "Zoho Users": ["Users", "Password", "App password", "Account Type"]
}

def get_resolved_users_path(custom_path: Optional[str] = None) -> Path:
    """Resolve file path, prioritizing custom path or project copy."""
    if custom_path and custom_path.strip():
        return Path(custom_path.strip().strip('"').strip("'"))
    return PROJECT_USERS_PATH

def ensure_users_workbook_exists(path: Path) -> Path:
    """Ensure the target workbook exists on disk, creating a default workbook if needed."""
    if path.exists():
        return path
    
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        wb = openpyxl.Workbook()
        wb.remove(wb.active)  # Remove default 'Sheet'
        
        for sheet_name, headers in DEFAULT_SHEET_HEADERS.items():
            ws = wb.create_sheet(title=sheet_name)
            for c_idx, h in enumerate(headers, start=1):
                ws.cell(row=1, column=c_idx, value=h)
                
        wb.save(str(path))
        wb.close()
        return path
    except Exception:
        return path

def serialize_users_cell_value(val: Any) -> str:
    """Convert openpyxl cell value into clean displayable and editable string."""
    if val is None:
        return ""
    if isinstance(val, (datetime.datetime, datetime.date)):
        return val.strftime("%Y-%m-%d")
    return str(val).strip()

def create_safe_users_backup(file_path: Path) -> Optional[Path]:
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

def load_users_workbook_data(custom_path: Optional[str] = None) -> Dict[str, Any]:
    """
    Load workbook data from Server_Users_Details_Main_Demo.xlsx across all sheets.
    Returns sheets structure, rows with cell metadata, columns, and summary metrics.
    """
    target_path = get_resolved_users_path(custom_path)
    target_path = ensure_users_workbook_exists(target_path)

    if not target_path.exists():
        # In-memory fallback if file creation fails
        return {
            "file_path": str(target_path),
            "file_exists": False,
            "sheet_names": list(DEFAULT_SHEET_HEADERS.keys()),
            "active_sheet": "SMTP Users",
            "sheets": {
                name: {
                    "sheet_name": name,
                    "columns": headers,
                    "rows": [],
                    "total_rows": 0
                }
                for name, headers in DEFAULT_SHEET_HEADERS.items()
            },
            "summary": {
                "total_users": 0,
                "smtp_users": 0,
                "google_workspace_users": 0,
                "zoho_users": 0,
                "microsoft_365_users": 0,
                "unassigned_users": 0
            },
            "last_modified": "Just now"
        }

    try:
        mtime = datetime.datetime.fromtimestamp(target_path.stat().st_mtime)
        last_mod_str = mtime.strftime("%d-%b-%Y %I:%M %p")
    except Exception:
        last_mod_str = "Just now"

    wb = openpyxl.load_workbook(str(target_path), data_only=True)
    sheets_data: Dict[str, Any] = {}
    sheet_names = wb.sheetnames
    
    total_users_count = 0
    smtp_users_count = 0
    gw_users_count = 0
    zoho_users_count = 0
    ms365_users_count = 0
    unassigned_users_count = 0
    all_users_rows = []

    for sheet_name in sheet_names:
        ws = wb[sheet_name]
        max_row = ws.max_row or 1
        max_col = ws.max_column or 1

        # 1. Read Headers (Row 1)
        headers = []
        for c in range(1, max_col + 1):
            val = ws.cell(row=1, column=c).value
            if val is not None and str(val).strip():
                headers.append(str(val).strip())
            else:
                # If header is empty but column has data
                headers.append(f"Column {c}")

        # Clean trailing empty headers
        while headers and headers[-1].startswith("Column ") and not any(ws.cell(row=r, column=len(headers)).value for r in range(2, max_row + 1)):
            headers.pop()

        if not headers and sheet_name in DEFAULT_SHEET_HEADERS:
            headers = DEFAULT_SHEET_HEADERS[sheet_name]

        # 2. Read Rows (Row 2 onwards)
        rows = []
        for r_idx in range(2, max_row + 1):
            cell_dict = {}
            raw_vals = []
            has_data = False

            for c_idx, h_name in enumerate(headers, start=1):
                raw_cell = ws.cell(row=r_idx, column=c_idx)
                val_str = serialize_users_cell_value(raw_cell.value)
                if val_str:
                    has_data = True
                raw_vals.append(val_str)
                cell_dict[h_name] = {
                    "row": r_idx,
                    "col": c_idx,
                    "col_letter": get_column_letter(c_idx),
                    "value": val_str,
                    "original_value": val_str,
                    "column_name": h_name
                }

            if has_data:
                user_val = cell_dict.get("Users", {}).get("value", "") or (raw_vals[0] if raw_vals else "")
                password_val = cell_dict.get("Password", {}).get("value", "") or (raw_vals[1] if len(raw_vals) > 1 else "")
                app_password_val = cell_dict.get("App password", {}).get("value", "")
                sr_no_val = cell_dict.get("Sr. No.", {}).get("value", "")
                provider_val = cell_dict.get("Server Provider", {}).get("value", "")
                account_type_val = cell_dict.get("Account Type", {}).get("value", "")
                full_name_val = cell_dict.get("Full Name", {}).get("value", "")

                # Categorize row dynamically into known groups or custom sheet name
                s_low = sheet_name.lower().strip()
                acct_val = (account_type_val or "").strip()
                acct_low = acct_val.lower()

                is_unassigned = ("unassigned" in s_low or "unassigned" in acct_low)
                group_name = sheet_name

                if "smtp" in s_low or "smpt" in s_low or "smtp" in acct_low or "smpt" in acct_low:
                    smtp_users_count += 1
                    group_name = "SMTP Users"
                elif "workspace" in s_low or "google" in s_low or "workspace" in acct_low or "google" in acct_low:
                    gw_users_count += 1
                    group_name = "Google Workspace Users"
                elif "zoho" in s_low or "zoho" in acct_low:
                    zoho_users_count += 1
                    group_name = "Zoho Users"
                elif "microsoft" in s_low or "365" in s_low or "m365" in s_low or "office" in s_low or "microsoft" in acct_low or "365" in acct_low or "m365" in acct_low or "office" in acct_low:
                    ms365_users_count += 1
                    group_name = "Microsoft 365"
                elif is_unassigned:
                    unassigned_users_count += 1
                    group_name = "Unassigned Users"
                else:
                    group_name = sheet_name

                display_acct_type = account_type_val if account_type_val else (group_name if is_unassigned else ("Microsoft 365" if group_name == "Microsoft 365" else ""))

                # Ensure unified cell keys exist for All Users view
                all_col_names = ["Users", "Password", "App password", "Account Type", "Full Name", "Sr. No.", "Server Provider"]
                unified_cell_dict = dict(cell_dict)
                for col_name in all_col_names:
                    if col_name not in unified_cell_dict:
                        unified_cell_dict[col_name] = {
                            "row": r_idx,
                            "col": None,
                            "col_letter": "",
                            "value": "",
                            "original_value": "",
                            "column_name": col_name
                        }

                row_obj = {
                    "row_index": r_idx,
                    "sheet_name": sheet_name,
                    "group_name": group_name,
                    "is_unassigned": is_unassigned,
                    "user": user_val,
                    "password": password_val,
                    "app_password": app_password_val,
                    "server_name": sr_no_val,
                    "server_provider": provider_val,
                    "account_type": display_acct_type,
                    "full_name": full_name_val,
                    "cells": unified_cell_dict,
                    "raw_values": raw_vals
                }
                rows.append(row_obj)
                all_users_rows.append(row_obj)

        sheets_data[sheet_name] = {
            "sheet_name": sheet_name,
            "columns": headers,
            "rows": rows,
            "total_rows": len(rows)
        }

        total_users_count += len(rows)

    # 3. Create "All Users" unified sheet
    all_users_columns = ["Users", "Password", "App password", "Account Type", "Full Name", "Sr. No.", "Server Provider"]
    sheets_data["All Users"] = {
        "sheet_name": "All Users",
        "columns": all_users_columns,
        "rows": all_users_rows,
        "total_rows": len(all_users_rows)
    }

    # 4. If any unassigned users exist and not in sheet_names, create "Unassigned Users" view
    if unassigned_users_count > 0 and "Unassigned Users" not in sheets_data:
        sheets_data["Unassigned Users"] = {
            "sheet_name": "Unassigned Users",
            "columns": all_users_columns,
            "rows": [r for r in all_users_rows if r.get("is_unassigned")],
            "total_rows": unassigned_users_count
        }

    # 5. Build dynamic sheet groups for User Allocation from sheet_names
    sheet_groups = []
    for s_name in sheet_names:
        r_count = len(sheets_data.get(s_name, {}).get("rows", []))
        pct = round((r_count / total_users_count * 100), 1) if total_users_count > 0 else 0
        sheet_groups.append({
            "name": s_name,
            "count": r_count,
            "percentage": pct,
            "key": s_name.lower().replace(" ", "_")
        })

    wb.close()

    return {
        "file_path": str(target_path),
        "file_exists": True,
        "sheet_names": sheet_names,
        "active_sheet": "All Users",
        "sheets": sheets_data,
        "groups_list": sheet_groups,
        "groups_dict": {g["name"]: g["count"] for g in sheet_groups},
        "summary": {
            "total_users": total_users_count,
            "smtp_users": smtp_users_count,
            "google_workspace_users": gw_users_count,
            "zoho_users": zoho_users_count,
            "microsoft_365_users": ms365_users_count,
            "unassigned_users": unassigned_users_count,
            "sheet_names": sheet_names,
            "groups_list": sheet_groups,
            "groups_dict": {g["name"]: g["count"] for g in sheet_groups}
        },
        "last_modified": last_mod_str
    }

def save_users_sheet_cell(sheet_name: str, row: int, col: int, new_value: Any, custom_path: Optional[str] = None) -> Dict[str, Any]:
    """Atomically save an individual cell edit back to the Excel workbook with automatic backup."""
    target_path = get_resolved_users_path(custom_path)
    target_path = ensure_users_workbook_exists(target_path)

    create_safe_users_backup(target_path)

    wb = openpyxl.load_workbook(str(target_path))
    if sheet_name not in wb.sheetnames:
        wb.close()
        raise ValueError(f"Sheet '{sheet_name}' not found in workbook {target_path.name}")

    ws = wb[sheet_name]
    old_val = ws.cell(row=row, column=col).value
    ws.cell(row=row, column=col, value=new_value if new_value != "" else None)

    wb.save(str(target_path))
    wb.close()

    return {
        "status": "success",
        "sheet_name": sheet_name,
        "row": row,
        "col": col,
        "old_value": serialize_users_cell_value(old_val),
        "new_value": str(new_value) if new_value is not None else "",
        "file_path": str(target_path),
        "saved_at": datetime.datetime.now().isoformat()
    }

def save_users_batch_cells(edits: List[Dict[str, Any]], custom_path: Optional[str] = None) -> Dict[str, Any]:
    """Save multiple cell edits in a single atomic transaction."""
    target_path = get_resolved_users_path(custom_path)
    target_path = ensure_users_workbook_exists(target_path)

    create_safe_users_backup(target_path)

    wb = openpyxl.load_workbook(str(target_path))
    results = []

    for edit in edits:
        s_name = edit.get("sheet_name")
        r = int(edit.get("row", 0))
        c = int(edit.get("col", 0))
        new_val = edit.get("value")

        if s_name in wb.sheetnames and r > 0 and c > 0:
            ws = wb[s_name]
            old_val = ws.cell(row=r, column=c).value
            ws.cell(row=r, column=c, value=new_val if new_val != "" else None)
            results.append({
                "sheet_name": s_name,
                "row": r,
                "col": c,
                "old_value": serialize_users_cell_value(old_val),
                "new_value": str(new_val) if new_val is not None else ""
            })

    wb.save(str(target_path))
    wb.close()

    return {
        "status": "success",
        "updated_cells": len(results),
        "details": results,
        "saved_at": datetime.datetime.now().isoformat()
    }

def add_users_sheet_row(sheet_name: str, row_data: Dict[str, Any], custom_path: Optional[str] = None) -> Dict[str, Any]:
    """Append a new user row to the specified sheet in the workbook."""
    target_path = get_resolved_users_path(custom_path)
    target_path = ensure_users_workbook_exists(target_path)

    create_safe_users_backup(target_path)

    wb = openpyxl.load_workbook(str(target_path))
    if sheet_name not in wb.sheetnames:
        ws = wb.create_sheet(title=sheet_name)
        headers = DEFAULT_SHEET_HEADERS.get(sheet_name, ["Users", "Password", "Account Type"])
        for c_idx, h in enumerate(headers, start=1):
            ws.cell(row=1, column=c_idx, value=h)
    else:
        ws = wb[sheet_name]

    # Find headers from row 1
    headers = [ws.cell(row=1, column=c).value for c in range(1, ws.max_column + 1)]
    headers = [str(h).strip() for h in headers if h is not None]

    if not headers:
        headers = DEFAULT_SHEET_HEADERS.get(sheet_name, ["Users", "Password", "Account Type"])
        for c_idx, h in enumerate(headers, start=1):
            ws.cell(row=1, column=c_idx, value=h)

    new_row_idx = ws.max_row + 1

    for c_idx, h_name in enumerate(headers, start=1):
        val = row_data.get(h_name, "")
        ws.cell(row=new_row_idx, column=c_idx, value=val if val != "" else None)

    wb.save(str(target_path))
    wb.close()

    return {
        "status": "success",
        "sheet_name": sheet_name,
        "row_index": new_row_idx,
        "row_data": row_data
    }

def edit_users_sheet_row(sheet_name: str, row_index: int, updated_fields: Dict[str, Any], custom_path: Optional[str] = None) -> Dict[str, Any]:
    """Edit every field for a user in the specified row and save back to Excel."""
    target_path = get_resolved_users_path(custom_path)
    target_path = ensure_users_workbook_exists(target_path)

    create_safe_users_backup(target_path)

    wb = openpyxl.load_workbook(str(target_path))
    if sheet_name not in wb.sheetnames:
        wb.close()
        raise ValueError(f"Sheet '{sheet_name}' not found")

    ws = wb[sheet_name]
    if row_index < 2 or row_index > ws.max_row:
        wb.close()
        raise ValueError(f"Row {row_index} out of range for sheet {sheet_name}")

    headers = [ws.cell(row=1, column=c).value for c in range(1, ws.max_column + 1)]

    for c_idx, h_name in enumerate(headers, start=1):
        if h_name and str(h_name).strip() in updated_fields:
            val = updated_fields[str(h_name).strip()]
            ws.cell(row=row_index, column=c_idx, value=val if val != "" else None)

    wb.save(str(target_path))
    wb.close()

    return {
        "status": "success",
        "sheet_name": sheet_name,
        "row_index": row_index,
        "updated_fields": updated_fields
    }

def delete_users_sheet_row(sheet_name: str, row_index: int, custom_path: Optional[str] = None) -> Dict[str, Any]:
    """Delete a user row from the specified sheet in the workbook."""
    target_path = get_resolved_users_path(custom_path)
    target_path = ensure_users_workbook_exists(target_path)

    create_safe_users_backup(target_path)

    wb = openpyxl.load_workbook(str(target_path))
    if sheet_name not in wb.sheetnames:
        wb.close()
        raise ValueError(f"Sheet '{sheet_name}' not found")

    ws = wb[sheet_name]
    if row_index < 2 or row_index > ws.max_row:
        wb.close()
        raise ValueError(f"Row {row_index} out of range for sheet {sheet_name}")

    ws.delete_rows(row_index, 1)

    wb.save(str(target_path))
    wb.close()

    return {
        "status": "success",
        "sheet_name": sheet_name,
        "deleted_row_index": row_index
    }
